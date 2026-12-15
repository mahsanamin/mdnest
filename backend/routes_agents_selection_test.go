package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/handlers"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

type selectionGrants struct {
	*memGrants
	failNext bool
}

func (s *selectionGrants) CreateAskChatGrant(uid int, ns, path, permission, handle string, by *int) (*store.Grant, error) {
	if !strings.HasPrefix(path, "/Chats/ask-") || !strings.HasSuffix(path, ".md") || strings.Count(path, "/") != 2 {
		return nil, fmt.Errorf("not an exact ask file")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.failNext {
		s.failNext = false
		return nil, fmt.Errorf("temporary grant failure")
	}
	for _, g := range s.grants {
		if g.UserID == uid && g.Namespace == ns && g.Path == path {
			return &g, nil
		}
	}
	g := store.Grant{ID: 1000 + len(s.grants), UserID: uid, Namespace: ns, Path: path, Permission: permission, GrantedBy: by, Label: "ask-chat for " + handle}
	s.grants = append(s.grants, g)
	return &g, nil
}
func (s *selectionGrants) DeleteAskChatGrants(ns, prefix string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	kept := s.grants[:0]
	for _, g := range s.grants {
		if g.Namespace == ns && strings.HasPrefix(g.Label, "ask-chat for ") && (g.Path == prefix || strings.HasPrefix(g.Path, prefix+"/")) {
			continue
		}
		kept = append(kept, g)
	}
	s.grants = kept
	return nil
}

type selectionUsers struct{}

func (selectionUsers) UsersForNamespace(string) ([]store.NamespaceUser, error) {
	return []store.NamespaceUser{{ID: uidPat, Username: "user1"}, {ID: uidGus, Username: "user2"}, {ID: uidOwen, Username: "user3"}}, nil
}
func selectionFixture(t *testing.T) (*testServer, *selectionGrants, string) {
	members := newMemChatMembers()
	var agents *handlers.AgentsHandler
	var move *handlers.MoveHandler
	var transfer *handlers.TransferHandler
	ts := newTestServer(t, true, withAgents, func(c *contentRoutes, _ storage.Storage, pc *middleware.PermissionChecker) {
		agents = c.agents
		pc.SetChatMembers(members)
		c.chat.SetMembers(members, selectionUsers{})
		move, transfer = c.move, c.transfer
		move.SetChatMembers(members)
		transfer.SetChatMembers(members, pc.CheckWriteDest)
	})
	grants := &selectionGrants{memGrants: ts.grants}
	agents.SetAskGrantStore(grants)
	move.SetAskGrantCleanup(grants)
	transfer.SetAskGrantCleanup(grants)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
	return ts, grants, jwtFor(t, uidGus, "collaborator", nil)
}
func selectionAsk(t *testing.T, ts *testServer, token, source string) (int, string) {
	t.Helper()
	return ts.do(token, http.MethodPost, "/api/agents/selection?ns=alpha&path="+source+"&handle=Expert", strings.NewReader(`{"selection":"shared words","question":"Explain this selected text"}`), "application/json")
}
func askChatPath(t *testing.T, body string) string {
	t.Helper()
	var response struct {
		Chat struct {
			Path string `json:"path"`
		} `json:"chat"`
	}
	if json.Unmarshal([]byte(body), &response) != nil || response.Chat.Path == "" {
		t.Fatalf("missing ask chat: %s", body)
	}
	return response.Chat.Path
}
func countAskGrants(grants *selectionGrants) int {
	grants.mu.Lock()
	defer grants.mu.Unlock()
	n := 0
	for _, g := range grants.grants {
		if g.Label != "" {
			n++
		}
	}
	return n
}
func TestAgentsSelectionIgnoresManagementOnlyRunner(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", strings.Replace(agentDefinition, "mode: manual", "mode: login\ncli: claude", 1))
	registerAgentRunner(t, ts, jwtFor(t, 99, "superadmin", nil))
	code, body := selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 || countAskGrants(grants) != 1 {
		t.Fatalf("management-only runner blocked ask: %d %s", code, body)
	}
	rows, _ := grants.GetGrantsForUser(99)
	if len(rows) != 0 {
		t.Fatal("management-only runner received private chat access")
	}
}

func TestAgentsSelectionGrantFailureRollsBackNewChatAndCanRetry(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	grants.failNext = true
	code, body := selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 500 {
		t.Fatalf("expected setup failure: %d %s", code, body)
	}
	if _, err := os.Stat(filepath.Join(ts.root, "alpha/Chats/ask-Expert-2.md")); !os.IsNotExist(err) {
		t.Fatal("failed setup left an inaccessible ask-chat")
	}
	code, body = selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 || countAskGrants(grants) != 1 {
		t.Fatalf("retry locked out: %d %s", code, body)
	}
}

func TestAgentsSelectionMoveCleansOnlySourceServiceGrants(t *testing.T) {
	for _, action := range []string{"rename", "transfer move", "cross namespace", "copy"} {
		t.Run(action, func(t *testing.T) {
			ts, grants, reader := selectionFixture(t)
			code, body := selectionAsk(t, ts, reader, "Shared/a.md")
			if code != 200 {
				t.Fatalf("%d %s", code, body)
			}
			p := askChatPath(t, body)
			code, body = ts.do(reader, "POST", "/api/chat/members?ns=alpha&path="+p, strings.NewReader(fmt.Sprintf(`{"userId":%d}`, uidOwen)), "application/json")
			if code != 200 {
				t.Fatalf("invite mover: %d %s", code, body)
			}
			admin := jwtFor(t, uidOwen, "superadmin", nil)
			grants.mu.Lock()
			grants.grants = append(grants.grants, store.Grant{UserID: uidOwen, Namespace: "beta", Path: "/", Permission: "write"})
			grants.mu.Unlock()
			if action == "rename" {
				code, body = ts.do(admin, "POST", "/api/move?ns=alpha&from="+p+"&to=Shared/Renamed.md", nil, "")
			} else {
				mode, ns := "move", "alpha"
				if action == "copy" {
					mode = "copy"
				}
				if action == "cross namespace" {
					ns = "beta"
				}
				encoded, _ := json.Marshal(map[string]any{"mode": mode, "from": map[string]string{"ns": "alpha", "path": p}, "to": map[string]string{"ns": ns, "path": "Shared/Transferred.md"}})
				code, body = ts.do(admin, "POST", "/api/transfer", strings.NewReader(string(encoded)), "application/json")
			}
			wanted := 0
			if action == "copy" {
				wanted = 1
			}
			if code != 200 || countAskGrants(grants) != wanted {
				t.Fatalf("stale source service grant: %d %s", code, body)
			}
			ordinary, _ := grants.GetGrantsForUser(uidOwen)
			if len(ordinary) != 2 {
				t.Fatal("cleanup removed ordinary grants")
			}
		})
	}
}

func TestAgentsSelectionCreatesOnePrivateChatAndExactLabelledGrant(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	code, body := selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	p := askChatPath(t, body)
	if p != "Chats/ask-Expert-2.md" {
		t.Fatalf("server did not build the path: %q", p)
	}
	own, _ := grants.GetGrantsForUser(uidGus)
	if len(own) != 1 || own[0].Path != "/"+p || own[0].Label != "ask-chat for Expert" || own[0].Permission != "write" {
		t.Fatalf("wrong grant: %+v", own)
	}
	code, chat := ts.do(reader, "GET", "/api/chat?ns=alpha&path="+p, nil, "")
	if code != 200 || !strings.Contains(chat, "shared words") || !strings.Contains(chat, "Shared/a.md") {
		t.Fatalf("selection quote absent: %d %s", code, chat)
	}
	code, _ = ts.do(jwtFor(t, uidOwen, "superadmin", nil), "GET", "/api/chat?ns=alpha&path="+p, nil, "")
	if code != 403 {
		t.Fatal("private ask chat opened to another root reader")
	}
	code, body = selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 || askChatPath(t, body) != p || countAskGrants(grants) != 1 {
		t.Fatalf("ask chat was not reused: %d %s", code, body)
	}
}
func TestAgentsSelectionNeedsSourceReadAndNeverTakesOverExistingChat(t *testing.T) {
	for _, kind := range []string{"unreadable source", "public target", "foreign target"} {
		t.Run(kind, func(t *testing.T) {
			ts, grants, reader := selectionFixture(t)
			source := "Shared/a.md"
			p := "Chats/ask-Expert-2.md"
			if kind == "unreadable source" {
				source = "Private/p.md"
			} else {
				content := "---\nmdnest-chat: true\nowner: user3\n---\n\nExisting shared history.\n"
				if kind == "foreign target" {
					content = strings.Replace(content, "owner: user3", "owner: user3\nmdnest-agent-ask: Expert\nask-user: 3", 1)
				}
				seedAgent(t, ts, "alpha", p, content)
			}
			code, _ := selectionAsk(t, ts, reader, source)
			if kind == "unreadable source" {
				if code != 403 {
					t.Fatalf("unreadable selection accepted: %d", code)
				}
			} else if code != 409 {
				t.Fatalf("existing chat taken over: %d", code)
			}
			if countAskGrants(grants) != 0 {
				t.Fatal("a refused selection created a grant")
			}
			if kind != "unreadable source" {
				data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", p))
				if !strings.Contains(string(data), "Existing shared history.") {
					t.Fatal("existing history changed")
				}
			}
		})
	}
}
func TestAgentsSelectionDoesNotRestoreRunnerGrantsOrShareWithNewRunners(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", strings.Replace(agentDefinition, "mode: manual", "mode: login\ncli: claude", 1))
	runner := jwtFor(t, uidPat, "superadmin", nil)
	registerAgentRunner(t, ts, runner)
	code, body := selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	p := askChatPath(t, body)
	own, _ := grants.GetGrantsForUser(uidPat)
	found := false
	for _, g := range own {
		if g.Label == "ask-chat for Expert" && g.Path == "/"+p && g.Permission == "read" {
			found = true
		}
	}
	if !found {
		t.Fatal("new private ask chat did not grant its runner exact-file read")
	}
	grants.mu.Lock()
	kept := grants.grants[:0]
	for _, g := range grants.grants {
		if g.UserID != uidPat || g.Label == "" {
			kept = append(kept, g)
		}
	}
	grants.grants = kept
	grants.mu.Unlock()
	code, body = selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 || countAskGrants(grants) != 1 {
		t.Fatalf("restored revoked runner grant: %d %s", code, body)
	}
	code, body = ts.do(runner, "DELETE", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`"}`), "application/json")
	if code != 200 {
		t.Fatalf("unregister: %d %s", code, body)
	}
	newRunner := jwtFor(t, uidOwen, "superadmin", nil)
	registerAgentRunner(t, ts, newRunner)
	code, body = selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 || countAskGrants(grants) != 1 {
		t.Fatalf("shared old history with a new runner: %d %s", code, body)
	}
	code, _ = ts.do(newRunner, "GET", "/api/chat?ns=alpha&path="+p, nil, "")
	if code != 403 {
		t.Fatal("new runner read private ask-chat history")
	}
}

