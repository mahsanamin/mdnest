package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"path"
	"strings"

	"github.com/mdnest/mdnest/backend/collab"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

const maxNoteSize = 10 << 20 // 10MB

type NoteHandler struct {
	access    *PathAccess // nil in single-user mode
	store     storage.Storage
	hub       *collab.Hub      // nil when collab disabled
	activity  ActivityRecorder // nil in single mode: no identities to attribute
	askGrants AskChatGrantStore
	idents    IdentityResolver // nil unless multi mode: resolves git author email
}

// SetPathAccess lets the handler say who already has access to what it creates.
func (h *NoteHandler) SetPathAccess(a *PathAccess) { h.access = a }

func NewNoteHandler(store storage.Storage) *NoteHandler {
	return &NoteHandler{store: store}
}

func (h *NoteHandler) SetAskGrantCleanup(grants AskChatGrantStore) { h.askGrants = grants }

// SetCollabHub sets the collaboration hub for broadcasting file changes.
func (h *NoteHandler) SetCollabHub(hub *collab.Hub) {
	h.hub = hub
}

// SetActivity installs the per-note authorship recorder (Postgres-backed in
// multi mode). Nil-safe: with no recorder set, saves are not trailed.
func (h *NoteHandler) SetActivity(a ActivityRecorder) {
	h.activity = a
}

// SetIdentityResolver installs a resolver that maps a user ID to their git
// author identity (name + email) for commit Co-authored-by trailers. Optional:
// without it, attribution falls back to the username and a synthesised noreply
// address.
func (h *NoteHandler) SetIdentityResolver(r IdentityResolver) {
	h.idents = r
}

// recordSave threads a completed note save into the two attribution surfaces:
// the authorship trail (created/edited, for the note UI) and the git commit
// (message body + Co-authored-by trailers, for the mirror and the History
// view). Both are best-effort — a failure here never affects the save the
// caller has already committed to storage. A no-op in single-user mode, where
// there is no authenticated identity to attribute.
func (h *NoteHandler) recordSave(ctx context.Context, ns, relPath, noteID, action string) {
	uc := middleware.UserFromContext(ctx)
	if uc == nil {
		return
	}
	if h.activity != nil {
		if err := h.activity.Record(ns, relPath, noteID, uc.ID, action); err != nil {
			log.Printf("attribution: record %s ns=%s path=%s: %v", action, ns, relPath, err)
		}
	}
	if a, ok := h.store.(storage.Attributor); ok {
		name, email := uc.Username, ""
		if h.idents != nil {
			if n, e, ok := h.idents.Resolve(uc.ID); ok {
				if n != "" {
					name = n
				}
				email = e
			}
		}
		a.Attribute(ns, relPath, name, email)
	}
}

func contentETag(data []byte) string {
	hash := sha256.Sum256(data)
	return `"` + hex.EncodeToString(hash[:16]) + `"`
}

// canonicalForETag drops trailing newlines from clean note content. The
// note marker (`<!-- mdnest:<uuid> -->`) is injected lazily — the first
// time a comments endpoint touches a file (via EnsureNoteID), the file
// gets rewritten with the marker. ExtractNoteID's body output for a
// marker-bearing file ends in `\n` (it normalizes), but for a marker-less
// file it returns the bytes as-is. Without this helper, those two states
// would produce different ETags for what is semantically the same
// content, and the first save after the lazy injection 409s with
// "file was modified by another user". Trimming trailing `\n` here
// makes the two cases converge:
//
//	""                              → ""    → sha256("")
//	"\n\n<!-- mdnest:UUID -->\n"    → "\n"  → "" → sha256("")  (matches)
//	"Hello"                         → "Hello"   → sha256("Hello")
//	"Hello\n\n<!-- mdnest:UUID -->\n" → "Hello\n" → "Hello" → sha256("Hello") (matches)
//
// Trailing whitespace is markdown-irrelevant, so collapsing it for ETag
// purposes is safe. The bytes stored on disk and returned to the editor
// are unaffected — only the hash input changes.
func canonicalForETag(clean string) string {
	return strings.TrimRight(clean, "\n")
}

