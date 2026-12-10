package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

// commentsStore roots a local storage backend with a single namespace holding
// one note, so resolveNoteID can read/inject a marker.
func commentsStore(t *testing.T) storage.Storage {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "alpha")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "note.md"), []byte("# Hello\n"), 0o644); err != nil {
		t.Fatalf("write note: %v", err)
	}
	stg, err := storage.NewLocalStorage(root)
	if err != nil {
		t.Fatalf("new local storage: %v", err)
	}
	return stg
}

func commentReq(h *CommentsHandler, method, query, body string, uc *middleware.UserContext) *httptest.ResponseRecorder {
	var r *http.Request
	if body != "" {
		r = httptest.NewRequest(method, "/api/comments?"+query, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
	} else {
		r = httptest.NewRequest(method, "/api/comments?"+query, nil)
	}
	if uc != nil {
		r = middleware.WithUser(r, uc)
	}
	w := httptest.NewRecorder()
	h.Handle(w, r)
	return w
}

func TestUpdateCommentBodyIsAuthorOnly(t *testing.T) {
	h := NewCommentsHandler(commentsStore(t))
	alice := &middleware.UserContext{ID: 1, Username: "alice", Role: "collaborator"}
	bob := &middleware.UserContext{ID: 2, Username: "bob", Role: "collaborator"}
	q := "ns=alpha&path=" + url.QueryEscape("note.md")

	// Alice creates a comment.
	w := commentReq(h, http.MethodPost, q, `{"body":"original"}`, alice)
	if w.Code != http.StatusCreated {
		t.Fatalf("create: want 201, got %d (%s)", w.Code, w.Body.String())
	}
	var created Comment
	if err := json.Unmarshal(w.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode created: %v", err)
	}
	idQ := q + "&id=" + url.QueryEscape(created.ID)

	// Bob cannot edit Alice's words.
	w = commentReq(h, http.MethodPatch, idQ, `{"body":"tampered"}`, bob)
	if w.Code != http.StatusForbidden {
		t.Fatalf("bob edit: want 403, got %d (%s)", w.Code, w.Body.String())
	}

	// Bob can still resolve it (moderation stays open).
	w = commentReq(h, http.MethodPatch, idQ, `{"resolved":true}`, bob)
	if w.Code != http.StatusOK {
		t.Fatalf("bob resolve: want 200, got %d (%s)", w.Code, w.Body.String())
	}

	// Alice can edit her own; editedAt is stamped.
	w = commentReq(h, http.MethodPatch, idQ, `{"body":"revised"}`, alice)
	if w.Code != http.StatusOK {
		t.Fatalf("alice edit: want 200, got %d (%s)", w.Code, w.Body.String())
	}

	// A blank body is rejected.
	w = commentReq(h, http.MethodPatch, idQ, `{"body":"   "}`, alice)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("blank edit: want 400, got %d (%s)", w.Code, w.Body.String())
	}

	// Read back: body revised, editedAt present, still resolved.
	w = commentReq(h, http.MethodGet, q, "", alice)
	if w.Code != http.StatusOK {
		t.Fatalf("list: want 200, got %d (%s)", w.Code, w.Body.String())
	}
	var list []Comment
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(list) != 1 {
		t.Fatalf("want 1 comment, got %d", len(list))
	}
	got := list[0]
	if got.Body != "revised" {
		t.Fatalf("body: want %q, got %q", "revised", got.Body)
	}
	if got.EditedAt == nil || *got.EditedAt == "" {
		t.Fatalf("editedAt should be stamped after an edit")
	}
	if !got.Resolved {
		t.Fatalf("comment should remain resolved after Bob resolved it")
	}
}

func createComment(t *testing.T, h *CommentsHandler, q, body string, uc *middleware.UserContext) Comment {
	t.Helper()
	w := commentReq(h, http.MethodPost, q, body, uc)
	if w.Code != http.StatusCreated {
		t.Fatalf("create %s: want 201, got %d (%s)", body, w.Code, w.Body.String())
	}
	var c Comment
	if err := json.Unmarshal(w.Body.Bytes(), &c); err != nil {
		t.Fatalf("decode created: %v", err)
	}
	return c
}

func listCommentsByID(t *testing.T, h *CommentsHandler, q string, uc *middleware.UserContext) map[string]Comment {
	t.Helper()
	w := commentReq(h, http.MethodGet, q, "", uc)
	var list []Comment
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
		t.Fatalf("decode list: %v (%s)", err, w.Body.String())
	}
	byID := map[string]Comment{}
	for _, c := range list {
		byID[c.ID] = c
	}
	return byID
}

