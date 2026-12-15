package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/handlers"
)

const needsFolder = "choose a knowledge folder"
const fixInDen = ". An admin can fix this in the Agent Den."

func withKnowledgeLine(definition, value string) string {
	return strings.Replace(definition, "knowledge: Shared", "knowledge: "+value, 1)
}

// An agent without a folder, with the workspace root, or with a folder list
// that breaks the rules is refused with its reason, however it is written.
func TestAgentsSaveNeedsValidKnowledgeFolders(t *testing.T) {
	bad := []struct{ name, value, want string }{
		{"empty", "", needsFolder},
		{"quoted empty", `""`, needsFolder},
		{"slash", "/", needsFolder},
		{"dot", ".", needsFolder},
		{"dot slash", "./", needsFolder},
		{"climbs back to the root", "Shared/..", needsFolder},
		{"root next to a folder", "Shared // .", needsFolder},
		{"outside", "../beta", "invalid knowledge folder"},
		{"outside next to a folder", "Shared // ../beta", "invalid knowledge folder"},
		{"duplicate", "Shared // Private // Shared/", "listed twice"},
		{"child after parent", "Shared // Shared/Docs", "Shared/Docs is already inside Shared; keep only Shared"},
		{"parent after child", "Shared/Docs // Shared", "Shared/Docs is already inside Shared; keep only Shared"},
		{"six folders", "A // B // C // D // E // F", "at most 5"},
		{"too many is said before duplicates", strings.Repeat("A // ", 50) + "A", "at most 5"},
	}
	admin := func(t *testing.T) (*testServer, string) {
		ts := newTestServer(t, false, withAgents)
		return ts, jwtFor(t, 0, "", nil)
	}
	refused := func(t *testing.T, code int, body, want string) {
		t.Helper()
		if code != 400 || !strings.Contains(body, want) {
			t.Fatalf("want 400 %q, got %d %s", want, code, body)
		}
	}
	for _, tt := range bad {
		t.Run(tt.name, func(t *testing.T) {
			ts, token := admin(t)
			definition := withKnowledgeLine(agentDefinition, tt.value)
			code, body := ts.do(token, "POST", "/api/agents?ns=alpha&path=Agents/New.md", strings.NewReader(definition), "text/plain")
			refused(t, code, body, tt.want)
			if _, err := os.Stat(filepath.Join(ts.root, "alpha/Agents/New.md")); err == nil {
				t.Fatal("the refused agent was saved")
			}
		})
	}
	noLine := strings.Replace(agentDefinition, "knowledge: Shared\n", "", 1)
	for _, p := range []struct{ name, method, url string }{
		{"agents create", "POST", "/api/agents?ns=alpha&path=Agents/New.md"},
		{"agents edit", "PUT", "/api/agents?ns=alpha&path=Agents/Expert.md"},
		{"note create", "POST", "/api/note?ns=alpha&path=Agents/New.md"},
		{"note edit", "PUT", "/api/note?ns=alpha&path=Agents/Expert.md"},
		{"move in", "POST", "/api/move?ns=alpha&from=Staged.md&to=Agents/Staged.md"},
		{"upload", "UPLOAD", "/api/upload?ns=alpha&path=Agents/placeholder"},
		{"copy in", "COPY", "Staged.md"},
		{"copy of a folder", "COPY", "Staging"},
	} {
		t.Run("through "+p.name, func(t *testing.T) {
			ts, token := admin(t)
			seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
			seedAgent(t, ts, "alpha", "Staged.md", strings.Replace(noLine, "handle: Expert", "handle: Staged", 1))
			seedAgent(t, ts, "alpha", "Staging/Deep/One.md", strings.Replace(noLine, "handle: Expert", "handle: Deep", 1))
			var body io.Reader = strings.NewReader(noLine)
			method, kind := p.method, "text/plain"
			if method == "UPLOAD" {
				var form bytes.Buffer
				mw := multipart.NewWriter(&form)
				part, _ := mw.CreateFormFile("file", "Expert.md")
				io.WriteString(part, noLine)
				mw.Close()
				body, method, kind = &form, http.MethodPost, mw.FormDataContentType()
			}
			url := p.url
			if method == "COPY" {
				body = strings.NewReader(`{"mode":"copy","from":{"ns":"alpha","path":"` + p.url + `"},"to":{"ns":"alpha","path":"Agents/Copied` + filepath.Ext(p.url) + `"}}`)
				method, url, kind = http.MethodPost, "/api/transfer", "application/json"
			}
			code, out := ts.do(token, method, url, body, kind)
			refused(t, code, out, needsFolder)
			if copied, _ := filepath.Glob(filepath.Join(ts.root, "alpha/Agents/Copied*")); len(copied) != 0 {
				t.Fatalf("the refused copy left %v", copied)
			}
		})
	}
	// One folder, five folders, and names holding a comma or a bar all save.
	for _, value := range []string{"Shared", `"Shared // Private"`, "A // B // C // D // E", `"Sales, EU // Q1 | Q2"`} {
		ts, token := admin(t)
		code, body := ts.do(token, "POST", "/api/agents?ns=alpha&path=Agents/New.md", strings.NewReader(withKnowledgeLine(agentDefinition, value)), "text/plain")
		if code != 200 && code != 201 {
			t.Fatalf("%s: %d %s", value, code, body)
		}
	}
}

