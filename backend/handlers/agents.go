package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"path"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/mdnest/mdnest/backend/store"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

// Agents are ordinary notes. No database or provider is initialized for manual mode.
type Agent struct {
	Path      string `json:"path"`
	Handle    string `json:"handle"`
	Title     string `json:"title"`
	Mascot    string `json:"mascot"`
	Mode      string `json:"mode"`
	CLI       string `json:"cli"`
	Model     string `json:"model"`
	Knowledge string `json:"knowledge"` // the front matter line, folders joined by " // "
	// KnowledgeFolders is the same line as a list.
	KnowledgeFolders []string `json:"knowledgeFolders"`
	CanWrite         bool     `json:"canWrite"`
	Prompt           string   `json:"prompt"`
	Memory           string   `json:"memory"`
	// Job is the preset the definition was started from (coordinator,
	// researcher, ...). A Coordinator receives @all in a chat.
	Job      string       `json:"job,omitempty"`
	Runnable bool         `json:"runnable"`
	WhyNot   string       `json:"whyNot"`
	blocked  bool         // not ready only because an earlier call was refused (agents_try.go)
	ETag     string       `json:"etag"`
	Status   *AgentStatus `json:"status,omitempty"` // live state, catalogue responses only
}

var agentHandleRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9-]{1,31}$`)

type AgentsHandler struct {
	store      storage.Storage
	note       *NoteHandler
	chat       *ChatHandler
	authorize  func(http.Handler) http.Handler
	runtime    *agentRuntime
	openrouter *agentOpenRouter
	changed    func(string)
	askGrants  AskChatGrantStore
	users      store.UserStore
	singleUser string
	// allowTrusted is AGENTS_ALLOW_TRUSTED_RUNNERS: only the install owner may
	// let a runner use the host's normal CLI tools and home folder.
	allowTrusted bool
	guideBusy    sync.Map   // one explicit Guide request (guideInFlight) per namespace and handle
	mutation     sync.Mutex // serializes definition changes with folder moves and secondary writers
	arrivals     agentArrivals
}

// SetAllowTrustedRunners is the install owner's switch for `agent serve --trusted`.
func (h *AgentsHandler) SetAllowTrustedRunners(on bool) { h.allowTrusted = on }

func (h *AgentsHandler) SetIdentityLookup(users store.UserStore, singleUser string) {
	h.users, h.singleUser = users, singleUser
}

func NewAgentsHandler(st storage.Storage, note *NoteHandler) *AgentsHandler {
	return &AgentsHandler{store: st, note: note}
}

func agentFolder(p string) bool {
	p = strings.TrimPrefix(path.Clean("/"+p), "/")
	return strings.EqualFold(strings.SplitN(p, "/", 2)[0], "Agents")
}

// errAgentNeedsFolder is both the save error and the "not runnable" reason.
var errAgentNeedsFolder = errors.New("choose a knowledge folder")

const (
	agentFolderLimit = 5
	// A folder name may hold a comma or a bar, but a clean path never has two
	// slashes in a row, so this can always be split back into the same folders.
	agentFolderSeparator = "//"
)

// splitAgentKnowledge reads the one-line front matter value
// ("Projects // Shared/Docs") as written, without judging it.
func splitAgentKnowledge(value string) []string {
	folders := []string{}
	for _, folder := range strings.Split(value, agentFolderSeparator) {
		if folder = strings.TrimSpace(folder); folder != "" {
			folders = append(folders, folder)
		}
	}
	return folders
}

// agentKnowledgeFolders returns the only folders an agent may read. Every
// agent needs at least one: empty or the workspace root never means
// "everything". Each read, managed write and memory check scopes itself with
// this list and agentFolderOf, so they cannot drift apart.
func agentKnowledgeFolders(value string) ([]string, error) {
	folders := splitAgentKnowledge(value)
	// Before the pairwise checks, so a huge hand-written list stays cheap.
	if len(folders) > agentFolderLimit {
		return nil, errors.New("an agent can have at most " + strconv.Itoa(agentFolderLimit) + " knowledge folders")
	}
	var roots []string
	for _, folder := range folders {
		if cleaned := path.Clean(folder); cleaned == "." || cleaned == "/" {
			return nil, errAgentNeedsFolder
		}
		root, ok := SafeRelPath(folder)
		if !ok {
			return nil, errors.New("invalid knowledge folder")
		}
		for _, other := range roots {
			switch {
			case root == other:
				return nil, errors.New("the knowledge folder " + root + " is listed twice")
			case agentWithin(root, other):
				return nil, errors.New("the knowledge folder " + root + " is already inside " + other + "; keep only " + other)
			case agentWithin(other, root):
				return nil, errors.New("the knowledge folder " + other + " is already inside " + root + "; keep only " + root)
			}
		}
		roots = append(roots, root)
	}
	if len(roots) == 0 {
		return nil, errAgentNeedsFolder
	}
	return roots, nil
}

func agentWithin(p, root string) bool {
	return root != "" && (p == root || strings.HasPrefix(p, root+"/"))
}

// agentFolderOf returns the knowledge folder p lies in, or "" when it is
// outside all of them.
func agentFolderOf(p string, roots []string) string {
	for _, root := range roots {
		if agentWithin(p, root) {
			return root
		}
	}
	return ""
}

// withKnowledge stops an agent whose knowledge folders are all gone. One
// missing folder is fine, the others are used.
func (h *AgentsHandler) withKnowledge(ctx context.Context, ns string, a Agent) Agent {
	roots, err := agentKnowledgeFolders(a.Knowledge)
	if err != nil || !a.Runnable {
		return a
	}
	for _, root := range roots {
		info, err := h.store.Stat(ctx, ns, root)
		if (err == nil && info.IsDir) || (err != nil && !errors.Is(err, storage.ErrNotExist)) {
			return a
		}
	}
	a.Runnable = false
	a.WhyNot = "the knowledge folder was not found" + agentFixInDen
	if len(roots) > 1 {
		a.WhyNot = "none of the knowledge folders were found" + agentFixInDen
	}
	return a
}

func IsAgentNote(p, content string) bool {
	if !agentFolder(p) {
		return false
	}
	fm, _, ok := splitFrontMatter(content)
	if !ok {
		return false
	}
	v, _ := frontMatterValue(fm, "mdnest-agent")
	return strings.EqualFold(v, "true")
}

func agentSection(body, name string) string {
	lines := strings.Split(body, "\n")
	var out []string
	inside := false
	for _, line := range lines {
		heading := strings.TrimRight(line, " \t\r")
		if strings.EqualFold(heading, "## Prompt") || strings.EqualFold(heading, "## Memory") {
			if inside {
				break
			}
			inside = strings.EqualFold(strings.TrimPrefix(heading, "## "), name)
			continue
		}
		if inside {
			plain := strings.TrimLeft(line, "\\")
			if plain != line && (strings.EqualFold(strings.TrimSpace(plain), "## Prompt") || strings.EqualFold(strings.TrimSpace(plain), "## Memory")) {
				line = line[1:]
			}
			out = append(out, line)
		}
	}
	return strings.Trim(strings.Join(out, "\n"), "\r\n")
}

// The editor uses JSON-quoted scalars, a subset of YAML. Keep the chat reader
// unchanged and decode those scalars here so quotes and backslashes round-trip.
func agentFrontMatterValue(fm, key string) string {
	for _, line := range strings.Split(fm, "\n") {
		k, raw, ok := strings.Cut(line, ":")
		if !ok || strings.HasPrefix(line, " ") || strings.TrimSpace(k) != key {
			continue
		}
		raw = strings.TrimSpace(raw)
		var decoded string
		if strings.HasPrefix(raw, `"`) && json.Unmarshal([]byte(raw), &decoded) == nil {
			return decoded
		}
		break
	}
	value, _ := frontMatterValue(fm, key)
	return value
}

