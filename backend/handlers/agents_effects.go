package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

const agentMemoryLimit = 8 << 10

func (h *AgentsHandler) SetChangeHook(fn func(string)) { h.changed = fn }

func (h *AgentsHandler) HandleMemory(w http.ResponseWriter, r *http.Request) {
	ns := RequireNamespaceStore(r.Context(), h.store, w, r)
	if ns == "" {
		return
	}
	if r.Method != http.MethodPost {
		chatJSONError(w, 405, "method not allowed")
		return
	}
	if h.runtime == nil {
		chatJSONError(w, 404, "agent call not found")
		return
	}
	var input struct {
		ID     string `json:"id"`
		Runner string `json:"runner"`
		Lease  string `json:"lease"`
		Fact   string `json:"fact"`
	}
	if !agentDecode(w, r, &input) {
		return
	}
	manual := r.Header.Get(AgentCallHeader)
	id := input.ID
	if manual != "" {
		id = manual
	}
	rt := h.runtime
	rt.mu.Lock()
	j := rt.jobs[id]
	authorized := false
	if j != nil && j.ns == ns && !j.memoryUsed {
		if manual != "" {
			// A Manual reply comes from any reader's own session; it may not
			// write into the memory that every later call of the agent reads.
			authorized = false
		} else {
			key := runnerKey(ns, input.Runner)
			registration, ok := rt.runners[key]
			authorized = agentAdmin(r, ns) && ok && registration.owner == runnerOwner(r) && j.State == "running" && j.runner == key && j.lease == input.Lease && j.agent.Mode == "login" && rt.now().Sub(registration.seen) < 90*time.Second && rt.now().Sub(j.started) < rt.timeout
		}
	}
	if !authorized {
		rt.mu.Unlock()
		chatJSONError(w, 404, "agent memory call or lease not found")
		return
	}
	job := *j
	if !agentCanRead(r, ns, j.path) || !agentCanRemember(j) {
		rt.mu.Unlock()
		chatJSONError(w, 403, "memory was not requested or chat access is unavailable")
		return
	}
	j.memoryUsed = true
	rt.mu.Unlock()
	err := h.asCaller(&job, func(caller *http.Request) error { return h.appendAgentMemory(caller, &job, input.Fact) })
	if err != nil {
		chatJSONError(w, 403, "agent memory update was refused")
		return
	}
	agentJSON(w, map[string]bool{"ok": true})
}

type managedAgentWrite struct {
	Path    string `json:"path"`
	Mode    string `json:"mode"`
	Content string `json:"content"`
}
type managedAgentAnswer struct {
	Answer string              `json:"answer"`
	Memory string              `json:"memory"`
	Writes []managedAgentWrite `json:"writes"`
}

