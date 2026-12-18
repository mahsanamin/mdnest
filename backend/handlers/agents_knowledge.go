package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

// How an agent's notes are picked and cut. One scan of the knowledge folders
// ranks every note; the prompt context, the second OpenRouter pass and the
// notes copied for a restricted Claude all use it.
const (
	// Supplied in the prompt. Totals across all knowledge folders.
	agentContextNotes     = 8
	agentContextBytes     = 48 << 10
	agentContextNoteBytes = 8 << 10
	agentContextFiles     = 256
	agentContextRecent    = 20
	// One OpenRouter second pass.
	agentNeedFiles     = 4
	agentNeedFileBytes = 24 << 10
	// Copied into the work folder of one restricted Claude call.
	agentFolderNotes     = 1000
	agentFolderBytes     = 10 << 20
	agentFolderNoteBytes = 1 << 20

	agentHistoryTurns  = 2   // earlier chat messages that also steer the search
	agentHistoryWeight = 0.3 // and how much their words count
	agentQueryTerms    = 40
	agentOutlineLines  = 40
	agentScanWorkers   = 8
	agentLeftOutNames  = 20
)

// Files AI tools read as instructions. They are never copied into Claude's
// work folder, whatever folder they sit in.
var agentInstructionFiles = map[string]bool{"claude.md": true, "claude.local.md": true, "agents.md": true, "gemini.md": true}

// Words that say nothing about the topic. "note", "changed" and "recent" are
// here so "what changed recently?" falls through to the newest notes.
var agentStopWords = map[string]bool{}

func init() {
	for _, word := range strings.Fields(`about after again all also and any anybody anyone anything are because been before being
		between but can changed changes could did does doing done each ever every everybody everyone explain find for from
		get give had has have having help her here him his how into its just know last latest let like look make many may
		maybe me might more most much must need new not note notes now off one only other our out over please recent
		recently remind said same say says should show some somebody someone something such tell than thank thanks that the
		their them then there these they thing things this those through too under until updated use used using very want
		was way were what when where which while who whom whose why will with would yes you your`) {
		agentStopWords[word] = true
	}
}

type agentTerm struct {
	text   string
	weight float64
	whole  bool // text is the whole question, to find the notes it names
}

// agentStem drops a common English ending, so "certificates" finds
// "certificate" and "expiring" finds "expired". Matching is by substring.
func agentStem(word string) string {
	for _, end := range []string{"ing", "ies", "ed", "es", "s"} {
		if stem := strings.TrimSuffix(word, end); stem != word && len([]rune(stem)) >= 4 {
			return stem
		}
	}
	return word
}

// agentTerms turns the question and the messages before it into search words.
func agentTerms(question string, earlier []string) []agentTerm {
	seen := map[string]bool{}
	var out []agentTerm
	add := func(text string, weight float64) {
		for _, word := range strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
			digits := strings.IndexFunc(word, unicode.IsDigit) >= 0
			if n := len([]rune(word)); (n < 3 && !(digits && n == 2)) || agentStopWords[word] {
				continue
			}
			if word = agentStem(word); !seen[word] && len(out) < agentQueryTerms {
				seen[word] = true
				out = append(out, agentTerm{text: word, weight: weight})
			}
		}
	}
	// The handle is how the agent is called, not what the question is about.
	if strings.HasPrefix(question, "@") {
		_, question, _ = strings.Cut(question, " ")
	}
	if strings.TrimSpace(question) != "" {
		out = append(out, agentTerm{text: strings.ToLower(question), weight: 1, whole: true})
	}
	add(question, 1)
	for i := len(earlier) - 1; i >= 0; i-- {
		add(earlier[i], agentHistoryWeight)
	}
	return out
}

type agentNote struct {
	path  string
	root  string
	size  int64
	mod   time.Time
	score float64
	hits  []int // per term: 0 no, 1 in the text, 3 in the path or a heading, 6 the question names the note, 20 by its path
	chat  bool
}
type agentScan struct {
	notes  []agentNote // best first: matches by folder in turn, then newest
	chats  int
	hidden []string // dot folders, not read
}

