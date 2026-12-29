package main

// Feature switches through the real route table and auth: who may switch, and
// that a feature that is off has no routes on the server, whatever a browser
// shows.

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/handlers"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

// withSwitches wires the switches as main() does, on a file store.
func withSwitches(dir string, multi bool) testServerOption {
	return func(c *contentRoutes, stg storage.Storage, _ *middleware.PermissionChecker) {
		c.features = handlers.NewFeatureSwitches(handlers.FeatureSwitchesConfig{
			Store: store.NewFileFeatureSettingStore(dir), Setting: func(string) string { return "" },
			Role: "single", StorageKind: "local", MultiMode: multi, SingleUser: "admin"})
		c.notesFirst = true
		c.marpThemes = handlers.NewMarpThemeHandler(stg)
		if multi {
			c.team = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "[]") })
		}
		connectSwitches(*c, true)
	}
}

func (ts *testServer) flip(t *testing.T, token, key string, on bool) string {
	t.Helper()
	code, body := ts.do(token, "PUT", "/api/admin/features", strings.NewReader(fmt.Sprintf(`{"key":%q,"on":%t}`, key, on)), "application/json")
	if code != 200 {
		t.Fatalf("switch %s %t: %d %s", key, on, code, body)
	}
	return body
}

// The routes each feature owns. Slides and drawings have none: only
// /api/config changes for them.
var featureRoutes = []struct {
	key    string
	needs  string
	routes []string
}{
	{"chat", "", []string{"GET /api/chat", "POST /api/chat", "POST /api/chat/convert", "POST /api/chat/status", "POST /api/chat/turn", "POST /api/chat/agents",
		"GET /api/chat/stream", "PUT /api/chat/colors", "POST /api/chat/claim", "POST /api/chat/ack", "POST /api/chat/stop",
		"GET /api/chat/room", "GET /api/chats", "GET /api/chat/gifs", "GET " + handlers.BuiltinGifRoute + "done.svg"}},
	{"notesFirst", "chat", []string{"POST /api/chat/decision", "POST /api/agents/guide", "POST /api/agents/selection-audience"}},
	{"taskBoard", "", []string{"GET /api/tasks", "POST /api/tasks", "GET /api/tasks/all", "GET /api/board", "PUT /api/board"}},
	{"marpThemes", "marp", []string{"GET /api/marp/themes", "PUT /api/marp/themes"}},
	{"agentApprovals", "", []string{"GET /api/approvals", "POST /api/approvals", "GET /api/approvals/abc/wait", "POST /api/approvals/abc/decide"}},
}

func TestFeatures_OffRefusesEveryRoute(t *testing.T) {
	for _, multi := range []bool{false, true} {
		t.Run(fmt.Sprintf("multi=%t", multi), func(t *testing.T) {
			ts := newTestServer(t, multi, withAgents, withSwitches(t.TempDir(), multi))
			root := jwtFor(t, 9, "superadmin", nil)
			// missing says whether a route answers that its feature is off: a
			// 404 that names the feature, so nobody reads it as a deleted chat.
			missing := func(route string) bool {
				method, path, _ := strings.Cut(route, " ")
				code, body := ts.do(root, method, path, nil, "")
				return code == 404 && strings.Contains(body, `"featureOff":"`) && strings.Contains(body, "turned off on this server")
			}
			for _, f := range featureRoutes {
				if f.needs != "" {
					ts.flip(t, root, f.needs, true)
				}
				for _, on := range []bool{false, true, false} {
					ts.flip(t, root, f.key, on)
					for _, route := range f.routes {
						if missing(route) == on {
							t.Errorf("%s on=%t: %s missing=%t", f.key, on, route, on)
						}
					}
				}
			}
			if multi { // people pickers of chat and the board
				for _, c := range []struct{ chat, board bool }{{false, false}, {true, false}, {false, true}} {
					ts.flip(t, root, "chat", c.chat)
					ts.flip(t, root, "taskBoard", c.board)
					if missing("GET /api/namespace/users") == (c.chat || c.board) {
						t.Errorf("/api/namespace/users with %+v", c)
					}
				}
			}
			// The rest of mdnest does not care.
			if missing("GET /api/namespaces") {
				t.Error("notes went away with a feature")
			}
		})
	}
}

func TestFeatures_SwitchIsSuperadminOnly(t *testing.T) {
	dir := t.TempDir()
	ts := newTestServer(t, true, withSwitches(dir, true))
	for name, tok := range map[string]string{
		"collaborator":    jwtFor(t, uidPat, "collaborator", nil),
		"namespace admin": jwtFor(t, uidAdele, "admin", nil),
		"nobody":          "",
	} {
		want := 403
		if tok == "" {
			want = 401
		}
		for _, c := range [][2]string{{"GET", ""}, {"PUT", `{"key":"taskBoard","on":true}`}, {"DELETE", ""}} {
			if code, body := ts.do(tok, c[0], "/api/admin/features?key=taskBoard", strings.NewReader(c[1]), "application/json"); code != want {
				t.Errorf("%s %s: %d %s, want %d", name, c[0], code, body, want)
			}
		}
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("a refused change was saved: %v", entries)
	}
	ts.flip(t, jwtFor(t, 9, "superadmin", nil), "taskBoard", true)
}

