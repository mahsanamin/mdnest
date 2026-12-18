package handlers

import (
	"net/http"
	"strings"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
)

// "Ready" must be true, and an admin must be able to check it: failures that
// will repeat are remembered here, and the Agent Den's Test button asks an
// agent one fixed question without a chat.

// agentRefusal is a failure that will happen again on every call, kept until
// the definition changes, a runner connects (Login), or a test succeeds.
type agentRefusal struct {
	agent  Agent
	reason string
}

// agentRefused is the error of a provider call that will fail the same way
// next time.
type agentRefused string

func (e agentRefused) Error() string { return string(e) }

func (rt *agentRuntime) refuse(ns string, a Agent, reason string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	rt.refusals[activityKey(ns, a.Handle)] = agentRefusal{agent: a, reason: reason}
}

// forgetRefusalsLocked drops the Login refusals of a namespace.
func (rt *agentRuntime) forgetRefusalsLocked(ns string) {
	for key, refusal := range rt.refusals {
		if strings.HasPrefix(key, ns+"\x00") && refusal.agent.Mode == "login" {
			delete(rt.refusals, key)
		}
	}
}

// withRefusal marks an agent not ready when its last refusal still stands.
func (h *AgentsHandler) withRefusal(ns string, a Agent) Agent {
	if h.runtime == nil || !a.Runnable {
		return a
	}
	h.runtime.mu.Lock()
	refusal, ok := h.runtime.refusals[activityKey(ns, a.Handle)]
	h.runtime.mu.Unlock()
	if ok && sameAgentPolicy(a, refusal.agent) {
		a.Runnable, a.blocked, a.WhyNot = false, true, refusal.reason
	}
	return a
}

// dropStaleAgentState forgets the refusals and the kept test answers of
// definitions that changed or are gone. agents is the full current list.
func (h *AgentsHandler) dropStaleAgentState(ns string, agents []Agent) {
	if h.runtime == nil {
		return
	}
	current := map[string]Agent{}
	for _, a := range agents {
		current[activityKey(ns, a.Handle)] = a
	}
	stale := func(handle string, was Agent) bool {
		a, ok := current[activityKey(ns, handle)]
		return !ok || !sameAgentPolicy(a, was)
	}
	rt := h.runtime
	rt.mu.Lock()
	defer rt.mu.Unlock()
	for key, refusal := range rt.refusals {
		if strings.HasPrefix(key, ns+"\x00") && stale(refusal.agent.Handle, refusal.agent) {
			delete(rt.refusals, key)
		}
	}
	for id, j := range rt.jobs {
		if j.test && j.ns == ns && !j.finished.IsZero() && stale(j.Handle, j.tested) {
			delete(rt.jobs, id)
		}
	}
}

// agentTestsPerMinute keeps the button from using up the provider's daily count.
const agentTestsPerMinute = 4

func (rt *agentRuntime) mayTest(owner string) bool {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	recent := []time.Time{}
	for _, at := range rt.testStarts[owner] {
		if rt.now().Sub(at) < time.Minute {
			recent = append(recent, at)
		}
	}
	ok := len(recent) < agentTestsPerMinute
	if ok {
		recent = append(recent, rt.now())
	}
	rt.testStarts[owner] = recent
	return ok
}

// agentTestQuestion asks for nothing but a short answer, so a test can never
// write a note or a memory.
const agentTestQuestion = "This is a test from a workspace admin. In one or two short sentences, say what you help with and name one note you can read."

// agentTestAnswerLimit bounds what is kept in memory for the admin to read.
const agentTestAnswerLimit = 4000

type agentTestState struct {
	ID      string `json:"id"`
	Handle  string `json:"handle"`
	State   string `json:"state"`
	Answer  string `json:"answer,omitempty"`
	Reason  string `json:"reason,omitempty"`
	Seconds int    `json:"seconds"`
}

// HandleTest: POST /api/agents/test?ns=&handle= starts a test, GET with &id=
// reads it. Agent admins only, and only the account that started it can read
// it. The call takes the normal path and counts against the same limits, but
// nothing is written anywhere: the answer stays in memory for about an hour,
// and goes when the definition changes.
func (h *AgentsHandler) HandleTest(w http.ResponseWriter, r *http.Request) {
	ns := RequireNamespaceStore(r.Context(), h.store, w, r)
	if ns == "" {
		return
	}
	if h.runtime == nil || !agentAdmin(r, ns) {
		middleware.DenyJSON(w)
		return
	}
	switch r.Method {
	case http.MethodGet:
		h.list(r, ns) // drops the answer of a definition that changed since
		rt := h.runtime
		rt.mu.Lock()
		j := rt.jobs[r.URL.Query().Get("id")]
		if j == nil || !j.test || j.ns != ns || j.caller != runnerOwner(r) {
			rt.mu.Unlock()
			chatJSONError(w, 404, "this test is gone, or the agent changed since. Test it again.")
			return
		}
		end := j.finished
		if end.IsZero() {
			end = rt.now()
		}
		out := agentTestState{ID: j.ID, Handle: j.Handle, State: j.State, Answer: j.answer, Reason: j.Reason, Seconds: int(end.Sub(j.created).Seconds() + 0.5)}
		rt.mu.Unlock()
		if runes := []rune(out.Answer); len(runes) > agentTestAnswerLimit {
			out.Answer = string(runes[:agentTestAnswerLimit]) + "..."
		}
		agentJSON(w, out)
	case http.MethodPost:
		a, ok := h.find(r, ns, r.URL.Query().Get("handle"))
		if !ok {
			chatJSONError(w, 404, "agent not found")
			return
		}
		if a.Mode == "manual" {
			chatJSONError(w, 400, "a Manual agent has nothing to test: its prompt is pasted by the person who asks")
			return
		}
		if !h.runtime.mayTest(runnerOwner(r)) {
			chatJSONError(w, 429, "that is enough tests for one minute. Wait a moment, then try again.")
			return
		}
		state := h.startTest(r, ns, a)
		agentJSON(w, agentTestState{ID: state.ID, Handle: state.Handle, State: state.State, Reason: state.Reason})
	default:
		chatJSONError(w, 405, "method not allowed")
	}
}

func (h *AgentsHandler) startTest(r *http.Request, ns string, a Agent) AgentCallState {
	failed := func(reason string) AgentCallState {
		return AgentCallState{Handle: a.Handle, State: "failed", Reason: reason}
	}
	// A refused agent is tested anyway: that is how a fix is confirmed.
	if !a.Runnable && !a.blocked {
		return failed(a.WhyNot)
	}
	roots, err := agentKnowledgeFolders(a.Knowledge)
	if err != nil {
		return failed(err.Error() + agentFixInDen)
	}
	// With no chat, access is checked on a knowledge folder instead.
	folder := ""
	for _, root := range roots {
		if agentCanRead(r, ns, root) {
			folder = root
			break
		}
	}
	if folder == "" {
		return failed("you cannot read its knowledge folders, and an agent only sees what the person asking can read. Ask for read access, or have someone with access test it.")
	}
	if a.Mode == "login" && !h.runnerCanRead(ns, a.CLI, folder) {
		return failed("the connected runner's account cannot read its knowledge folders. An admin needs to give that account read access.")
	}
	id := agentRandomID()
	if id == "" {
		return failed("the server could not start the test. Try again.")
	}
	return h.enqueueJob(&agentCall{AgentCallState: AgentCallState{ID: id, Handle: a.Handle, State: "queued"}, ns: ns, path: folder, question: agentTestQuestion, agent: a, headers: agentAuthHeaders(r), caller: runnerOwner(r), created: h.runtime.now(), test: true, tested: a})
}
