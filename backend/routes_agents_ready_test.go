package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/handlers"
)

// "Ready" must be true: a model nobody knows, a failure that will repeat, the
// Test button, and a mention of an agent that is no longer in the chat.

func loginAgent(model string) string {
	return strings.Replace(agentDefinition, "mode: manual", "mode: login\ncli: claude\nmodel: "+model, 1)
}

type listedAgent struct {
	Runnable bool
	WhyNot   string
	Status   struct{ State string }
}

func listedExpert(t *testing.T, ts *testServer, token string) listedAgent {
	t.Helper()
	code, body := ts.do(token, "GET", "/api/agents?ns=alpha", nil, "")
	var out struct{ Agents []listedAgent }
	if err := json.Unmarshal([]byte(body), &out); code != 200 || err != nil || len(out.Agents) != 1 {
		t.Fatalf("%d %v %s", code, err, body)
	}
	return out.Agents[0]
}
func listedText(ts *testServer, token string) string {
	_, body := ts.do(token, "GET", "/api/agents?ns=alpha&format=text", nil, "")
	return body
}
func failCall(t *testing.T, ts *testServer, token string, call *testAgentCall, why string) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"id": call.ID, "lease": call.Lease, "runner": testAgentRunner, "error": why})
	if code, out := ts.do(token, "POST", "/api/agents/result?ns=alpha", strings.NewReader(string(body)), ""); code != 200 {
		t.Fatalf("%d %s", code, out)
	}
}

func TestAgentsModelIsCheckedOnSave(t *testing.T) {
	ts := newTestServer(t, true, withAgents)
	admin := jwtFor(t, uidOwen, "superadmin", nil)
	for model, want := range map[string]int{
		"": 201, "sonnet": 201, "opus[1m]": 201, "claude-opus-5-5": 201, "chat": 201, "team/fast:v2": 201,
		"expert": 400, "Project Expert": 400, "two words": 400, `"a;b"`: 400, strings.Repeat("a", 101): 400,
	} {
		path := "/api/agents?ns=alpha&path=Agents/Expert.md"
		code, body := ts.do(admin, "POST", path, strings.NewReader(loginAgent(model)), "")
		if code != want {
			t.Errorf("model %q: %d %s", model, code, body)
		}
		if strings.EqualFold(model, "expert") && !strings.Contains(body, "that is the agent's name, not a model") {
			t.Errorf("model %q: %s", model, body)
		}
		if code == 201 {
			if err := os.Remove(filepath.Join(ts.root, "alpha", "Agents", "Expert.md")); err != nil {
				t.Fatal(err)
			}
		}
	}
}

// A definition from before the check, or written outside mdnest.
func TestAgentsNamedAsTheirOwnModelAreNotReady(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", loginAgent("Expert"))
	registerAgentRunner(t, ts, runner)
	want := `its model "Expert" is not one Claude knows. An admin can change it in the Agent Den.`
	if a := listedExpert(t, ts, caller); a.Runnable || a.WhyNot != want {
		t.Fatalf("%+v", a)
	}
	chatflowPost(t, ts, caller, "Shared/agent-room.md", "@Expert hello")
	if room := chatflowFile(t, ts, "Shared/agent-room.md"); !strings.Contains(room, "Expert could not answer: "+want) {
		t.Fatal(room)
	}
}