// Off and on again shows the same data: nothing is deleted.
func TestFeatures_OffKeepsTheData(t *testing.T) {
	ts := newTestServer(t, false, withSwitches(t.TempDir(), false))
	me := jwtFor(t, 1, "admin", nil)
	ts.do(me, "POST", "/api/chat/convert?ns=alpha&path=room.md", nil, "")
	if code, body := ts.do(me, "POST", "/api/chat?ns=alpha&path=room.md", strings.NewReader("still here"), ""); code != 200 && code != 201 {
		t.Fatalf("post: %d %s", code, body)
	}
	before := ts.readFile("alpha/room.md")
	ts.flip(t, me, "chat", false)
	if ts.readFile("alpha/room.md") != before {
		t.Fatal("turning chat off changed a chat")
	}
	ts.flip(t, me, "chat", true)
	if _, body := ts.get(me, "/api/chat?ns=alpha&path=room.md"); !strings.Contains(body, "still here") {
		t.Fatalf("after on again: %s", body)
	}
	ts.flip(t, me, "marp", true)
	ts.flip(t, me, "marpThemes", true) // the starter theme appears without a restart
	_, themes := ts.get(me, "/api/marp/themes")
	if !strings.Contains(themes, "starter") {
		t.Fatalf("themes: %s", themes)
	}
	ts.flip(t, me, "marpThemes", false)
	ts.flip(t, me, "marpThemes", true)
	if _, again := ts.get(me, "/api/marp/themes"); again != themes {
		t.Fatalf("themes changed: %s", again)
	}
}

func TestFeatures_ChatOffEndsOpenStreams(t *testing.T) {
	ts := newTestServer(t, false, withSwitches(t.TempDir(), false))
	me := jwtFor(t, 1, "admin", nil)
	ts.do(me, "POST", "/api/chat/convert?ns=alpha&path=room.md", nil, "")
	body := make(chan string, 1)
	started := time.Now()
	go func() { _, out := ts.get(me, "/api/chat/stream?ns=alpha&path=room.md"); body <- out }()
	time.Sleep(150 * time.Millisecond) // let it open
	ts.flip(t, me, "chat", false)
	select {
	case out := <-body:
		if !strings.Contains(out, "event: change") || !strings.Contains(out, "event: gone\ndata: {\"status\":404}") {
			t.Fatalf("stream: %q", out)
		}
		if time.Since(started) > 2*time.Second {
			t.Fatalf("the stream ended only after %s", time.Since(started))
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the stream stayed open")
	}
}

// Turning approvals off answers a waiting agent at once and forgets the
// request; the count the screen shows before that is every account's.
func TestFeatures_ApprovalsOffDropsWaitingRequests(t *testing.T) {
	ts := newTestServer(t, true, withSwitches(t.TempDir(), true))
	root := jwtFor(t, 9, "superadmin", nil)
	ts.flip(t, root, "agentApprovals", true)
	pat, owen := jwtFor(t, uidPat, "collaborator", nil), jwtFor(t, uidOwen, "collaborator", nil)
	id := ts.createApproval(t, pat, "&agent=claude-code", approvalHookInput)
	ts.createApproval(t, owen, "&agent=claude-code", approvalHookInput)
	_, list := ts.get(root, "/api/admin/features")
	if !strings.Contains(list, `"waiting":2`) || strings.Contains(list, "git push") {
		t.Fatalf("list: %s", list)
	}
	waited := make(chan int, 1)
	go func() { code, _ := ts.get(pat, "/api/approvals/"+id+"/wait"); waited <- code }()
	time.Sleep(100 * time.Millisecond)
	ts.flip(t, root, "agentApprovals", false)
	select {
	case code := <-waited:
		if code != http.StatusGone && code != http.StatusNotFound {
			t.Fatalf("waiting agent got %d", code)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the waiting agent was left hanging")
	}
	ts.flip(t, root, "agentApprovals", true)
	var v struct{ Approvals []any }
	_, out := ts.get(pat, "/api/approvals")
	if json.Unmarshal([]byte(out), &v); len(v.Approvals) != 0 {
		t.Fatalf("still listed: %s", out)
	}
}

// An approval that names a chat posts nothing there while chat is off, and
// Notes First answers 404 with it.
func TestFeatures_NothingIsPostedWhileChatIsOff(t *testing.T) {
	ts := newTestServer(t, false, withAgents, withSwitches(t.TempDir(), false))
	me := jwtFor(t, 1, "admin", nil)
	ts.do(me, "POST", "/api/chat/convert?ns=alpha&path=room.md", nil, "")
	ts.flip(t, me, "agentApprovals", true)
	ts.flip(t, me, "notesFirst", true)
	before := ts.readFile("alpha/room.md")
	list := ts.flip(t, me, "chat", false)
	if !strings.Contains(list, "Needs Chats") {
		t.Fatalf("Notes First does not say what it needs: %s", list)
	}
	ts.createApproval(t, me, "&agent=claude-code&chat=alpha/room.md", approvalHookInput)
	if now := ts.readFile("alpha/room.md"); now != before {
		t.Fatalf("a card was posted into a chat while chat is off:\n%s", now)
	}
	if code, _ := ts.do(me, "POST", "/api/chat/decision?ns=alpha&path=room.md", strings.NewReader("{}"), "application/json"); code != 404 {
		t.Fatalf("Notes First without chat: %d", code)
	}
	ts.flip(t, me, "chat", true)
	ts.createApproval(t, me, "&agent=claude-code&chat=alpha/room.md", approvalHookInput)
	if now := ts.readFile("alpha/room.md"); now == before {
		t.Fatal("no card once chat is on again")
	}
}
