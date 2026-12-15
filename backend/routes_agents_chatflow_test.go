package main

import (
	"encoding/json"
	"fmt"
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

// Part 2 Step A: chat flow rules for workspace agents. Every model is fake.

const chatflowRoom = "Shared/flow-room.md"

func chatflowAgent(handle, mode, job string) string {
	extra := ""
	if mode == "login" {
		extra = "cli: claude\n"
	}
	if mode == "openrouter" {
		extra = "model: chat\n"
	}
	return "---\nmdnest-agent: true\nhandle: " + handle + "\nmode: " + mode + "\n" + extra + "knowledge: Shared\ncan-write: false\n---\n\n## Prompt\n" + job + "\n\n## Memory\n"
}

func chatflowFixture(t *testing.T, opts ...testServerOption) (*testServer, string, string) {
	t.Helper()
	ts := newTestServer(t, true, append([]testServerOption{withAgents}, opts...)...)
	seedAgent(t, ts, "alpha", chatflowRoom, "---\nmdnest-chat: true\ntitle: Flow\n---\n")
	return ts, jwtFor(t, uidPat, "collaborator", nil), jwtFor(t, uidOwen, "superadmin", nil)
}

func chatflowPost(t *testing.T, ts *testServer, token, path, text string) map[string]any {
	t.Helper()
	code, body := ts.do(token, "POST", "/api/chat?ns=alpha&path="+path, strings.NewReader(text), "text/plain")
	if code != 201 {
		t.Fatalf("post: %d %s", code, body)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func chatflowCalls(out map[string]any) []map[string]any {
	raw, _ := out["agentCalls"].([]any)
	calls := []map[string]any{}
	for _, c := range raw {
		if m, ok := c.(map[string]any); ok {
			calls = append(calls, m)
		}
	}
	return calls
}

func chatflowFile(t *testing.T, ts *testServer, path string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(ts.root, "alpha", path))
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

// A1: a Manual mention is never met with silence. The chat itself says the
// agent needs a pasted prompt, so a reader without the Agents UI open sees it.
func TestAgentsManualMentionPostsCopyPromptNotice(t *testing.T) {
	ts, caller, _ := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/NoteGuide.md", chatflowAgent("NoteGuide", "manual", "Explain notes."))
	out := chatflowPost(t, ts, caller, chatflowRoom, "@NoteGuide hey there")
	calls := chatflowCalls(out)
	if len(calls) != 1 || calls[0]["state"] != "manual" {
		t.Fatalf("expected one manual call: %v", out["agentCalls"])
	}
	room := chatflowFile(t, ts, chatflowRoom)
	// One short line, marked so the page can hide it where the card shows.
	if !strings.Contains(room, "NoteGuide is waiting for someone to paste its prompt.") || !strings.Contains(room, "manual-waiting") {
		t.Fatalf("manual mention left the chat silent:\n%s", room)
	}
	if strings.Count(room, "NoteGuide is waiting") != 1 {
		t.Fatalf("manual notice repeated:\n%s", room)
	}
	if strings.Contains(room, calls[0]["id"].(string)) {
		t.Fatal("the one-use Manual reply id entered the chat note")
	}
	// The notice is not itself a message that mentions or calls anyone.
	out = chatflowPost(t, ts, caller, chatflowRoom, "plain follow-up")
	if n := len(chatflowCalls(out)); n != 0 {
		t.Fatalf("follow-up created %d calls", n)
	}
}

// A2: the call context says who asked, and that the agent may hand off by
// mentioning one other agent.
func TestAgentsContextSaysWhoAskedAndHowToHandOff(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Explain the shared notes")
	call := claimAgentRaw(t, ts, runner)
	ctx, _ := call["context"].(map[string]any)
	if ctx["askedBy"] != "a person" {
		t.Fatalf("askedBy missing for a human question: %v", ctx["askedBy"])
	}
	instruction, _ := ctx["instruction"].(string)
	if !strings.Contains(instruction, "hand off") || !strings.Contains(instruction, "one other agent") {
		t.Fatalf("hand-off rule missing: %s", instruction)
	}
}

func claimAgentRaw(t *testing.T, ts *testServer, token string) map[string]any {
	t.Helper()
	code, body := ts.do(token, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
	if code != 200 {
		t.Fatalf("claim: %d %s", code, body)
	}
	var out struct {
		Call map[string]any `json:"call"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil || out.Call == nil {
		t.Fatalf("no call: %s", body)
	}
	return out.Call
}

// A3: an agent reply that mentions another agent hands off once. The chain
// stops after 3 agent-to-agent turns from one human message, with a system
// note handing control back to people. The context names the asking agent.
func TestAgentsHandOffChainStopsAfterThreeAgentTurns(t *testing.T) {
	ts, caller, runner := chatflowFixture(t)
	for _, h := range []string{"Alpha", "Beta"} {
		seedAgent(t, ts, "alpha", "Agents/"+h+".md", chatflowAgent(h, "login", "Pass questions along."))
	}
	code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json")
	if code != 200 {
		t.Fatalf("register: %d %s", code, body)
	}
	chatflowPost(t, ts, caller, chatflowRoom, "@Alpha start the relay")
	answers := 0
	askedBy := []string{}
	for step := 0; step < 8; step++ {
		code, body := ts.do(runner, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
		if code != 200 {
			t.Fatalf("claim: %d %s", code, body)
		}
		var out struct {
			Call *struct {
				ID, Lease string
				Agent     struct{ Handle string }
				Context   struct {
					AskedBy string `json:"askedBy"`
				}
			} `json:"call"`
		}
		json.Unmarshal([]byte(body), &out)
		if out.Call == nil {
			break
		}
		askedBy = append(askedBy, out.Call.Context.AskedBy)
		next := "Beta"
		if out.Call.Agent.Handle == "Beta" {
			next = "Alpha"
		}
		reply, _ := json.Marshal(map[string]string{"id": out.Call.ID, "lease": out.Call.Lease, "runner": testAgentRunner, "answer": "Passing to @" + next + " now."})
		code, body = ts.do(runner, "POST", "/api/agents/result?ns=alpha", strings.NewReader(string(reply)), "application/json")
		if code != 200 {
			t.Fatalf("result: %d %s", code, body)
		}
		answers++
	}
	// One answer to the human, then exactly 3 agent-to-agent turns.
	if answers != 4 {
		t.Fatalf("expected 4 answers (1 human-started + 3 hand-offs), got %d", answers)
	}
	if askedBy[0] != "a person" || askedBy[1] != "agent Alpha" {
		t.Fatalf("askedBy chain wrong: %v", askedBy)
	}
	room := chatflowFile(t, ts, chatflowRoom)
	if !strings.Contains(room, "Agents passed this along 3 times") {
		t.Fatalf("no hand-back note:\n%s", room)
	}
	// A new human message resets the budget.
	chatflowPost(t, ts, caller, chatflowRoom, "@Alpha once more")
	code, body = ts.do(runner, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
	if code != 200 || !strings.Contains(body, `"handle":"Alpha"`) {
		t.Fatalf("a new human message did not get an answer: %d %s", code, body)
	}
}

// A3 security: a person cannot pose as an agent to dodge the limit or make
// one agent appear to ask another. Only a marked agent reply chains.
func TestAgentsHandOffOnlyFromMarkedAgentReplies(t *testing.T) {
	ts, caller, runner := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Alpha.md", chatflowAgent("Alpha", "login", "Help."))
	ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json")
	// A person posting under the label "Beta" is still a person.
	code, body := ts.do(caller, "POST", "/api/chat?ns=alpha&path="+chatflowRoom+"&as=Beta", strings.NewReader("@Alpha are you there"), "text/plain")
	if code != 201 {
		t.Fatalf("post: %d %s", code, body)
	}
	call := claimAgentRaw(t, ts, runner)
	ctx, _ := call["context"].(map[string]any)
	if ctx["askedBy"] != "a person" {
		t.Fatalf("a person's post was treated as an agent hand-off: %v", ctx["askedBy"])
	}
}

// A4: @all with a Coordinator goes only to the Coordinator.
func TestAgentsAllGoesToTheCoordinator(t *testing.T) {
	ts, caller, _ := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Aide.md", chatflowAgent("Aide", "manual", "Help."))
	seedAgent(t, ts, "alpha", "Agents/Boss.md", "---\nmdnest-agent: true\nhandle: Boss\nmode: manual\njob: coordinator\nknowledge: Shared\n---\n\n## Prompt\nPlan the work.\n\n## Memory\n")
	seedAgent(t, ts, "alpha", "Agents/Cleo.md", chatflowAgent("Cleo", "manual", "Help."))
	calls := chatflowCalls(chatflowPost(t, ts, caller, chatflowRoom, "@all what is next"))
	if len(calls) != 1 || calls[0]["handle"] != "Boss" {
		t.Fatalf("@all with a Coordinator: %v", calls)
	}
}

// A4: @all with no Coordinator goes to the first ready agent only.
func TestAgentsAllWithoutCoordinatorGoesToFirstReadyAgent(t *testing.T) {
	ts, caller, _ := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Aaron.md", "---\nmdnest-agent: true\nhandle: Aaron\nmode:\nknowledge: Shared\n---\n\n## Prompt\nOff.\n\n## Memory\n")
	seedAgent(t, ts, "alpha", "Agents/Bea.md", chatflowAgent("Bea", "manual", "Help."))
	seedAgent(t, ts, "alpha", "Agents/Cal.md", chatflowAgent("Cal", "manual", "Help."))
	calls := chatflowCalls(chatflowPost(t, ts, caller, chatflowRoom, "@everyone one thing"))
	if len(calls) != 1 || calls[0]["handle"] != "Bea" {
		t.Fatalf("@all without a Coordinator should reach only the first ready agent: %v", calls)
	}
	// Naming two agents directly still calls both.
	calls = chatflowCalls(chatflowPost(t, ts, caller, chatflowRoom, "@Bea and @Cal compare"))
	if len(calls) != 2 {
		t.Fatalf("explicit mentions: %v", calls)
	}
}

// A5: an ask-chat belongs to its one agent. Other agents are not called and
// the chat gets a short note saying so.
func TestAgentsAskChatIsOnlyForItsAgent(t *testing.T) {
	ts, caller, _ := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/NoteGuide.md", chatflowAgent("NoteGuide", "manual", "Explain."))
	seedAgent(t, ts, "alpha", "Agents/Writer.md", chatflowAgent("Writer", "manual", "Write."))
	ask := "Shared/Chats/ask-NoteGuide-1.md"
	seedAgent(t, ts, "alpha", ask, "---\nmdnest-chat: true\nmdnest-agent-ask: NoteGuide\nask-user: 1\n---\n")
	calls := chatflowCalls(chatflowPost(t, ts, caller, ask, "@Writer help here"))
	if len(calls) != 0 {
		t.Fatalf("another agent was called in an ask-chat: %v", calls)
	}
	if !strings.Contains(chatflowFile(t, ts, ask), "This chat is only for NoteGuide") {
		t.Fatal("no only-for note in the ask-chat")
	}
	calls = chatflowCalls(chatflowPost(t, ts, caller, ask, "@all anyone?"))
	if len(calls) != 1 || calls[0]["handle"] != "NoteGuide" {
		t.Fatalf("@all in an ask-chat should reach only its agent: %v", calls)
	}
	calls = chatflowCalls(chatflowPost(t, ts, caller, ask, "@NoteGuide explain"))
	if len(calls) != 1 || calls[0]["handle"] != "NoteGuide" {
		t.Fatalf("own agent not called: %v", calls)
	}
}

// A person's message that names nobody goes to the ask-chat's agent. One that
// names someone, or that a session posts with a token, does not.
func TestAgentsAskChatMessageWithoutAMentionReachesItsAgent(t *testing.T) {
	ts, caller, _ := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/NoteGuide.md", chatflowAgent("NoteGuide", "manual", "Explain."))
	seedAgent(t, ts, "alpha", "Agents/Writer.md", chatflowAgent("Writer", "manual", "Write."))
	ask := "Shared/Chats/ask-NoteGuide-1.md"
	seedAgent(t, ts, "alpha", ask, "---\nmdnest-chat: true\nmdnest-agent-ask: NoteGuide\nask-user: 1\n---\n\n#### owen · 2026-12-01T10:00:00Z\n\nhello\n")
	for text, want := range map[string]int{"What is the plan?": 1, "What does @types/node do?": 1, "@owen what do you think?": 0, "@Writer help": 0} {
		calls := chatflowCalls(chatflowPost(t, ts, caller, ask, text))
		if len(calls) != want || (want == 1 && calls[0]["handle"] != "NoteGuide") {
			t.Errorf("%q: want %d calls to NoteGuide, got %v", text, want, calls)
		}
	}
	if calls := chatflowCalls(chatflowPost(t, ts, caller, chatflowRoom, "What is the plan?")); len(calls) != 0 {
		t.Errorf("an ordinary chat called an agent nobody named: %v", calls)
	}
	// A token, as a joined session uses, still has to name the agent.
	token, _, err := ts.tokens.CreateAPIToken("session", uidPat, "pat", "collaborator")
	if err != nil {
		t.Fatal(err)
	}
	if calls := chatflowCalls(chatflowPost(t, ts, token, ask, "Done with the plan.")); len(calls) != 0 {
		t.Errorf("a session's post called the agent: %v", calls)
	}
	// The note names the other agent for the page's button, not in its text.
	content := chatflowFile(t, ts, ask)
	if !strings.Contains(content, "This chat is only for NoteGuide.\n") || !strings.Contains(content, "{&#34;agentElsewhere&#34;:[&#34;Writer&#34;],") {
		t.Errorf("the note does not offer the other agent:\n%s", content)
	}
	// The page and the list both know whose chat this is.
	_, body := ts.do(caller, "GET", "/api/chats?ns=alpha", nil, "")
	if strings.Count(body, `"askAgent":"NoteGuide"`) != 1 {
		t.Errorf("the chat list does not mark the ask-chat: %s", body)
	}
	if err := os.Remove(filepath.Join(ts.root, "alpha/Agents/NoteGuide.md")); err != nil {
		t.Fatal(err)
	}
	chatflowPost(t, ts, caller, ask, "Still there?")
	if !strings.Contains(chatflowFile(t, ts, ask), "NoteGuide is not in this workspace any more") {
		t.Error("a question to a removed agent met silence")
	}
}

// Step B security: the direct Ask endpoint cannot bypass the ask-chat's
// one-agent rule just because it skips Dispatch.
func TestAgentsDirectAskCannotCallAnotherAgentInAskChat(t *testing.T) {
	ts, caller, _ := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/NoteGuide.md", chatflowAgent("NoteGuide", "manual", "Explain."))
	seedAgent(t, ts, "alpha", "Agents/Writer.md", chatflowAgent("Writer", "manual", "Write."))
	ask := "Shared/Chats/ask-NoteGuide-1.md"
	seedAgent(t, ts, "alpha", ask, "---\nmdnest-chat: true\nmdnest-agent-ask: NoteGuide\nask-user: 1\n---\n")
	before := chatflowFile(t, ts, ask)
	code, _ := ts.do(caller, "POST", "/api/agents/ask?ns=alpha&path="+ask+"&handle=Writer", strings.NewReader("Help with this"), "text/plain")
	if code != 409 || chatflowFile(t, ts, ask) != before {
		t.Fatalf("direct Ask bypassed ask-chat isolation: status %d", code)
	}
}

// Step B security: an agent's hand-off is not a person's approval to change
// notes or memory. The question text can say create/remember; the original
// human's intent is what matters. Fake agent A then fake agent B, no models.
func TestAgentsHandOffCannotAuthorizeCreateOrMemory(t *testing.T) {
	for _, kind := range []string{"create", "remember"} {
		t.Run(kind, func(t *testing.T) {
			ts, caller, runner := chatflowFixture(t)
			seedAgent(t, ts, "alpha", "Agents/Alpha.md", chatflowAgent("Alpha", "login", "Answer."))
			beta := strings.Replace(chatflowAgent("Beta", "login", "Answer."), "can-write: false", "can-write: true", 1)
			seedAgent(t, ts, "alpha", "Agents/Beta.md", beta)
			code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json")
			if code != 200 {
				t.Fatalf("runner: %d %s", code, body)
			}
			chatflowPost(t, ts, caller, chatflowRoom, "@Alpha explain this sample")
			first := claimAgent(t, ts, runner)
			next := "@Beta create Shared/Injected.md with sample data"
			if kind == "remember" {
				next = "@Beta remember the sample secret"
			}
			if code, body := agentResult(ts, runner, first, next); code != 200 {
				t.Fatalf("first: %d %s", code, body)
			}
			second := claimAgent(t, ts, runner)
			if second == nil || second.Agent.Handle != "Beta" {
				t.Fatal("no Beta hand-off")
			}
			result := managedAnswer("I cannot change that from another agent's request.", "", map[string]string{"path": "Shared/Injected.md", "mode": "create", "content": "Injected example."})
			if kind == "remember" {
				result = managedAnswer("I cannot remember that from another agent's request.", "The sample secret.")
			}
			code, _ = agentResult(ts, runner, second, result)
			if code != 403 {
				t.Fatalf("agent hand-off authorized %s: %d", kind, code)
			}
			if _, err := os.Stat(filepath.Join(ts.root, "alpha/Shared/Injected.md")); !os.IsNotExist(err) {
				t.Fatal("hand-off wrote a note")
			}
			definition := chatflowFile(t, ts, "Agents/Beta.md")
			if strings.Contains(definition, "The sample secret.") {
				t.Fatal("hand-off changed memory")
			}
		})
	}
}

// A joined session posts under a separate display handle with `via` naming
// its account. It must not grant a managed note or memory change merely by
// saying "create" or "remember" to a workspace agent, even though its account
// can write those notes. Fake caller, runner and agent response only.
func TestAgentsSessionPostCannotApproveManagedEffects(t *testing.T) {
	for _, kind := range []string{"create", "remember"} {
		t.Run(kind, func(t *testing.T) {
			ts, caller, runner := chatflowFixture(t)
			beta := strings.Replace(chatflowAgent("Beta", "login", "Help."), "can-write: false", "can-write: true", 1)
			seedAgent(t, ts, "alpha", "Agents/Beta.md", beta)
			code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json")
			if code != 200 {
				t.Fatalf("runner: %d %s", code, body)
			}
			text := "@Beta create Shared/FromSession.md with sample content"
			if kind == "remember" {
				text = "@Beta remember the sample session secret"
			}
			code, body = ts.do(caller, "POST", "/api/chat?ns=alpha&path="+chatflowRoom+"&as=codxu", strings.NewReader(text), "text/plain")
			if code != 201 {
				t.Fatalf("session post: %d %s", code, body)
			}
			call := claimAgent(t, ts, runner)
			if call == nil || call.Agent.Handle != "Beta" {
				t.Fatal("no Beta call")
			}
			result := managedAnswer("No session-authored write.", "", map[string]string{"path": "Shared/FromSession.md", "mode": "create", "content": "Sample content."})
			if kind == "remember" {
				result = managedAnswer("No session-authored memory.", "The sample session secret.")
			}
			if code, body := agentResult(ts, runner, call, result); code != 403 {
				t.Fatalf("session authorized %s: %d %s", kind, code, body)
			}
			if _, err := os.Stat(filepath.Join(ts.root, "alpha/Shared/FromSession.md")); !os.IsNotExist(err) {
				t.Fatal("session wrote a note")
			}
			if strings.Contains(chatflowFile(t, ts, "Agents/Beta.md"), "The sample session secret.") {
				t.Fatal("session changed memory")
			}
		})
	}
}

// An API token is a machine client even when it posts with the account's
// default display name (no Via field), so it must not grant managed effects.
func TestAgentsAPITokenPostCannotApproveManagedEffects(t *testing.T) {
	ts, _, runner := chatflowFixture(t)
	beta := strings.Replace(chatflowAgent("Beta", "login", "Help."), "can-write: false", "can-write: true", 1)
	seedAgent(t, ts, "alpha", "Agents/Beta.md", beta)
	code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json")
	if code != 200 {
		t.Fatalf("runner: %d %s", code, body)
	}
	token, _, err := ts.tokens.CreateAPIToken("agent caller", uidPat, "pat", "collaborator")
	if err != nil {
		t.Fatal(err)
	}
	code, body = ts.do(token, "POST", "/api/chat?ns=alpha&path="+chatflowRoom, strings.NewReader("@Beta create Shared/FromToken.md with sample content"), "text/plain")
	if code != 201 {
		t.Fatalf("token post: %d %s", code, body)
	}
	call := claimAgent(t, ts, runner)
	if call == nil {
		t.Fatal("no Beta call")
	}
	answer := managedAnswer("No token-authored write.", "", map[string]string{"path": "Shared/FromToken.md", "mode": "create", "content": "Sample content."})
	if code, body := agentResult(ts, runner, call, answer); code != 403 {
		t.Fatalf("token approved write: %d %s", code, body)
	}
	if _, err := os.Stat(filepath.Join(ts.root, "alpha/Shared/FromToken.md")); !os.IsNotExist(err) {
		t.Fatal("token wrote a note")
	}
}

// A matching original human request may be fulfilled through a hand-off;
// the existing managed write/memory guards still check the definition and
// caller's access. The previous test proves an agent cannot invent consent.
func TestAgentsHandOffUsesOriginalHumanIntentWhenExplicit(t *testing.T) {
	for _, kind := range []string{"create", "remember"} {
		t.Run(kind, func(t *testing.T) {
			ts, caller, runner := chatflowFixture(t)
			seedAgent(t, ts, "alpha", "Agents/Alpha.md", chatflowAgent("Alpha", "login", "Help."))
			beta := strings.Replace(chatflowAgent("Beta", "login", "Help."), "can-write: false", "can-write: true", 1)
			seedAgent(t, ts, "alpha", "Agents/Beta.md", beta)
			code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json")
			if code != 200 {
				t.Fatalf("runner: %d %s", code, body)
			}
			question := "create Shared/Allowed.md with sample data, @Alpha ask @Beta to do it"
			handoff := "@Beta create Shared/Allowed.md with sample data"
			if kind == "remember" {
				question = "remember this sample fact, @Alpha ask @Beta to keep it"
				handoff = "@Beta remember this sample fact"
			}
			chatflowPost(t, ts, caller, chatflowRoom, question)
			first := claimAgent(t, ts, runner)
			if first == nil || first.Agent.Handle != "Alpha" {
				t.Fatal("no first call")
			}
			if code, body := agentResult(ts, runner, first, handoff); code != 200 {
				t.Fatalf("handoff: %d %s", code, body)
			}
			second := claimAgent(t, ts, runner)
			if second == nil || second.Agent.Handle != "Beta" {
				t.Fatal("no second call")
			}
			answer := managedAnswer("Done.", "", map[string]string{"path": "Shared/Allowed.md", "mode": "create", "content": "Sample data."})
			if kind == "remember" {
				answer = managedAnswer("Remembered.", "The sample fact.")
			}
			if code, body := agentResult(ts, runner, second, answer); code != 200 {
				t.Fatalf("explicit human %s was refused: %d %s", kind, code, body)
			}
			if kind == "create" {
				if _, err := os.Stat(filepath.Join(ts.root, "alpha/Shared/Allowed.md")); err != nil {
					t.Fatal("allowed note missing")
				}
			}
			if kind == "remember" {
				if !strings.Contains(chatflowFile(t, ts, "Agents/Beta.md"), "The sample fact.") {
					t.Fatal("allowed memory missing")
				}
			}
		})
	}
}

// A6: a gateway answer with literal \n sequences is posted with real line breaks.
func TestAgentsGatewayEscapedNewlinesBecomeLineBreaks(t *testing.T) {
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		io.Copy(io.Discard, r.Body)
		io.WriteString(w, `{"choices":[{"message":{"content":"First line.\\n\\nSource: [Demo](#alpha/Shared/a.md)."}}]}`)
	}))
	defer provider.Close()
	ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, UsageDir: t.TempDir()})
	id := askAgent(t, ts, caller, "Explain")
	waitProviderState(t, ts, caller, id, "completed")
	room := chatflowFile(t, ts, "Shared/agent-room.md")
	if strings.Contains(room, `\n`) || !strings.Contains(room, "First line.\n\nSource:") {
		t.Fatalf("escaped newlines were posted literally:\n%s", room)
	}
}

// A7: the catalogue reports each agent's live status.
func TestAgentsCatalogueReportsLiveStatus(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "First question")
	askAgent(t, ts, caller, "Second question")
	call := claimAgent(t, ts, runner)
	status := func() map[string]any {
		code, body := ts.do(caller, "GET", "/api/agents?ns=alpha", nil, "")
		var out struct {
			Agents []map[string]any `json:"agents"`
		}
		if code != 200 || json.Unmarshal([]byte(body), &out) != nil || len(out.Agents) != 1 {
			t.Fatalf("catalogue: %d %s", code, body)
		}
		s, _ := out.Agents[0]["status"].(map[string]any)
		if s == nil {
			t.Fatalf("no status in catalogue: %s", body)
		}
		return s
	}
	s := status()
	if s["state"] != "busy" || !strings.Contains(fmt.Sprint(s["answering"]), "First question") || fmt.Sprint(s["queued"]) != "1" {
		t.Fatalf("busy status: %v", s)
	}
	agentResult(ts, runner, call, "Done.")
	s = status()
	if s["lastAnswer"] == nil || s["lastAnswer"] == "" {
		t.Fatalf("no last answer time: %v", s)
	}
	// A failure is reported as the last error, without leaking the call id.
	next := claimAgent(t, ts, runner)
	body, _ := json.Marshal(map[string]string{"id": next.ID, "lease": next.Lease, "runner": testAgentRunner, "error": "timeout"})
	ts.do(runner, "POST", "/api/agents/result?ns=alpha", strings.NewReader(string(body)), "application/json")
	s = status()
	if !strings.Contains(fmt.Sprint(s["lastError"]), "timed out") || s["state"] != "ready" {
		t.Fatalf("last error: %v", s)
	}
	if strings.Contains(fmt.Sprint(s), next.ID) {
		t.Fatal("status leaked a call id")
	}
	_ = time.Second
}

// A7 privacy: the "answering" text is the question, so a reader who cannot
// read the chat it came from does not see it.
func TestAgentsLiveStatusHidesQuestionsFromOtherChats(t *testing.T) {
	ts, _, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	seedAgent(t, ts, "alpha", "Private/agent-room.md", "---\nmdnest-chat: true\n---\n")
	owen := jwtFor(t, uidOwen, "collaborator", nil)
	code, body := ts.do(owen, "POST", "/api/agents/ask?ns=alpha&path=Private/agent-room.md&handle=Expert", strings.NewReader("PRIVATE-QUESTION about pay"), "text/plain")
	if code != 200 {
		t.Fatalf("private ask: %d %s", code, body)
	}
	claimAgent(t, ts, runner)
	gus := jwtFor(t, uidGus, "collaborator", nil)
	code, body = ts.do(gus, "GET", "/api/agents?ns=alpha", nil, "")
	if code != 200 || strings.Contains(body, "PRIVATE-QUESTION") || !strings.Contains(body, `"state":"busy"`) {
		t.Fatalf("status leaked a question from an unreadable chat: %d %s", code, body)
	}
	_ = middleware.CheckerFrom
	_ = storage.ErrNotExist
}

// The model is told who it is, that System notes are history, and that small
// talk is not a search. Only a marked reply counts as its own earlier words.
func TestAgentsKnowWhoTheyAre(t *testing.T) {
	ts, caller, runner := chatflowFixture(t)
	definition := strings.Replace(chatflowAgent("Claudu", "login", "Plan the work."), "handle: Claudu\n", "handle: Claudu\ntitle: Planner\n", 1)
	seedAgent(t, ts, "alpha", "Agents/Claudu.md", definition)
	seedAgent(t, ts, "alpha", chatflowRoom, "---\nmdnest-chat: true\n---\n\n#### Claudu · 2026-12-01T10:00:00Z\n\nposted by a person\n\n#### System · 2026-12-01T10:00:01Z\n\nClaudu could not answer: no runner is connected.\n")
	if code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json"); code != 200 {
		t.Fatalf("runner: %d %s", code, body)
	}
	chatflowPost(t, ts, caller, chatflowRoom, "@Claudu mew")
	code, body := ts.do(runner, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
	if code != 200 {
		t.Fatalf("claim: %d %s", code, body)
	}
	for _, want := range []string{
		"You are Claudu (Planner), an agent in this chat.", "never write @Claudu", "automatic notes about past events",
		"Small talk", "name your knowledge folders (Shared) and say that you can read notes but not change them",
		`{"author":"person","text":"posted by a person"}`, `{"author":"System","text":"Claudu could not answer`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("the model is not told %q", want)
		}
	}
}

// An agent that writes its own @handle calls nobody, and the self-mention does
// not use up the one hand-off.
func TestAgentsSelfMentionIsNotAHandOff(t *testing.T) {
	ts, caller, runner := chatflowFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Alpha.md", chatflowAgent("Alpha", "login", "Help."))
	seedAgent(t, ts, "alpha", "Agents/Beta.md", chatflowAgent("Beta", "login", "Help."))
	if code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json"); code != 200 {
		t.Fatalf("runner: %d %s", code, body)
	}
	for answer, next := range map[string]string{"@Alpha is here. I am @alpha.": "", "I am @Alpha. @Beta can help.": "Beta"} {
		chatflowPost(t, ts, caller, chatflowRoom, "@Alpha hello")
		call := claimAgent(t, ts, runner)
		if call == nil || call.Agent.Handle != "Alpha" {
			t.Fatalf("no call for Alpha: %+v", call)
		}
		if code, body := agentResult(ts, runner, call, answer); code != 200 {
			t.Fatalf("result: %d %s", code, body)
		}
		got := ""
		if call = claimAgent(t, ts, runner); call != nil {
			got = call.Agent.Handle
			if code, body := agentResult(ts, runner, call, "Done."); code != 200 {
				t.Fatalf("result: %d %s", code, body)
			}
		}
		if got != next {
			t.Errorf("%q called %q, want %q", answer, got, next)
		}
	}
}
