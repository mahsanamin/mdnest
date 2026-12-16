package main

import (
	"bytes"
	"mime/multipart"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/mdnest/mdnest/backend/handlers"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

func withAgents(c *contentRoutes, st storage.Storage, _ *middleware.PermissionChecker) {
	c.agents = handlers.NewAgentsHandler(st, c.note)
}

const agentDefinition = "---\nmdnest-agent: true\nhandle: Expert\ntitle: Project Expert\nmascot: owl\nmode: manual\nknowledge: Shared\ncan-write: false\n---\n\n## Prompt\nHelp with the project.\n\n## Memory\n"

func seedAgent(t *testing.T, ts *testServer, ns, p, content string) {
	t.Helper()
	filename := filepath.Join(ts.root, ns, p)
	if err := os.MkdirAll(filepath.Dir(filename), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filename, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestAgentsOff(t *testing.T) {
	ts := newTestServer(t, false)
	status, _ := ts.do(jwtFor(t, 0, "", nil), "GET", "/api/agents?ns=alpha", nil, "")
	if status != 404 {
		t.Fatalf("agents off: %d", status)
	}
}

func TestAgentsListScopedAndModes(t *testing.T) {
	ts := newTestServer(t, true, withAgents)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
	writer := jwtFor(t, uidOwen, "collaborator", nil)
	statusNote, noteBody := ts.do(writer, "GET", "/api/note?ns=alpha&path=Agents/Expert.md", nil, "")
	t.Logf("note=%d %q", statusNote, noteBody)
	code, body := ts.do(writer, "GET", "/api/agents?ns=alpha", nil, "")
	if code != 200 || !strings.Contains(body, `"handle":"Expert"`) || !strings.Contains(body, `"runnable":true`) || !strings.Contains(body, `"canManage":false`) {
		t.Fatalf("%d %s", code, body)
	}
	code, body = ts.do(jwtFor(t, uidPat, "collaborator", nil), "GET", "/api/agents?ns=alpha", nil, "")
	if code != 200 || !strings.Contains(body, "Help with the project") {
		t.Fatalf("scoped namespace readers must see service configuration: %d %s", code, body)
	}
}

func TestAgentsWriterEveryWritePath(t *testing.T) {
	tests := []struct{ name, method, url, body string }{
		{"create", "POST", "/api/note?ns=alpha&path=Agents/New.md", agentDefinition},
		{"folded folder", "POST", "/api/note?ns=alpha&path=Agentſ/New.md", agentDefinition},
		{"replace", "PUT", "/api/note?ns=alpha&path=Agents/Expert.md", agentDefinition},
		{"strip marker", "PUT", "/api/note?ns=alpha&path=Agents/Expert.md", "plain note"},
		{"append", "PATCH", "/api/note?ns=alpha&path=Agents/Expert.md", "change"},
		{"prepend", "PATCH", "/api/note?ns=alpha&path=Agents/Expert.md&position=top", "change"},
		{"delete", "DELETE", "/api/note?ns=alpha&path=Agents/Expert.md", ""},
		{"delete folder", "DELETE", "/api/note?ns=alpha&path=Agents", ""},
		{"move out", "POST", "/api/move?ns=alpha&from=Agents/Expert.md&to=Outside.md", ""},
		{"move folder", "POST", "/api/move?ns=alpha&from=Agents&to=Outside", ""},
		{"move in", "POST", "/api/move?ns=alpha&from=Staged.md&to=Agents/Staged.md", ""},
		{"case-only destination", "POST", "/api/move?ns=alpha&from=Agents/Case.md&to=agents/case.md", ""},
		{"folder in", "POST", "/api/move?ns=alpha&from=Staged&to=Agents/Staged", ""},
		{"copy", "POST", "/api/transfer", `{"mode":"copy","from":{"ns":"alpha","path":"Staged.md"},"to":{"ns":"alpha","path":"Agents/Copied.md"}}`},
		{"cross move", "POST", "/api/transfer", `{"mode":"move","from":{"ns":"alpha","path":"Agents/Expert.md"},"to":{"ns":"beta","path":"Outside.md"}}`},
		{"symlink edit", "PUT", "/api/note?ns=alpha&path=Shared/agent-link.md", "plain"},
		{"new marker via patch", "PATCH", "/api/note?ns=alpha&path=Agents/Plain.md&position=top", agentDefinition},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ts := newTestServer(t, true, withAgents)
			ts.grants.grants = append(ts.grants.grants, store.Grant{UserID: uidOwen, Namespace: "beta", Path: "/", Permission: "write"})
			seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
			seedAgent(t, ts, "alpha", "Staged.md", agentDefinition)
			seedAgent(t, ts, "alpha", "Staged/One.md", agentDefinition)
			seedAgent(t, ts, "alpha", "Agents/Plain.md", "plain")
			seedAgent(t, ts, "alpha", "Agents/Case.md", "ordinary note")
			seedAgent(t, ts, "alpha", "agents/case.md", strings.Replace(agentDefinition, "handle: Expert", "handle: CaseExpert", 1))
			os.Symlink("../Agents/Expert.md", filepath.Join(ts.root, "alpha", "Shared", "agent-link.md"))
			code, body := ts.do(jwtFor(t, uidOwen, "collaborator", nil), tt.method, tt.url, strings.NewReader(tt.body), "text/markdown")
			if code != 403 {
				t.Fatalf("must refuse writer: %d %s", code, body)
			}
			b, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Agents", "Expert.md"))
			if string(b) != agentDefinition {
				t.Fatal("changed protected definition")
			}
		})
	}
}

func TestAgentsUploadProtected(t *testing.T) {
	for _, existing := range []bool{false, true} {
		t.Run(map[bool]string{false: "create", true: "replace"}[existing], func(t *testing.T) {
			ts := newTestServer(t, true, withAgents)
			if existing {
				seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
			}
			var body bytes.Buffer
			mw := multipart.NewWriter(&body)
			part, _ := mw.CreateFormFile("file", "Expert.md")
			part.Write([]byte(agentDefinition))
			mw.Close()
			code, b := ts.do(jwtFor(t, uidOwen, "collaborator", nil), http.MethodPost, "/api/upload?ns=alpha&path=Agents/placeholder", &body, mw.FormDataContentType())
			if code != 403 {
				t.Fatalf("%d %s", code, b)
			}
		})
	}
}

type agentActivityRecorder struct{ calls atomic.Int32 }

func (a *agentActivityRecorder) Record(string, string, string, int, string) error {
	a.calls.Add(1)
	return nil
}
func TestAgentsUseConfiguredNoteHandler(t *testing.T) {
	recorder := &agentActivityRecorder{}
	ts := newTestServer(t, true, withAgents, func(c *contentRoutes, _ storage.Storage, _ *middleware.PermissionChecker) {
		c.note.SetActivity(recorder)
	})
	code, b := ts.do(jwtFor(t, uidAdele, "admin", nil), "POST", "/api/agents?ns=beta&path=Agents/Expert.md", strings.NewReader(agentDefinition), "")
	if code != 201 {
		t.Fatalf("%d %s", code, b)
	}
	if recorder.calls.Load() != 1 {
		t.Fatal("agent management skipped the configured attribution recorder")
	}
}

func TestAgentsManageWithoutGeneralNoteAccess(t *testing.T) {
	ts := newTestServer(t, true, withAgents)
	token := jwtFor(t, uidPat, "superadmin", nil)
	code, b := ts.do(token, "POST", "/api/agents?ns=beta&path=Agents/Expert.md", strings.NewReader(agentDefinition), "")
	if code != 201 {
		t.Fatalf("superadmin management without note grant: %d %s", code, b)
	}
	code, b = ts.do(token, "GET", "/api/agents?ns=beta", nil, "")
	if code != 200 || !strings.Contains(b, `"canManage":true`) {
		t.Fatalf("manage catalogue: %d %s", code, b)
	}
	code, b = ts.do(token, "GET", "/api/note?ns=beta&path=secret.md", nil, "")
	if code != 403 {
		t.Fatalf("must not grant general note access: %d %s", code, b)
	}
	seedAgent(t, ts, "beta", "Agents/ordinary.md", "ordinary note")
	code, b = ts.do(token, "PUT", "/api/agents?ns=beta&path=Agents/ordinary.md", strings.NewReader(agentDefinition), "")
	if code != 409 {
		t.Fatalf("must not overwrite ordinary notes via management: %d %s", code, b)
	}
	code, b = ts.do(jwtFor(t, uidOwen, "collaborator", nil), "POST", "/api/agents?ns=alpha&path=Agents/Other.md", strings.NewReader(agentDefinition), "")
	if code != 403 {
		t.Fatalf("writer cannot use management endpoint: %d %s", code, b)
	}
}

func TestAgentsRefuseExistingChatHandle(t *testing.T) {
	ts := newTestServer(t, true, withAgents)
	seedAgent(t, ts, "alpha", "Shared/room.md", "---\nmdnest-chat: true\n---\n\n#### Expert · 2026-11-28T00:00:00Z\n\nHello.\n")
	token := jwtFor(t, uidOwen, "superadmin", nil)
	code, b := ts.do(token, "POST", "/api/agents?ns=alpha&path=Agents/Expert.md", strings.NewReader(agentDefinition), "")
	if code != 409 {
		t.Fatalf("person's chat handle must be reserved: %d %s", code, b)
	}
	seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
	code, b = ts.do(token, "PUT", "/api/agents?ns=alpha&path=Agents/Expert.md", strings.NewReader(agentDefinition), "")
	if code != 200 {
		t.Fatalf("existing agent may keep its own posted handle: %d %s", code, b)
	}
}

func TestAgentsTaskBodyCannotTargetDefinition(t *testing.T) {
	ts := newTestServer(t, true, withAgents)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
	code, b := ts.do(jwtFor(t, uidOwen, "collaborator", nil), "POST", "/api/tasks?ns=alpha", strings.NewReader(`{"note":"Agents/Expert.md","title":"Change the prompt"}`), "application/json")
	if code != 403 {
		t.Fatalf("task body write bypass: %d %s", code, b)
	}
}

func TestAgentsCLIWriterRefused(t *testing.T) {
	if _, err := exec.LookPath("bash"); err != nil {
		t.Fatal("bash is required for CLI integration")
	}
	ts := newTestServer(t, true, withAgents)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
	seedAgent(t, ts, "alpha", "Staged.md", agentDefinition)
	home := t.TempDir()
	config := filepath.Join(home, ".config", "mdnest", "servers")
	if err := os.MkdirAll(config, 0700); err != nil {
		t.Fatal(err)
	}
	token := jwtFor(t, uidOwen, "collaborator", nil)
	os.WriteFile(filepath.Join(config, "local"), []byte("url="+ts.srv.URL+"\ntoken="+token+"\n"), 0600)
	cases := [][]string{
		{"create", "@local/alpha/Agents/New.md", "-"},
		{"write", "@local/alpha/Agents/Expert.md", "-"},
		{"edit", "@local/alpha/Agents/Expert.md", "Help with the project.", "Changed"},
		{"append", "@local/alpha/Agents/Expert.md", "Changed"},
		{"prepend", "@local/alpha/Agents/Expert.md", "Changed"},
		{"move", "@local/alpha/Agents/Expert.md", "@local/alpha/Outside.md"},
		{"copy", "@local/alpha/Staged.md", "@local/alpha/Agents/Copied.md"},
	}
	for _, args := range cases {
		t.Run(args[0], func(t *testing.T) {
			cmd := exec.Command("bash", append([]string{"../mdnest"}, args...)...)
			cmd.Env = append(os.Environ(), "HOME="+home, "MDNEST_AGENT_SKILLS=0", "NO_COLOR=1")
			cmd.Stdin = strings.NewReader(agentDefinition)
			output, err := cmd.CombinedOutput()
			if err == nil || !strings.Contains(string(output), "403") {
				t.Fatalf("CLI did not surface refusal: %v %s", err, output)
			}
		})
	}
	for _, args := range [][]string{{"agent", "list", "@local/alpha"}, {"agent", "show", "@local/alpha", "Expert"}} {
		cmd := exec.Command("bash", append([]string{"../mdnest"}, args...)...)
		cmd.Env = append(os.Environ(), "HOME="+home, "MDNEST_AGENT_SKILLS=0")
		output, err := cmd.CombinedOutput()
		if err != nil || !strings.Contains(string(output), "Expert") {
			t.Fatalf("CLI catalogue: %v %s", err, output)
		}
	}
}

func TestAgentsSingleOwnerAndNamespaceAdmin(t *testing.T) {
	for _, multi := range []bool{false, true} {
		ts := newTestServer(t, multi, withAgents)
		token := jwtFor(t, 0, "", nil)
		ns := "alpha"
		if multi {
			token = jwtFor(t, uidAdele, "admin", nil)
			ns = "beta"
		}
		code, b := ts.do(token, "POST", "/api/note?ns="+ns+"&path=Agents/Expert.md", strings.NewReader(agentDefinition), "")
		if code != 201 {
			t.Fatalf("owner/admin create: %d %s", code, b)
		}
		code, b = ts.do(token, "POST", "/api/note?ns="+ns+"&path=Agents/Other.md", strings.NewReader(agentDefinition), "")
		if code != 409 {
			t.Fatalf("duplicate handle: %d %s", code, b)
		}
	}
}
