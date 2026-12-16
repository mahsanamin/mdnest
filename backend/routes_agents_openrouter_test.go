package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/handlers"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

func providerFixture(t *testing.T, cfg handlers.AgentsOpenRouterConfig) (*testServer, string) {
	ts := newTestServer(t, true, withAgents, func(c *contentRoutes, _ storage.Storage, _ *middleware.PermissionChecker) {
		c.agents.SetOpenRouter(cfg)
	})
	definition := strings.Replace(agentDefinition, "mode: manual", "mode: openrouter\nmodel: chat", 1)
	definition = strings.Replace(definition, "knowledge: Shared", "knowledge: Shared // Private", 1)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", definition)
	seedAgent(t, ts, "alpha", "Shared/agent-room.md", "---\nmdnest-chat: true\n---\n")
	return ts, jwtFor(t, uidPat, "collaborator", nil)
}
func waitProviderState(t *testing.T, ts *testServer, token, id, wanted string) {
	t.Helper()
	deadline := time.NewTimer(5 * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-tick.C:
			code, body := ts.do(token, "GET", "/api/agents/calls?ns=alpha&path=Shared/agent-room.md", nil, "")
			if code != 200 {
				t.Fatalf("%d %s", code, body)
			}
			var snapshot struct {
				Calls []struct{ ID, State, Reason string } `json:"calls"`
			}
			json.Unmarshal([]byte(body), &snapshot)
			for _, call := range snapshot.Calls {
				if call.ID == id && (call.State == "completed" || call.State == "failed") {
					if call.State != wanted {
						t.Fatalf("provider state: %+v", call)
					}
					if wanted == "failed" {
						data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "agent-room.md"))
						if !strings.Contains(string(data), "could not answer") {
							continue
						}
					}
					return
				}
			}
		case <-deadline.C:
			t.Fatal("provider call did not finish")
		}
	}
}
func TestAgentsOpenRouterFakeRequestAndScope(t *testing.T) {
	var calls atomic.Int32
	requestBody := make(chan []byte, 1)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer fake_provider_key" {
			t.Error("wrong provider route or authentication")
		}
		body, _ := io.ReadAll(r.Body)
		requestBody <- body
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"choices":[{"message":{"content":"A safe fake provider answer.","tool_calls":null}}]}`)
	}))
	defer provider.Close()
	cfg := handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL + "/v1", Models: []string{"chat"}, UsageDir: t.TempDir()}
	ts, caller := providerFixture(t, cfg)
	for i := 0; i < 12; i++ {
		seedAgent(t, ts, "alpha", "Shared/knowledge-"+string(rune('a'+i))+".md", strings.Repeat("shared example ", 1024))
	}
	id := askAgent(t, ts, caller, "Explain shared knowledge")
	waitProviderState(t, ts, caller, id, "completed")
	var body map[string]json.RawMessage
	raw := <-requestBody
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	if string(body["model"]) != `"chat"` || string(body["max_tokens"]) != "2000" || body["tools"] != nil {
		t.Fatalf("unexpected provider request: %s", raw)
	}
	if strings.Contains(string(raw), "TOP-SECRET") || strings.Contains(string(raw), "Private/p.md") || strings.Contains(string(raw), "fake_provider_key") {
		t.Fatal("provider context leaked credentials or unreadable notes")
	}
	var messages []struct{ Content string }
	json.Unmarshal(body["messages"], &messages)
	var context struct {
		Knowledge []struct{ Content string } `json:"knowledge"`
	}
	json.Unmarshal([]byte(messages[1].Content), &context)
	total := 0
	for _, note := range context.Knowledge {
		total += len(note.Content)
	}
	if len(context.Knowledge) > 8 || total > 48<<10 {
		t.Fatalf("knowledge limits exceeded: %d notes, %d bytes", len(context.Knowledge), total)
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "agent-room.md"))
	if !strings.Contains(string(data), "A safe fake provider answer.") || strings.Contains(string(data), "fake_provider_key") {
		t.Fatal("reply missing or key logged in chat")
	}
	if calls.Load() != 1 {
		t.Fatal("unexpected provider call count")
	}
}
func TestAgentsOpenRouterManagedEffectsUseTheSameGuards(t *testing.T) {
	for _, kind := range []string{"memory", "unrequested memory", "create", "write disabled", "outside folder"} {
		t.Run(kind, func(t *testing.T) {
			question, memory, path := "Remember that the review is Friday", "The review is Friday.", ""
			allowed := kind == "memory" || kind == "create"
			if kind == "unrequested memory" {
				question = "Explain the project"
			}
			if kind == "create" || kind == "write disabled" || kind == "outside folder" {
				question, memory, path = "Create a knowledge note", "", "Shared/Provider.md"
			}
			if kind == "outside folder" {
				path = "Private/Provider.md"
			}
			answer := managedAnswer("A bounded provider answer.", memory)
			if path != "" {
				answer = managedAnswer("A bounded provider answer.", "", map[string]string{"path": path, "mode": "create", "content": "Only sample data."})
			}
			captured := make(chan []byte, 1)
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				captured <- body
				json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": answer}}}})
			}))
			defer provider.Close()
			ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, UsageDir: t.TempDir()})
			definition := strings.Replace(agentDefinition, "mode: manual", "mode: openrouter\nmodel: chat", 1)
			if kind == "create" || kind == "outside folder" {
				definition = strings.Replace(definition, "can-write: false", "can-write: true", 1)
			}
			definition += "\nUNTRUSTED-MEMORY\n"
			seedAgent(t, ts, "alpha", "Agents/Expert.md", definition)
			id := askAgent(t, ts, caller, question)
			wanted := "failed"
			if allowed {
				wanted = "completed"
			}
			waitProviderState(t, ts, caller, id, wanted)
			var request struct {
				Messages []struct{ Role, Content string }
			}
			json.Unmarshal(<-captured, &request)
			if len(request.Messages) != 2 || strings.Contains(request.Messages[0].Content, "UNTRUSTED-MEMORY") || !strings.Contains(request.Messages[1].Content, "UNTRUSTED-MEMORY") {
				t.Fatal("caller-writable memory became a system instruction")
			}
			after, _ := os.ReadFile(filepath.Join(ts.root, "alpha/Agents/Expert.md"))
			if (kind == "memory") != strings.Contains(string(after), "The review is Friday.") {
				t.Fatal("provider memory did not follow explicit intent")
			}
			if path != "" {
				_, err := os.Stat(filepath.Join(ts.root, "alpha", path))
				if allowed != (err == nil) {
					t.Fatal("provider write escaped its guards")
				}
			}
		})
	}
}

func TestAgentsOpenRouterAllowlistAndMissingKeyNeverCall(t *testing.T) {
	var called atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { called.Add(1); io.WriteString(w, `{}`) }))
	defer provider.Close()
	for _, cfg := range []handlers.AgentsOpenRouterConfig{{BaseURL: provider.URL, Models: []string{"chat"}}, {Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"other"}}} {
		ts, caller := providerFixture(t, cfg)
		code, body := ts.do(caller, "POST", "/api/agents/ask?ns=alpha&path=Shared/agent-room.md&handle=Expert", strings.NewReader("Explain notes"), "")
		if code != 200 || !strings.Contains(body, `"state":"failed"`) {
			t.Fatalf("unrunnable agent: %d %s", code, body)
		}
	}
	if called.Load() != 0 {
		t.Fatal("a missing key or blocked model called the provider")
	}
}
func TestAgentsOpenRouterDailyLimitPersists(t *testing.T) {
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		io.WriteString(w, `{"choices":[{"message":{"content":"First answer."}}]}`)
	}))
	defer provider.Close()
	cfg := handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, DailyLimit: 1, UsageDir: t.TempDir()}
	ts, caller := providerFixture(t, cfg)
	id := askAgent(t, ts, caller, "First")
	waitProviderState(t, ts, caller, id, "completed")
	ts2, caller2 := providerFixture(t, cfg)
	id = askAgent(t, ts2, caller2, "Second after restart")
	waitProviderState(t, ts2, caller2, id, "failed")
	data, _ := os.ReadFile(filepath.Join(ts2.root, "alpha", "Shared", "agent-room.md"))
	if !strings.Contains(string(data), "daily provider limit") {
		t.Fatal("daily limit failed silently")
	}
	if calls.Load() != 1 {
		t.Fatalf("daily limit made %d calls", calls.Load())
	}
}
func TestAgentsOpenRouterTimeoutAndErrorsAreSafe(t *testing.T) {
	for _, kind := range []string{"timeout", "error", "tools"} {
		t.Run(kind, func(t *testing.T) {
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				io.Copy(io.Discard, r.Body)
				switch kind {
				case "timeout":
					select {
					case <-r.Context().Done():
					case <-time.After(time.Second):
					}
				case "error":
					w.WriteHeader(500)
					io.WriteString(w, `{"error":"fake_provider_key must not be logged"}`)
				case "tools":
					io.WriteString(w, `{"choices":[{"message":{"content":"Bad tool reply","tool_calls":[{"function":{"name":"delete","arguments":"{}"}}]}}]}`)
				}
			}))
			defer provider.Close()
			ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, Timeout: 40 * time.Millisecond, UsageDir: t.TempDir()})
			id := askAgent(t, ts, caller, "Explain notes")
			waitProviderState(t, ts, caller, id, "failed")
			data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "agent-room.md"))
			if !strings.Contains(string(data), "could not answer") || strings.Contains(string(data), "fake_provider_key") || strings.Contains(string(data), "Bad tool reply") {
				t.Fatalf("unsafe failure: %s", data)
			}
		})
	}
}
func TestAgentsOpenRouterDoesNotFollowRedirects(t *testing.T) {
	var redirected atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { redirected.Add(1) }))
	defer target.Close()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer provider.Close()
	ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, UsageDir: t.TempDir()})
	id := askAgent(t, ts, caller, "Explain notes")
	waitProviderState(t, ts, caller, id, "failed")
	if redirected.Load() != 0 {
		t.Fatal("provider credentials followed a redirect")
	}
}
