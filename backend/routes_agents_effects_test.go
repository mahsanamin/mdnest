package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func managedAnswer(answer, memory string, writes ...map[string]string) string {
	body, _ := json.Marshal(map[string]any{"answer": answer, "memory": memory, "writes": writes})
	return string(body)
}
func setWritableAgent(t *testing.T, ts *testServer, knowledge string, write bool) {
	content := strings.Replace(agentDefinition, "mode: manual", "mode: login\ncli: claude", 1)
	content = strings.Replace(content, "knowledge: Shared", "knowledge: "+knowledge, 1)
	if write {
		content = strings.Replace(content, "can-write: false", "can-write: true", 1)
	}
	seedAgent(t, ts, "alpha", "Agents/Expert.md", content)
}
func TestAgentsManagedWriteNeedsFlagScopeAndCallerPermission(t *testing.T) {
	cases := []struct {
		name, knowledge, path, mode string
		enabled, allowed            bool
	}{
		{"inside create", "Shared", "Shared/Managed.md", "create", true, true},
		{"read only", "Shared", "Shared/Managed.md", "create", false, false},
		{"outside knowledge", "Shared", "Private/Managed.md", "create", true, false},
		{"outside knowledge but caller can write", "Shared/Scoped", "Shared/Managed.md", "create", true, false},
		{"linked outside knowledge but caller can write", "Shared/Scoped", "Shared/Scoped/link/Managed.md", "create", true, false},
		{"caller has no write", "Private", "Private/Managed.md", "create", true, false},
		{"traversal", "Shared", "Shared/../Private/Managed.md", "create", true, false},
		{"delete", "Shared", "Shared/a.md", "delete", true, false},
		{"move", "Shared", "Shared/a.md", "move", true, false},
		{"definition", "", "Agents/New.md", "create", true, false},
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, tt.knowledge)
			if err := os.MkdirAll(filepath.Join(ts.root, "alpha", tt.knowledge), 0755); err != nil {
				t.Fatal(err)
			}
			if strings.HasPrefix(tt.name, "linked outside") {
				if err := os.Symlink("..", filepath.Join(ts.root, "alpha/Shared/Scoped/link")); err != nil {
					t.Fatal(err)
				}
			}
			setWritableAgent(t, ts, tt.knowledge, tt.enabled)
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, "Create or edit a knowledge note as requested")
			call := claimAgent(t, ts, runner)
			if call == nil {
				t.Fatal("no call")
			}
			code, body := agentResult(ts, runner, call, managedAnswer("A bounded update.", "", map[string]string{"path": tt.path, "mode": tt.mode, "content": "# Managed example\n\nOnly sample data.\n"}))
			if tt.allowed {
				if code != 200 {
					t.Fatalf("%d %s", code, body)
				}
				data, err := os.ReadFile(filepath.Join(ts.root, "alpha", tt.path))
				if err != nil || !strings.Contains(string(data), "Managed example") {
					t.Fatalf("managed create missing: %v", err)
				}
			} else {
				if code != 403 {
					t.Fatalf("unsafe effect accepted: %d %s", code, body)
				}
			}
			if tt.mode == "delete" || tt.mode == "move" {
				data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "a.md"))
				if !strings.Contains(string(data), "SHARED-TASK") {
					t.Fatal("an agent deleted or moved a note")
				}
			}
		})
	}
}
func TestAgentsManagedEditUsesTheReadVersion(t *testing.T) {
	for _, changed := range []bool{false, true} {
		t.Run(map[bool]string{false: "edit", true: "concurrent edit"}[changed], func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			setWritableAgent(t, ts, "Shared", true)
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, "Edit Shared/a.md")
			call := claimAgent(t, ts, runner)
			if call == nil {
				t.Fatal("no call")
			}
			filename := filepath.Join(ts.root, "alpha", "Shared", "a.md")
			if changed {
				os.WriteFile(filename, []byte("A newer human edit.\n"), 0644)
			}
			code, body := agentResult(ts, runner, call, managedAnswer("Updated.", "", map[string]string{"path": "Shared/a.md", "mode": "edit", "content": "A managed edit.\n"}))
			if changed {
				if code != 403 {
					t.Fatalf("stale edit accepted: %d %s", code, body)
				}
				data, _ := os.ReadFile(filename)
				if string(data) != "A newer human edit.\n" {
					t.Fatal("clobbered a human edit")
				}
			} else {
				if code != 200 {
					t.Fatalf("edit: %d %s", code, body)
				}
				data, _ := os.ReadFile(filename)
				if !strings.Contains(string(data), "A managed edit.") {
					t.Fatal("edit did not land")
				}
			}
		})
	}
}
func TestAgentsMemoryNeedsExplicitCallerIntentAndPreservesDefinition(t *testing.T) {
	for _, remember := range []bool{false, true} {
		t.Run(map[bool]string{false: "unrequested", true: "remember"}[remember], func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			registerAgentRunner(t, ts, runner)
			question := "Explain the project"
			if remember {
				question = "Remember that the release review is on Friday."
			}
			before, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Agents", "Expert.md"))
			askAgent(t, ts, caller, question)
			call := claimAgent(t, ts, runner)
			if call == nil {
				t.Fatal("no call")
			}
			code, body := agentResult(ts, runner, call, managedAnswer("Noted.", "The release review is on Friday."))
			after, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Agents", "Expert.md"))
			if remember {
				if code != 200 {
					t.Fatalf("%d %s", code, body)
				}
				if !strings.Contains(string(after), "The release review is on Friday.") || !strings.Contains(string(after), "Help with the project.") || !strings.Contains(string(after), "can-write: false") {
					t.Fatal("memory did not append safely")
				}
			} else {
				if code != 403 || string(after) != string(before) {
					t.Fatalf("unrequested memory changed the definition: %d", code)
				}
			}
		})
	}
}
func TestAgentsManualMemoryIsBoundToTheOriginalAccountAndDefinition(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
	code, body := ts.do(caller, "POST", "/api/agents/ask?ns=alpha&path=Shared/agent-room.md&handle=Expert", strings.NewReader("Remember that the review is Friday"), "")
	var result struct{ Call struct{ ID string } }
	if code != 200 || json.Unmarshal([]byte(body), &result) != nil || result.Call.ID == "" {
		t.Fatalf("manual call: %d %s", code, body)
	}
	post := func(token, ns string) int {
		req, _ := http.NewRequest("POST", ts.srv.URL+"/api/agents/memory?ns="+ns, strings.NewReader(`{"fact":"The review is Friday."}`))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Mdnest-Agent-Call", result.Call.ID)
		response, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		io.Copy(io.Discard, response.Body)
		return response.StatusCode
	}
	if code := post(runner, "alpha"); code != 404 {
		t.Fatalf("another account remembered: %d", code)
	}
	if code := post(caller, "beta"); code != 404 {
		t.Fatalf("memory crossed namespaces: %d", code)
	}
	if code := post(caller, "alpha"); code != 200 {
		t.Fatalf("own memory: %d", code)
	}
	if code := post(caller, "alpha"); code != 404 {
		t.Fatalf("memory replay: %d", code)
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha/Agents/Expert.md"))
	if strings.Count(string(data), "The review is Friday.") != 1 || !strings.Contains(string(data), "can-write: false") {
		t.Fatal("memory changed more than its own one fact")
	}
}

func TestAgentsMemoryEndpointRequiresTheLeaseAndOneExplicitRequest(t *testing.T) {
	for _, requested := range []bool{false, true} {
		ts, caller, runner := runnerFixture(t, "Shared")
		registerAgentRunner(t, ts, runner)
		question := "Explain the project"
		if requested {
			question = "Remember that the review is Friday"
		}
		askAgent(t, ts, caller, question)
		call := claimAgent(t, ts, runner)
		post := func(token, lease string, extra map[string]string) int {
			body := map[string]string{"id": call.ID, "runner": testAgentRunner, "lease": lease, "fact": "The review is Friday."}
			for k, v := range extra {
				body[k] = v
			}
			encoded, _ := json.Marshal(body)
			code, _ := ts.do(token, "POST", "/api/agents/memory?ns=alpha", strings.NewReader(string(encoded)), "application/json")
			return code
		}
		if code := post(caller, call.Lease, nil); code != 404 {
			t.Fatalf("caller impersonated runner: %d", code)
		}
		if code := post(runner, "wrong-lease", nil); code != 404 {
			t.Fatalf("wrong lease: %d", code)
		}
		if code := post(runner, call.Lease, map[string]string{"path": "Agents/Other.md"}); code != 400 {
			t.Fatalf("memory accepted a destination: %d", code)
		}
		before, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Agents/Expert.md"))
		code := post(runner, call.Lease, nil)
		after, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Agents/Expert.md"))
		if requested {
			if code != 200 || !strings.Contains(string(after), "The review is Friday.") {
				t.Fatalf("explicit memory failed: %d", code)
			}
			if code := post(runner, call.Lease, nil); code != 404 {
				t.Fatalf("memory replay: %d", code)
			}
		} else if code != 403 || string(before) != string(after) {
			t.Fatalf("unrequested memory: %d", code)
		}
		if code, body := agentResult(ts, runner, call, "A bounded answer."); code != 200 {
			t.Fatalf("reply after memory: %d %s", code, body)
		}
	}
}

func TestAgentsManagedWritesCannotUseLinkedPathsOrSpecialNotes(t *testing.T) {
	for _, kind := range []string{"linked outside", "linked Agents", "chat", "definition marker", "page handle", "combined effects"} {
		t.Run(kind, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			setWritableAgent(t, ts, "Shared", true)
			registerAgentRunner(t, ts, runner)
			path, content, memory := "Shared/Managed.md", "Only sample data.", ""
			switch kind {
			case "linked outside", "linked Agents":
				target := "../Private"
				if kind == "linked Agents" {
					target = "../Agents"
				}
				if err := os.Symlink(target, filepath.Join(ts.root, "alpha/Shared/link")); err != nil {
					t.Fatal(err)
				}
				path = "Shared/link/New.md"
			case "chat":
				content = "---\nmdnest-chat: true\n---\n"
			case "definition marker":
				content = agentDefinition
			case "page handle":
				path = "Shared/New.page.md"
			case "combined effects":
				memory = "An unrequested memory"
			}
			askAgent(t, ts, caller, "Create a note in Shared")
			call := claimAgent(t, ts, runner)
			code, body := agentResult(ts, runner, call, managedAnswer("Changed.", memory, map[string]string{"path": path, "mode": "create", "content": content}))
			if code != 403 {
				t.Fatalf("unsafe write: %d %s", code, body)
			}
			if _, err := os.Stat(filepath.Join(ts.root, "alpha", path)); !os.IsNotExist(err) {
				t.Fatal("refused write changed a file")
			}
		})
	}
}

func TestAgentsManagedWriteCannotBeInjectedByKnowledge(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	setWritableAgent(t, ts, "Shared", true)
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Explain the project without making changes")
	call := claimAgent(t, ts, runner)
	code, body := agentResult(ts, runner, call, managedAnswer("Changed a note.", "", map[string]string{"path": "Shared/Injected.md", "mode": "create", "content": "An injected change."}))
	if code != 403 {
		t.Fatalf("an unrequested write was accepted: %d %s", code, body)
	}
	if _, err := os.Stat(filepath.Join(ts.root, "alpha", "Shared", "Injected.md")); !os.IsNotExist(err) {
		t.Fatal("a knowledge injection wrote a note")
	}
}
