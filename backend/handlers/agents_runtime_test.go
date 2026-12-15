package handlers

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/storage"
)

func TestAgentsManualReplyExpiresAfterThirtyMinutes(t *testing.T) {
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "notes", "Agents"), 0755)
	os.MkdirAll(filepath.Join(root, "notes", "Shared"), 0755)
	definition := "---\nmdnest-agent: true\nhandle: Expert\nmode: manual\n---\n\n## Prompt\nHelp.\n\n## Memory\n"
	room := "---\nmdnest-chat: true\n---\n"
	os.WriteFile(filepath.Join(root, "notes", "Agents/Expert.md"), []byte(definition), 0644)
	os.WriteFile(filepath.Join(root, "notes", "Shared/room.md"), []byte(room), 0644)
	st, _ := storage.NewLocalStorage(root)
	chat := NewChatHandler(st, func(_ *http.Request, n []string) []string { return n }, func(*http.Request, string, string) bool { return true }, "owner", false)
	h := NewAgentsHandler(st, NewNoteHandler(st))
	h.SetExecution(chat, func(next http.Handler) http.Handler { return next })
	agent, _ := parseAgent("Agents/Expert.md", definition)
	id := "manual_expired_1234567890"
	h.runtime.jobs[id] = &agentCall{AgentCallState: AgentCallState{ID: id, Handle: "Expert", State: "manual"}, ns: "notes", path: "Shared/room.md", agent: agent, caller: "single", headers: http.Header{}, created: time.Now().Add(-31 * time.Minute)}
	req := httptest.NewRequest("POST", "/api/chat?ns=notes&path=Shared/room.md&as=Expert", strings.NewReader("An expired reply."))
	req.Header.Set(AgentCallHeader, id)
	res := httptest.NewRecorder()
	h.Guard(http.HandlerFunc(h.HandleManualReply)).ServeHTTP(res, req)
	if res.Code != 404 {
		t.Fatalf("expired Manual reply accepted: %d", res.Code)
	}
	data, _ := os.ReadFile(filepath.Join(root, "notes", "Shared/room.md"))
	if string(data) != room {
		t.Fatal("expired call changed the chat")
	}
}

func TestAgentsMemoryRejectsExpiredCallsAndRunnerHeartbeats(t *testing.T) {
	for _, kind := range []string{"manual expired", "login expired", "stale runner", "active login"} {
		t.Run(kind, func(t *testing.T) {
			root := t.TempDir()
			os.MkdirAll(filepath.Join(root, "notes/Agents"), 0755)
			mode := "login"
			if kind == "manual expired" {
				mode = "manual"
			}
			definition := "---\nmdnest-agent: true\nhandle: Expert\nmode: " + mode + "\ncli: claude\nknowledge: Shared\n---\n\n## Prompt\nHelp.\n\n## Memory\n"
			filename := filepath.Join(root, "notes/Agents/Expert.md")
			os.WriteFile(filename, []byte(definition), 0644)
			st, _ := storage.NewLocalStorage(root)
			h := NewAgentsHandler(st, NewNoteHandler(st))
			h.SetExecution(nil, func(next http.Handler) http.Handler { return next })
			now := time.Now()
			h.runtime.now = func() time.Time { return now }
			a, _ := parseAgent("Agents/Expert.md", definition)
			key := runnerKey("notes", "test_runner")
			job := &agentCall{AgentCallState: AgentCallState{ID: "memory_call", State: "running"}, ns: "notes", path: "Shared/room.md", question: "Remember the review", chain: agentChain{humanRememberOK: true}, agent: a, caller: "single", runner: key, lease: "test_lease", started: now, created: now, headers: http.Header{}}
			seen := now
			switch kind {
			case "manual expired":
				job.State = "manual"
				job.created = now.Add(-31 * time.Minute)
			case "login expired":
				job.started = now.Add(-6 * time.Minute)
			case "stale runner":
				seen = now.Add(-100 * time.Second)
			}
			h.runtime.jobs[job.ID] = job
			h.runtime.runners[key] = agentRunner{owner: "single", seen: seen}
			req := httptest.NewRequest("POST", "/api/agents/memory?ns=notes&path=Agents/Expert.md", strings.NewReader(`{"id":"memory_call","runner":"test_runner","lease":"test_lease","fact":"The review is Friday."}`))
			if mode == "manual" {
				req.Header.Set(AgentCallHeader, job.ID)
			}
			res := httptest.NewRecorder()
			h.Guard(http.HandlerFunc(h.HandleMemory)).ServeHTTP(res, req)
			data, _ := os.ReadFile(filename)
			if kind == "active login" {
				if res.Code != 200 || !strings.Contains(string(data), "The review is Friday.") {
					t.Fatalf("active lease: %d %s", res.Code, res.Body.String())
				}
			} else if res.Code != 404 || string(data) != definition {
				t.Fatalf("expired memory accepted: %d", res.Code)
			}
		})
	}
}