func TestAgentsARefusedModelIsNotReadyUntilSomethingChanges(t *testing.T) {
	setup := func(t *testing.T) (*testServer, string, string) {
		ts, caller, runner := answersFixture(t)
		seedAgent(t, ts, "alpha", "Agents/Expert.md", loginAgent("claude-nothing"))
		askAgent(t, ts, caller, "Hello?")
		failCall(t, ts, runner, claimAgent(t, ts, runner), "model")
		want := `its model "claude-nothing" is not one Claude knows. An admin can change it in the Agent Den.`
		if a := listedExpert(t, ts, caller); a.Runnable || a.WhyNot != want || a.Status.State != "unavailable" {
			t.Fatalf("still listed as ready: %+v", a)
		}
		if text := listedText(ts, caller); !strings.Contains(text, want) || strings.Contains(text, "ready") {
			t.Fatalf("CLI list: %s", text)
		}
		registerAgentRunner(t, ts, runner) // an ordinary heartbeat changes nothing
		if listedExpert(t, ts, caller).Runnable {
			t.Fatal("a heartbeat made the agent ready")
		}
		return ts, caller, runner
	}
	t.Run("definition", func(t *testing.T) {
		ts, caller, _ := setup(t)
		seedAgent(t, ts, "alpha", "Agents/Expert.md", loginAgent("sonnet"))
		if a := listedExpert(t, ts, caller); !a.Runnable {
			t.Fatalf("%+v", a)
		}
	})
	t.Run("runner", func(t *testing.T) {
		ts, caller, runner := setup(t)
		ts.do(runner, "DELETE", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`"}`), "")
		registerAgentRunner(t, ts, runner)
		if a := listedExpert(t, ts, caller); !a.Runnable {
			t.Fatalf("%+v", a)
		}
	})
}

func TestAgentsARefusedSignInIsNotReadyUntilTheRunnerIsSignedIn(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	seedAgent(t, ts, "alpha", "Docs/plan.md", "# Plan")
	askAgent(t, ts, caller, "Hello?")
	failCall(t, ts, runner, claimAgent(t, ts, runner), "signed-out")
	if a := listedExpert(t, ts, caller); a.Runnable || !strings.Contains(a.WhyNot, "no signed-in claude CLI") {
		t.Fatalf("%+v", a)
	}
	registerAgentRunner(t, ts, runner) // reports the CLI again
	if a := listedExpert(t, ts, caller); !a.Runnable {
		t.Fatalf("%+v", a)
	}
}

func TestAgentsListSaysWhenTheLastQuestionFailed(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	seedAgent(t, ts, "alpha", "Docs/plan.md", "# Plan")
	askAgent(t, ts, caller, "Hello?")
	failCall(t, ts, runner, claimAgent(t, ts, runner), "timeout")
	if text := listedText(ts, caller); !strings.Contains(text, "ready, but the last question failed: the CLI timed out. Ask a narrower question") {
		t.Fatal(text)
	}
}

type agentTest struct{ ID, Handle, State, Answer, Reason string }

func startAgentTest(t *testing.T, ts *testServer, token string) agentTest {
	t.Helper()
	code, body := ts.do(token, "POST", "/api/agents/test?ns=alpha&handle=Expert", nil, "")
	var out agentTest
	if err := json.Unmarshal([]byte(body), &out); code != 200 || err != nil {
		t.Fatalf("start: %d %s", code, body)
	}
	return out
}
func readAgentTest(t *testing.T, ts *testServer, token, id string) (int, agentTest) {
	t.Helper()
	code, body := ts.do(token, "GET", "/api/agents/test?ns=alpha&id="+id, nil, "")
	var out agentTest
	json.Unmarshal([]byte(body), &out)
	return code, out
}

