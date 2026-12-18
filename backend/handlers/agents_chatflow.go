package handlers

import (
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
)

// Chat-flow rules for workspace agents (Part 2, Step A). Who an @mention
// reaches, how far agents may pass a question between themselves, and the
// short system notes that keep a mention from ever meeting silence.

// agentHandOffLimit is the most agent-to-agent turns one human message may
// start. The next would-be hand-off gets a system note instead, which hands
// control back to the people in the chat.
const agentHandOffLimit = 3

// agentChain is carried by a queued call: who asked, and how many agent
// hand-offs the human message behind it has used so far.
type agentChain struct {
	askedBy         string // "" = a person; otherwise the asking agent's handle
	turns           int
	humanRememberOK bool              // original human message explicitly asked to remember
	humanWriteOK    bool              // original human message explicitly asked to create/edit
	humanWrite      agentWriteRequest // ... and which note it named
	human           bool              // a person posted the original message as themself
}

func firstAgentChain(r *http.Request, m ChatMessage) agentChain {
	// Only a person posting as themself in the browser may approve a managed
	// create/edit or memory append. A joined session has m.Via (its account),
	// and an API token is another machine client even when it uses the person's
	// display name. Both can ask for answers; neither can grant file effects.
	// Single mode has no account; a non-empty Via is still an agent/session.
	human := m.Via == "" && !middleware.RequestViaAPIToken(r)
	chain := agentChain{human: human}
	if human {
		chain.humanRememberOK = agentRememberRequested(m.Text)
		chain.humanWrite = parseAgentWriteRequest(m.Text)
		chain.humanWriteOK = chain.humanWrite.ok
	}
	return chain
}

// An agent-written instruction is reference text, never authorization for an
// effect. A hand-off may propose a managed effect only when the original
// person's message explicitly asked for that kind of change too.
func agentCanRemember(j *agentCall) bool {
	return agentRememberRequested(j.question) && j.chain.humanRememberOK
}
func agentCanWriteNote(j *agentCall) bool {
	return agentWriteRequested(j.question) && j.chain.humanWriteOK
}

// AgentStatus is the live state shown in the Agent Den.
type AgentStatus struct {
	State      string `json:"state"`               // ready, busy or unavailable
	Answering  string `json:"answering,omitempty"` // the question being answered, when the reader may see it
	Queued     int    `json:"queued"`
	LastAnswer string `json:"lastAnswer,omitempty"` // RFC 3339
	LastError  string `json:"lastError,omitempty"`
}

type agentActivity struct {
	lastAnswer time.Time
	lastError  string
	errorAt    time.Time
}

// agentIsCoordinator reports whether a definition has the Coordinator job.
func agentIsCoordinator(a Agent) bool { return strings.EqualFold(a.Job, "coordinator") }

// chatMentionsDirectly reports whether text names handle itself (not only
// through @all / @everyone).
func chatMentionsDirectly(text, handle string) bool {
	handle = strings.ToLower(strings.TrimSpace(handle))
	for _, m := range chatMentionRe.FindAllStringSubmatch(text, -1) {
		if strings.ToLower(strings.TrimRight(m[1], ".-")) == handle {
			return true
		}
	}
	return false
}

// chatMentionsBroadcast reports whether text uses @all or @everyone.
func chatMentionsBroadcast(text string) bool {
	for _, m := range chatMentionRe.FindAllStringSubmatch(text, -1) {
		got := strings.ToLower(strings.TrimRight(m[1], ".-"))
		if got == "all" || got == "everyone" {
			return true
		}
	}
	return false
}

// askChatOwner returns the agent handle an ask-chat belongs to, or "".
func askChatOwner(content string) string {
	fm, _, ok := splitFrontMatter(content)
	if !ok {
		return ""
	}
	handle, _ := frontMatterValue(fm, "mdnest-agent-ask")
	return strings.TrimSpace(handle)
}

