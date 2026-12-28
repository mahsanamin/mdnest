package handlers

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// A person has a handful of reviews open at most.
const maxDecisionTicketsPerActor = 64

type decisionService struct {
	root    string
	grants  store.GrantStore
	admins  store.NamespaceAdminStore
	groups  store.GroupStore
	mu      sync.Mutex
	tickets map[string]decisionTicket
}

// NotesFirstEnabled decides ENABLE_NOTES_FIRST. Off unless asked for, and it
// needs three things the operator may not have: chat, one backend process
// (confirmations and note locks live in this process, so the app replicas of
// an HA install cannot serve it) and notes on local files (a reviewed note is
// published with a hard link, and the audience checks walk the folder). When
// one is missing the feature stays off, so the browser never offers a layout
// whose every action would be refused.
func NotesFirstEnabled(setting string, chatOn bool, role, storageKind string) bool {
	switch strings.ToLower(strings.TrimSpace(setting)) {
	case "true", "1", "yes", "on":
		return chatOn && role != "app" && storageKind == "local"
	}
	return false
}

func (h *ChatHandler) SetNotesFirst(root string, grants store.GrantStore, admins store.NamespaceAdminStore, groups store.GroupStore) {
	h.notesFirst = &decisionService{root: root, grants: grants, admins: admins, groups: groups, tickets: make(map[string]decisionTicket)}
}

type decisionSource struct{ NS, Path, Text string }
type decisionRequest struct {
	Action, Text, Destination, Token string
	Source                           *decisionSource
	Sources                          []decisionSource
}

// Capabilities never appear in the chat file. A process restart invalidates
// pending confirmations. Keep only hashes and paths, not a second note store.
type decisionTicket struct {
	Actor                         int
	NS, Room, Stage, Destination  string
	Sources                       []decisionSource
	Draft, Inputs, Audience, File [32]byte
	Expires                       time.Time
	Saved                         string
	Posted                        bool
}

func (s *decisionService) ticket(key string, now time.Time) decisionTicket {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tickets[key]
	if !now.Before(t.Expires) {
		return decisionTicket{}
	}
	return t
}
func (s *decisionService) put(key string, t decisionTicket, now time.Time) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if key == "" {
		key = rand.Text()
	}
	t.Expires = now.Add(30 * time.Minute)
	// One account's confirmations make room among themselves first, so a
	// script asking for previews cannot push out what someone else is about
	// to confirm.
	if _, update := s.tickets[key]; !update {
		var oldest string
		held := 0
		for k, v := range s.tickets {
			if v.Actor != t.Actor || !now.Before(v.Expires) {
				continue
			}
			held++
			if oldest == "" || v.Expires.Before(s.tickets[oldest].Expires) {
				oldest = k
			}
		}
		if held >= maxDecisionTicketsPerActor {
			delete(s.tickets, oldest)
		}
	}
	if len(s.tickets) >= 2048 {
		var oldest string
		for k, v := range s.tickets {
			if !now.Before(v.Expires) {
				delete(s.tickets, k)
				continue
			}
			if oldest == "" || v.Expires.Before(s.tickets[oldest].Expires) {
				oldest = k
			}
		}
		if len(s.tickets) >= 2048 {
			delete(s.tickets, oldest)
		}
	}
	s.tickets[key] = t
	return key
}

func decisionHash(v ...any) [32]byte {
	b, _ := json.Marshal(v)
	return sha256.Sum256(b)
}

func latestDecision(doc ChatDoc) [32]byte {
	for _, m := range slices.Backward(doc.Messages) {
		if m.Meta["decisionDraft"] == true {
			return decisionHash(m.ID, m.Author, m.Time, m.Text)
		}
	}
	return [32]byte{}
}