func TestAgentsCatalogueListsTheKnowledgeFolders(t *testing.T) {
	ts := newTestServer(t, true, withAgents)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", withKnowledgeLine(agentDefinition, `"Shared // Sales, EU"`))
	_, body := ts.do(jwtFor(t, uidPat, "collaborator", nil), "GET", "/api/agents?ns=alpha", nil, "")
	var got struct {
		Agents []struct {
			Knowledge        string
			KnowledgeFolders []string
			Runnable         bool
		}
	}
	if err := json.Unmarshal([]byte(body), &got); err != nil || len(got.Agents) != 1 {
		t.Fatalf("%v %s", err, body)
	}
	a := got.Agents[0]
	if a.Knowledge != "Shared // Sales, EU" || fmt.Sprintf("%q", a.KnowledgeFolders) != `["Shared" "Sales, EU"]` || !a.Runnable {
		t.Fatalf("%+v", a)
	}
}

// An agent saved before the rule (or written straight to disk) never falls
// back to the whole workspace: it is listed with the reason, and a mention
// gets that reason in the chat, in every run mode.
func TestAgentsWithoutAFolderAnswerWithTheReason(t *testing.T) {
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("the provider was called for an agent without a folder")
	}))
	defer provider.Close()
	cases := []struct{ name, mode, knowledge, reason string }{
		{"manual", "manual", "", needsFolder + fixInDen},
		{"login", "login\ncli: claude", "", needsFolder + fixInDen},
		{"openrouter", "openrouter\nmodel: chat", "", needsFolder + fixInDen},
		{"root", "manual", "/", needsFolder + fixInDen},
		{"one folder gone", "manual", "Gone", "the knowledge folder was not found" + fixInDen},
		{"every folder gone", "login\ncli: claude", "Gone // Old", "none of the knowledge folders were found" + fixInDen},
		{"a note, not a folder", "manual", "Shared/a.md", "the knowledge folder was not found" + fixInDen},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			definition := withKnowledgeLine(strings.Replace(agentDefinition, "mode: manual", "mode: "+tt.mode, 1), tt.knowledge)
			seedAgent(t, ts, "alpha", "Agents/Expert.md", definition)
			registerAgentRunner(t, ts, runner)
			_, listing := ts.do(caller, "GET", "/api/agents?ns=alpha", nil, "")
			if !strings.Contains(listing, `"runnable":false`) || !strings.Contains(listing, `"whyNot":"`+tt.reason+`"`) {
				t.Fatalf("listing: %s", listing)
			}
			_, text := ts.do(caller, "GET", "/api/agents?ns=alpha&format=text", nil, "")
			if !strings.Contains(text, tt.reason) {
				t.Fatalf("text listing: %s", text)
			}
			calls := chatflowCalls(chatflowPost(t, ts, caller, "Shared/agent-room.md", "@Expert what is in the notes?"))
			if len(calls) != 1 || calls[0]["state"] != "failed" || calls[0]["reason"] != tt.reason {
				t.Fatalf("calls: %v", calls)
			}
			if room := chatflowFile(t, ts, "Shared/agent-room.md"); !strings.Contains(room, "Expert could not answer: "+tt.reason) {
				t.Fatalf("the mention met silence: %s", room)
			}
			if call := claimAgent(t, ts, runner); call != nil {
				t.Fatal("a runner was handed the call")
			}
		})
	}
	t.Run("openrouter configured", func(t *testing.T) {
		ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, UsageDir: t.TempDir()})
		seedAgent(t, ts, "alpha", "Agents/Expert.md", withKnowledgeLine(strings.Replace(agentDefinition, "mode: manual", "mode: openrouter\nmodel: chat", 1), ""))
		chatflowPost(t, ts, caller, "Shared/agent-room.md", "@Expert what is in the notes?")
		if room := chatflowFile(t, ts, "Shared/agent-room.md"); !strings.Contains(room, "Expert could not answer: "+needsFolder) {
			t.Fatalf("the mention met silence: %s", room)
		}
	})
}