func agentScope(store storage.Storage, caller, runner *http.Request, ns string, roots []string) *agentKnowledgeStorage {
	readCaller, readRunner := middleware.ReadFilterFor(caller, ns), middleware.ReadFilterFor(runner, ns)
	return &agentKnowledgeStorage{Storage: store, roots: roots, read: func(p string) bool { return readCaller(p) && readRunner(p) }}
}

// scanAgentNotes reads every note the scope allows once and ranks it. Chats
// are left out: an agent's own earlier answers would come back as knowledge,
// a private chat could be quoted in another chat, and chats repeat the words of
// every question.
func scanAgentNotes(ctx context.Context, scope *agentKnowledgeStorage, ns string, terms []agentTerm) agentScan {
	var out agentScan
	var found []agentNote
	walk := *scope
	walk.hidden = func(p string) { out.hidden = append(out.hidden, p) }
	_ = walk.Walk(ctx, ns, "", func(p string, info storage.FileInfo) error {
		if info.IsDir || !strings.HasSuffix(strings.ToLower(info.Name), ".md") || agentFolder(p) {
			return nil
		}
		if _, ok := SafeRelPath(p); ok {
			found = append(found, agentNote{path: p, root: agentFolderOf(p, scope.roots), size: info.Size, mod: info.ModTime, hits: make([]int, len(terms))})
		}
		return nil
	})
	work := make(chan int)
	var wg sync.WaitGroup
	for w := 0; w < agentScanWorkers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range work {
				found[i].match(ctx, scope, ns, terms)
			}
		}()
	}
	for i := range found {
		work <- i
	}
	close(work)
	wg.Wait()
	kept := found[:0]
	for _, note := range found {
		if note.chat {
			out.chats++
			continue
		}
		kept = append(kept, note)
	}
	// A word found in few notes says more than one found in most of them.
	for t, term := range terms {
		in := 0
		for _, note := range kept {
			if note.hits[t] > 0 {
				in++
			}
		}
		if in == 0 {
			continue
		}
		rare := math.Log(1 + float64(len(kept))/float64(in))
		for i := range kept {
			kept[i].score += term.weight * rare * float64(kept[i].hits[t])
		}
	}
	sort.SliceStable(kept, func(i, k int) bool {
		a, b := kept[i], kept[k]
		if a.score != b.score {
			return a.score > b.score
		}
		if !a.mod.Equal(b.mod) {
			return a.mod.After(b.mod)
		}
		return a.path < b.path
	})
	byPath := map[string]agentNote{}
	matched := make([][]string, len(scope.roots))
	var rest []agentNote
	for _, note := range kept {
		byPath[note.path] = note
		if note.score == 0 {
			rest = append(rest, note) // newest first from the sort above
			continue
		}
		for k, root := range scope.roots {
			if root == note.root {
				matched[k] = append(matched[k], note.path)
			}
		}
	}
	for _, p := range takeTurns(matched) {
		out.notes = append(out.notes, byPath[p])
	}
	out.notes = append(out.notes, rest...)
	sort.Strings(out.hidden)
	return out
}

func (n *agentNote) match(ctx context.Context, scope *agentKnowledgeStorage, ns string, terms []agentTerm) {
	where := strings.ToLower(n.path)
	text := ""
	if n.size <= agentFolderNoteBytes {
		if content, err := readAgentNote(ctx, scope, ns, n.path, agentFolderNoteBytes); err == nil {
			if n.chat = IsChatNote(content); n.chat {
				return
			}
			title, outline := agentOutline(content)
			where += "\n" + strings.ToLower(title+"\n"+strings.Join(outline, "\n"))
			text = strings.ToLower(content)
		}
	}
	for t, term := range terms {
		if term.whole {
			p := strings.ToLower(n.path)
			name := strings.TrimSuffix(path.Base(p), ".md")
			if strings.Contains(term.text, p) {
				n.hits[t] = 20
			} else if len(name) >= 4 && strings.Contains(term.text, name) {
				n.hits[t] = 6
			}
		} else if strings.Contains(where, term.text) {
			n.hits[t] = 3
		} else if strings.Contains(text, term.text) {
			n.hits[t] = 1
		}
	}
}

