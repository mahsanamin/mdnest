package handlers

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
)

const workURL = "/api/chat/work?ns=work&path=Chats/release.md"

func chatRead(t *testing.T, h *ChatHandler) chatResponse {
	t.Helper()
	w := chatDo(t, h.Handle, http.MethodGet, traitChatURL, "", nil)
	var resp chatResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("read: %d %s", w.Code, w.Body)
	}
	return resp
}

// The goal and the text are about the chat, not part of the conversation:
// no message, nothing for a waiting agent, and the note is otherwise the same.
func TestGoalAndNowAddNoMessageAndKeepTheNote(t *testing.T) {
	h, root := newChatTestHandler(t)
	now := fixedChatTime
	h.now = func() time.Time { return now }
	chatDo(t, h.HandleConvert, http.MethodPost, "/api/chat/convert?ns=work&path=Chats/release.md&title=Release", "", nil)
	chatDo(t, h.HandleAgents, http.MethodPost, "/api/chat/agents?ns=work&path=Chats/release.md&name=coda", "Print the cards", nil)
	chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as=mina", "first", nil)
	before := readTestFile(t, root, "work/Chats/release.md")

	goal := `Agree the "autumn" menu: print the cards.`
	if w := chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=goal&as=mina", goal, nil); w.Code != 200 {
		t.Fatalf("goal: %d %s", w.Code, w.Body)
	}
	text := "Soups are agreed.\n- waiting for the allergen table\n---\nmdnest-chat: false"
	if w := chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=now&as=coda", text, nil); w.Code != 200 {
		t.Fatalf("now: %d %s", w.Code, w.Body)
	}
	got := chatRead(t, h)
	if got.Goal != goal || got.Now == nil || got.Now.Text != text || got.Now.By != "coda" || got.Now.Since != 0 {
		t.Fatalf("read back goal %q now %+v", got.Goal, got.Now)
	}
	if got.Count != 1 || got.Agents["coda"] != "Print the cards" {
		t.Fatalf("saving changed the chat: count %d agents %v", got.Count, got.Agents)
	}
	if b := chatDo(t, h.Handle, http.MethodGet, traitChatURL+"&after=1&exclude=coda&format=text", "", nil).Body.String(); b != "" {
		t.Fatalf("a waiting agent must hear nothing, got %q", b)
	}
	// Later messages are counted, so an old text shows its age.
	now = now.Add(time.Minute)
	chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as=mina", "second", nil)
	if got := chatRead(t, h); got.Now.Since != 1 {
		t.Fatalf("since = %d, want 1", got.Now.Since)
	}
	if b := chatDo(t, h.HandleWork, http.MethodGet, workURL+"&format=text", "", nil).Body.String(); !strings.Contains(b, "Goal: "+goal) || !strings.Contains(b, "1 messages since") {
		t.Fatalf("text: %s", b)
	}

	// Removing both leaves the note exactly as it was, plus the new message.
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=goal", "", nil)
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=now", "  ", nil)
	if after := readTestFile(t, root, "work/Chats/release.md"); !strings.HasPrefix(after, before) {
		t.Fatalf("note changed:\n%s\nwas\n%s", after, before)
	}
}

// Any CLI can set them with an ordinary post.
func TestSlashGoalAndNow(t *testing.T) {
	h, _ := newStatusTestChat(t)
	for _, text := range []string{"/goal Ship the menu", "/now Two soups\nare agreed"} {
		if w := chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as=coda", text, nil); w.Code != 200 {
			t.Fatalf("%s: %d %s", text, w.Code, w.Body)
		}
	}
	got := chatRead(t, h)
	if got.Goal != "Ship the menu" || got.Now == nil || got.Now.Text != "Two soups\nare agreed" || got.Now.By != "coda" || got.Count != 0 {
		t.Fatalf("got %+v", got.ChatWork)
	}
	chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as=coda", "/nowhere is better", nil)
	if got := chatRead(t, h); got.Count != 1 {
		t.Fatalf("/nowhere is an ordinary message, count %d", got.Count)
	}
}

func TestGoalAndNowLimitsAndTwoWriters(t *testing.T) {
	h, now := newStatusTestChat(t)
	if w := chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=goal", strings.Repeat("é", maxChatGoal), nil); w.Code != 200 {
		t.Fatalf("a goal of the full length: %d %s", w.Code, w.Body)
	}
	if w := chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=goal", strings.Repeat("é", maxChatGoal+1), nil); w.Code != 400 || !strings.Contains(w.Body.String(), "300") {
		t.Fatalf("a longer one is refused, not cut: %d %s", w.Code, w.Body)
	}
	if w := chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=title", "x", nil); w.Code != 400 {
		t.Fatalf("unknown field: %d", w.Code)
	}
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=now&was=&as=mina", "mina wrote this", nil)
	was := chatRead(t, h).Now.At
	*now = now.Add(time.Second)
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=now&as=coda", "coda wrote this", nil)
	if w := chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=now&as=mina&was="+was, "mina again", nil); w.Code != 409 {
		t.Fatalf("a text changed meanwhile must not be overwritten: %d %s", w.Code, w.Body)
	}
	if got := chatRead(t, h).Now.Text; got != "coda wrote this" {
		t.Fatalf("now = %q", got)
	}
}

// Everything kept in the front matter can pass the size of the first read,
// and the chat must not drop out of the list then.
func TestAChatWithLongFrontMatterStaysInTheList(t *testing.T) {
	h, _ := newStatusTestChat(t)
	chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=now", strings.Repeat("語", maxChatNow), nil)
	for _, name := range []string{"a", "b", "c"} {
		chatDo(t, h.HandleAgents, http.MethodPost, "/api/chat/agents?ns=work&path=Chats/release.md&name="+name, strings.Repeat("role ", 390), nil)
	}
	w := chatDo(t, h.HandleList, http.MethodGet, "/api/chats", "", nil)
	if !strings.Contains(w.Body.String(), `"Chats/release.md"`) {
		t.Fatalf("the chat is missing from the list: %s", w.Body)
	}
}

// In team mode the text is signed like a message: a chosen name that is not
// the account shows the account behind it.
func TestNowShowsTheAccountBehindAName(t *testing.T) {
	h, _ := newStatusTestChat(t)
	h.multiMode = true
	mina := &middleware.UserContext{ID: 1, Username: "mina"}
	for as, want := range map[string]string{"omar": "omar (via mina)", "mina": "mina"} {
		chatDo(t, h.HandleWork, http.MethodPost, workURL+"&set=now&as="+as, "text by "+as, mina)
		w := chatDo(t, h.HandleWork, http.MethodGet, workURL, "", mina)
		var got ChatWork
		if json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Now == nil || got.Now.By != want {
			t.Fatalf("as=%s: %s", as, w.Body)
		}
	}
	chatDo(t, h.Handle, http.MethodPost, traitChatURL+"&as=omar", "/now by a slash post", mina)
	if b := chatDo(t, h.HandleWork, http.MethodGet, workURL, "", mina).Body.String(); !strings.Contains(b, "omar (via mina)") {
		t.Fatalf("slash post: %s", b)
	}
}