func TestAgentsTestAnswersWithoutAChat(t *testing.T) {
	ts, caller, admin := answersFixture(t)
	seedAgent(t, ts, "alpha", "Docs/plan.md", "# Plan")
	room := chatflowFile(t, ts, "Shared/agent-room.md")
	// Pat is not an agent admin.
	pat := jwtFor(t, uidPat, "collaborator", nil)
	if code, _ := ts.do(pat, "POST", "/api/agents/test?ns=alpha&handle=Expert", nil, ""); code != 403 {
		t.Fatalf("a member started a test: %d", code)
	}
	test := startAgentTest(t, ts, admin)
	if test.State != "queued" || test.ID == "" {
		t.Fatalf("%+v", test)
	}
	context, call := claimContext(t, ts, admin)
	if len(context.Knowledge) == 0 || context.Knowledge[0].Path != "Docs/plan.md" {
		t.Fatalf("the test did not get the notes: %+v", context)
	}
	if code, body := agentNotes(ts, admin, call); code != 200 || !strings.Contains(body, "Docs/plan.md") {
		t.Fatalf("notes: %d %s", code, body)
	}
	if code, body := agentResult(ts, admin, call, "I help with the project."); code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	if code, got := readAgentTest(t, ts, admin, test.ID); code != 200 || got.State != "completed" || got.Answer != "I help with the project." {
		t.Fatalf("%d %+v", code, got)
	}
	if code, _ := readAgentTest(t, ts, pat, test.ID); code != 403 {
		t.Fatalf("a member read the test: %d", code)
	}
	if chatflowFile(t, ts, "Shared/agent-room.md") != room {
		t.Fatal("the test wrote in a chat")
	}
	// The kept answer goes with the definition it belongs to.
	seedAgent(t, ts, "alpha", "Agents/Expert.md", loginAgent("haiku"))
	if code, _ := readAgentTest(t, ts, admin, test.ID); code != 404 {
		t.Fatalf("the old answer is still there: %d", code)
	}
	_ = caller
}

func TestAgentsTestShowsABadModelAndConfirmsTheFix(t *testing.T) {
	ts, _, admin := answersFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", loginAgent("claude-nothing"))
	test := startAgentTest(t, ts, admin)
	failCall(t, ts, admin, claimAgent(t, ts, admin), "model")
	if _, got := readAgentTest(t, ts, admin, test.ID); got.State != "failed" || !strings.Contains(got.Reason, `its model "claude-nothing" is not one Claude knows`) {
		t.Fatalf("%+v", got)
	}
	if listedExpert(t, ts, admin).Runnable {
		t.Fatal("ready after a failed test")
	}
	// Not ready because of a refusal: a test still runs, and can clear it.
	test = startAgentTest(t, ts, admin)
	if test.State != "queued" {
		t.Fatalf("%+v", test)
	}
	agentResult(ts, admin, claimAgent(t, ts, admin), "I answer now.")
	if a := listedExpert(t, ts, admin); !a.Runnable {
		t.Fatalf("%+v", a)
	}
}

func TestAgentsTestNeedsARunnerAndIsRateLimited(t *testing.T) {
	ts, _, admin := runnerFixture(t, "Docs")
	for i := 0; i < 4; i++ {
		if got := startAgentTest(t, ts, admin); got.State != "failed" || !strings.Contains(got.Reason, "mdnest agent serve") {
			t.Fatalf("%+v", got)
		}
	}
	if code, _ := ts.do(admin, "POST", "/api/agents/test?ns=alpha&handle=Expert", nil, ""); code != 429 {
		t.Fatalf("the fifth test in a minute: %d", code)
	}
}

func TestAgentsTestRouteIsOffWithAgentsOff(t *testing.T) {
	ts := newTestServer(t, true)
	if code, _ := ts.do(jwtFor(t, uidOwen, "superadmin", nil), "POST", "/api/agents/test?ns=alpha&handle=Expert", nil, ""); code != 404 {
		t.Fatal(code)
	}
}