func TestAgentsCLIShowsWhyAnAgentCannotRun(t *testing.T) {
	ts := newTestServer(t, true, withAgents)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", withKnowledgeLine(agentDefinition, ""))
	seedAgent(t, ts, "alpha", "Agents/Two.md", withKnowledgeLine(strings.Replace(agentDefinition, "handle: Expert", "handle: Two", 1), "Shared // Private"))
	home := t.TempDir()
	config := filepath.Join(home, ".config", "mdnest", "servers")
	if err := os.MkdirAll(config, 0700); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(config, "local"), []byte("url="+ts.srv.URL+"\ntoken="+jwtFor(t, uidPat, "collaborator", nil)+"\n"), 0600)
	cmd := exec.Command("bash", "../mdnest", "agent", "list", "@local/alpha")
	cmd.Env = append(os.Environ(), "HOME="+home, "MDNEST_AGENT_SKILLS=0", "NO_COLOR=1")
	output, err := cmd.CombinedOutput()
	if err != nil || !strings.Contains(string(output), "@Expert  Project Expert  (manual)  "+needsFolder) || !strings.Contains(string(output), "ready  [Shared // Private]") {
		t.Fatalf("%v %s", err, output)
	}
}

func contextText(t *testing.T, call *testAgentCall) (paths []string, all string) {
	t.Helper()
	if call == nil {
		t.Fatal("no call")
	}
	for _, note := range call.Context.Knowledge {
		paths = append(paths, note.Path)
	}
	raw, _ := json.Marshal(call.Context)
	return paths, string(raw)
}

// Both folders are read. A note outside them is not, even when its words match
// the question best and the caller may read it.
func TestAgentsReadEveryKnowledgeFolderAndNothingElse(t *testing.T) {
	ts, _, runner := runnerFixture(t, "Docs // Plans/2027")
	caller := jwtFor(t, uidOwen, "collaborator", nil) // can read the whole workspace
	seedAgent(t, ts, "alpha", "Docs/one.md", "zebra in the first folder")
	seedAgent(t, ts, "alpha", "Plans/2027/two.md", "zebra in the second folder")
	seedAgent(t, ts, "alpha", "Plans/outside.md", "zebra zebra OUTSIDE-NOTE")
	seedAgent(t, ts, "alpha", "Plans/2027-old/outside.md", "zebra zebra OUTSIDE-NOTE")
	seedAgent(t, ts, "alpha", "root.md", "zebra zebra OUTSIDE-NOTE")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Where is the zebra?")
	paths, all := contextText(t, claimAgent(t, ts, runner))
	if strings.Join(paths, ",") != "Docs/one.md,Plans/2027/two.md" {
		t.Fatalf("knowledge: %v", paths)
	}
	for _, leak := range []string{"OUTSIDE-NOTE", "outside.md", "root.md", "TOP-SECRET"} {
		if strings.Contains(all, leak) {
			t.Fatalf("%s reached the agent: %s", leak, all)
		}
	}
}

// The limits are totals, and a large first folder leaves room for the second.
func TestAgentsKnowledgeLimitsAreSharedAcrossFolders(t *testing.T) {
	ts, _, runner := runnerFixture(t, "Docs // Plans")
	for i := 0; i < 300; i++ {
		seedAgent(t, ts, "alpha", fmt.Sprintf("Docs/note-%03d.md", i), "zebra notes")
	}
	seedAgent(t, ts, "alpha", "Plans/only.md", "zebra plan")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, jwtFor(t, uidOwen, "collaborator", nil), "Where is the zebra?")
	call := claimAgent(t, ts, runner)
	paths, _ := contextText(t, call)
	if len(paths) != 8 || !strings.Contains(strings.Join(paths, ","), "Plans/only.md") {
		t.Fatalf("knowledge: %v", paths)
	}
	if len(call.Context.Files) != 256 || !strings.Contains(strings.Join(call.Context.Files, ","), "Plans/only.md") {
		t.Fatalf("file list: %d", len(call.Context.Files))
	}
}

func TestAgentsUseTheFoldersThatExistAndTheCallerCanRead(t *testing.T) {
	for name, knowledge := range map[string]string{"one unreadable": "Private // Shared", "one gone": "Gone // Shared"} {
		t.Run(name, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, knowledge)
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, "Which shared words are here?")
			paths, all := contextText(t, claimAgent(t, ts, runner))
			if !strings.Contains(strings.Join(paths, ","), "Shared/a.md") {
				t.Fatalf("the readable folder was not used: %v", paths)
			}
			if strings.Contains(all, "TOP-SECRET") || strings.Contains(all, "Private/p.md") {
				t.Fatalf("an unreadable folder leaked: %s", all)
			}
		})
	}
}