// readAgentNote returns a note without its identity marker. It fails for a
// note over the limit instead of returning part of it.
func readAgentNote(ctx context.Context, scope *agentKnowledgeStorage, ns, p string, limit int) (string, error) {
	if _, ok := SafeRelPath(p); !ok || agentFolder(p) {
		return "", storage.ErrNotExist
	}
	file, err := scope.Open(ctx, ns, p)
	if err != nil {
		return "", err
	}
	defer file.Close()
	content, err := io.ReadAll(io.LimitReader(file, int64(limit)+1))
	if err != nil {
		return "", err
	}
	if len(content) > limit {
		return "", errors.New("note is too large")
	}
	_, clean := ExtractNoteID(string(content))
	return clean, nil
}

func agentHeading(line string) (string, bool) {
	text := strings.TrimLeft(line, "#")
	level := len(line) - len(text)
	return strings.TrimSpace(text), level > 0 && level <= 6 && strings.HasPrefix(text, " ")
}

// agentOutline returns the first heading as the title, and the headings.
func agentOutline(content string) (title string, outline []string) {
	fenced := false
	for _, line := range strings.Split(content, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "```") {
			fenced = !fenced
		}
		heading, ok := agentHeading(line)
		if fenced || !ok || heading == "" {
			continue
		}
		if runes := []rune(heading); len(runes) > 120 {
			heading = string(runes[:120])
		}
		if title == "" {
			title = heading
		}
		if len(outline) < agentOutlineLines {
			outline = append(outline, heading)
		}
	}
	return title, outline
}

const agentCutMark = "[... part of this note is left out here ...]"

// agentExcerpt fits a note into limit bytes. It keeps the sections that match
// the question best, then the earliest ones, in their own order. Cuts fall on
// headings and empty lines, never inside a line unless one line is too long.
func agentExcerpt(content string, terms []agentTerm, limit int) (string, bool) {
	if len(content) <= limit {
		return content, false
	}
	type block struct {
		text  string
		score float64
	}
	var blocks []block
	heading := ""
	for _, text := range strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n\n") {
		if strings.TrimSpace(text) == "" {
			continue
		}
		if h, ok := agentHeading(strings.TrimLeft(text, "\n")); ok {
			heading = strings.ToLower(h)
		}
		lower, b := strings.ToLower(text), block{text: text}
		for _, term := range terms {
			if strings.Contains(heading, term.text) {
				b.score += 3 * term.weight
			}
			if strings.Contains(lower, term.text) {
				b.score += term.weight
			}
		}
		blocks = append(blocks, b)
	}
	order := make([]int, len(blocks))
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(i, k int) bool { return blocks[order[i]].score > blocks[order[k]].score })
	keep := make([]bool, len(blocks))
	mark := len(agentCutMark) + 4
	left := limit - mark
	for _, i := range order {
		if cost := len(blocks[i].text) + mark; cost <= left {
			keep[i] = true
			left -= cost
		}
	}
	var out []string
	cut := false
	for i, b := range blocks {
		if keep[i] {
			out = append(out, b.text)
			cut = false
		} else if !cut {
			out = append(out, agentCutMark)
			cut = true
		}
	}
	if len(out) == 1 && cut { // one block larger than the limit
		text := content[:left]
		if at := strings.LastIndex(text, "\n"); at > 0 {
			text = text[:at]
		}
		return strings.ToValidUTF8(text, "") + "\n\n" + agentCutMark, true
	}
	return strings.Join(out, "\n\n"), true
}

func agentSuppliedNote(p, content string, mod time.Time, terms []agentTerm, limit int) agentContextNote {
	note := agentContextNote{Path: p}
	note.Title, note.Outline = agentOutline(content)
	if !mod.IsZero() {
		note.Changed = mod.UTC().Format(time.RFC3339)
	}
	note.Content, note.Cut = agentExcerpt(content, terms, limit)
	if !note.Cut {
		note.ETag = contentETag([]byte(canonicalForETag(content)))
		note.Outline = nil // the whole note is there
	}
	return note
}

