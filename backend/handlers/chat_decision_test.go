package handlers

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

func decisionFixture(t *testing.T) (*ChatHandler, string) {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "team")
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	st, err := storage.NewLocalStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	for p, b := range map[string]string{"room.md": ConvertToChat("", "Room"), "evidence.md": "A passage", "other.md": "unrelated"} {
		if err := st.WriteFile(t.Context(), "team", p, []byte(b)); err != nil {
			t.Fatal(err)
		}
	}
	h := NewChatHandler(st, nil, func(*http.Request, string, string) bool { return true }, "owner", false)
	h.SetNotesFirst(root, nil, nil, nil)
	return h, dir
}

func decisionCall(h http.Handler, q decisionRequest) *httptest.ResponseRecorder {
	data, _ := json.Marshal(q)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/chat/decision?ns=team&path=room.md", bytes.NewReader(data)))
	return w
}
func decisionResult(t *testing.T, w *httptest.ResponseRecorder, status int) string {
	t.Helper()
	var res map[string]string
	if w.Code != status || json.Unmarshal(w.Body.Bytes(), &res) != nil || (status != 200 && res["error"] == "") {
		t.Fatalf("want %d, got %d %s", status, w.Code, w.Body)
	}
	return res["token"]
}

func TestDecisionLifecycle(t *testing.T) {
	h, dir := decisionFixture(t)
	handler := http.HandlerFunc(h.HandleDecision)
	call := func(q decisionRequest, want int) string {
		t.Helper()
		return decisionResult(t, decisionCall(handler, q), want)
	}
	read := func(p string) string {
		b, err := os.ReadFile(filepath.Join(dir, p))
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	q := decisionRequest{Action: "draft", Text: "# Decision", Sources: []decisionSource{{NS: "team", Path: "evidence.md"}}}
	draft := call(q, 200)
	q.Action = "review"
	q.Token = draft
	for _, dest := range []string{"missing/x.md", "../x.md", "Agents/a.md", ".git/x.md", "x.html", "x.page.md", ".md", "other.md"} {
		q.Destination = dest
		if decisionCall(handler, q).Code < 400 {
			t.Fatalf("accepted %q", dest)
		}
	}
	q.Destination = "answer.md"
	q.Token = call(q, 200)
	q.Action = "save"
	before := read("room.md")
	modified := q
	modified.Text += "!"
	call(modified, 409)
	modified = q
	modified.Destination = "different.md"
	call(modified, 409)
	changed := func(text string) {
		if err := os.WriteFile(filepath.Join(dir, "evidence.md"), []byte(text), 0644); err != nil {
			t.Fatal(err)
		}
	}
	changed("new evidence")
	call(q, 409)
	changed("A passage")
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- decisionCall(handler, q) }()
	}
	token := decisionResult(t, <-results, 200)
	if token == "" || token != decisionResult(t, <-results, 200) {
		t.Fatal("concurrent retry lost its receipt")
	}
	if got := read("answer.md"); got != "# Decision\n\n## Sources\n\n- [[evidence.md]]" {
		t.Fatal(got)
	}
	if read("room.md") != before {
		t.Fatal("save posted a link")
	}
	if err := h.notesFirst.create("team", "answer.md", "bad"); err == nil || read("answer.md") == "bad" {
		t.Fatal("replaced existing file")
	}
	share := decisionRequest{Action: "share", Destination: "answer.md", Token: token}
	changed("changed")
	call(share, 409)
	changed("A passage")
	call(share, 200)
	call(share, 200)
	if strings.Count(read("room.md"), "[[answer.md]]") != 1 {
		t.Fatal("missing or duplicate link")
	}
}