func TestAgentsRunnerHeartbeatAndUnsupportedCLI(t *testing.T) {
	h := NewAgentsHandler(nil, nil)
	h.SetExecution(&ChatHandler{}, func(next http.Handler) http.Handler { return next })
	now := time.Now()
	h.runtime.now = func() time.Time { return now }
	h.runtime.runners[runnerKey("notes", "r_test")] = agentRunner{clis: map[string]bool{"claude": true, "codex": true}, seen: now.Add(-30 * time.Second)}
	a := Agent{Handle: "Expert", Mode: "login", CLI: "claude", Knowledge: "Shared"}
	if !h.runnable("notes", a).Runnable || len(h.Modes()) != 2 {
		t.Fatal("live runner not reflected in availability")
	}
	a.CLI = "codex"
	if h.runnable("notes", a).Runnable {
		t.Fatal("unverified Codex became runnable")
	}
	a.CLI = "claude"
	now = now.Add(100 * time.Second)
	if h.runnable("notes", a).Runnable || len(h.Modes()) != 1 {
		t.Fatal("expired heartbeat stayed runnable")
	}
}

func TestAgentsConnectedRunnerWithoutIsolatedSigninHasHonestReason(t *testing.T) {
	h := NewAgentsHandler(nil, nil)
	h.SetExecution(&ChatHandler{}, func(next http.Handler) http.Handler { return next })
	h.runtime.runners[runnerKey("notes", "signed_out")] = agentRunner{clis: map[string]bool{}, seen: time.Now()}
	a := h.runnable("notes", Agent{Handle: "Expert", Mode: "login", CLI: "claude", Knowledge: "Shared"})
	if a.Runnable || !strings.Contains(a.WhyNot, "connected runner") || !strings.Contains(a.WhyNot, "isolated") || strings.Contains(a.WhyNot, "no runner connected") {
		t.Fatalf("misleading readiness reason: %q", a.WhyNot)
	}
}

func TestAgentsServerLeaseTimeoutPostsFailure(t *testing.T) {
	root := t.TempDir()
	ns := "notes"
	os.MkdirAll(filepath.Join(root, ns, "Agents"), 0755)
	os.MkdirAll(filepath.Join(root, ns, "Shared"), 0755)
	definition := "---\nmdnest-agent: true\nhandle: Expert\nmode: login\ncli: claude\nknowledge: Shared\n---\n\n## Prompt\nHelp.\n\n## Memory\n"
	os.WriteFile(filepath.Join(root, ns, "Agents/Expert.md"), []byte(definition), 0644)
	os.WriteFile(filepath.Join(root, ns, "Shared/room.md"), []byte("---\nmdnest-chat: true\n---\n"), 0644)
	os.WriteFile(filepath.Join(root, ns, "Shared/a.md"), []byte("Only shared example data."), 0644)
	st, _ := storage.NewLocalStorage(root)
	note := NewNoteHandler(st)
	chat := NewChatHandler(st, func(_ *http.Request, n []string) []string { return n }, func(*http.Request, string, string) bool { return true }, "owner", false)
	h := NewAgentsHandler(st, note)
	h.SetExecution(chat, func(next http.Handler) http.Handler { return next })
	h.runtime.timeout = 200 * time.Millisecond
	request := func(handler http.HandlerFunc, url, body string) *httptest.ResponseRecorder {
		r := httptest.NewRecorder()
		h.Guard(handler).ServeHTTP(r, httptest.NewRequest("POST", url, strings.NewReader(body)))
		return r
	}
	reg := request(h.HandleRunner, "/api/agents/runner?ns=notes", `{"id":"runner_timeout_123456","clis":["claude"]}`)
	if reg.Code != 200 {
		t.Fatal(reg.Body.String())
	}
	ask := request(h.HandleAsk, "/api/agents/ask?ns=notes&path=Shared/room.md&handle=Expert", "Explain the shared example")
	if ask.Code != 200 {
		t.Fatal(ask.Body.String())
	}
	claim := request(h.HandleClaim, "/api/agents/claim?ns=notes", `{"runner":"runner_timeout_123456"}`)
	if claim.Code != 200 {
		t.Fatal(claim.Body.String())
	}
	deadline := time.NewTimer(3 * time.Second)
	defer deadline.Stop()
	poll := time.NewTicker(10 * time.Millisecond)
	defer poll.Stop()
	for {
		select {
		case <-poll.C:
			data, _ := st.ReadFile(httptest.NewRequest("GET", "/", nil).Context(), ns, "Shared/room.md")
			if strings.Contains(string(data), "the runner timed out") {
				states := h.CallStates(nil, ns, "Shared/room.md")
				if len(states) != 1 || states[0].State != "failed" {
					t.Fatal(states)
				}
				return
			}
		case <-deadline.C:
			t.Fatal("a lost runner lease did not post its timeout failure")
		}
	}
}