// fillKnowledge adds the best notes, the newest ones and the file list.
func (out *agentContext) fillKnowledge(ctx context.Context, scope *agentKnowledgeStorage, ns string, terms []agentTerm, mayWrite bool) {
	scan := scanAgentNotes(ctx, scope, ns, terms)
	newest := append([]agentNote(nil), scan.notes...)
	sort.SliceStable(newest, func(i, k int) bool { return newest[i].mod.After(newest[k].mod) })
	for _, note := range newest {
		if len(out.Recent) >= agentContextRecent || note.mod.IsZero() {
			break
		}
		out.Recent = append(out.Recent, agentContextRecentNote{note.path, note.mod.UTC().Format(time.RFC3339)})
	}
	for _, note := range scan.notes {
		if len(out.Files) >= agentContextFiles {
			break
		}
		out.Files = append(out.Files, note.path)
	}
	remaining := agentContextBytes
	for _, note := range scan.notes {
		if len(out.Knowledge) >= agentContextNotes || remaining < 512 {
			break
		}
		content, err := readAgentNote(ctx, scope, ns, note.path, agentFolderNoteBytes)
		if err != nil {
			continue
		}
		limit := min(agentContextNoteBytes, remaining)
		if mayWrite && len(out.Knowledge) == 0 {
			// An edit needs the whole note, and the best match is the likely one.
			limit = remaining
		}
		supplied := agentSuppliedNote(note.path, content, note.mod, terms, limit)
		remaining -= len(supplied.Content)
		out.Knowledge = append(out.Knowledge, supplied)
	}
}

// agentEarlierMessages returns the last messages before the question.
func agentEarlierMessages(doc ChatDoc, questionID string) []string {
	end := len(doc.Messages)
	for i, m := range doc.Messages {
		if m.ID == questionID {
			end = i
			break
		}
	}
	var out []string
	for i := end - 1; i >= 0 && len(out) < agentHistoryTurns; i-- {
		if m := doc.Messages[i]; !(strings.EqualFold(m.Author, "System") && m.Via == "") {
			out = append([]string{m.Text}, out...)
		}
	}
	return out
}

type agentFolderNote struct {
	Path    string `json:"path"`
	Content string `json:"content"`
	Changed int64  `json:"changed,omitempty"` // Unix milliseconds
}
type agentFolderCopy struct {
	Notes  []agentFolderNote `json:"notes"`
	Notice string            `json:"notice,omitempty"` // what is not there, for the model
	// Replaces the instruction of the claimed context: the notes are files now.
	Instruction string `json:"instruction"`
	// The person asked for a note change, so the runner also passes on the notes
	// the claim supplied whole. Only those can be edited: a copy in the folder
	// does not show that Claude read all of it.
	Editable bool `json:"editable,omitempty"`
}

func countOf(n int, what string) string {
	if n != 1 {
		what += "s"
	}
	return strconv.Itoa(n) + " " + what
}