func (h *NoteHandler) Handle(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		h.getNote(w, r)
	case http.MethodPut:
		h.updateNote(w, r)
	case http.MethodPost:
		h.createNote(w, r)
	case http.MethodDelete:
		h.deleteNote(w, r)
	case http.MethodPatch:
		h.patchNote(w, r)
	default:
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
	}
}

func (h *NoteHandler) getNote(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ns := RequireNamespaceStore(ctx, h.store, w, r)
	if ns == "" {
		return
	}
	reqPath := r.URL.Query().Get("path")
	relPath, ok := SafeRelPath(reqPath)
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	// Check file size before reading — reject huge non-markdown files
	stat, err := h.store.Stat(ctx, ns, relPath)
	if err != nil {
		if errors.Is(err, storage.ErrNotExist) {
			http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
			return
		}
		http.Error(w, `{"error":"failed to read file"}`, http.StatusInternalServerError)
		return
	}
	if stat.Size > maxNoteSize {
		http.Error(w, `{"error":"file too large"}`, http.StatusRequestEntityTooLarge)
		return
	}

	// Under the note lock, like every write here: a note is written in place
	// (truncate, then write), so a read that landed during a save could see
	// an empty or half-written file, and a browser merging "the file" with
	// its own text then dropped words. Per-process, like the lock itself.
	unlock := lockNote(ns, relPath)
	data, err := h.store.ReadFile(ctx, ns, relPath)
	unlock()
	if err != nil {
		if errors.Is(err, storage.ErrNotExist) {
			http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
			return
		}
		http.Error(w, `{"error":"failed to read file"}`, http.StatusInternalServerError)
		return
	}

	// Strip the mdnest note ID marker before returning to frontend.
	// The marker is invisible to users — only used for comment linking.
	content := string(data)
	noteID, cleanContent := ExtractNoteID(content)

	// Canonicalize for ETag so the value is stable across the lazy
	// marker-injection state. See canonicalForETag for the why.
	etag := contentETag([]byte(canonicalForETag(cleanContent)))

	// Support conditional requests — return 304 if content hasn't changed
	if ifNoneMatch := r.Header.Get("If-None-Match"); ifNoneMatch == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("ETag", etag)
	if noteID != "" {
		w.Header().Set("X-Note-ID", noteID)
	}
	w.Write([]byte(cleanContent))
}

