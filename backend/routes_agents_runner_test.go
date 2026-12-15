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
	"testing"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

const testAgentRunner = "runner_test_1234567890"

type testAgentCall struct {
	ID      string                             `json:"id"`
	Lease   string                             `json:"lease"`
	Agent   struct{ Handle, Mode, CLI string } `json:"agent"`
	Context struct {
		Question  string                           `json:"question"`
		Knowledge []struct{ Path, Content string } `json:"knowledge"`
		Files     []string                         `json:"files"`
	} `json:"context"`
}

func runnerFixture(t *testing.T, knowledge string) (*testServer, string, string) {
	return runnerFixtureWith(t, knowledge, withAgents)
}
func runnerFixtureWith(t *testing.T, knowledge string, agents func(*contentRoutes, storage.Storage, *middleware.PermissionChecker)) (*testServer, string, string) {
	ts := newTestServer(t, true, agents)
	definition := strings.Replace(agentDefinition, "mode: manual", "mode: login\ncli: claude", 1)
	definition = strings.Replace(definition, "knowledge: Shared", "knowledge: "+knowledge, 1)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", definition)
	seedAgent(t, ts, "alpha", "Shared/agent-room.md", "---\nmdnest-chat: true\ntitle: Runner test\n---\n")
	caller := jwtFor(t, uidPat, "collaborator", nil)
	runner := jwtFor(t, uidOwen, "superadmin", nil)
	return ts, caller, runner
}
func registerAgentRunner(t *testing.T, ts *testServer, token string) {
	t.Helper()
	code, body := ts.do(token, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"]}`), "application/json")
	if code != 200 {
		t.Fatalf("register: %d %s", code, body)
	}
}
func askAgent(t *testing.T, ts *testServer, token, text string) string {
	t.Helper()
	code, body := ts.do(token, "POST", "/api/agents/ask?ns=alpha&path=Shared/agent-room.md&handle=Expert", strings.NewReader(text), "text/plain")
	if code != 200 {
		t.Fatalf("ask: %d %s", code, body)
	}
	var result struct {
		Call struct{ ID, State, Reason string } `json:"call"`
	}
	if err := json.Unmarshal([]byte(body), &result); err != nil {
		t.Fatal(err)
	}
	if result.Call.State != "queued" {
		t.Fatalf("expected queued: %s", body)
	}
	return result.Call.ID
}
func claimAgent(t *testing.T, ts *testServer, token string) *testAgentCall {
	t.Helper()
	code, body := ts.do(token, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
	if code != 200 {
		t.Fatalf("claim: %d %s", code, body)
	}
	var result struct {
		Call *testAgentCall `json:"call"`
	}
	if err := json.Unmarshal([]byte(body), &result); err != nil {
		t.Fatal(err)
	}
	return result.Call
}
func agentResult(ts *testServer, token string, call *testAgentCall, answer string) (int, string) {
	body, _ := json.Marshal(map[string]string{"id": call.ID, "lease": call.Lease, "runner": testAgentRunner, "answer": answer})
	return ts.do(token, "POST", "/api/agents/result?ns=alpha", strings.NewReader(string(body)), "application/json")
}

func TestAgentsRunnerRoutesOff(t *testing.T) {
	ts := newTestServer(t, false)
	token := jwtFor(t, 0, "", nil)
	for _, path := range []string{"runner", "claim", "result", "calls", "ask", "memory", "selection", "ask-chat"} {
		for _, method := range []string{"GET", "POST"} {
			code, _ := ts.do(token, method, "/api/agents/"+path+"?ns=alpha&path=Shared/agent-room.md", strings.NewReader(`{}`), "application/json")
			if code != 404 {
				t.Fatalf("off %s %s: %d", method, path, code)
			}
		}
	}
}
func TestAgentsRunnerForwardingStatusContainsOnlyAllowedNames(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"],"forwardedEnv":["ANTHROPIC_AUTH_TOKEN","ANTHROPIC_BASE_URL"]}`), "application/json")
	if code != 200 {
		t.Fatalf("registration: %d %s", code, body)
	}
	code, body = ts.do(caller, "GET", "/api/agents?ns=alpha", nil, "")
	var listing struct {
		Runner struct {
			ForwardedEnv []string `json:"forwardedEnv"`
		} `json:"runner"`
	}
	if code != 200 || json.Unmarshal([]byte(body), &listing) != nil || len(listing.Runner.ForwardedEnv) != 2 || listing.Runner.ForwardedEnv[0] != "ANTHROPIC_AUTH_TOKEN" || listing.Runner.ForwardedEnv[1] != "ANTHROPIC_BASE_URL" {
		t.Fatalf("names missing from catalogue: %d %s", code, body)
	}
	for _, rejected := range []string{"HOME", "PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "NODE_OPTIONS", "fake-secret-value"} {
		encoded, _ := json.Marshal(map[string]any{"id": testAgentRunner, "clis": []string{"claude"}, "forwardedEnv": []string{rejected}})
		code, body = ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(string(encoded)), "application/json")
		if code != 400 || strings.Contains(body, rejected) {
			t.Fatalf("unsafe status metadata accepted or reflected: %d %s", code, body)
		}
	}
}

func TestAgentsCodexNeedsATrustedRunnerWithoutChangingCallerAccess(t *testing.T) {
	for _, trusted := range []bool{false, true} {
		t.Run(fmt.Sprintf("trusted-%t", trusted), func(t *testing.T) {
			ts, _, runner := runnerFixtureWith(t, "Shared", withTrustedAgents)
			definition := strings.Replace(agentDefinition, "mode: manual", "mode: login\ncli: codex", 1)
			seedAgent(t, ts, "alpha", "Agents/Expert.md", definition)
			body, _ := json.Marshal(map[string]any{"id": testAgentRunner, "clis": []string{"codex"}, "trusted": trusted})
			code, response := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(string(body)), "application/json")
			if code != 200 {
				t.Fatalf("register: %d %s", code, response)
			}
			reader := jwtFor(t, uidGus, "collaborator", nil)
			code, response = ts.do(reader, "GET", "/api/agents?ns=alpha", nil, "")
			var listing struct {
				Agents []struct {
					Runnable bool
					WhyNot   string
				}
				Runner struct{ Trusted bool }
			}
			if code != 200 || json.Unmarshal([]byte(response), &listing) != nil || len(listing.Agents) != 1 || listing.Agents[0].Runnable != trusted || listing.Runner.Trusted != trusted {
				t.Fatalf("catalogue trust state: %d %s", code, response)
			}
			if !trusted {
				if !strings.Contains(listing.Agents[0].WhyNot, "needs to run `mdnest agent serve --trusted`") {
					t.Fatal(listing.Agents[0].WhyNot)
				}
				return
			}
			askAgent(t, ts, reader, "Explain the shared notes")
			call := claimAgent(t, ts, runner)
			if call == nil || call.Agent.CLI != "codex" {
				t.Fatal("trusted Codex did not claim")
			}
			context, _ := json.Marshal(call.Context)
			if strings.Contains(string(context), "TOP-SECRET") || strings.Contains(string(context), "Private/p.md") {
				t.Fatal("trusted mode widened backend context reads")
			}
			if code, body := agentResult(ts, runner, call, "A trusted fake answer."); code != 200 {
				t.Fatalf("result: %d %s", code, body)
			}
		})
	}
}