// A runner that dies without a word (kill -9, lost network) must not leave a
// call "thinking" for the full 5 minute lease or "queued" for most of an hour.
func TestAgentsLostRunnerFailsItsCallsAfterHeartbeat(t *testing.T) {
	root := t.TempDir()
	ns := "notes"
	os.MkdirAll(filepath.Join(root, ns, "Agents"), 0755)
	os.MkdirAll(filepath.Join(root, ns, "Shared"), 0755)
	definition := "---\nmdnest-agent: true\nhandle: Expert\nmode: login\ncli: claude\nknowledge: Shared\n---\n\n## Prompt\nHelp.\n\n## Memory\n"
	os.WriteFile(filepath.Join(root, ns, "Agents/Expert.md"), []byte(definition), 0644)
	os.WriteFile(filepath.Join(root, ns, "Shared/room.md"), []byte("---\nmdnest-chat: true\n---\n"), 0644)
	st, _ := storage.NewLocalStorage(root)
	chat := NewChatHandler(st, func(_ *http.Request, n []string) []string { return n }, func(*http.Request, string, string) bool { return true }, "owner", false)
	h := NewAgentsHandler(st, NewNoteHandler(st))
	h.SetExecution(chat, func(next http.Handler) http.Handler { return next })
	var mu sync.Mutex
	now := time.Now()
	h.runtime.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	request := func(handler http.HandlerFunc, url, body string) *httptest.ResponseRecorder {
		r := httptest.NewRecorder()
		h.Guard(handler).ServeHTTP(r, httptest.NewRequest("POST", url, strings.NewReader(body)))
		return r
	}
	if r := request(h.HandleRunner, "/api/agents/runner?ns=notes", `{"id":"runner_lost_1234567890","clis":["claude"]}`); r.Code != 200 {
		t.Fatal(r.Body.String())
	}
	for _, q := range []string{"First question", "Second question"} {
		if r := request(h.HandleAsk, "/api/agents/ask?ns=notes&path=Shared/room.md&handle=Expert", q); r.Code != 200 {
			t.Fatal(r.Body.String())
		}
	}
	if r := request(h.HandleClaim, "/api/agents/claim?ns=notes", `{"runner":"runner_lost_1234567890"}`); r.Code != 200 || !strings.Contains(r.Body.String(), `"lease"`) {
		t.Fatal(r.Body.String())
	}
	// The runner stops sending heartbeats. 100 s later it counts as gone.
	mu.Lock()
	now = now.Add(100 * time.Second)
	mu.Unlock()
	h.checkLostRunners()
	states := h.CallStates(nil, ns, "Shared/room.md")
	if len(states) != 2 || states[0].State != "failed" || states[1].State != "failed" {
		t.Fatalf("calls of a lost runner kept waiting: %+v", states)
	}
	data, _ := os.ReadFile(filepath.Join(root, ns, "Shared/room.md"))
	if strings.Count(string(data), "Expert could not answer") != 2 || !strings.Contains(string(data), "runner stopped") || !strings.Contains(string(data), "no runner is connected") {
		t.Fatalf("lost runner did not tell the chat:\n%s", data)
	}
}

