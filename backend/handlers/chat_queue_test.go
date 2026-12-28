package handlers

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
)

func queued(q ChatQueue) string {
	var out []string
	for _, i := range q.Waiting {
		out = append(out, i.For)
	}
	return strings.Join(out, ",")
}

// A message for a busy agent waits until the agent takes it up: not until a
// time passes, and not until the server restarts.
func TestAQueuedMessageStaysUntilItIsTakenUp(t *testing.T) {
	h, now := newStatusTestChat(t)
	post := func(as, text, extra string) {
		t.Helper()
		if w := chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as="+as+extra, text, nil); w.Code >= 300 {
			t.Fatalf("post: %d %s", w.Code, w.Body)
		}
	}
	work := func(set, extra, body string, want int) {
		t.Helper()
		if w := chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set="+set+extra, body, nil); w.Code != want {
			t.Fatalf("%s: %d %s", set, w.Code, w.Body)
		}
	}
	post("mina", "@coda before it has a queue", "")
	if q := chatRead(t, h).Queue; len(q.Waiting) != 0 || len(q.Agents) != 0 {
		t.Fatalf("an agent that never joined must not collect messages: %+v", q)
	}
	work("join", "&as=coda", "", 200)
	work("join", "&as=Coda", "", 200)
	post("mina", "@coda also add the opening hours", "")
	post("coda", "@coda is me", "")
	post("mina", "nobody in particular", "")
	got := chatRead(t, h)
	if queued(got.Queue) != "coda" || len(got.Queue.Agents) != 1 || got.Queue.Waiting[0].ID != got.Messages[1].ID {
		t.Fatalf("queue: %+v", got.Queue)
	}

	// Much later, on a server that was started again.
	*now = now.Add(30 * 24 * time.Hour)
	again := NewChatHandler(h.store, h.nsFilter, h.canRead, h.singleUser, false)
	again.now = h.now
	h = again
	if got := chatRead(t, h); queued(got.Queue) != "coda" {
		t.Fatalf("after a restart: %+v", got.Queue)
	}
	text := chatDo(t, h.HandleWork, http.MethodGet, workURL+"&format=text&view=queue&as=coda", "", nil).Body.String()
	id := got.Messages[1].ID
	if !strings.Contains(text, "id: "+id) || !strings.Contains(text, "opening hours") {
		t.Fatalf("text: %s", text)
	}

	// A person adds a message without a name. Its id is now fixed, so deleting
	// an older message leaves the queue alone.
	plain := got.Messages[3].ID
	work("queue", "&for=coda&as=mina", plain, 200)
	w := chatDo(t, h.Handle, http.MethodGet, traitChatURL+"&format=text&after=99&exclude=coda", "", nil)
	if w.Header().Get("X-Chat-Queue") != "2" || w.Body.String() != "" {
		t.Fatalf("a waiting agent is told by a header only: %q %q", w.Header().Get("X-Chat-Queue"), w.Body)
	}
	data, _ := h.store.ReadFile(t.Context(), "work", "Chats/release.md")
	note := string(data)
	start := strings.Index(note, "\n#### mina")
	end := start + 1 + strings.Index(note[start+1:], "\n#### ")
	if err := h.store.WriteFile(t.Context(), "work", "Chats/release.md", []byte(note[:start]+note[end:])); err != nil {
		t.Fatal(err)
	}
	if got := chatRead(t, h); got.Count != 3 || queued(got.Queue) != "coda,coda" || got.Messages[2].ID != plain {
		t.Fatalf("after deleting message 1: count %d queue %+v", got.Count, got.Queue)
	}

	// Taken up, by the slash form any CLI can post. No message is added.
	post("coda", "/take "+id, "")
	post("coda", "/take "+id, "")
	got = chatRead(t, h)
	if got.Count != 3 || queued(got.Queue) != "coda" || len(got.Queue.Taken) != 1 || got.Queue.Taken[0].ID != id {
		t.Fatalf("after taking: %d %+v", got.Count, got.Queue)
	}
	// Somebody else's reply does not take it up, the agent's own does.
	post("mina", "never mind", "&reply_to="+url.QueryEscape(plain))
	if q := chatRead(t, h).Queue; len(q.Waiting) != 1 {
		t.Fatalf("a reply by another person took it up: %+v", q)
	}
	post("coda", "done", "&reply_to="+url.QueryEscape(plain))
	if q := chatRead(t, h).Queue; len(q.Waiting) != 0 || len(q.Taken) != 2 {
		t.Fatalf("after the agent's reply: %+v", q)
	}
	work("take", "&as=coda", "m_nothere", 404)

	// Removing by a person, and leaving.
	post("mina", "@all stop", "")
	last := chatRead(t, h)
	work("unqueue", "&for=coda&as=mina", last.Messages[last.Count-1].ID, 200)
	work("leave", "&as=coda", "", 200)
	post("mina", "@coda are you there", "")
	if q := chatRead(t, h).Queue; len(q.Waiting) != 0 || len(q.Agents) != 0 {
		t.Fatalf("after leaving: %+v", q)
	}
	work("queue", "&for=coda&as=mina", plain, 409)
}

// In team mode the mark shows whose account took a message up in an agent's
// name, by command and by reply.
func TestATakenMessageShowsTheAccount(t *testing.T) {
	h, _ := newStatusTestChat(t)
	h.multiMode = true
	omar, mina := &middleware.UserContext{ID: 1, Username: "omar"}, &middleware.UserContext{ID: 2, Username: "mina"}
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=join&as=coda", "", omar)
	read := func() chatResponse {
		var got chatResponse
		json.Unmarshal(chatDo(t, h.Handle, http.MethodGet, traitChatURL, "", mina).Body.Bytes(), &got)
		return got
	}
	chatDo(t, h.Handle, http.MethodPost, traitChatURL, "@coda one", mina)
	chatDo(t, h.Handle, http.MethodPost, traitChatURL, "@coda two", mina)
	m := read().Messages
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=take&as=coda", m[0].ID, mina)
	chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as=coda&reply_to="+m[1].ID, "done", omar)
	if taken := read().Queue.Taken; len(taken) != 2 || taken[0].Via != "mina" || taken[1].Via != "omar" {
		t.Fatalf("taken: %+v", taken)
	}
}

// The messages a waiting agent is handed come with the ids to take up.
func TestAWaitingAgentIsGivenTheIDsOfItsQueue(t *testing.T) {
	h, _ := newStatusTestChat(t)
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=join&as=coda", "", nil)
	chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as=mina", "@coda hello", nil)
	id := chatRead(t, h).Messages[0].ID
	for name, want := range map[string]bool{"coda": true, "other": false} {
		body := chatDo(t, h.Handle, http.MethodGet, traitChatURL+"&format=text&exclude="+name, "", nil).Body.String()
		if strings.Contains(body, "#1 "+id) != want {
			t.Fatalf("%s: %s", name, body)
		}
	}
}