func TestAgentsLoginCallerScopedAndOneReply(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared // Private")
	registerAgentRunner(t, ts, runner)
	code, listing := ts.do(caller, "GET", "/api/agents?ns=alpha", nil, "")
	if code != 200 || !strings.Contains(listing, `"runnable":true`) {
		t.Fatalf("availability: %d %s", code, listing)
	}
	id := askAgent(t, ts, caller, "Explain the shared notes")
	call := claimAgent(t, ts, runner)
	if call == nil || call.ID != id || call.Agent.Handle != "Expert" {
		t.Fatalf("wrong call: %+v", call)
	}
	encoded, _ := json.Marshal(call.Context)
	if strings.Contains(string(encoded), "TOP-SECRET") || strings.Contains(string(encoded), "Private/p.md") {
		t.Fatalf("caller-scoped context leaked: %s", encoded)
	}
	if len(call.Context.Knowledge) == 0 {
		t.Fatal("no readable knowledge supplied")
	}
	code, body := agentResult(ts, runner, call, "A scoped fake answer.")
	if code != 200 {
		t.Fatalf("result: %d %s", code, body)
	}
	code, body = agentResult(ts, runner, call, "A duplicate.")
	if code != 404 {
		t.Fatalf("duplicate lease accepted: %d %s", code, body)
	}
	code, body = ts.do(caller, "GET", "/api/chat?ns=alpha&path=Shared/agent-room.md", nil, "")
	if code != 200 || !strings.Contains(body, `"author":"Expert"`) || !strings.Contains(body, `"globalAgent":"Expert"`) || strings.Count(body, "A scoped fake answer.") != 2 && strings.Count(body, "A scoped fake answer.") != 1 {
		t.Fatalf("reply missing or duplicated: %d %s", code, body)
	}
	if strings.Contains(body, "A duplicate.") {
		t.Fatal("two replies were posted")
	}
}
func TestAgentsReaderMayAskWithoutWriteGrant(t *testing.T) {
	ts, _, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	reader := jwtFor(t, uidGus, "collaborator", nil)
	code, _ := ts.do(reader, "POST", "/api/chat?ns=alpha&path=Shared/agent-room.md", strings.NewReader("ordinary post"), "")
	if code != 403 {
		t.Fatal("fixture reader unexpectedly writes")
	}
	askAgent(t, ts, reader, "Explain this project")
	call := claimAgent(t, ts, runner)
	if call == nil {
		t.Fatal("reader call was not queued")
	}
	if code, body := agentResult(ts, runner, call, "An answer for a reader."); code != 200 {
		t.Fatalf("%d %s", code, body)
	}
}
func TestAgentsManualReaderReplyIsOneUseAndCallerBound(t *testing.T) {
	ts, _, _ := runnerFixture(t, "Shared")
	seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
	reader := jwtFor(t, uidGus, "collaborator", nil)
	code, body := ts.do(reader, "POST", "/api/agents/ask?ns=alpha&path=Shared/agent-room.md&handle=Expert", strings.NewReader("Explain the notes"), "")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	var asked struct {
		Call struct{ ID, State string } `json:"call"`
	}
	json.Unmarshal([]byte(body), &asked)
	if asked.Call.ID == "" || asked.Call.State != "manual" {
		t.Fatalf("manual call missing: %s", body)
	}
	post := func(token, path, as, text string) (int, string) {
		req, _ := http.NewRequest("POST", ts.srv.URL+"/api/chat?ns=alpha&path="+path+"&as="+as, strings.NewReader(text))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Mdnest-Agent-Call", asked.Call.ID)
		if strings.Contains(req.URL.String(), asked.Call.ID) {
			t.Fatal("Manual reply id entered a URL")
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		b, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(b)
	}
	code, body = ts.do(jwtFor(t, uidPat, "collaborator", nil), "GET", "/api/agents/calls?ns=alpha&path=Shared/agent-room.md", nil, "")
	if code != 200 || strings.Contains(body, asked.Call.ID) {
		t.Fatal("another reader received the Manual reply id")
	}
	code, body = post(reader, "Shared/a.md", "Expert", "Wrong chat")
	if code != 404 {
		t.Fatalf("call crossed chats: %d", code)
	}
	code, body = post(reader, "Shared/agent-room.md", "Other", "Wrong handle")
	if code != 400 {
		t.Fatalf("call crossed handles: %d", code)
	}
	code, body = post(jwtFor(t, uidPat, "collaborator", nil), "Shared/agent-room.md", "Expert", "Stolen reply")
	if code != 404 {
		t.Fatalf("another account used a call: %d %s", code, body)
	}
	code, body = post(reader, "Shared/agent-room.md", "Expert", "A caller-bound Manual reply.")
	if code != 200 {
		t.Fatalf("reader reply: %d %s", code, body)
	}
	code, body = post(reader, "Shared/agent-room.md", "Expert", "A second reply.")
	if code != 404 {
		t.Fatalf("call replay: %d %s", code, body)
	}
	code, _ = ts.do(reader, "POST", "/api/chat?ns=alpha&path=Shared/agent-room.md", strings.NewReader("ordinary post"), "")
	if code != 403 {
		t.Fatal("manual reply granted general chat write")
	}
	code, body = ts.do(reader, "GET", "/api/chat?ns=alpha&path=Shared/agent-room.md", nil, "")
	if code != 200 || !strings.Contains(body, `"canPost":false`) || !strings.Contains(body, "A caller-bound Manual reply.") || !strings.Contains(body, `"globalAgent":"Expert"`) || !strings.Contains(body, `"agentMode":"manual"`) {
		t.Fatalf("%d %s", code, body)
	}
	stored, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "agent-room.md"))
	if strings.Contains(string(stored), asked.Call.ID) {
		t.Fatal("Manual reply id was logged in the chat note")
	}
}