func TestAgentsProviderRefusalIsRememberedAndTestable(t *testing.T) {
	status, calls := http.StatusNotFound, 0
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		w.WriteHeader(status)
		io.WriteString(w, `{"choices":[{"message":{"content":"I work."}}]}`)
	}))
	defer provider.Close()
	ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, UsageDir: t.TempDir()})
	admin := jwtFor(t, uidOwen, "superadmin", nil)
	waitProviderState(t, ts, caller, askAgent(t, ts, caller, "Hello?"), "failed")
	if a := listedExpert(t, ts, caller); a.Runnable || !strings.Contains(a.WhyNot, `does not know the model "chat"`) {
		t.Fatalf("%+v", a)
	}
	chatflowPost(t, ts, caller, "Shared/agent-room.md", "@Expert again?")
	if calls != 1 {
		t.Fatalf("a refused agent still called the provider: %d", calls)
	}
	status = http.StatusOK
	test := startAgentTest(t, ts, admin)
	for i := 0; i < 100; i++ {
		_, got := readAgentTest(t, ts, admin, test.ID)
		if got.State == "completed" {
			if got.Answer != "I work." || !listedExpert(t, ts, caller).Runnable {
				t.Fatalf("%+v", got)
			}
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatal("the test never finished")
}

func TestAgentsOnlyAdminsSeeTheProviderModels(t *testing.T) {
	ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: "http://127.0.0.1:1", Models: []string{"b", "a"}, UsageDir: t.TempDir()})
	if _, body := ts.do(caller, "GET", "/api/agents?ns=alpha", nil, ""); strings.Contains(body, `"models"`) {
		t.Fatal(body)
	}
	if _, body := ts.do(jwtFor(t, uidOwen, "superadmin", nil), "GET", "/api/agents?ns=alpha", nil, ""); !strings.Contains(body, `"models":["a","b"]`) {
		t.Fatal(body)
	}
}

func TestAgentsMentionOfAnAgentThatLeftGetsANote(t *testing.T) {
	old := "2026-01-02T10:00:00Z"
	block := func(author, text string) string {
		return "\n#### " + author + " · " + old + "\n\n" + text + "\n"
	}
	setup := func(t *testing.T) (*testServer, string) {
		ts := newTestServer(t, true, withAgents)
		seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
		seedAgent(t, ts, "alpha", "Shared/room.md", "---\nmdnest-chat: true\ntitle: Room\nagents:\n  greeter: \"You greet people.\"\n---\n"+
			block("greeter (via pat)", "hello")+block("Display Name (via pat)", "hi")+block("Nick (via pat)", "hi"))
		return ts, jwtFor(t, uidPat, "collaborator", nil)
	}
	const note = "greeter is not in this chat. Agents here: Expert."
	t.Run("left", func(t *testing.T) {
		ts, pat := setup(t)
		chatflowPost(t, ts, pat, "Shared/room.md", "@greeter are you alive ? @greeter")
		if room := chatflowFile(t, ts, "Shared/room.md"); strings.Count(room, note) != 1 {
			t.Fatal(room)
		}
	})
	t.Run("silent", func(t *testing.T) {
		ts, pat := setup(t)
		for _, text := range []string{"@greter typo", "@Nick a person's display name", "mail greeter@greeter.example or me@greeter", "greeter without a mention", "@someone"} {
			chatflowPost(t, ts, pat, "Shared/room.md", text)
		}
		if room := chatflowFile(t, ts, "Shared/room.md"); strings.Contains(room, "not in this chat") {
			t.Fatal(room)
		}
	})
	t.Run("still waiting", func(t *testing.T) {
		ts, pat := setup(t)
		ts.do(pat, "GET", "/api/chat?ns=alpha&path=Shared/room.md&after=99&exclude=greeter", nil, "")
		chatflowPost(t, ts, pat, "Shared/room.md", "@greeter are you alive ?")
		if room := chatflowFile(t, ts, "Shared/room.md"); strings.Contains(room, "not in this chat") {
			t.Fatal(room)
		}
	})
	t.Run("just posted", func(t *testing.T) {
		ts, pat := setup(t)
		ts.do(pat, "POST", "/api/chat?ns=alpha&path=Shared/room.md&as=greeter", strings.NewReader("on it"), "")
		chatflowPost(t, ts, pat, "Shared/room.md", "@greeter are you alive ?")
		if room := chatflowFile(t, ts, "Shared/room.md"); strings.Contains(room, "not in this chat") {
			t.Fatal(room)
		}
	})
}