// A live runner keeps its running and queued calls.
func TestAgentsLiveRunnerKeepsItsCalls(t *testing.T) {
	h := NewAgentsHandler(nil, nil)
	h.SetExecution(nil, func(next http.Handler) http.Handler { return next })
	now := time.Now()
	h.runtime.now = func() time.Time { return now }
	key := runnerKey("notes", "runner_live_1234567890")
	h.runtime.runners[key] = agentRunner{owner: "single", clis: map[string]bool{"claude": true}, seen: now.Add(-60 * time.Second)}
	a := Agent{Handle: "Expert", Mode: "login", CLI: "claude", Knowledge: "Shared"}
	h.runtime.jobs["run"] = &agentCall{AgentCallState: AgentCallState{ID: "run", Handle: "Expert", State: "running"}, ns: "notes", agent: a, runner: key, created: now.Add(-200 * time.Second), started: now.Add(-100 * time.Second)}
	h.runtime.jobs["wait"] = &agentCall{AgentCallState: AgentCallState{ID: "wait", Handle: "Expert", State: "queued"}, ns: "notes", agent: a, created: now.Add(-200 * time.Second)}
	h.runtime.order = []string{"run", "wait"}
	h.checkLostRunners()
	if h.runtime.jobs["run"].State != "running" || h.runtime.jobs["wait"].State != "queued" {
		t.Fatal("a live runner's calls were failed")
	}
}

// The provider key travels with every call, so plain HTTP is only accepted for
// a proxy on the same machine.
func TestAgentsOpenRouterRefusesClearTextRemoteURL(t *testing.T) {
	for url, ok := range map[string]bool{"https://openrouter.ai/api/v1": true, "http://127.0.0.1:9999/v1": true, "http://localhost:9999/v1": true, "http://[::1]:9999/v1": true, "http://gateway.example.com/v1": false, "http://10.0.0.5/v1": false} {
		h := NewAgentsHandler(nil, nil)
		h.SetOpenRouter(AgentsOpenRouterConfig{Key: "sk-test", BaseURL: url, Models: []string{"m"}})
		if (h.openrouter.unavailable == "") != ok {
			t.Errorf("%s: unavailable=%q", url, h.openrouter.unavailable)
		}
	}
}