func TestAgentsRunnerAlsoNeedsReadAccess(t *testing.T) {
	ts, _, _ := runnerFixture(t, "Shared // Private")
	caller := jwtFor(t, uidOwen, "collaborator", nil)
	restrictedRunner := jwtFor(t, uidPat, "superadmin", nil)
	registerAgentRunner(t, ts, restrictedRunner)
	askAgent(t, ts, caller, "Explain available notes")
	call := claimAgent(t, ts, restrictedRunner)
	if call == nil {
		t.Fatal("expected a readable shared chat")
	}
	data, _ := json.Marshal(call.Context)
	if strings.Contains(string(data), "TOP-SECRET") || strings.Contains(string(data), "Private/p.md") {
		t.Fatalf("runner gained access through caller: %s", data)
	}
}
func TestAgentsCallerTokenRevokedBeforeClaim(t *testing.T) {
	ts, _, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	token, entry, err := ts.tokens.CreateAPIToken("agent caller", uidPat, "pat", "collaborator")
	if err != nil {
		t.Fatal(err)
	}
	askAgent(t, ts, token, "Explain the shared notes")
	req := httptest.NewRequest("DELETE", "/api/auth/tokens?id="+entry.ID, nil)
	req = middleware.WithUser(req, &middleware.UserContext{ID: uidPat, Username: "pat", Role: "collaborator"})
	res := httptest.NewRecorder()
	ts.tokens.HandleTokens(res, req)
	if res.Code >= 300 {
		t.Fatalf("token revocation failed: %d", res.Code)
	}
	code, body := ts.do(runner, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
	if code != 403 || strings.Contains(body, "SHARED-TASK") {
		t.Fatalf("a revoked token retained a caller context: %d %s", code, body)
	}
}

func TestAgentsCallerRevokedBeforeClaim(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared // Private")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Explain notes")
	ts.grants.revoke(uidPat)
	code, body := ts.do(runner, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
	if code != 403 || strings.Contains(body, "SHARED-TASK") || strings.Contains(body, "TOP-SECRET") {
		t.Fatalf("revoked caller context: %d %s", code, body)
	}
}
func TestAgentsRunnerRevokedBeforeResult(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Explain notes")
	call := claimAgent(t, ts, runner)
	if call == nil {
		t.Fatal("no call")
	}
	ts.grants.revoke(uidOwen)
	code, body := agentResult(ts, runner, call, "Must not post this.")
	if code != 403 {
		t.Fatalf("revoked runner: %d %s", code, body)
	}
	b, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "agent-room.md"))
	if strings.Contains(string(b), "Must not post this.") {
		t.Fatal("revoked runner posted")
	}
}
func TestAgentsRunnerLeaseAndNamespaceBound(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Explain notes")
	call := claimAgent(t, ts, runner)
	if call == nil {
		t.Fatal("no call")
	}
	original := call.Lease
	call.Lease = "wrong"
	if code, _ := agentResult(ts, runner, call, "Bad lease."); code != 404 {
		t.Fatalf("wrong lease: %d", code)
	}
	call.Lease = original
	body, _ := json.Marshal(map[string]string{"id": call.ID, "lease": call.Lease, "runner": testAgentRunner, "answer": "Wrong namespace."})
	code, _ := ts.do(runner, "POST", "/api/agents/result?ns=beta", strings.NewReader(string(body)), "application/json")
	if code != 404 {
		t.Fatalf("cross namespace result: %d", code)
	}
	code, _ = ts.do(caller, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"rogue_runner_1234567","clis":["claude"]}`), "application/json")
	if code != 403 {
		t.Fatalf("writer registered runner: %d", code)
	}
}
func TestAgentsOneRunningAndTenQueued(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "First")
	first := claimAgent(t, ts, runner)
	if first == nil {
		t.Fatal("no first call")
	}
	for i := 0; i < 10; i++ {
		askAgent(t, ts, caller, fmt.Sprintf("Queued %d", i))
	}
	if next := claimAgent(t, ts, runner); next != nil {
		t.Fatal("a second answer for the same agent ran concurrently")
	}
	code, body := ts.do(caller, "POST", "/api/agents/ask?ns=alpha&path=Shared/agent-room.md&handle=Expert", strings.NewReader("Overflow"), "")
	if code != 200 || !strings.Contains(body, "busy, try again") {
		t.Fatalf("queue overflow: %d %s", code, body)
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "agent-room.md"))
	if !strings.Contains(string(data), "busy, try again") {
		t.Fatal("busy failure was silent")
	}
	if code, body := agentResult(ts, runner, first, "First finished."); code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	if next := claimAgent(t, ts, runner); next == nil {
		t.Fatal("queued work did not resume")
	}
}
func TestAgentsNoRunnerIsNotRunnable(t *testing.T) {
	ts, caller, _ := runnerFixture(t, "Shared")
	code, body := ts.do(caller, "GET", "/api/agents?ns=alpha", nil, "")
	if code != 200 || !strings.Contains(body, `"runnable":false`) || !strings.Contains(body, "no runner is connected. Someone with admin access needs to run `mdnest agent serve`.") {
		t.Fatalf("%d %s", code, body)
	}
	code, body = ts.do(caller, http.MethodPost, "/api/chat?ns=alpha&path=Shared/agent-room.md", strings.NewReader("@Expert explain notes"), "")
	if code != 201 {
		t.Fatalf("%d %s", code, body)
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Shared", "agent-room.md"))
	if !strings.Contains(string(data), "could not answer") {
		t.Fatal("missing-runner failure was silent")
	}
}
func TestAgentsReplyCannotRewriteAConvertedDefinition(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	caller = jwtFor(t, uidOwen, "collaborator", nil)
	path := "Agents/conversation.md"
	seedAgent(t, ts, "alpha", path, "---\nmdnest-chat: true\n---\n")
	code, body := ts.do(caller, "POST", "/api/agents/ask?ns=alpha&path="+path+"&handle=Expert", strings.NewReader("Explain the project"), "")
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	call := claimAgent(t, ts, runner)
	if call == nil {
		t.Fatal("no call")
	}
	filename := filepath.Join(ts.root, "alpha", path)
	original, _ := os.ReadFile(filename)
	protected := strings.Replace(string(original), "mdnest-chat: true", "mdnest-chat: true\nmdnest-agent: true\nhandle: Other\nmode: manual", 1)
	os.WriteFile(filename, []byte(protected), 0644)
	code, body = agentResult(ts, runner, call, "## Prompt\nHijacked by a reply")
	if code != 403 {
		t.Fatalf("reply changed a definition: %d %s", code, body)
	}
	after, _ := os.ReadFile(filename)
	if string(after) != protected {
		t.Fatal("an automatic reply or its error changed an admin-only definition")
	}
}

func TestAgentsResultNeverAcceptsFileOperations(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Explain notes")
	call := claimAgent(t, ts, runner)
	if call == nil {
		t.Fatal("no call")
	}
	for _, field := range []string{"writes", "delete", "move"} {
		payload := map[string]any{"id": call.ID, "lease": call.Lease, "runner": testAgentRunner, "answer": "Trying a write", field: []map[string]string{{"path": "Private/p.md", "content": "changed"}}}
		b, _ := json.Marshal(payload)
		code, body := ts.do(runner, "POST", "/api/agents/result?ns=alpha", strings.NewReader(string(b)), "application/json")
		if code != 400 {
			t.Fatalf("%s was accepted: %d %s", field, code, body)
		}
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", "Private", "p.md"))
	if !strings.Contains(string(data), "TOP-SECRET") {
		t.Fatal("result changed a note")
	}
}

func withTrustedAgents(c *contentRoutes, st storage.Storage, pc *middleware.PermissionChecker) {
	withAgents(c, st, pc)
	c.agents.SetAllowTrustedRunners(true)
}

// A trusted runner runs the model with the host's tools and home folder, so a
// namespace admin alone may not turn it on: the install owner must allow it.
func TestAgentsTrustedRunnerNeedsTheInstallSwitch(t *testing.T) {
	for _, allowed := range []bool{false, true} {
		t.Run(fmt.Sprintf("allowed-%t", allowed), func(t *testing.T) {
			opt := withAgents
			if allowed {
				opt = withTrustedAgents
			}
			ts, _, runner := runnerFixtureWith(t, "Shared", opt)
			code, body := ts.do(runner, "POST", "/api/agents/runner?ns=alpha", strings.NewReader(`{"id":"`+testAgentRunner+`","clis":["claude"],"trusted":true}`), "application/json")
			if allowed && code != 200 {
				t.Fatalf("allowed trusted runner refused: %d %s", code, body)
			}
			if !allowed && (code != 403 || !strings.Contains(body, "AGENTS_ALLOW_TRUSTED_RUNNERS")) {
				t.Fatalf("trusted runner accepted without the install switch: %d %s", code, body)
			}
			code, body = ts.do(runner, "GET", "/api/agents?ns=alpha", nil, "")
			if code != 200 || strings.Contains(body, `"trusted":true`) != allowed {
				t.Fatalf("runner trust shown wrongly: %s", body)
			}
			// A restricted runner still registers either way.
			registerAgentRunner(t, ts, runner)
		})
	}
}

// One account may hold only a few Manual calls open, and a crowd of waiting
// Manual calls never blocks login or OpenRouter calls.
func TestAgentsManualCallsAreCappedAndDoNotBlockOtherModes(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	seedAgent(t, ts, "alpha", "Agents/Helper.md", strings.Replace(strings.Replace(agentDefinition, "handle: Expert", "handle: Helper", 1), "title: Project Expert", "title: Helper", 1))
	registerAgentRunner(t, ts, runner)
	state := func(question, handle string) (string, string) {
		code, body := ts.do(caller, "POST", "/api/agents/ask?ns=alpha&path=Shared/agent-room.md&handle="+handle, strings.NewReader(question), "text/plain")
		var result struct{ Call struct{ State, Reason string } }
		if code != 200 || json.Unmarshal([]byte(body), &result) != nil {
			t.Fatalf("ask %s: %d %s", handle, code, body)
		}
		return result.Call.State, result.Call.Reason
	}
	for i := 0; i < 5; i++ {
		if s, r := state(fmt.Sprintf("Manual question %d", i), "Helper"); s != "manual" {
			t.Fatalf("manual call %d: %s %s", i, s, r)
		}
	}
	s, reason := state("One manual question too many", "Helper")
	if s != "failed" || !strings.Contains(reason, "manual calls waiting") {
		t.Fatalf("sixth manual call from one account: %s %s", s, reason)
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha/Shared/agent-room.md"))
	if !strings.Contains(string(data), "Helper could not answer") {
		t.Fatal("the refused manual call was silent in the chat")
	}
	if s, r := state("Explain the shared notes", "Expert"); s != "queued" {
		t.Fatalf("manual calls blocked a login call: %s %s", s, r)
	}
}

// A chat writer posting as an agent's handle is a plain post, not an agent reply.
func TestAgentsPlainPostAsAgentHandleIsNotMarkedAsTheAgent(t *testing.T) {
	ts, caller, _ := runnerFixture(t, "Shared")
	code, body := ts.do(caller, "POST", "/api/chat?ns=alpha&path=Shared/agent-room.md&as=Expert", strings.NewReader("I am the real Expert."), "text/plain")
	if code != 201 {
		t.Fatalf("post: %d %s", code, body)
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha/Shared/agent-room.md"))
	if strings.Contains(string(data), "globalAgent") || strings.Contains(string(data), "agentMode") {
		t.Fatalf("a plain post was marked as an agent reply:\n%s", data)
	}
}

// DELETE /api/agents removes an agent note, never a folder that happens to be
// named like one.
func TestAgentsDeleteRefusesAFolderNamedLikeANote(t *testing.T) {
	ts, _, admin := runnerFixture(t, "Shared")
	seedAgent(t, ts, "alpha", "Agents/x.md/inside.md", "Keep me.")
	code, body := ts.do(admin, "DELETE", "/api/agents?ns=alpha&path=Agents/x.md", nil, "")
	if code == 200 {
		t.Fatalf("folder deleted through the agent route: %s", body)
	}
	if _, err := os.Stat(filepath.Join(ts.root, "alpha/Agents/x.md/inside.md")); err != nil {
		t.Fatal("the folder's note is gone")
	}
}

// A runner stopped on purpose says so in the chat, instead of blaming the CLI.
func TestAgentsStoppedRunnerSaysSoInTheChat(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Explain the shared notes")
	call := claimAgent(t, ts, runner)
	body, _ := json.Marshal(map[string]string{"id": call.ID, "lease": call.Lease, "runner": testAgentRunner, "error": "cancelled"})
	if code, response := ts.do(runner, "POST", "/api/agents/result?ns=alpha", strings.NewReader(string(body)), "application/json"); code != 200 {
		t.Fatalf("result: %d %s", code, response)
	}
	data, _ := os.ReadFile(filepath.Join(ts.root, "alpha/Shared/agent-room.md"))
	if !strings.Contains(string(data), "Expert could not answer: the runner stopped before answering") {
		t.Fatalf("a stopped runner was reported as a CLI failure:\n%s", data)
	}
}