func TestAgentsSelectionFolderDeleteCleansOnlyItsGrants(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	code, body := selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	p := askChatPath(t, body)
	code, body = ts.do(reader, "POST", "/api/chat/members?ns=alpha&path="+p, strings.NewReader(fmt.Sprintf(`{"userId":%d}`, uidOwen)), "application/json")
	if code != 200 {
		t.Fatalf("invite folder writer: %d %s", code, body)
	}
	admin := jwtFor(t, uidOwen, "superadmin", nil)
	code, body = ts.do(admin, "DELETE", "/api/note?ns=alpha&path=Chats", nil, "")
	if code != 200 || countAskGrants(grants) != 0 {
		t.Fatalf("folder delete kept grants: %d %s", code, body)
	}
	ordinary, _ := grants.GetGrantsForUser(uidOwen)
	if len(ordinary) == 0 {
		t.Fatal("cleanup removed ordinary grants")
	}
}

func TestAgentsSelectionGrantRevocationIsRespectedAndDeleteCleansIt(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	code, body := selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	p := askChatPath(t, body)
	code, _ = ts.do(reader, "DELETE", "/api/note?ns=alpha&path="+p, nil, "")
	if code != 200 || countAskGrants(grants) != 0 {
		t.Fatalf("ask-chat deletion kept grants: %d", code)
	}
	code, body = selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 {
		t.Fatalf("recreate: %d %s", code, body)
	}
	grants.mu.Lock()
	kept := grants.grants[:0]
	for _, g := range grants.grants {
		if g.Label == "" {
			kept = append(kept, g)
		}
	}
	grants.grants = kept
	grants.mu.Unlock()
	code, _ = selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 403 || countAskGrants(grants) != 0 {
		t.Fatal("selection silently restored a revoked grant")
	}
}