func TestDecisionStaleRevisionAndExpiry(t *testing.T) {
	h, dir := decisionFixture(t)
	handler := http.HandlerFunc(h.HandleDecision)
	q := decisionRequest{Action: "draft", Text: "---\nmdnest-chat: true\n---"}
	decisionResult(t, decisionCall(handler, q), 400)
	q.Text = "# note\n<!-- mdnest:1234-5678 -->"
	decisionResult(t, decisionCall(handler, q), 400)
	q.Text = "one"
	token := decisionResult(t, decisionCall(handler, q), 200)
	review := decisionRequest{Action: "review", Text: "one", Token: token, Destination: "decision.md"}
	q.Text = "two"
	review2 := review
	review2.Token = decisionResult(t, decisionCall(handler, q), 200)
	decisionResult(t, decisionCall(handler, review), 409)
	review2.Text = "two"
	if err := os.Symlink(dir, filepath.Join(dir, "alias")); err != nil {
		t.Fatal(err)
	}
	review2.Destination = "alias/x.md"
	decisionResult(t, decisionCall(handler, review2), 403)
	h.now = func() time.Time { return time.Now().Add(time.Hour) }
	decisionResult(t, decisionCall(handler, review2), 409)
}

type decisionGrants struct {
	store.GrantStore
	grants []store.Grant
}

func (g *decisionGrants) GetGrantsForNamespace(string) ([]store.Grant, error) { return g.grants, nil }
func (g *decisionGrants) CheckAccess(id int, ns, p, perm string) bool {
	for _, grant := range g.grants {
		if grant.UserID == id && store.GrantsAllow([]store.Grant{grant}, ns, p, perm) {
			return true
		}
	}
	return false
}

type decisionGroups struct{ store.GroupStore }

func (decisionGroups) ListGroups() ([]store.AccessGroup, error) { return nil, nil }

type decisionAdmins struct{ store.NamespaceAdminStore }

func (decisionAdmins) ListByNamespace(string) ([]store.NamespaceAdminWithUser, error) {
	return nil, nil
}

type decisionMembers struct {
	store.ChatMemberStore
	ids []int
}

func (m *decisionMembers) Members(_, p string) ([]int, error) {
	if p == "/room.md" {
		return m.ids, nil
	}
	return nil, nil
}

func TestDecisionAudienceRechecked(t *testing.T) {
	h, dir := decisionFixture(t)
	grants := &decisionGrants{grants: []store.Grant{{UserID: 1, Namespace: "team", Path: "/", Permission: "write"}, {UserID: 2, Namespace: "team", Path: "/room.md", Permission: "read"}}}
	members := &decisionMembers{}
	pc := middleware.NewPermissionChecker(grants, nil, nil)
	pc.SetStorage(h.store)
	pc.SetChatMembers(members)
	h.multiMode = true
	h.canRead = pc.CheckRead
	h.members = members
	h.SetNotesFirst(filepath.Dir(dir), grants, decisionAdmins{}, decisionGroups{})
	user := &middleware.UserContext{ID: 1, Username: "author"}
	handler := pc.Attach(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.HandleDecision(w, middleware.WithUser(r, user)) }))
	q := decisionRequest{Action: "preview", Source: &decisionSource{NS: "team", Path: "evidence.md", Text: "passage"}}
	decisionResult(t, decisionCall(handler, q), 403)
	members.ids = []int{1}
	q.Token = decisionResult(t, decisionCall(handler, q), 200)
	q.Action = "discuss"
	q.Text = "why?"
	members.ids = []int{1, 2}
	decisionResult(t, decisionCall(handler, q), 403)
	grants.grants[1].Path = "/"
	decisionResult(t, decisionCall(handler, q), 409)
	members.ids = []int{1}
	grants.grants[1].Path = "/room.md"
	q.Source.Text = "A passage"
	decisionResult(t, decisionCall(handler, q), 409)
	b, _ := os.ReadFile(filepath.Join(dir, "room.md"))
	if strings.Contains(string(b), "evidence.md") || strings.Contains(string(b), "passage") {
		t.Fatal("blocked discussion leaked")
	}
	q.Source.Text = "passage"
	decisionResult(t, decisionCall(handler, q), 200)
	grants.grants[1].Path = "/"
	q = decisionRequest{Action: "draft", Text: "Choice"}
	q.Token = decisionResult(t, decisionCall(handler, q), 200)
	q.Action = "review"
	q.Destination = "answer.md"
	decisionResult(t, decisionCall(handler, q), 403)
}