func (h *NoteHandler) updateNote(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ns := RequireNamespaceStore(ctx, h.store, w, r)
	if ns == "" {
		return
	}
	reqPath := r.URL.Query().Get("path")
	relPath, ok := SafeRelPath(reqPath)
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}

	// Read the body BEFORE taking the note lock: a slow client must not be
	// able to hold the lock (and stall every append/chat post to this note)
	// while it trickles its upload in.
	body, err := io.ReadAll(io.LimitReader(r.Body, maxNoteSize))
	if err != nil {
		http.Error(w, `{"error":"failed to read body"}`, http.StatusBadRequest)
		return
	}

	// Held across the If-Match check and the write, so the check is about the
	// bytes actually being replaced: an append or chat post can no longer
	// land between the two and be overwritten by a save that "matched".
	unlock := lockNote(ns, relPath)
	defer unlock()

	// Read current file for existence check and ETag verification
	currentData, err := h.store.ReadFile(ctx, ns, relPath)
	if err != nil {
		if errors.Is(err, storage.ErrNotExist) {
			http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
			return
		}
		http.Error(w, `{"error":"failed to read file"}`, http.StatusInternalServerError)
		return
	}

	// Extract existing note ID from current file (preserve it across edits)
	existingNoteID, currentClean := ExtractNoteID(string(currentData))

	// If-Match: optimistic locking — compare against clean content ETag
	// (frontend never sees the marker, so its ETag is based on clean content).
	// canonicalForETag keeps the hash stable across the marker injection
	// state so a fresh file's pre-injection ETag still matches after
	// EnsureNoteID lazily rewrites the file with the marker.
	ifMatch := r.Header.Get("If-Match")
	if ifMatch != "" {
		currentETag := contentETag([]byte(canonicalForETag(currentClean)))
		if ifMatch != currentETag {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("ETag", currentETag)
			w.WriteHeader(http.StatusConflict)
			json.NewEncoder(w).Encode(map[string]string{
				"error": "file was modified by another user",
				"etag":  currentETag,
			})
			return
		}
	}

	// Last-line-of-defense against destructive autosave: refuse to truncate
	// a non-empty file to empty unless the caller explicitly opts in via
	// ?allow-empty=1. Editor bugs (e.g. Milkdown undo overshoot, racing
	// note-switch with a debounced autosave) can briefly hand us a
	// zero-byte body for a file that currently has content; without this
	// guard, that body would silently overwrite the file and the previous
	// content would be gone from disk. The deliberate "clear this file"
	// path in the UI sets the flag; autosave never does.
	allowEmpty := r.URL.Query().Get("allow-empty") == "1"
	if len(body) == 0 && len(currentClean) > 0 && !allowEmpty {
		http.Error(w, `{"error":"refusing to overwrite a non-empty note with empty content; pass ?allow-empty=1 to confirm"}`, http.StatusConflict)
		return
	}

	// Inject note ID into the content before writing to disk.
	// If note already had one, preserve it. Otherwise generate a new one.
	writeContent := string(body)
	if existingNoteID != "" {
		writeContent = InjectNoteID(writeContent, existingNoteID)
	} else {
		newID, err := GenerateNoteID()
		if err == nil {
			writeContent = InjectNoteID(writeContent, newID)
		}
	}

	// Turning a chat back into a plain note, or giving it another owner, is
	// as good as deleting it, so it takes the same right (chat_owner.go).
	if !chatEditAllowed(r, ns, string(currentData), writeContent) {
		chatJSONError(w, http.StatusForbidden, "only the chat's owner or a workspace admin can remove its chat marker or change its owner")
		return
	}

	if !agentEditAllowed(w, r, ns, relPath, string(currentData), writeContent) {
		return
	}
	if err := h.store.WriteFile(ctx, ns, relPath, []byte(writeContent)); err != nil {
		http.Error(w, `{"error":"failed to write file"}`, http.StatusInternalServerError)
		return
	}

	// Trail the edit for attribution (best-effort; never blocks the save).
	h.recordSave(ctx, ns, relPath, existingNoteID, store.NoteActionEdited)

	// ETag is based on the clean content (without marker) — matches what
	// the frontend sees. canonicalForETag keeps it consistent with what
	// the next If-Match check will compute (which goes through
	// ExtractNoteID's trailing-\n normalization).
	newETag := contentETag([]byte(canonicalForETag(string(body))))

	uc := middleware.UserFromContext(r.Context())
	username := "unknown"
	userID := 0
	if uc != nil {
		username = uc.Username
		userID = uc.ID
	}

	// Detect restore intent. Logged unconditionally for ops visibility
	// (single mode has no hub, but operators still want a paper trail).
	reason := ""
	restoreFromRef := ""
	if rf := r.URL.Query().Get("restore-from"); rf != "" && shaRe.MatchString(rf) {
		reason = "restored"
		restoreFromRef = rf
		log.Printf("restore: ns=%s path=%s from=%s by=%s", ns, reqPath, rf, username)
	}

	// Broadcast file-changed to other users on this note (multi-mode +
	// live-collab only — h.hub is nil otherwise). When reason="restored"
	// the frontend renders an info banner instead of the conflict
	// banner; restores are deliberate actions, not conflicts.
	if h.hub != nil {
		h.hub.BroadcastFileChanged(ns, reqPath, userID, username, newETag, reason, restoreFromRef)
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("ETag", newETag)
	json.NewEncoder(w).Encode(map[string]string{"status": "ok", "etag": newETag})
}