func TestReplyJoinsTheThread(t *testing.T) {
	h := NewCommentsHandler(commentsStore(t))
	alice := &middleware.UserContext{ID: 1, Username: "alice", Role: "collaborator"}
	bob := &middleware.UserContext{ID: 2, Username: "bob", Role: "collaborator"}
	q := "ns=alpha&path=" + url.QueryEscape("note.md")

	root := createComment(t, h, q, `{"body":"why?","anchorText":"Hello","rangeStart":1,"rangeEnd":6}`, alice)
	reply := createComment(t, h, q, `{"body":"because","parentId":"`+root.ID+`"}`, bob)
	if reply.ParentID != root.ID || reply.AnchorText != "Hello" || reply.RangeStart != 1 || reply.RangeEnd != 6 {
		t.Fatalf("a reply takes its thread's anchor: %+v", reply)
	}

	// The UI only shows replies to a top-level comment: a reply to a reply goes to the thread.
	nested := createComment(t, h, q, `{"body":"ok","parentId":"`+reply.ID+`"}`, alice)
	if nested.ParentID != root.ID {
		t.Fatalf("reply to a reply: parent %q, want the thread %q", nested.ParentID, root.ID)
	}

	if w := commentReq(h, http.MethodPost, q, `{"body":"lost","parentId":"c_missing"}`, alice); w.Code != http.StatusNotFound {
		t.Fatalf("reply to a missing comment: want 404, got %d (%s)", w.Code, w.Body.String())
	}

	// Resolving a reply resolves its thread, the state the UI shows.
	if w := commentReq(h, http.MethodPatch, q+"&id="+reply.ID, `{"resolved":true}`, bob); w.Code != http.StatusOK {
		t.Fatalf("resolve via reply: want 200, got %d (%s)", w.Code, w.Body.String())
	}
	if !listCommentsByID(t, h, q, alice)[root.ID].Resolved {
		t.Fatalf("resolving a reply should resolve its thread")
	}

	// A deleted thread takes no new replies.
	if w := commentReq(h, http.MethodDelete, q+"&id="+root.ID, "", alice); w.Code != http.StatusOK {
		t.Fatalf("delete own: want 200, got %d (%s)", w.Code, w.Body.String())
	}
	if w := commentReq(h, http.MethodPost, q, `{"body":"late","parentId":"`+root.ID+`"}`, bob); w.Code != http.StatusNotFound {
		t.Fatalf("reply to a deleted thread: want 404, got %d (%s)", w.Code, w.Body.String())
	}
}

func TestDeleteCommentIsAuthorOrAdmin(t *testing.T) {
	h := NewCommentsHandler(commentsStore(t))
	alice := &middleware.UserContext{ID: 1, Username: "alice", Role: "collaborator"}
	bob := &middleware.UserContext{ID: 2, Username: "bob", Role: "collaborator"}
	admin := &middleware.UserContext{ID: 3, Username: "ada", Role: "admin"}
	super := &middleware.UserContext{ID: 4, Username: "sam", Role: "superadmin"}
	q := "ns=alpha&path=" + url.QueryEscape("note.md")

	first := createComment(t, h, q, `{"body":"one"}`, alice)
	second := createComment(t, h, q, `{"body":"two"}`, alice)
	third := createComment(t, h, q, `{"body":"three"}`, alice)

	if w := commentReq(h, http.MethodDelete, q+"&id="+first.ID, "", bob); w.Code != http.StatusForbidden {
		t.Fatalf("bob deletes alice's comment: want 403, got %d (%s)", w.Code, w.Body.String())
	}
	if _, ok := listCommentsByID(t, h, q, alice)[first.ID]; !ok {
		t.Fatalf("a refused delete removed the comment")
	}
	for _, tc := range []struct {
		who *middleware.UserContext
		id  string
	}{{alice, first.ID}, {admin, second.ID}, {super, third.ID}} {
		if w := commentReq(h, http.MethodDelete, q+"&id="+tc.id, "", tc.who); w.Code != http.StatusOK {
			t.Fatalf("%s deletes: want 200, got %d (%s)", tc.who.Username, w.Code, w.Body.String())
		}
	}
	if n := len(listCommentsByID(t, h, q, alice)); n != 0 {
		t.Fatalf("want every comment deleted, %d left", n)
	}
	if w := commentReq(h, http.MethodDelete, q+"&id="+first.ID, "", alice); w.Code != http.StatusNotFound {
		t.Fatalf("delete twice: want 404, got %d", w.Code)
	}
}
