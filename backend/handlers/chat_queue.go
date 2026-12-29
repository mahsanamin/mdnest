package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// A chat's queue: messages that wait for an agent that is busy with something
// else. It is kept in the note's front matter as one quoted JSON value:
//
//	chat-queue: "{\"agents\":[\"coda\"],\"waiting\":[{\"id\":\"m_…\",\"for\":\"coda\"}]}"
//
// Only agents that said they work with a queue have one (`mdnest chat join`
// does it for them): an agent that never says "taken" would only collect.
// A message that names such an agent is queued when it is posted, and a person
// can queue any other one. It leaves when the agent takes it up, when the
// agent replies to that message, or when somebody removes it. Never because
// time passed.

const (
	chatQueueKey   = "chat-queue"
	maxQueueAgents = 64
	maxQueueItems  = 1000
	// maxQueueTaken is how many "coda took this up" marks are kept.
	maxQueueTaken = 100
)

// ChatQueueItem is one message in one agent's queue.
type ChatQueueItem struct {
	ID  string `json:"id"`
	For string `json:"for"`
	At  string `json:"at,omitempty"`
	// Via is the account that took it up, when the name is not the account.
	Via string `json:"via,omitempty"`
}

// ChatQueue is the queue of every agent in a chat.
type ChatQueue struct {
	Agents  []string        `json:"agents"`
	Waiting []ChatQueueItem `json:"waiting"`
	Taken   []ChatQueueItem `json:"taken"`
}

// readChatQueue leaves out items whose message was deleted.
func readChatQueue(content string, messages []ChatMessage) ChatQueue {
	fm, _, _ := splitFrontMatter(content)
	q := ChatQueue{}
	if raw := quotedFrontMatter(fm, chatQueueKey); raw != "" {
		_ = json.Unmarshal([]byte(raw), &q)
	}
	present := map[string]bool{}
	for _, m := range messages {
		present[m.ID] = true
	}
	keep := func(items []ChatQueueItem) []ChatQueueItem {
		out := []ChatQueueItem{}
		for _, item := range items {
			if present[item.ID] {
				out = append(out, item)
			}
		}
		return out
	}
	q.Waiting, q.Taken = keep(q.Waiting), keep(q.Taken)
	if q.Agents == nil {
		q.Agents = []string{}
	}
	return q
}

func setChatQueue(content string, q ChatQueue) string {
	if len(q.Agents)+len(q.Waiting)+len(q.Taken) == 0 {
		return setFrontMatter(content, chatQueueKey, "")
	}
	data, _ := json.Marshal(q)
	return setFrontMatter(content, chatQueueKey, string(data))
}

func (q *ChatQueue) agent(name string) int {
	for i, a := range q.Agents {
		if strings.EqualFold(a, name) {
			return i
		}
	}
	return -1
}

func queueIndex(items []ChatQueueItem, id, name string) int {
	for i, item := range items {
		if item.ID == id && strings.EqualFold(item.For, name) {
			return i
		}
	}
	return -1
}

// add queues a message for an agent. False when the queue is full.
func (q *ChatQueue) add(id, name, at string) bool {
	if queueIndex(q.Waiting, id, name) >= 0 {
		return true
	}
	if len(q.Waiting) >= maxQueueItems {
		return false
	}
	if i := queueIndex(q.Taken, id, name); i >= 0 {
		q.Taken = append(q.Taken[:i], q.Taken[i+1:]...)
	}
	q.Waiting = append(q.Waiting, ChatQueueItem{ID: id, For: name, At: at})
	return true
}

func (q *ChatQueue) remove(id, name string) bool {
	i := queueIndex(q.Waiting, id, name)
	if i < 0 {
		return false
	}
	q.Waiting = append(q.Waiting[:i], q.Waiting[i+1:]...)
	return true
}

// take moves a message out of the queue and remembers it for the mark in the
// chat. Taking it twice is fine: a retried command must not fail.
func (q *ChatQueue) take(id, name, via, at string) bool {
	if !q.remove(id, name) {
		return queueIndex(q.Taken, id, name) >= 0
	}
	q.Taken = append(q.Taken, ChatQueueItem{ID: id, For: name, At: at, Via: via})
	if extra := len(q.Taken) - maxQueueTaken; extra > 0 {
		q.Taken = q.Taken[extra:]
	}
	return true
}

// addressed is which agents with a queue a new message names.
func (q *ChatQueue) addressed(text, author string) []string {
	var names []string
	for _, a := range q.Agents {
		if !strings.EqualFold(a, author) && ChatMentions(text, a) {
			names = append(names, a)
		}
	}
	return names
}

func (q *ChatQueue) waitingFor(name string, messages []ChatMessage) []ChatMessage {
	var out []ChatMessage
	for _, m := range messages {
		if queueIndex(q.Waiting, m.ID, name) >= 0 {
			out = append(out, m)
		}
	}
	return out
}