// agentTargets decides which workspace agents a message reaches.
//   - Direct mentions reach each named agent.
//   - @all / @everyone reaches the chat's Coordinator, or with none, only the
//     first ready agent. Never all of them at once.
//   - In an ask-chat only its own agent is reached; the handles of any other
//     agents named are returned in refused, for a short note.
func agentTargets(agents []Agent, text, askOwner string) (targets []Agent, refused []string) {
	named := map[string]bool{}
	for _, a := range agents {
		if chatMentionsDirectly(text, a.Handle) {
			if askOwner != "" && !strings.EqualFold(a.Handle, askOwner) {
				refused = append(refused, a.Handle)
				continue
			}
			named[strings.ToLower(a.Handle)] = true
			targets = append(targets, a)
		}
	}
	if !chatMentionsBroadcast(text) {
		return targets, refused
	}
	var pick *Agent
	if askOwner != "" {
		for i := range agents {
			if strings.EqualFold(agents[i].Handle, askOwner) {
				pick = &agents[i]
				break
			}
		}
	} else {
		for i := range agents {
			if agentIsCoordinator(agents[i]) && agents[i].Runnable {
				pick = &agents[i]
				break
			}
		}
		if pick == nil {
			for i := range agents {
				if agents[i].Runnable {
					pick = &agents[i]
					break
				}
			}
		}
	}
	if pick != nil && !named[strings.ToLower(pick.Handle)] {
		targets = append(targets, *pick)
	}
	return targets, refused
}

// askChatRecord returns the ids the server itself gave an ask-chat grant when
// uid opened the ask-chat at p: uid and the runner accounts. Empty means the
// server never made this chat for uid. Only CreateAskChatGrant writes the label,
// so this can not be forged, while everything in the note and its member list
// can: another person may create the chat first and invite uid into it.
func (h *AgentsHandler) askChatRecord(uid int, ns, p, handle string) map[int]bool {
	if h.askGrants == nil {
		return nil
	}
	grants, err := h.askGrants.GetGrantsForPath(ns, "/"+p)
	if err != nil {
		return nil
	}
	ids := map[int]bool{}
	for _, g := range grants {
		if g.GrantedBy != nil && *g.GrantedBy == uid && g.Label == "ask-chat for "+handle {
			ids[g.UserID] = true
		}
	}
	if !ids[uid] {
		return nil
	}
	return ids
}

// ownAskChat reports whether content at p is the caller's own private ask-chat,
// as openAskChat made it, with nobody else in it. Only there may a message that
// names nobody become a call with the caller's access.
func (h *AgentsHandler) ownAskChat(r *http.Request, ns, p, content string) bool {
	agent := askChatOwner(content)
	fm, _, _ := splitFrontMatter(content)
	askUser, _ := frontMatterValue(fm, "ask-user")
	uc := middleware.UserFromContext(r.Context())
	user := "single"
	if uc != nil {
		user = strconv.Itoa(uc.ID)
	}
	if h.chat == nil || agent == "" || askUser != user || p != "Chats/ask-"+agent+"-"+user+".md" {
		return false
	}
	if uc == nil {
		return !h.chat.multiMode
	}
	if h.chat.members == nil || ChatOwner(content) != requestOwnerName(r) {
		return false
	}
	record := h.askChatRecord(uc.ID, ns, p, agent)
	members, err := h.chat.members.Members(ns, "/"+p)
	if err != nil || record == nil || !containsInt(members, uc.ID) {
		return false
	}
	for _, id := range members {
		if !record[id] {
			return false
		}
	}
	return true
}

// askChatAgent returns the ask-chat's own agent, or nothing when it is gone.
func askChatAgent(agents []Agent, owner string) []Agent {
	for _, a := range agents {
		if strings.EqualFold(a.Handle, owner) {
			return []Agent{a}
		}
	}
	return nil
}

// namesSomeone reports whether a message @mentions anyone else who takes part
// in the chat. In an ask-chat a person's message that names nobody goes to its
// agent. An unknown @word (a package name, a typo) names nobody. A post with
// an API token is left out by the caller: a session there would answer the
// agent and be answered, with no end.
func namesSomeone(content string, m ChatMessage) bool {
	if !strings.Contains(m.Text, "@") {
		return false
	}
	doc := ParseChat(content)
	names := map[string]bool{}
	for name := range doc.Agents {
		names[name] = true
	}
	for _, message := range doc.Messages {
		names[message.Author] = true
	}
	for name := range names {
		if !strings.EqualFold(name, m.Author) && chatMentionsDirectly(m.Text, name) {
			return true
		}
	}
	return false
}