// "Ask X in its own chat" opens the same private chat a selection would, with
// the same checks, and posts nothing.
func TestAgentsAskChatOpensThePrivateChatAndPostsNothing(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	open := func(token, source, handle string) (int, string) {
		return ts.do(token, "POST", "/api/agents/ask-chat?ns=alpha&path="+source+"&handle="+handle, nil, "")
	}
	if code, _ := open(reader, "Private/p.md", "Expert"); code != 403 {
		t.Fatalf("opened from an unreadable note: %d", code)
	}
	if code, _ := open(reader, "Shared/a.md", "Nobody"); code != 404 {
		t.Fatalf("unknown agent: %d", code)
	}
	code, body := open(reader, "Shared/a.md", "Expert")
	if code != 200 || askChatPath(t, body) != "Chats/ask-Expert-2.md" || countAskGrants(grants) != 1 {
		t.Fatalf("not opened: %d %s", code, body)
	}
	code, chat := ts.do(reader, "GET", "/api/chat?ns=alpha&path=Chats/ask-Expert-2.md", nil, "")
	if code != 200 || !strings.Contains(chat, `"count":0`) || !strings.Contains(chat, `"askPrivate":true`) {
		t.Fatalf("not an empty private chat: %d %s", code, chat)
	}
	if code, _ = ts.do(jwtFor(t, uidOwen, "superadmin", nil), "GET", "/api/chat?ns=alpha&path=Chats/ask-Expert-2.md", nil, ""); code != 403 {
		t.Fatalf("another account read it: %d", code)
	}
	if code, body = open(reader, "Shared/a.md", "Expert"); code != 200 || countAskGrants(grants) != 1 {
		t.Fatalf("not reused: %d %s", code, body)
	}
	code, body = selectionAsk(t, ts, reader, "Shared/a.md")
	if code != 200 || askChatPath(t, body) != "Chats/ask-Expert-2.md" {
		t.Fatalf("a selection does not share it: %d %s", code, body)
	}
}