func (h *ChatHandler) HandleDecision(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		chatJSONError(w, 405, "POST required")
		return
	}
	s := h.decisions()
	if s == nil || s.root == "" || h.coordinationDisabled {
		chatJSONError(w, 404, "Notes First is unavailable")
		return
	}
	ns, room, ok := h.chatTarget(w, r)
	if !ok {
		return
	}
	var q decisionRequest
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2*maxChatMessage))
	d.DisallowUnknownFields()
	if d.Decode(&q) != nil || d.Decode(new(any)) != io.EOF || len(q.Sources) > 16 || len(q.Text) > maxChatMessage {
		chatJSONError(w, 400, "Invalid decision request")
		return
	}
	label, via, ok := h.authorFor(r, "")
	deny := func() { chatJSONError(w, 403, "Cannot verify access for everyone. Nothing was shared.") }
	stale := func() {
		chatJSONError(w, 409, "The draft, source or audience changed, or confirmation expired. Review again.")
	}
	if !ok || agentFolder(room) || !h.decisionAccess(r, ns, room, true) {
		deny()
		return
	}
	actor := 0
	if u := middleware.UserFromContext(r.Context()); u != nil {
		actor = u.ID
	}
	// Lock in stable order even when another room names one of these paths.
	prev := s.ticket(q.Token, h.now())
	paths := []string{room}
	switch q.Action {
	case "preview", "discuss":
		if q.Source == nil || strings.TrimSpace(q.Source.Text) == "" || len(q.Sources) > 0 {
			chatJSONError(w, 400, "Select a passage first")
			return
		}
		q.Sources = []decisionSource{*q.Source}
	case "message":
		if q.Source != nil || len(q.Sources) != 0 {
			chatJSONError(w, 400, "Preview the passage before sending")
			return
		}
	case "draft", "review", "save":
		if q.Source != nil || noteIDRegex.MatchString(q.Text) || strings.HasPrefix(strings.TrimLeft(q.Text, " \t\r\n\ufeff"), "---") || strings.ContainsRune(q.Text, 0) {
			chatJSONError(w, 400, "Use Markdown without front matter or note IDs")
			return
		}
		for _, src := range q.Sources {
			if src.Text != "" {
				chatJSONError(w, 400, "Use source paths only")
				return
			}
		}
	case "share":
		q.Sources = prev.Sources
	default:
		chatJSONError(w, 400, "Unknown decision action")
		return
	}
	if q.Action != "share" && q.Action != "preview" && q.Action != "discuss" && strings.TrimSpace(q.Text) == "" {
		chatJSONError(w, 400, "Text is required")
		return
	}
	dest := q.Destination
	needsDest := q.Action == "review" || q.Action == "save" || q.Action == "share"
	if needsDest {
		if !strings.HasSuffix(strings.ToLower(dest), ".md") || strings.HasSuffix(strings.ToLower(dest), ".page.md") || strings.HasPrefix(filepath.Base(dest), ".") || agentFolder(dest) || dest == room || len(dest) > 1024 {
			chatJSONError(w, 400, "Choose a new Markdown filename")
			return
		}
		paths = append(paths, dest)
	} else if dest != "" {
		chatJSONError(w, 400, "Unexpected destination")
		return
	}
	for _, src := range q.Sources {
		if src.NS != ns || src.Path == room || len(src.Path) > 1024 || !strings.HasSuffix(strings.ToLower(src.Path), ".md") {
			deny()
			return
		}
		paths = append(paths, src.Path)
	}
	slices.Sort(paths)
	var releases []func()
	for _, p := range slices.Compact(paths) {
		releases = append(releases, lockNote(ns, p))
	}
	unlock := sync.OnceFunc(func() {
		for _, release := range releases {
			release()
		}
	})
	defer unlock()

	if !h.decisionPath(ns, room, false) || !h.decisionAccess(r, ns, room, true) {
		deny()
		return
	}
	raw, err := h.store.ReadFile(r.Context(), ns, room)
	if err != nil || !IsChatNote(string(raw)) {
		chatJSONError(w, 409, "Open an existing chat")
		return
	}
	t := s.ticket(q.Token, h.now())
	required := map[string]string{"discuss": "preview", "review": "draft", "save": "review", "share": "save"}[q.Action]
	if required != "" && (t.Stage != required || t.NS != ns || t.Room != room || t.Actor != actor || ((q.Action == "save" || q.Action == "share") && t.Destination != dest)) {
		stale()
		return
	}
	result := map[string]string{}
	respond := func() {
		unlock()
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(result)
	}
	if q.Action == "message" {
		// Human messages use normal chat formatting and crew checks without slash
		// commands, automatic agent dispatch, or an audience enumeration.
		_, status, msg := h.appendChatLocked(r, ns, room, label, via, q.Text, chatPostOptions{}, unlock)
		if status != 0 {
			chatJSONError(w, status, msg)
			return
		}
		respond()
		return
	}
	if t.Posted && required != "" {
		respond()
		return
	}
	acl, ok := h.decisionACL(ns)
	if !ok {
		deny()
		return
	}
	audience, ok := h.readers(acl, ns, room)
	if !ok {
		deny()
		return
	}
	var hashes [][32]byte
	var citations strings.Builder
	for _, src := range q.Sources {
		if !h.decisionPath(ns, src.Path, false) || !h.decisionAccess(r, ns, src.Path, false) {
			deny()
			return
		}
		readers, ok := h.readers(acl, ns, src.Path)
		if !ok || !audience.subsetOf(readers) {
			deny()
			return
		}
		b, err := h.store.ReadFile(r.Context(), ns, src.Path)
		if err != nil || IsChatNote(string(b)) || IsAgentNote(src.Path, string(b)) {
			deny()
			return
		}
		if src.Text != "" && !strings.Contains(string(b), src.Text) {
			stale()
			return
		}
		hashes = append(hashes, decisionHash(src.NS, src.Path, sha256.Sum256(b), readers))
		citations.WriteString("\n- [[" + src.Path + "]]")
	}
	inputs := decisionHash(audience, hashes)
	if required != "" && t.Inputs != inputs {
		stale()
		return
	}
	if required == "" {
		t = decisionTicket{Actor: actor, NS: ns, Room: room, Stage: q.Action, Inputs: inputs}
	}
	if q.Action == "preview" {
		t.Draft = decisionHash(q.Source)
		result["audience"] = audience.label()
		result["token"] = s.put("", t, h.now())
		respond()
		return
	}
	body := q.Text
	opts := chatPostOptions{}
	if q.Action == "discuss" {
		if t.Draft != decisionHash(q.Source) {
			stale()
			return
		}
		body = "> " + strings.ReplaceAll(q.Source.Text, "\n", "\n> ") + "\n\n[[" + q.Source.Path + "]]\n\n" + q.Text
	}
	if (q.Action == "draft" || needsDest) && citations.Len() > 0 {
		body += "\n\n## Sources\n" + citations.String()
	}
	if q.Action == "draft" {
		opts.Meta = map[string]any{"decisionDraft": true}
		t.Sources = q.Sources
		t.File = sha256.Sum256([]byte(body))
	} else if needsDest {
		if q.Action != "share" && ((t.Saved == "" && t.Draft != latestDecision(ParseChat(string(raw)))) || t.File != sha256.Sum256([]byte(body))) {
			stale()
			return
		}
		if !h.decisionPath(ns, dest, true) || !h.decisionAccess(r, ns, dest, q.Action != "share") {
			deny()
			return
		}
		target, ok := h.readers(acl, ns, dest)
		if !ok || !target.subsetOf(audience) {
			chatJSONError(w, 403, "More people could read this file. Choose another location.")
			return
		}
		if q.Action != "review" && t.Audience != decisionHash(target) {
			stale()
			return
		}
		if q.Action != "share" && t.Saved == "" {

			if _, err := os.Lstat(filepath.Join(s.root, ns, dest)); !errors.Is(err, os.ErrNotExist) {
				chatJSONError(w, 409, "Choose an unused filename")
				return
			}
			t.Destination = dest
			t.Audience = decisionHash(target)
			t.Stage = q.Action
			if q.Action == "review" {
				result["audience"] = target.label()
				result["token"] = s.put("", t, h.now())
				respond()
				return
			}
			if err := s.create(ns, dest, body); err != nil {
				chatJSONError(w, 409, "Could not create the note. Check the folder and filename.")
				return
			}
			result["path"] = dest
			result["token"] = s.put("", t, h.now())
			t.Stage = "review"
			t.Saved = result["token"]
			s.put(q.Token, t, h.now())
			respond()
			return
		}

		b, err := h.store.ReadFile(r.Context(), ns, dest)
		if err != nil || sha256.Sum256(b) != t.File {
			stale()
			return
		}
		if q.Action == "save" {
			result["path"] = dest
			result["token"] = t.Saved
			respond()
			return
		}
		if !audience.subsetOf(target) {
			deny()
			return
		}
		body = "Decision: [[" + dest + "]]"

	}
	if len(body) > maxChatMessage {
		chatJSONError(w, 413, "Message exceeds 64 KB")
		return
	}
	// Keep the locks through receipt recording. A simultaneous retry must
	// observe Posted before it can append a second copy.
	doc, status, msg := h.appendChatLocked(r, ns, room, label, via, body, opts, func() {})
	if status != 0 {
		chatJSONError(w, status, msg)
		return
	}
	if q.Action == "draft" {
		t.Draft = latestDecision(doc)
		result["token"] = s.put("", t, h.now())
	}
	if q.Action == "discuss" || q.Action == "share" {
		t.Posted = true
		s.put(q.Token, t, h.now())
	}
	respond()
}

// Publish the fully written file in one no-replace operation. Stage only in
// reserved storage so a reader with a different path grant cannot see it.
func (s *decisionService) create(ns, dest, body string) error {
	root, err := os.OpenRoot(filepath.Join(s.root, ns))
	if err != nil {
		return err
	}
	defer root.Close()
	if err := root.Mkdir(".mdnest", 0755); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	info, err := root.Lstat(".mdnest")
	if err != nil || !info.IsDir() {
		return os.ErrPermission
	}
	tmp := ".mdnest/" + rand.Text()
	f, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	_, err = f.WriteString(body)
	closeErr := f.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	return root.Link(tmp, dest)
}