// Calls live in memory. On a graceful shutdown (docker restart, a deploy) each
// open call tells its chat, so no mention is left without an answer.
func TestAgentsShutdownFailsOpenCallsInTheirChats(t *testing.T) {
	root := t.TempDir()
	ns := "notes"
	os.MkdirAll(filepath.Join(root, ns, "Agents"), 0755)
	os.MkdirAll(filepath.Join(root, ns, "Shared"), 0755)
	login := "---\nmdnest-agent: true\nhandle: Expert\nmode: login\ncli: claude\nknowledge: Shared\n---\n\n## Prompt\nHelp.\n\n## Memory\n"
	manual := "---\nmdnest-agent: true\nhandle: Guide\nmode: manual\nknowledge: Shared\n---\n\n## Prompt\nHelp.\n\n## Memory\n"
	os.WriteFile(filepath.Join(root, ns, "Agents/Expert.md"), []byte(login), 0644)
	os.WriteFile(filepath.Join(root, ns, "Agents/Guide.md"), []byte(manual), 0644)
	for _, room := range []string{"one", "two"} {
		os.WriteFile(filepath.Join(root, ns, "Shared/"+room+".md"), []byte("---\nmdnest-chat: true\n---\n"), 0644)
	}
	st, _ := storage.NewLocalStorage(root)
	chat := NewChatHandler(st, func(_ *http.Request, n []string) []string { return n }, func(*http.Request, string, string) bool { return true }, "owner", false)
	h := NewAgentsHandler(st, NewNoteHandler(st))
	h.SetExecution(chat, func(next http.Handler) http.Handler { return next })
	request := func(handler http.HandlerFunc, url, body string) *httptest.ResponseRecorder {
		r := httptest.NewRecorder()
		h.Guard(handler).ServeHTTP(r, httptest.NewRequest("POST", url, strings.NewReader(body)))
		return r
	}
	if r := request(h.HandleRunner, "/api/agents/runner?ns=notes", `{"id":"runner_shutdown_1234567890","clis":["claude"]}`); r.Code != 200 {
		t.Fatal(r.Body.String())
	}
	for _, ask := range []string{"Expert&path=Shared/one.md", "Expert&path=Shared/two.md", "Guide&path=Shared/two.md"} {
		if r := request(h.HandleAsk, "/api/agents/ask?ns=notes&handle="+ask, "A question"); r.Code != 200 {
			t.Fatal(r.Body.String())
		}
	}
	if r := request(h.HandleClaim, "/api/agents/claim?ns=notes", `{"runner":"runner_shutdown_1234567890"}`); r.Code != 200 || !strings.Contains(r.Body.String(), `"lease"`) {
		t.Fatal(r.Body.String())
	}
	if n := h.FailOpenCalls(2 * time.Second); n != 3 {
		t.Fatalf("shutdown failed %d open calls, want 3", n)
	}
	one, _ := os.ReadFile(filepath.Join(root, ns, "Shared/one.md"))
	two, _ := os.ReadFile(filepath.Join(root, ns, "Shared/two.md"))
	if strings.Count(string(one), "the server restarted") != 1 || !strings.Contains(string(two), "Expert could not answer: the server restarted") || !strings.Contains(string(two), "Guide could not answer: the server restarted") {
		t.Fatalf("open calls were not reported at shutdown:\n%s\n%s", one, two)
	}
	// Nothing new is queued once shutdown has started.
	if r := request(h.HandleAsk, "/api/agents/ask?ns=notes&handle=Expert&path=Shared/one.md", "Late question"); !strings.Contains(r.Body.String(), "restarting") {
		t.Fatalf("a call was queued after the shutdown sweep: %s", r.Body.String())
	}
}

// Behind the "not runnable" check, every reader and writer refuses an agent
// with no folder by itself, so none can widen to the whole workspace.
func TestAgentsWithoutAFolderReadAndWriteNothing(t *testing.T) {
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "notes/Agents"), 0755)
	os.WriteFile(filepath.Join(root, "notes/room.md"), []byte("---\nmdnest-chat: true\n---\n"), 0644)
	os.WriteFile(filepath.Join(root, "notes/root.md"), []byte("root note"), 0644)
	st, _ := storage.NewLocalStorage(root)
	h := NewAgentsHandler(st, NewNoteHandler(st))
	for _, knowledge := range []string{"", "/", ".", " // "} {
		definition := "---\nmdnest-agent: true\nhandle: Expert\nmode: login\ncli: claude\nknowledge: " + knowledge + "\ncan-write: true\n---\n\n## Prompt\nHelp.\n\n## Memory\n"
		os.WriteFile(filepath.Join(root, "notes/Agents/Expert.md"), []byte(definition), 0644)
		a, _ := parseAgent("Agents/Expert.md", definition)
		chain := agentChain{humanRememberOK: true, humanWriteOK: true}
		j := &agentCall{ns: "notes", path: "room.md", question: "Remember the root note", agent: a, chain: chain}
		req := httptest.NewRequest("GET", "/api/agents?ns=notes", nil)
		if got, err := h.buildContext(req, req, j, a); err == nil || len(got.Knowledge) != 0 || len(got.Files) != 0 {
			t.Fatalf("%q: context built: %v %+v", knowledge, err, got)
		}
		if p, err := h.agentWritePath(req, j, "new.md"); err == nil {
			t.Fatalf("%q: may write %s", knowledge, p)
		}
		if err := h.appendAgentMemory(req, j, "A fact."); err == nil {
			t.Fatalf("%q: memory was written", knowledge)
		}
	}
	none := &agentKnowledgeStorage{Storage: st, read: func(string) bool { return true }}
	if files := NewSearchHandler(none).getFiles(t.Context(), "notes"); len(files) != 0 {
		t.Fatalf("no folders still listed %v", files)
	}
	if f, err := none.Open(t.Context(), "notes", "root.md"); err == nil {
		f.Close()
		t.Fatal("no folders still opened a note")
	}
}