func parseAgent(p, content string) (Agent, bool) {
	if !IsAgentNote(p, content) {
		return Agent{}, false
	}
	_, cleanContent := ExtractNoteID(content)
	fm, body, _ := splitFrontMatter(cleanContent)
	value := func(key string) string { return agentFrontMatterValue(fm, key) }
	a := Agent{Path: p, Handle: value("handle"), Title: value("title"), Mascot: value("mascot"), Mode: value("mode"), CLI: value("cli"), Model: value("model"), Knowledge: value("knowledge"), KnowledgeFolders: splitAgentKnowledge(value("knowledge")), CanWrite: value("can-write") == "true", Prompt: agentSection(body, "Prompt"), Memory: agentSection(body, "Memory"), Job: strings.ToLower(value("job"))}
	if a.Title == "" {
		a.Title = a.Handle
	}
	if a.Mascot == "" {
		a.Mascot = "owl"
	}
	switch a.Mode {
	case "manual":
		a.Runnable = true
	case "login":
		a.WhyNot = agentNoRunner
	case "openrouter":
		a.WhyNot = agentNoOpenRouter
	case "":
		a.WhyNot = "it is turned off. An admin can turn it on in the Agent Den."
	default:
		a.WhyNot = "its run mode is not valid. An admin can change it in the Agent Den."
	}
	if !agentHandleRE.MatchString(a.Handle) {
		a.Runnable = false
		a.WhyNot = agentBadHandle
	}
	if _, err := agentKnowledgeFolders(a.Knowledge); err != nil {
		a.Runnable = false
		a.WhyNot = err.Error() + agentFixInDen
	}
	_, clean := ExtractNoteID(content)
	a.ETag = contentETag([]byte(canonicalForETag(clean)))
	return a, true
}