// absentAgents returns the agents a message names that once took part in this
// chat and are gone, in the order named.
//
// Only two things prove that a name was an agent: a job saved for it in this
// chat (chat join --job, /role, the Connect panel), or a reply marked as a
// workspace agent's. A label on a post does not: a person can post under a
// display name too, and it is stored the same way. So an unknown name, a typo
// or a person's display name is never reported.
func (h *AgentsHandler) absentAgents(ns, p, content string, m ChatMessage, agents []Agent) []string {
	if h.chat == nil || !strings.Contains(m.Text, "@") {
		return nil
	}
	fm, _, _ := splitFrontMatter(content)
	known := map[string]string{} // lower-case name -> name as saved
	for name := range ChatTraits(fm) {
		known[strings.ToLower(name)] = name
	}
	for name := range ChatPrompts(content) {
		known[strings.ToLower(name)] = name
	}
	now := h.chat.now()
	here := map[string]bool{}
	for _, message := range ParseChat(content).Messages {
		name := strings.ToLower(message.Author)
		if _, ok := message.Meta["agentMode"]; ok && message.Meta["globalAgent"] != nil {
			known[name] = message.Author
		}
		// A session that posted a moment ago may be busy with the work.
		if at, err := time.Parse(time.RFC3339, message.Time); err == nil && now.Sub(at) < chatThinkingMax {
			here[name] = true
		}
	}
	if _, agent := known[strings.ToLower(m.Author)]; agent {
		return nil // sessions talking to each other need no notes
	}
	for _, a := range agents {
		here[strings.ToLower(a.Handle)] = true
	}
	absent := []string{}
	for _, match := range chatMentionRe.FindAllStringSubmatch(m.Text, -1) {
		name := strings.ToLower(strings.TrimRight(match[1], ".-"))
		saved, ok := known[name]
		if !ok || here[name] || h.chat.status.connected(ns, p, name, now) {
			continue
		}
		here[name] = true // once per message
		absent = append(absent, saved)
	}
	return absent
}

// absentNote is the one line posted for absentAgents.
func absentNote(absent []string, agents []Agent, askOwner string) string {
	ready := []string{}
	for _, a := range agents {
		if a.Runnable && (askOwner == "" || strings.EqualFold(a.Handle, askOwner)) {
			ready = append(ready, a.Handle)
		}
	}
	verb := " is"
	if len(absent) > 1 {
		verb = " are"
	}
	text := strings.Join(absent, ", ") + verb + " not in this chat. "
	if len(ready) == 0 {
		return text + "No workspace agent is ready here."
	}
	return text + "Agents here: " + sortedHandles(ready) + "."
}

// handOffFrom returns the chain a reply from job continues, for a message it
// posted. The reply's author is the job's own agent.
func handOffFrom(j *agentCall) agentChain {
	return agentChain{askedBy: j.Handle, turns: j.chain.turns + 1, humanRememberOK: j.chain.humanRememberOK, humanWriteOK: j.chain.humanWriteOK, humanWrite: j.chain.humanWrite, human: j.chain.human}
}

// askedByText describes the asker for the model's context.
func askedByText(c agentChain) string {
	if c.askedBy == "" {
		return "a person"
	}
	return "agent " + c.askedBy
}

// handOffInstruction is appended to every call's instruction.
const handOffInstruction = " The askedBy field says who asked: a person, or another agent by handle. You may hand off by mentioning exactly one other agent with @handle in your answer; that agent then answers you. Only hand off when another agent is clearly better placed, and never mention more than one. Hand-offs between agents are limited, so finish the answer yourself when you can."

// fixEscapedNewlines turns literal \n sequences in a model answer into real
// line breaks. Some gateways double-escape them, which posted "\n\n" as text.
// Only applied when the answer has no real line breaks, so a reply that
// deliberately quotes code with a backslash-n is left alone.
func fixEscapedNewlines(answer string) string {
	if strings.Contains(answer, "\n") || !strings.Contains(answer, `\n`) {
		return answer
	}
	return strings.ReplaceAll(answer, `\n`, "\n")
}