// fixChatMessageID writes the id a message has now into the note. The id of a
// plain message is worked out from its number and text, so without this it
// would change when an older message is deleted.
func fixChatMessageID(content string, m ChatMessage) string {
	lines := strings.Split(content, "\n")
	n := 0
	for i, line := range lines {
		if !chatHeaderRe.MatchString(strings.TrimSuffix(line, "\r")) {
			continue
		}
		if n++; n < m.N {
			continue
		}
		if i+1 < len(lines) && metadataLineRe.MatchString(strings.TrimSuffix(lines[i+1], "\r")) {
			return content
		}
		out := append([]string{}, lines[:i+1]...)
		out = append(out, metadataLine(ChatMessage{ID: m.ID}))
		return strings.Join(append(out, lines[i+1:]...), "\n")
	}
	return content
}

// chatQueueText is an agent's queue for the CLI. Each message comes with the
// id that `mdnest chat take` needs.
func chatQueueText(name string, waiting []ChatMessage) string {
	if len(waiting) == 0 {
		return terminalSafe("Nothing is waiting for " + name + ".\n")
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Waiting for %s: %d. Read all of it before you act, then take each one up by its id.\n\n", name, len(waiting))
	for _, m := range waiting {
		b.WriteString("id: " + m.ID + "\n" + formatChatMessageText(m))
	}
	return terminalSafe(b.String())
}

// chatQueueReminder follows the new messages a waiting agent is handed, so it
// can take them up without asking for its queue first.
func chatQueueReminder(name string, waiting []ChatMessage) string {
	if len(waiting) == 0 {
		return ""
	}
	ids := make([]string, 0, len(waiting))
	for i, m := range waiting {
		if i == 20 {
			ids = append(ids, fmt.Sprintf("and %d more", len(waiting)-i))
			break
		}
		ids = append(ids, fmt.Sprintf("#%d %s", m.N, m.ID))
	}
	return terminalSafe(fmt.Sprintf("(in the queue of %s, until taken up) %s\n\n", name, strings.Join(ids, ", ")))
}

// changeQueue handles the queue half of POST /api/chat/work:
//
//	set=join, leave      the caller (as) starts or stops working with a queue
//	set=take             the caller took up the messages in the body
//	set=queue, unqueue   put the messages in the queue of ?for=, or remove them
//
// The body holds message ids, separated by spaces or lines. Anyone who may post
// may do all of this, as they could by editing the note. The account behind a
// take is recorded, the way a message shows it.
func (h *ChatHandler) changeQueue(w http.ResponseWriter, r *http.Request, ns, relPath, label, via, set, body string) {
	name := label
	if set == "queue" || set == "unqueue" {
		name = r.URL.Query().Get("for")
	}
	if !chatTraitNameRe.MatchString(name) {
		chatJSONError(w, http.StatusBadRequest, "a queue needs a name made of letters, digits, '.', '_' and '-'")
		return
	}
	ids := strings.Fields(body)
	if set != "join" && set != "leave" && len(ids) == 0 {
		chatJSONError(w, http.StatusBadRequest, "say which message: its id is missing")
		return
	}
	updated, doc, ok := h.changeChat(w, r, ns, relPath, func(content string, doc ChatDoc) (string, int, string) {
		q := readChatQueue(content, doc.Messages)
		at := h.now().UTC().Format(time.RFC3339)
		i := q.agent(name)
		switch set {
		case "join":
			if i >= 0 {
				return content, 0, ""
			}
			if len(q.Agents) >= maxQueueAgents {
				return "", http.StatusConflict, "too many agents have a queue in this chat"
			}
			q.Agents = append(q.Agents, name)
			return setChatQueue(content, q), 0, ""
		case "leave":
			if i < 0 {
				return content, 0, ""
			}
			q.Agents = append(q.Agents[:i], q.Agents[i+1:]...)
			return setChatQueue(content, q), 0, ""
		}
		byID := map[string]ChatMessage{}
		for _, m := range doc.Messages {
			byID[m.ID] = m
		}
		for _, id := range ids {
			m, found := byID[id]
			if !found {
				return "", http.StatusNotFound, "no message in this chat has the id " + id
			}
			switch set {
			case "take":
				if !q.take(id, name, via, at) {
					return "", http.StatusConflict, id + " is not in the queue of " + name
				}
			case "unqueue":
				q.remove(id, name)
			case "queue":
				if i < 0 {
					return "", http.StatusConflict, name + " has no queue in this chat"
				}
				if !q.add(id, q.Agents[i], at) {
					return "", http.StatusConflict, "the queue is full"
				}
				content = fixChatMessageID(content, m)
			}
		}
		return setChatQueue(content, q), 0, ""
	})
	if ok {
		answerWork(w, map[string]string{"join": "joined", "leave": "left", "take": "taken up", "queue": "queued", "unqueue": "removed"}[set], updated, doc)
	}
}