func agentAdmin(r *http.Request, ns string) bool {
	uc := middleware.UserFromContext(r.Context())
	pc := middleware.CheckerFrom(r.Context())
	if uc == nil {
		return pc == nil
	}
	return uc.Role == "superadmin" || (pc != nil && pc.HasAdminScope(uc, ns))
}

func (h *AgentsHandler) list(r *http.Request, ns string) []Agent {
	if state := agentRequest(r); state == nil || !state.locked {
		h.mutation.Lock()
		defer h.mutation.Unlock()
	}
	out := []Agent{}
	_ = h.store.Walk(r.Context(), ns, "", func(p string, info storage.FileInfo) error {
		if info.IsSymlink {
			if info.IsDir {
				return storage.SkipDir
			}
			return nil
		}
		if info.IsDir {
			if p != "" && p != "." && !agentFolder(p) {
				return storage.SkipDir
			}
			return nil
		}
		if !agentFolder(p) || !strings.HasSuffix(strings.ToLower(p), ".md") || info.Size > maxNoteSize {
			return nil
		}
		data, err := h.store.ReadFile(r.Context(), ns, p)
		if err == nil {
			if a, ok := parseAgent(p, string(data)); ok {
				out = append(out, h.withRefusal(ns, h.withKnowledge(r.Context(), ns, h.runnable(ns, a))))
			}
		}
		return nil
	})
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Handle) < strings.ToLower(out[j].Handle) })
	h.dropStaleAgentState(ns, out)
	return out
}

func (h *AgentsHandler) Modes() []string {
	modes := []string{"manual"}
	if h.runtime != nil && h.runtime.anyRunner() {
		modes = append(modes, "login")
	}
	if h.openrouter != nil && h.openrouter.unavailable == "" && len(h.openrouter.models) > 0 {
		modes = append(modes, "openrouter")
	}
	return modes
}