// folderCopy picks the notes for a restricted Claude's work folder.
func folderCopy(ctx context.Context, scope *agentKnowledgeStorage, ns string, terms []agentTerm) agentFolderCopy {
	scan := scanAgentNotes(ctx, scope, ns, terms)
	out := agentFolderCopy{Notes: []agentFolderNote{}}
	left := agentFolderBytes
	var reserved []string
	large, over := 0, 0
	for _, note := range scan.notes {
		switch {
		case agentInstructionFiles[strings.ToLower(path.Base(note.path))]:
			reserved = append(reserved, note.path)
			continue
		case note.size > agentFolderNoteBytes:
			large++
			continue
		case len(out.Notes) >= agentFolderNotes || int(note.size) > left:
			over++
			continue
		}
		content, err := readAgentNote(ctx, scope, ns, note.path, agentFolderNoteBytes)
		if err != nil {
			continue
		}
		left -= len(content)
		item := agentFolderNote{Path: note.path, Content: content}
		if !note.mod.IsZero() {
			item.Changed = note.mod.UnixMilli()
		}
		out.Notes = append(out.Notes, item)
	}
	var parts []string
	for _, folder := range scan.hidden {
		reserved = append(reserved, folder+"/")
	}
	if len(reserved) > 0 {
		sort.Strings(reserved)
		names := reserved
		more := ""
		if len(names) > agentLeftOutNames {
			more = " and " + strconv.Itoa(len(names)-agentLeftOutNames) + " more"
			names = names[:agentLeftOutNames]
		}
		parts = append(parts, strings.Join(names, ", ")+more+" (hidden folders and file names that AI tools read as instructions)")
	}
	if scan.chats > 0 {
		parts = append(parts, countOf(scan.chats, "chat"))
	}
	if large > 0 {
		parts = append(parts, countOf(large, "note")+" over 1 MB")
	}
	if over > 0 {
		parts = append(parts, countOf(over, "note")+" that did not fit; the best matches and the newest notes are here")
	}
	if len(parts) > 0 {
		out.Notice = "Left out of this folder: " + strings.Join(parts, "; ") + "."
	}
	return out
}

// HandleNotes gives the runner that holds a call's lease the notes for it,
// once. Access is checked again here, for the caller and the runner, exactly
// as for the prompt context.
func (h *AgentsHandler) HandleNotes(w http.ResponseWriter, r *http.Request) {
	ns := RequireNamespaceStore(r.Context(), h.store, w, r)
	if ns == "" {
		return
	}
	if r.Method != http.MethodPost {
		chatJSONError(w, 405, "method not allowed")
		return
	}
	if h.runtime == nil || !agentAdmin(r, ns) {
		middleware.DenyJSON(w)
		return
	}
	var input struct {
		ID     string `json:"id"`
		Runner string `json:"runner"`
		Lease  string `json:"lease"`
	}
	if !agentDecode(w, r, &input) {
		return
	}
	rt := h.runtime
	key := runnerKey(ns, input.Runner)
	rt.mu.Lock()
	j := rt.jobs[input.ID]
	registration, registered := rt.runners[key]
	if j == nil || j.ns != ns || j.State != "running" || j.agent.Mode != "login" || j.runner != key || j.lease != input.Lease || j.notesSent || !registered || registration.owner != runnerOwner(r) || rt.now().Sub(registration.seen) >= 90*time.Second || rt.now().Sub(j.started) >= rt.timeout {
		rt.mu.Unlock()
		chatJSONError(w, 404, "call or lease not found")
		return
	}
	select {
	case rt.contextSlots <- struct{}{}:
	default:
		rt.mu.Unlock()
		chatJSONError(w, 429, "context builder is busy")
		return
	}
	defer func() { <-rt.contextSlots }()
	j.notesSent = true
	job := *j
	rt.mu.Unlock()
	var out agentFolderCopy
	err := h.asCaller(&job, func(caller *http.Request) error {
		current, ok := h.find(caller, ns, job.Handle)
		if !ok || current.Mode != "login" || !sameAgentPolicy(current, job.agent) || !agentCanRead(r, ns, job.path) {
			return errors.New("the agent or its access changed")
		}
		roots, err := agentKnowledgeFolders(current.Knowledge)
		if err != nil {
			return err
		}
		var data []byte
		if !job.test {
			if data, err = h.store.ReadFile(caller.Context(), ns, job.path); err != nil {
				return err
			}
		}
		out = folderCopy(caller.Context(), agentScope(h.store, caller, r, ns, roots), ns, agentTerms(job.question, agentEarlierMessages(ParseChat(string(data)), job.MessageID)))
		out.Instruction = agentInstruction(&job, current, true)
		out.Editable = current.CanWrite && agentCanWriteNote(&job)
		return nil
	})
	if err != nil {
		chatJSONError(w, 403, "the notes are unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}