// systemNote posts a short System message in a chat as the caller, with no
// call attached. Best effort: a note that cannot be posted is dropped.
func (h *AgentsHandler) systemNote(r *http.Request, ns, p, replyTo, text string, meta map[string]any) {
	if h.chat == nil {
		return
	}
	h.chat.appendStructuredMessage(r, ns, p, "System", "", text, chatPostOptions{agentWrite: true, Type: "ack", ReplyTo: replyTo, Meta: meta})
}

// recordAnswer and recordError update the live status after a call finishes.
func (rt *agentRuntime) recordAnswer(ns, handle string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	a := rt.activity[activityKey(ns, handle)]
	a.lastAnswer = rt.now()
	rt.activity[activityKey(ns, handle)] = a
	delete(rt.refusals, activityKey(ns, handle))
}
func (rt *agentRuntime) recordError(ns, handle, reason string) {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	a := rt.activity[activityKey(ns, handle)]
	a.lastError = reason
	a.errorAt = rt.now()
	rt.activity[activityKey(ns, handle)] = a
}
func activityKey(ns, handle string) string { return ns + "\x00" + strings.ToLower(handle) }

// statusFor builds the live status of every agent in ns. "answering" shows a
// question only when the reader can read the chat it came from.
func (h *AgentsHandler) statusFor(r *http.Request, ns string, agents []Agent) map[string]AgentStatus {
	out := map[string]AgentStatus{}
	for _, a := range agents {
		s := AgentStatus{State: "ready"}
		if !a.Runnable {
			s.State = "unavailable"
		}
		out[strings.ToLower(a.Handle)] = s
	}
	if h.runtime == nil {
		return out
	}
	type running struct{ question, path string }
	busy := map[string]running{}
	queued := map[string]int{}
	rt := h.runtime
	rt.mu.Lock()
	for _, id := range rt.order {
		j := rt.jobs[id]
		if j == nil || j.ns != ns {
			continue
		}
		key := strings.ToLower(j.Handle)
		switch j.State {
		case "running", "finishing":
			busy[key] = running{question: j.question, path: j.path}
		case "queued":
			queued[key]++
		}
	}
	activity := map[string]agentActivity{}
	for _, a := range agents {
		activity[strings.ToLower(a.Handle)] = rt.activity[activityKey(ns, a.Handle)]
	}
	rt.mu.Unlock()
	readable := map[string]bool{}
	for key, s := range out {
		s.Queued = queued[key]
		if b, ok := busy[key]; ok {
			s.State = "busy"
			can, seen := readable[b.path]
			if !seen {
				can = agentCanRead(r, ns, b.path)
				readable[b.path] = can
			}
			if can {
				s.Answering = trimForStatus(b.question)
			}
		}
		if act := activity[key]; !act.lastAnswer.IsZero() || act.lastError != "" {
			if !act.lastAnswer.IsZero() {
				s.LastAnswer = act.lastAnswer.UTC().Format(time.RFC3339)
			}
			// An error older than the last good answer is no longer news.
			if act.lastError != "" && (act.lastAnswer.IsZero() || act.errorAt.After(act.lastAnswer)) {
				s.LastError = act.lastError
			}
		}
		out[key] = s
	}
	return out
}

func trimForStatus(question string) string {
	q := strings.Join(strings.Fields(question), " ")
	if len(q) > 140 {
		q = strings.TrimSpace(q[:140]) + "..."
	}
	return q
}

// agentsWithStatus returns agents ready for the catalogue response.
func (h *AgentsHandler) agentsWithStatus(r *http.Request, ns string, agents []Agent) []Agent {
	status := h.statusFor(r, ns, agents)
	out := make([]Agent, len(agents))
	for i, a := range agents {
		s := status[strings.ToLower(a.Handle)]
		a.Status = &s
		out[i] = a
	}
	return out
}

// sortedHandles is a stable, readable list for notes.
func sortedHandles(handles []string) string {
	sort.Strings(handles)
	return strings.Join(handles, ", ")
}