func sameAgentPolicy(a, b Agent) bool {
	a.Memory = ""
	b.Memory = ""
	a.ETag = ""
	b.ETag = ""
	a.Runnable = false
	b.Runnable = false
	a.WhyNot = ""
	b.WhyNot = ""
	a.blocked = false
	b.blocked = false
	return reflect.DeepEqual(a, b)
}
func parseManagedAnswer(raw string) (managedAgentAnswer, error) {
	text := strings.TrimSpace(raw)
	if strings.HasPrefix(text, "```json\n") && strings.HasSuffix(text, "\n```") {
		text = strings.TrimSuffix(strings.TrimPrefix(text, "```json\n"), "\n```")
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal([]byte(text), &fields) != nil {
		return managedAgentAnswer{Answer: raw}, nil
	}
	_, answer := fields["answer"]
	_, memory := fields["memory"]
	_, writes := fields["writes"]
	if !answer && !memory && !writes {
		return managedAgentAnswer{Answer: raw}, nil
	}
	// Unknown keys are ignored: models add their own, and only these three
	// fields can have an effect.
	var result managedAgentAnswer
	if json.Unmarshal([]byte(text), &result) != nil {
		return result, errors.New("invalid managed answer")
	}
	if strings.TrimSpace(result.Answer) == "" || len(result.Answer) > agentAnswerLimit || len(result.Writes) > 1 {
		return result, errors.New("managed answer limits exceeded")
	}
	return result, nil
}
func (h *AgentsHandler) rememberReadVersions(j *agentCall, supplied agentContext) {
	versions := map[string]string{}
	for _, note := range supplied.Knowledge {
		if note.ETag != "" {
			versions[note.Path] = note.ETag
		}
	}
	h.setReadVersions(j, versions)
}

// setReadVersions records the notes the model has in full, by version. Only
// those can be edited.
func (h *AgentsHandler) setReadVersions(j *agentCall, versions map[string]string) {
	h.runtime.mu.Lock()
	if stored := h.runtime.jobs[j.ID]; stored != nil {
		stored.versions = versions
	}
	h.runtime.mu.Unlock()
	j.versions = versions
}

// applyManagedAnswer makes the one change an answer proposes, if the person
// asked for it, and returns the text to store in the chat. The server, not the
// model, says which note was changed.
func (h *AgentsHandler) applyManagedAnswer(caller *http.Request, j *agentCall, raw string) (string, error) {
	result, err := parseManagedAnswer(raw)
	if err != nil {
		return "", err
	}
	// Each call has one explicit effect. Reject combined proposals before any
	// write, rather than leaving a partial update when the second one fails.
	if result.Memory != "" && len(result.Writes) != 0 {
		return "", errors.New("request memory and note changes in separate calls")
	}
	if result.Memory != "" && j.agent.Mode == "manual" {
		return "", errors.New("a manual reply cannot add to agent memory")
	}
	direct := j.chain.askedBy == "" && !j.test // not a hand-off between agents
	note := ""
	if direct && j.agent.Mode != "manual" && !agentCanRemember(j) && agentLooksLikeRemember(j.question) {
		note = "I did not add anything to my memory. "
		switch {
		case !j.chain.human && result.Memory != "":
			j.refused = agentBlockedNotPerson
			return "", errors.New("memory was not requested by a person")
		case !j.chain.human:
			note += agentBlockedNotPerson
		case !agentMayTeach(caller, j):
			note += agentBlockedMemory
		default:
			note += "To have me remember something, start your message with: `Remember that`, then the fact, without a question."
		}
		result.Memory = ""
	}
	if result.Memory != "" && (!agentCanRemember(j) || j.memoryUsed) {
		return "", errors.New("memory was not requested by the caller")
	}
	if len(result.Writes) > 0 {
		if !j.agent.CanWrite {
			return "", errAgentWriteNotAsked
		}
		if note, err = h.agentWriteAllowed(caller, j, result.Writes[0]); err != nil {
			return "", err
		}
		if note == "" {
			if err := h.applyAgentWrite(caller, j, result.Writes[0]); err != nil {
				return "", err
			}
			j.wrote = result.Writes[0].Path
			note = "Changed note: " + agentNoteLink(j.ns, j.wrote)
			if result.Writes[0].Mode == "create" {
				note = "Created note: " + agentNoteLink(j.ns, j.wrote)
			}
		}
	} else if direct && note == "" && j.agent.CanWrite && !agentCanWriteNote(j) {
		// A clear request lands here too when no person posted it.
		if p, yes := agentLooksLikeEdit(j.question); yes || parseAgentWriteRequest(j.question).ok {
			note = h.agentRefusedRequest(caller, j, p)
		}
	}
	if result.Memory != "" {
		if !agentMayTeach(caller, j) {
			j.refused = agentBlockedMemory
		}
		if err := h.appendAgentMemory(caller, j, result.Memory); err != nil {
			return "", err
		}
		h.runtime.mu.Lock()
		if stored := h.runtime.jobs[j.ID]; stored != nil {
			stored.memoryUsed = true
		}
		h.runtime.mu.Unlock()
	}
	answer := h.cleanAgentAnswer(caller, j.ns, result.Answer)
	if note != "" {
		// Above the answer: below it, an open code block would swallow it.
		answer = note + "\n\n" + answer
	}
	return answer, nil
}

// replyRefused is the reason posted when an answer could not be. If its note
// change was already saved, nothing else in the chat would tell.
func (j *agentCall) replyRefused(ns string) string {
	if j.wrote == "" {
		if j.refused != "" {
			return "it did not change anything. " + j.refused
		}
		return agentReplyRefused
	}
	return "it changed the note " + agentNoteLink(ns, j.wrote) + ", but its reply could not be posted. Open the note to check the change."
}
func (h *AgentsHandler) agentWritePath(caller *http.Request, j *agentCall, requested string) (string, error) {
	p, ok := SafeRelPath(requested)
	if !ok || p != requested || !strings.HasSuffix(strings.ToLower(p), ".md") {
		return "", errors.New("invalid managed note path")
	}
	roots, err := agentKnowledgeFolders(j.agent.Knowledge)
	if err != nil {
		return "", err
	}
	root := agentFolderOf(p, roots)
	if root == "" || agentFolder(p) {
		return "", errors.New("note is outside the writable knowledge folders")
	}
	if lr, ok := h.store.(storage.LinkResolver); ok {
		actual, err := lr.ResolveLinks(caller.Context(), j.ns, p)
		if err != nil {
			return "", errors.New("invalid managed note path")
		}
		resolvedRoot, err := lr.ResolveLinks(caller.Context(), j.ns, root)
		if err != nil {
			return "", errors.New("invalid knowledge folder")
		}
		if !agentWithin(actual, resolvedRoot) || agentFolder(actual) {
			return "", errors.New("linked note is outside the writable knowledge folders")
		}
	}
	pc := middleware.CheckerFrom(caller.Context())
	if pc != nil {
		if !pc.CheckWrite(caller, j.ns, "/"+p) {
			return "", errors.New("caller cannot write this note")
		}
	} else if middleware.UserFromContext(caller.Context()) != nil {
		return "", errors.New("write authorization is unavailable")
	}
	return p, nil
}
func (h *AgentsHandler) applyAgentWrite(caller *http.Request, j *agentCall, write managedAgentWrite) error {
	// Keep the policy check and write together. An admin disabling writes must
	// not race a proposal that was checked against an earlier definition.
	h.mutation.Lock()
	defer h.mutation.Unlock()
	data, err := h.store.ReadFile(caller.Context(), j.ns, j.agent.Path)
	current, valid := parseAgent(j.agent.Path, string(data))
	if err != nil || !valid || !current.CanWrite || !sameAgentPolicy(current, j.agent) {
		return errors.New("the agent write policy changed")
	}
	if write.Mode != "create" && write.Mode != "edit" {
		return errors.New("agents never delete or move notes")
	}
	if len(write.Content) > 48<<10 || strings.TrimSpace(write.Content) == "" {
		return errors.New("managed note content is empty or too large")
	}
	p, err := h.agentWritePath(caller, j, write.Path)
	if err != nil {
		return err
	}
	if IsChatNote(write.Content) || IsAgentNote("Agents/example.md", write.Content) || IsPageHandlePath(p) {
		return errors.New("managed writes cannot create chats, definitions or page handles")
	}
	unlock := lockNote(j.ns, p)
	defer unlock()
	before, readErr := h.store.ReadFile(caller.Context(), j.ns, p)
	exists := readErr == nil
	if readErr != nil && !errors.Is(readErr, storage.ErrNotExist) {
		return errors.New("could not read the managed note")
	}
	if write.Mode == "create" && exists {
		return errors.New("the managed note already exists")
	}
	if write.Mode == "edit" && !exists {
		return errors.New("the managed note does not exist")
	}
	if exists {
		if IsChatNote(string(before)) || h.protectedChatContent(caller, j.ns, p, string(before)) {
			return errors.New("managed writes cannot edit chats or definitions")
		}
		_, clean := ExtractNoteID(string(before))
		expected := j.versions[p]
		if expected == "" || expected != contentETag([]byte(canonicalForETag(clean))) {
			return errors.New("the note changed or was not fully supplied in context")
		}
	}
	_, content := StripAllNoteIDs(write.Content)
	id, _ := ExtractNoteID(string(before))
	if id == "" {
		id, _ = GenerateNoteID()
	}
	if id != "" {
		content = InjectNoteID(content, id)
	}
	// Resolve and authorize again immediately before the checked storage write.
	if _, err = h.agentWritePath(caller, j, p); err != nil {
		return err
	}
	if err = h.store.WriteFile(caller.Context(), j.ns, p, []byte(content)); err != nil {
		return errors.New("managed note write failed")
	}
	if h.note != nil {
		action := "edited"
		if !exists {
			action = "created"
		}
		h.note.recordSave(caller.Context(), j.ns, p, id, action)
	}
	if h.changed != nil {
		h.changed(j.ns)
	}
	return nil
}
func capAgentMemory(memory, fact string) (string, error) {
	fact = strings.Join(strings.Fields(fact), " ")
	if fact == "" || len(fact) > agentMemoryLimit {
		return "", errors.New("memory fact is empty or too large")
	}
	// Identity markers and section boundaries are not part of a remembered fact.
	_, fact = StripAllNoteIDs(fact)
	fact = strings.TrimSpace(fact)
	if fact == "" || !utf8.ValidString(fact) {
		return "", errors.New("memory fact has no valid text")
	}
	lines := strings.Split(strings.Trim(memory, "\r\n"), "\n")
	if len(lines) == 1 && lines[0] == "" {
		lines = nil
	}
	lines = append(lines, fact)
	for len(lines) > 0 && len(strings.Join(lines, "\n")) > agentMemoryLimit {
		lines = lines[1:]
	}
	return strings.Join(lines, "\n"), nil
}
func escapeAgentSection(text string) string {
	lines := strings.Split(text, "\n")
	for i, line := range lines {
		plain := strings.TrimLeft(line, "\\")
		heading := strings.TrimSpace(plain)
		if strings.EqualFold(heading, "## Prompt") || strings.EqualFold(heading, "## Memory") {
			lines[i] = "\\" + line
		}
	}
	return strings.Join(lines, "\n")
}
func withAgentMemory(content, memory string) string {
	id, clean := ExtractNoteID(content)
	fm, body, ok := splitFrontMatter(clean)
	if !ok {
		return content
	}
	lines := strings.Split(body, "\n")
	start, end := -1, len(lines)
	for i, line := range lines {
		heading := strings.TrimRight(line, " \t\r")
		if start < 0 && strings.EqualFold(heading, "## Memory") {
			start = i
			continue
		}
		if start >= 0 && (strings.EqualFold(heading, "## Prompt") || strings.EqualFold(heading, "## Memory")) {
			end = i
			break
		}
	}
	block := "## Memory\n\n" + escapeAgentSection(memory) + "\n"
	if start < 0 {
		body = strings.TrimRight(body, "\r\n") + "\n\n" + block
	} else {
		body = strings.Join(lines[:start], "\n") + "\n" + block
		if end < len(lines) {
			body += "\n" + strings.Join(lines[end:], "\n")
		}
	}
	out := "---\n" + strings.TrimRight(fm, "\r\n") + "\n---\n" + body
	if id != "" {
		out = InjectNoteID(out, id)
	}
	return out
}
func (h *AgentsHandler) appendAgentMemory(caller *http.Request, j *agentCall, fact string) error {
	if !agentCanRemember(j) {
		return errors.New("memory was not requested")
	}
	// One writable folder is not enough: it would let someone plant a fact for
	// people who read the others.
	if !agentMayTeach(caller, j) {
		return errors.New("only someone who can write all of the agent's knowledge folders can add to its memory")
	}
	p, ok := SafeRelPath(j.agent.Path)
	if !ok || !agentFolder(p) {
		return errors.New("invalid memory destination")
	}
	h.mutation.Lock()
	defer h.mutation.Unlock()
	unlock := lockNote(j.ns, p)
	defer unlock()
	data, err := h.store.ReadFile(caller.Context(), j.ns, p)
	if err != nil {
		return errors.New("could not read agent memory")
	}
	current, ok := parseAgent(p, string(data))
	if !ok || !sameAgentPolicy(current, j.agent) {
		return errors.New("the agent policy changed")
	}
	memory, err := capAgentMemory(current.Memory, fact)
	if err != nil {
		return err
	}
	if !utf8.ValidString(memory) {
		return errors.New("invalid memory text")
	}
	out := withAgentMemory(string(data), memory)
	if err = h.store.WriteFile(caller.Context(), j.ns, p, []byte(out)); err != nil {
		return errors.New("could not append agent memory")
	}
	if h.note != nil {
		id, _ := ExtractNoteID(out)
		h.note.recordSave(caller.Context(), j.ns, p, id, "edited")
	}
	if h.changed != nil {
		h.changed(j.ns)
	}
	return nil
}