func (h *NoteHandler) createNote(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ns := RequireNamespaceStore(ctx, h.store, w, r)
	if ns == "" {
		return
	}
	reqPath := r.URL.Query().Get("path")
	relPath, ok := SafeRelPath(reqPath)
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	// An .html note is saved but never shown: the tree and `mdnest list` show
	// only text types (tree.go textExtensions), so agents writing a report
	// this way saw an empty folder and lost the file. HTML belongs in a page.
	if ext := strings.ToLower(path.Ext(relPath)); ext == ".html" || ext == ".htm" {
		http.Error(w, `{"error":"a note cannot be an .html file: it would not show in the notes tree. Publish HTML as a page instead (mdnest page publish @alias/namespace/folder/name report.html, or the MCP tool publish_page); it shows as folder/name.page.md. If HTML pages are off on this server, write a Markdown note (.md)."}`, http.StatusBadRequest)
		return
	}
	// Create shares the note lock with posts/configuration/PUT/PATCH. The
	// absence check and first write must be one operation within this writer,
	// or concurrent crew/note creation can truncate a newly initialized room.
	unlock := lockNote(ns, relPath)
	defer unlock()
	if info, err := h.store.Stat(ctx, ns, relPath); err == nil {
		if info.IsDir {
			http.Error(w, `{"error":"path is an existing directory; provide a filename inside it (e.g. <path>/<filename>.md)"}`, http.StatusConflict)
			return
		}
		http.Error(w, `{"error":"file already exists"}`, http.StatusConflict)
		return
	}
	// Catch the agent-side path-confusion case: caller passed something
	// like 'foo/bar.md' while a directory 'foo/bar/' already exists at
	// the same level. Filesystem-wise these are unrelated entries, but
	// the agent almost certainly meant 'put a file inside foo/bar/' and
	// got the path syntax wrong. Surface a helpful 409 instead of
	// silently creating the misplaced sibling.
	if ext := path.Ext(relPath); ext != "" {
		stripped := strings.TrimSuffix(relPath, ext)
		if info, err := h.store.Stat(ctx, ns, stripped); err == nil && info.IsDir {
			rel := strings.TrimSuffix(reqPath, ext)
			http.Error(w, `{"error":"a directory named '`+rel+`' exists at this location — to create a file inside it use path '`+rel+`/<filename>.md'"}`, http.StatusConflict)
			return
		}
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxNoteSize))
	if err != nil {
		http.Error(w, `{"error":"failed to read body"}`, http.StatusBadRequest)
		return
	}
	// A note's marker is its identity: it names the comment sidecar
	// (.mdnest/comments/<uuid>.jsonl). Content arriving with one — pasted from
	// another note, or sent raw by a client — would make two notes share one
	// thread, so a new note never keeps it; it gets its own ID through the
	// normal lazy path. No first-party client sends one: GET strips it, the UI
	// creates empty notes, and restores go through PUT, which keeps the ID.
	// Every marker goes, not just the first: readers take the first match, so
	// content carrying two would otherwise keep the second as its identity.
	if id, clean := StripAllNoteIDs(string(body)); id != "" {
		body = []byte(clean)
	}
	if !agentEditAllowed(w, r, ns, relPath, "", string(body)) {
		return
	}
	already := h.access.onCreate(r, ns, relPath)
	if err := h.store.WriteFile(ctx, ns, relPath, body); err != nil {
		http.Error(w, `{"error":"failed to write file"}`, http.StatusInternalServerError)
		return
	}
	h.recordSave(ctx, ns, relPath, "", store.NoteActionCreated)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(already.addTo(map[string]any{"status": "created"}))
}