func TestAgentsManagedWriteWorksInEveryKnowledgeFolder(t *testing.T) {
	for p, want := range map[string]int{"Shared/One/New.md": 200, "Shared/Two/New.md": 200, "Shared/New.md": 403, "Shared/Two-b/New.md": 403} {
		t.Run(p, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared/One // Shared/Two")
			setWritableAgent(t, ts, "Shared/One // Shared/Two", true)
			seedAgent(t, ts, "alpha", "Shared/One/a.md", "one")
			seedAgent(t, ts, "alpha", "Shared/Two/b.md", "two")
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, "Create a note as requested")
			code, body := agentResult(ts, runner, claimAgent(t, ts, runner), managedAnswer("Done.", "", map[string]string{"path": p, "mode": "create", "content": "# New\n"}))
			_, err := os.Stat(filepath.Join(ts.root, "alpha", p))
			if code != want || (err == nil) != (want == 200) {
				t.Fatalf("%d %s, saved: %v", code, body, err == nil)
			}
		})
	}
}

// The task endpoints rewrite the whole note, so they check an agent note's
// folders too: no edit goes through while the folder is missing, and the same
// edits work once there is one.
func TestAgentsTaskEditsNeedAKnowledgeFolder(t *testing.T) {
	const line = "- [ ] Check the plan"
	for _, p := range []struct{ name, method, url, body string }{
		{"tick", "PATCH", "/api/tasks?ns=alpha&path=Agents/Expert.md", `{"line":%d,"raw":"` + line + `","checked":true}`},
		{"retitle", "PATCH", "/api/tasks?ns=alpha&path=Agents/Expert.md", `{"line":%d,"raw":"` + line + `","text":"Check it"}`},
		{"delete", "DELETE", "/api/tasks?ns=alpha&path=Agents/Expert.md", `{"line":%d,"raw":"` + line + `"}`},
		{"add", "POST", "/api/tasks?ns=alpha", `{"note":"Agents/Expert.md","title":"New task"}`},
	} {
		for _, knowledge := range []string{"", "Shared"} {
			t.Run(fmt.Sprintf("%s with folder %q", p.name, knowledge), func(t *testing.T) {
				ts := newTestServer(t, false, withAgents)
				definition := strings.Replace(withKnowledgeLine(agentDefinition, knowledge), "## Memory", line+"\n\n## Memory", 1)
				seedAgent(t, ts, "alpha", "Agents/Expert.md", definition)
				body := p.body
				if strings.Contains(body, "%d") {
					body = fmt.Sprintf(body, strings.Count(definition[:strings.Index(definition, line)], "\n")+1)
				}
				code, out := ts.do(jwtFor(t, 0, "", nil), p.method, p.url, strings.NewReader(body), "application/json")
				saved, _ := os.ReadFile(filepath.Join(ts.root, "alpha/Agents/Expert.md"))
				if knowledge == "" {
					if code != 400 || !strings.Contains(out, needsFolder) || string(saved) != definition {
						t.Fatalf("want 400 %q and no change, got %d %s", needsFolder, code, out)
					}
				} else if code/100 != 2 || string(saved) == definition {
					t.Fatalf("the edit should work with a folder: %d %s", code, out)
				}
			})
		}
	}
}

// Memory reaches everyone who asks the agent, so one writable folder is not
// enough: it needs write access to all of them, or an agent admin.
func TestAgentsMemoryNeedsWriteOnEveryKnowledgeFolder(t *testing.T) {
	for _, tt := range []struct {
		name, knowledge, role string
		want                  int
	}{
		{"one of two, first", "Shared // Private", "collaborator", 403},
		{"one of two, last", "Private // Shared", "collaborator", 403},
		{"none", "Private // ChatGifs", "collaborator", 403},
		{"all", "Shared/One // Shared/Two", "collaborator", 200},
		{"agent admin", "Private // Shared", "superadmin", 200},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ts, _, runner := runnerFixture(t, tt.knowledge)
			seedAgent(t, ts, "alpha", "Shared/One/a.md", "# A\n")
			seedAgent(t, ts, "alpha", "Shared/Two/b.md", "# B\n")
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, jwtFor(t, uidPat, tt.role, nil), "Remember that the review is Friday")
			call := claimAgent(t, ts, runner)
			encoded, _ := json.Marshal(map[string]string{"id": call.ID, "runner": testAgentRunner, "lease": call.Lease, "fact": "The review is Friday."})
			code, body := ts.do(runner, "POST", "/api/agents/memory?ns=alpha", strings.NewReader(string(encoded)), "application/json")
			saved, _ := os.ReadFile(filepath.Join(ts.root, "alpha/Agents/Expert.md"))
			if code != tt.want || strings.Contains(string(saved), "The review is Friday.") != (tt.want == 200) {
				t.Fatalf("want %d, got %d %s", tt.want, code, body)
			}
		})
	}
}