func (h *AgentsHandler) Handle(w http.ResponseWriter, r *http.Request) {
	ns := RequireNamespaceStore(r.Context(), h.store, w, r)
	if ns == "" {
		return
	}
	if r.Method != http.MethodGet {
		if !agentAdmin(r, ns) {
			middleware.DenyJSON(w)
			return
		}
		if r.Method != http.MethodPost && r.Method != http.MethodPut && r.Method != http.MethodDelete {
			chatJSONError(w, 405, "method not allowed")
			return
		}
		p, ok := SafeRelPath(r.URL.Query().Get("path"))
		if !ok || !agentFolder(p) || !strings.HasSuffix(strings.ToLower(p), ".md") {
			chatJSONError(w, 400, "agent path must be a Markdown note under Agents/")
			return
		}
		if info, err := h.store.Stat(r.Context(), ns, p); err == nil && info.IsDir {
			chatJSONError(w, 409, "this path is a folder, not an agent note")
			return
		}
		before, readErr := h.store.ReadFile(r.Context(), ns, p)
		if readErr == nil && !IsAgentNote(p, string(before)) {
			chatJSONError(w, 409, "this path holds an ordinary note")
			return
		}
		if r.Method != http.MethodDelete {
			body, err := io.ReadAll(io.LimitReader(r.Body, maxNoteSize+1))
			if err != nil || len(body) > maxNoteSize || !IsAgentNote(p, string(body)) {
				chatJSONError(w, 400, "expected an agent definition")
				return
			}
			r.Body = io.NopCloser(strings.NewReader(string(body)))
		}
		if h.note == nil {
			chatJSONError(w, 503, "agent note management is not configured")
			return
		}
		h.note.Handle(w, r)
		return
	}
	pc := middleware.CheckerFrom(r.Context())
	if !agentAdmin(r, ns) && ((pc == nil && middleware.UserFromContext(r.Context()) != nil) || (pc != nil && len(pc.FilterNamespaces(r, []string{ns})) == 0)) {
		middleware.DenyJSON(w)
		return
	}
	agents := h.list(r, ns)
	if handle := r.URL.Query().Get("handle"); handle != "" {
		var found *Agent
		for i := range agents {
			if strings.EqualFold(agents[i].Handle, handle) {
				found = &agents[i]
				break
			}
		}
		if found == nil {
			chatJSONError(w, 404, "agent not found")
			return
		}
		if r.URL.Query().Get("format") == "text" {
			data, err := h.store.ReadFile(r.Context(), ns, found.Path)
			if err != nil {
				chatJSONError(w, 500, "could not read agent")
				return
			}
			_, clean := ExtractNoteID(string(data))
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			io.WriteString(w, terminalSafe(clean))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(found)
		return
	}
	if r.URL.Query().Get("format") == "text" {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		for _, a := range h.agentsWithStatus(r, ns, agents) {
			state := a.WhyNot
			if a.Runnable {
				state = "ready"
				if a.Status != nil && a.Status.LastError != "" {
					state = "ready, but the last question failed: " + a.Status.LastError
				}
			}
			line := "@" + a.Handle + "  " + a.Title + "  (" + a.Mode + ")  " + state
			if len(a.KnowledgeFolders) > 0 {
				line += "  [" + strings.Join(a.KnowledgeFolders, " "+agentFolderSeparator+" ") + "]"
			}
			io.WriteString(w, terminalSafe(line)+"\n")
		}
		return
	}
	w.Header().Set("Content-Type", "application/json")
	response := map[string]any{"agents": h.agentsWithStatus(r, ns, agents), "canManage": agentAdmin(r, ns), "runner": h.RunnerStatus(ns)}
	if agentAdmin(r, ns) {
		response["models"] = h.openRouterModels()
	}
	json.NewEncoder(w).Encode(response)
}

type agentsContextKey struct{}
type agentRequestState struct {
	handler *AgentsHandler
	locked  bool
	gates   map[string]bool // namespaces this request holds in arrivals
}

// agentArrivals keeps a definition from slipping into a folder on its way to
// Agents/. Such a move is checked first and then made, and a write outside
// Agents/ takes no definition lock. So a move into Agents/ holds its source
// namespace alone, and a request that could add a marked note outside Agents/
// shares it. Nobody waits: whoever comes second gets a 409 and tries again,
// so this can not deadlock with the note and definition locks.
type agentArrivals struct {
	mu   sync.Mutex
	held map[string]int // -1: a move into Agents/, n > 0: n other requests
}

// enterArrivals claims ns until the request ends (leaveArrivals), or answers 409.
func (h *AgentsHandler) enterArrivals(w http.ResponseWriter, r *http.Request, ns string, alone bool) bool {
	state := agentRequest(r)
	if state == nil {
		return true
	}
	if _, has := state.gates[ns]; has {
		return true
	}
	a := &h.arrivals
	a.mu.Lock()
	n := a.held[ns]
	free := n == 0 || (n > 0 && !alone)
	if free {
		if a.held == nil {
			a.held = map[string]int{}
		}
		if alone {
			a.held[ns] = -1
		} else {
			a.held[ns] = n + 1
		}
	}
	a.mu.Unlock()
	if !free {
		chatJSONError(w, 409, "another change in this workspace is not finished yet. Nothing was changed, try again in a moment")
		return false
	}
	if state.gates == nil {
		state.gates = map[string]bool{}
	}
	state.gates[ns] = alone
	return true
}

func (h *AgentsHandler) leaveArrivals(state *agentRequestState) {
	a := &h.arrivals
	a.mu.Lock()
	defer a.mu.Unlock()
	for ns, alone := range state.gates {
		if alone || a.held[ns] <= 1 {
			delete(a.held, ns)
		} else {
			a.held[ns]--
		}
	}
	state.gates = nil
}

func agentRequest(r *http.Request) *agentRequestState {
	state, _ := r.Context().Value(agentsContextKey{}).(*agentRequestState)
	return state
}

// Acquire only for a definition mutation, after request parsing where possible.
// Guard releases it after the checked write, including failed writes.
func (h *AgentsHandler) lockDefinitions(r *http.Request) {
	if state := agentRequest(r); state != nil && !state.locked {
		h.mutation.Lock()
		state.locked = true
	}
}

// releaseDefinitions ends the lock early, once the request's own write is done.
// An agent call started after that may post to the same chat as a new request,
// which takes the lock itself and would otherwise wait for this one forever.
func (h *AgentsHandler) releaseDefinitions(r *http.Request) {
	if state := agentRequest(r); state != nil && state.locked {
		state.locked = false
		h.mutation.Unlock()
	}
}

func (h *AgentsHandler) agentPath(ctx context.Context, ns, p string) bool {
	if agentFolder(p) {
		return true
	}
	if lr, ok := h.store.(storage.LinkResolver); ok {
		actual, err := lr.ResolveLinks(ctx, ns, p)
		return err == nil && agentFolder(actual)
	}
	return false
}

// Automatic chat writes use the same lock order as definition edits. This
// prevents a concurrent rename or marker change from turning a reply into a
// write to an admin-only definition.
func (h *AgentsHandler) serviceChatRequest(r *http.Request, ns, p string) (*http.Request, func()) {
	state := agentRequest(r)
	if state == nil {
		state = &agentRequestState{handler: h}
		r = r.WithContext(context.WithValue(r.Context(), agentsContextKey{}, state))
	}
	if state.locked {
		return r, func() {} // the request took it before this write and still needs it
	}
	h.lockDefinitionsIfAgentPath(r, ns, p)
	return r, func() { h.releaseDefinitions(r) }
}
func (h *AgentsHandler) lockDefinitionsIfAgentPath(r *http.Request, ns, p string) {
	if h.agentPath(r.Context(), ns, p) {
		h.lockDefinitions(r)
	}
}
func (h *AgentsHandler) protectedChatContent(r *http.Request, ns, p, content string) bool {
	if IsAgentNote(p, content) {
		return true
	}
	if lr, ok := h.store.(storage.LinkResolver); ok {
		actual, err := lr.ResolveLinks(r.Context(), ns, p)
		return err != nil || IsAgentNote(actual, content)
	}
	return false
}

// Guard also covers secondary writers (tasks, chat, pages). Note/upload/move/transfer
// validate their incoming bytes below, so removing a marker cannot bypass the rule.
func (h *AgentsHandler) Guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		state := &agentRequestState{handler: h}
		r = r.WithContext(context.WithValue(r.Context(), agentsContextKey{}, state))
		// Also after a panic or a client that went away.
		defer func() {
			h.leaveArrivals(state)
			if state.locked {
				h.mutation.Unlock()
			}
		}()
		// Broker requests validate their actual job/source/destination themselves.
		// Their query path is not a generic note mutation, and must not borrow a
		// definition lock across caller-auth replay or a selection-chat lock.
		bounded := r.URL.Path == "/api/chat" && r.Header.Get(AgentCallHeader) != ""
		switch r.URL.Path {
		case "/api/agents/runner", "/api/agents/claim", "/api/agents/result", "/api/agents/calls", "/api/agents/ask", "/api/agents/memory", "/api/agents/selection", "/api/agents/ask-chat":
			bounded = true
		}
		if bounded {
			next.ServeHTTP(w, r)
			return
		}
		// Buffer definition-note bodies before taking either lock. Every path
		// then takes the definition lock before the note lock, never the reverse.
		if (r.URL.Path == "/api/note" || r.URL.Path == "/api/agents") && (r.Method == http.MethodPost || r.Method == http.MethodPut || r.Method == http.MethodPatch) {
			ns := r.URL.Query().Get("ns")
			p, ok := SafeRelPath(r.URL.Query().Get("path"))
			pc := middleware.CheckerFrom(r.Context())
			mayWrite := (r.URL.Path == "/api/agents" && agentAdmin(r, ns)) || (r.URL.Path == "/api/note" && (pc == nil || pc.CheckWrite(r, ns, "/"+p)))
			if ok && ValidNamespaceName(ns) && mayWrite && h.agentPath(r.Context(), ns, p) {
				body, err := io.ReadAll(io.LimitReader(r.Body, maxNoteSize+1))
				if err != nil {
					chatJSONError(w, 400, "could not read agent note")
					return
				}
				if len(body) > maxNoteSize {
					chatJSONError(w, 413, "agent note is too large")
					return
				}
				r.Body = io.NopCloser(strings.NewReader(string(body)))
				h.lockDefinitions(r)
			}
		}
		// These handlers inspect the actual target and incoming bytes after
		// reading their body. A slow ordinary upload must not lock definitions.
		bodyChecked := (r.URL.Path == "/api/note" && r.Method != http.MethodDelete) || r.URL.Path == "/api/upload" || (r.URL.Path == "/api/tasks" && r.Method == http.MethodPost) || (r.URL.Path == "/api/agents" && r.Method != http.MethodDelete)
		if r.Method != http.MethodGet && r.Method != http.MethodHead && !bodyChecked {
			ns := r.URL.Query().Get("ns")
			pc := middleware.CheckerFrom(r.Context())
			if p, ok := SafeRelPath(r.URL.Query().Get("path")); ok && ValidNamespaceName(ns) && (pc == nil || pc.CheckRead(r, ns, "/"+p)) {
				// checkTree locks. Read the body first, so a slow sender can not
				// hold the lock. The handler still applies its own size limit.
				if h.agentPath(r.Context(), ns, p) && r.Body != nil {
					head, err := io.ReadAll(io.LimitReader(r.Body, maxNoteSize+1))
					if err != nil {
						chatJSONError(w, 400, "could not read the request")
						return
					}
					r.Body = struct {
						io.Reader
						io.Closer
					}{io.MultiReader(bytes.NewReader(head), r.Body), r.Body}
				}
				if !h.checkTree(w, r, ns, p, ns, p, false) {
					return
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func agentHandler(r *http.Request) *AgentsHandler {
	if state := agentRequest(r); state != nil {
		return state.handler
	}
	return nil
}

func agentEditAllowed(w http.ResponseWriter, r *http.Request, ns, p, before, after string, ignorePaths ...string) bool {
	h := agentHandler(r)
	if h == nil {
		return true
	}
	if lr, ok := h.store.(storage.LinkResolver); ok {
		resolved, err := lr.ResolveLinks(r.Context(), ns, p)
		if err != nil {
			chatJSONError(w, 400, "invalid agent path")
			return false
		}
		p = resolved
	}
	if !agentFolder(p) && IsAgentNote("Agents/any.md", after) {
		return h.enterArrivals(w, r, ns, false)
	}
	if !IsAgentNote(p, before) && !IsAgentNote(p, after) {
		return true
	}
	h.lockDefinitions(r)
	if !agentAdmin(r, ns) {
		chatJSONError(w, 403, "only workspace admins can change agent notes")
		return false
	}
	if IsAgentNote(p, after) {
		a, _ := parseAgent(p, after)
		if !agentHandleRE.MatchString(a.Handle) {
			chatJSONError(w, 400, "agent handle must be 2 to 32 letters, digits or hyphens")
			return false
		}
		if _, err := agentKnowledgeFolders(a.Knowledge); err != nil {
			chatJSONError(w, 400, err.Error())
			return false
		}
		if problem := claudeModelProblem(a); problem != "" && a.Mode == "login" && a.CLI == "claude" {
			chatJSONError(w, 400, "model: "+problem)
			return false
		}
		// Uniqueness must include definitions the admin cannot read. Only the
		// generic conflict is returned, never the other definition's content.
		conflict := false
		_ = h.store.Walk(r.Context(), ns, "", func(other string, info storage.FileInfo) error {
			if info.IsDir && other != "." && other != "" && !agentFolder(other) {
				return storage.SkipDir
			}
			for _, ignore := range ignorePaths {
				if ignore == other {
					return nil
				}
			}
			if info.IsSymlink || info.IsDir || other == p || !agentFolder(other) {
				return nil
			}
			b, err := h.store.ReadFile(r.Context(), ns, other)
			if err == nil {
				if x, ok := parseAgent(other, string(b)); ok && strings.EqualFold(x.Handle, a.Handle) {
					conflict = true
				}
			}
			return nil
		})
		if conflict {
			chatJSONError(w, 409, "agent handle is already in use")
			return false
		}
		old, wasAgent := parseAgent(p, before)
		preserved := wasAgent && strings.EqualFold(old.Handle, a.Handle)
		for _, ignored := range ignorePaths {
			if b, err := h.store.ReadFile(r.Context(), ns, ignored); err == nil {
				if old, ok := parseAgent(ignored, string(b)); ok && strings.EqualFold(old.Handle, a.Handle) {
					preserved = true
				}
			}
		}
		if !preserved {
			used, err := h.handleUsedInChat(r, ns, a.Handle)
			if err != nil {
				chatJSONError(w, 503, "could not check chat handles")
				return false
			}
			if used {
				chatJSONError(w, 409, "agent handle is already used in a chat")
				return false
			}
		}
		taken := strings.EqualFold(h.singleUser, a.Handle)
		if h.users != nil {
			users, err := h.users.ListUsers()
			if err != nil {
				chatJSONError(w, 503, "could not check agent handle")
				return false
			}
			for _, user := range users {
				if strings.EqualFold(user.Username, a.Handle) {
					taken = true
				}
			}
		}
		if taken {
			chatJSONError(w, 409, "agent handle is used by a person")
			return false
		}
	}
	return true
}

// An existing person's display handle is reserved even when it differs from
// the account name. The check reads no chat content back to the requester.
func (h *AgentsHandler) handleUsedInChat(r *http.Request, ns, handle string) (bool, error) {
	found := errors.New("chat handle found")
	err := h.store.Walk(r.Context(), ns, "", func(p string, info storage.FileInfo) error {
		if info.IsSymlink {
			return nil
		}
		if info.IsDir {
			if p != "." && p != "" && strings.HasPrefix(info.Name, ".") {
				return storage.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(strings.ToLower(p), ".md") || info.Size > maxNoteSize {
			return nil
		}
		data, err := h.store.ReadFile(r.Context(), ns, p)
		if err != nil {
			return err
		}
		if IsChatNote(string(data)) {
			for _, message := range ParseChat(string(data)).Messages {
				if strings.EqualFold(message.Author, handle) {
					return found
				}
			}
		}
		return nil
	})
	if errors.Is(err, found) {
		return true, nil
	}
	return false, err
}

// checkTree checks both source definitions being removed and definitions entering
// Agents/ through a folder rename or a cross-namespace copy. It fails closed.
func (h *AgentsHandler) checkTree(w http.ResponseWriter, r *http.Request, ns, p, destNS, dest string, copyOnly bool) bool {
	if lr, ok := h.store.(storage.LinkResolver); ok {
		resolved, err := lr.ResolveLinks(r.Context(), ns, p)
		if err != nil {
			return true
		} // the normal path validator reports it
		p = resolved
		destResolved, err := lr.ResolveLinks(r.Context(), destNS, dest)
		if err != nil {
			chatJSONError(w, 400, "invalid destination")
			return false
		}
		dest = destResolved
	}
	if !agentFolder(p) && !agentFolder(dest) {
		return true
	}
	h.lockDefinitions(r)
	info, err := h.store.Stat(r.Context(), ns, p)
	if errors.Is(err, storage.ErrNotExist) {
		return true
	}
	if err != nil {
		chatJSONError(w, 500, "failed to check agent notes")
		return false
	}
	allowed := true
	responded := false
	handles := map[string]bool{}
	check := func(file string, info storage.FileInfo) error {
		if info.IsDir || info.IsSymlink {
			return nil
		}
		data, err := h.store.ReadFile(r.Context(), ns, file)
		if err != nil {
			allowed = false
			return err
		}
		target := dest
		if file != p {
			target = path.Join(dest, strings.TrimPrefix(strings.TrimPrefix(file, p), "/"))
		}
		if (!copyOnly && IsAgentNote(file, string(data)) && !agentAdmin(r, ns)) || (IsAgentNote(target, string(data)) && !agentAdmin(r, destNS)) {
			allowed = false
			return errors.New("agent protected")
		}
		if IsAgentNote(target, string(data)) && (destNS != ns || target != file) {
			a, _ := parseAgent(target, string(data))
			key := strings.ToLower(a.Handle)
			if handles[key] {
				chatJSONError(w, 409, "agent handle is already in use")
				responded = true
				return errors.New("duplicate agent")
			}
			handles[key] = true
			ignore := ""
			if !copyOnly && destNS == ns {
				ignore = file
			}
			if !agentEditAllowed(w, r, destNS, target, "", string(data), ignore) {
				responded = true
				return errors.New("invalid agent")
			}
		}
		return nil
	}
	if info.IsDir {
		err = h.store.Walk(r.Context(), ns, p, check)
	} else {
		err = check(p, info)
	}
	if responded {
		return false
	}
	if err != nil || !allowed {
		chatJSONError(w, 403, "only workspace admins can move, copy or delete agent definitions")
		return false
	}
	return true
}

// CheckAgentTransfer is called before a transfer starts writing any destination.
func checkAgentTransfer(w http.ResponseWriter, r *http.Request, ns, p, destNS, dest string, copyOnly bool) bool {
	h := agentHandler(r)
	if h == nil {
		return true
	}
	// Before the check, so that what it sees is what arrives.
	switch from, to := h.agentPath(r.Context(), ns, p), h.agentPath(r.Context(), destNS, dest); {
	case to && !from:
		if !h.enterArrivals(w, r, ns, true) {
			return false
		}
	case !to:
		if !h.enterArrivals(w, r, destNS, false) {
			return false
		}
	}
	return h.checkTree(w, r, destNS, dest, destNS, dest, false) && h.checkTree(w, r, ns, p, destNS, dest, copyOnly)
}

// readAgentUpload bounds the inspected upload and puts its reader back at the start.
func readAgentUpload(file io.ReadSeeker) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(file, maxNoteSize+1))
	if err == nil {
		_, err = file.Seek(0, io.SeekStart)
	}
	return b, err
}