func (h *NoteHandler) deleteNote(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ns := RequireNamespaceStore(ctx, h.store, w, r)
	if ns == "" {
		return
	}
	reqPath := r.URL.Query().Get("path")
	relPath, ok := SafeRelPath(reqPath)
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	info, err := h.store.Stat(ctx, ns, relPath)
	if errors.Is(err, storage.ErrNotExist) {
		http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"failed to delete"}`, http.StatusInternalServerError)
		return
	}
	// A chat is deleted only by its owner or an admin (chat_owner.go), also
	// when it sits inside a folder being deleted.
	if blocked := blockedChat(r, h.store, ns, relPath, info.IsDir); blocked != "" {
		denyChatRemoval(w, blocked, info.IsDir)
		return
	}
	cleanupPath := relPath
	if h.askGrants != nil {
		cleanupPath = askGrantSourcePath(ctx, h.store, ns, relPath)
	}
	if info.IsDir {
		err = h.store.RemoveAll(ctx, ns, relPath)
	} else {
		err = h.store.Remove(ctx, ns, relPath)
	}
	if err != nil {
		http.Error(w, `{"error":"failed to delete"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if h.askGrants != nil {
		if err := h.askGrants.DeleteAskChatGrants(ns, "/"+cleanupPath); err != nil {
			chatJSONError(w, 500, "note was deleted but ask-chat grant cleanup failed")
			return
		}
	}
	json.NewEncoder(w).Encode(map[string]string{"status": "deleted"})
}

func (h *NoteHandler) patchNote(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ns := RequireNamespaceStore(ctx, h.store, w, r)
	if ns == "" {
		return
	}
	reqPath := r.URL.Query().Get("path")
	relPath, ok := SafeRelPath(reqPath)
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}

	position := r.URL.Query().Get("position")
	if position == "" {
		position = "bottom"
	}
	if position != "top" && position != "bottom" {
		http.Error(w, `{"error":"position must be top or bottom"}`, http.StatusBadRequest)
		return
	}

	body, err := io.ReadAll(io.LimitReader(r.Body, maxNoteSize))
	if err != nil {
		http.Error(w, `{"error":"failed to read body"}`, http.StatusBadRequest)
		return
	}
	// Appended text must not carry an identity either: a marker prepended to
	// a note becomes its first marker, which is what readers take as its ID
	// (and so its comment thread). Same rule as create.
	text := string(body)
	if id, clean := StripAllNoteIDs(text); id != "" {
		text = clean
	}

	// Serialise with any other append/chat post to this note: the read and
	// the write below would otherwise interleave and drop one writer's text.
	unlock := lockNote(ns, relPath)
	defer unlock()

	// Read existing content (empty if file doesn't exist yet)
	existing := ""
	data, err := h.store.ReadFile(ctx, ns, relPath)
	if err == nil {
		existing = string(data)
	} else if !errors.Is(err, storage.ErrNotExist) {
		http.Error(w, `{"error":"failed to read file"}`, http.StatusInternalServerError)
		return
	}

	// Combine based on position
	var result string
	if position == "top" {
		if existing != "" {
			result = text + "\n" + existing
		} else {
			result = text
		}
	} else {
		if existing != "" {
			result = strings.TrimRight(existing, "\n") + "\n" + text
		} else {
			result = text
		}
	}

	// Text added above a chat's front matter would turn it into a plain note.
	if !chatEditAllowed(r, ns, existing, result) {
		chatJSONError(w, http.StatusForbidden, "only the chat's owner or a workspace admin can add text above a chat's front matter")
		return
	}

	if !agentEditAllowed(w, r, ns, relPath, existing, result) {
		return
	}
	// Appending to a note that does not exist creates it.
	already := h.access.onCreate(r, ns, relPath)
	if err := h.store.WriteFile(ctx, ns, relPath, []byte(result)); err != nil {
		http.Error(w, `{"error":"failed to write file"}`, http.StatusInternalServerError)
		return
	}
	h.recordSave(ctx, ns, relPath, "", store.NoteActionEdited)

	// Tell the people who have this note open, as PUT does. Append and
	// prepend are what the CLI and agents use most; without this the change
	// only showed after the browser's own poll, and in a shared note (which
	// skips that poll) not until a reload. The etag is the one a GET of the
	// new text returns. Sent while the note lock is held, so the broadcasts
	// of two appends arrive in the order they were written.
	_, clean := ExtractNoteID(result)
	newETag := contentETag([]byte(canonicalForETag(clean)))
	if h.hub != nil {
		userID, username := 0, "unknown"
		if uc := middleware.UserFromContext(r.Context()); uc != nil {
			userID, username = uc.ID, uc.Username
		}
		h.hub.BroadcastFileChanged(ns, reqPath, userID, username, newETag, "", "")
	}

	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("ETag", newETag)
	json.NewEncoder(w).Encode(already.addTo(map[string]any{"status": "ok", "etag": newETag}))
}