func TestDecisionConditionalReaders(t *testing.T) {
	a := decisionAudience{Claims: map[string]bool{"staff": true}, Members: []int{1, 2}}
	b := decisionAudience{Users: map[int]bool{1: true}, Admins: map[int]bool{2: true}}
	if a.subsetOf(b) {
		t.Fatal("conditional admin is not guaranteed access")
	}
	b.Users[2] = true
	if !a.subsetOf(b) {
		t.Fatal("all invited accounts have grants")
	}
	a.Members = nil
	if a.subsetOf(b) {
		t.Fatal("open IdP group has unknown readers")
	}
}

func TestDecisionMessageAndActor(t *testing.T) {
	h, dir := decisionFixture(t)
	grants := &decisionGrants{grants: []store.Grant{
		{UserID: 1, Namespace: "team", Path: "/", Permission: "write"},
		{UserID: 2, Namespace: "team", Path: "/", Permission: "write"},
	}}
	pc := middleware.NewPermissionChecker(grants, nil, nil)
	pc.SetStorage(h.store)
	h.multiMode = true
	h.canRead = pc.CheckRead
	h.members = &decisionMembers{}
	h.SetNotesFirst(filepath.Dir(dir), grants, decisionAdmins{}, decisionGroups{})
	user := &middleware.UserContext{ID: 1, Username: "first"}
	handler := pc.Attach(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.HandleDecision(w, middleware.WithUser(r, user)) }))
	q := decisionRequest{Action: "message", Text: "/status @all literal"}
	decisionResult(t, decisionCall(handler, q), 200)
	raw, err := os.ReadFile(filepath.Join(dir, "room.md"))
	if err != nil {
		t.Fatal(err)
	}
	doc := ParseChat(string(raw))
	if len(doc.Messages) != 1 || doc.Messages[0].Text != q.Text {
		t.Fatal("ordinary message was interpreted as a command")
	}
	q = decisionRequest{Action: "draft", Text: "Decision"}
	q.Token = decisionResult(t, decisionCall(handler, q), 200)
	q.Action = "review"
	q.Destination = "answer.md"
	q.Token = decisionResult(t, decisionCall(handler, q), 200)
	q.Action = "save"
	user = &middleware.UserContext{ID: 2, Username: "second"}
	decisionResult(t, decisionCall(handler, q), 409)
	user = &middleware.UserContext{ID: 1, Username: "first"}
	grants.grants = append(grants.grants, store.Grant{UserID: 3, Namespace: "team", Path: "/answer.md", Permission: "read"})
	decisionResult(t, decisionCall(handler, q), 403)
	if _, err := os.Stat(filepath.Join(dir, "answer.md")); !os.IsNotExist(err) {
		t.Fatal("created note despite changed destination audience")
	}
}

func TestNotesFirstEnabled(t *testing.T) {
	for _, tc := range []struct {
		setting       string
		chat          bool
		role, storage string
		want          bool
	}{
		{"true", true, "single", "local", true},
		{"TRUE", true, "writer", "local", true}, // the writer is one process
		{"yes", true, "single", "local", true},  // the same words ENABLE_CHAT accepts
		{"", true, "single", "local", false},    // off unless asked for
		{"false", true, "single", "local", false},
		{"nonsense", true, "single", "local", false},
		{"true", false, "single", "local", false}, // needs chat
		{"true", true, "app", "local", false},     // replicas share no locks or confirmations
		{"true", true, "single", "git", false},    // every action would be refused
	} {
		if got := NotesFirstEnabled(tc.setting, tc.chat, tc.role, tc.storage); got != tc.want {
			t.Errorf("NotesFirstEnabled(%q, %v, %q, %q) = %v, want %v", tc.setting, tc.chat, tc.role, tc.storage, got, tc.want)
		}
	}
}
