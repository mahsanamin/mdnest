package handlers

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

func TestGuide(t *testing.T) {
	for _, scenario := range []string{"answer", "stale source", "stale memory", "stale room", "access revoked", "write proposal", "provider failure"} {
		t.Run(scenario, func(t *testing.T) {
			root := t.TempDir()
			file := func(p string) string { return filepath.Join(root, "notes", p) }
			write := func(p, body string) {
				if err := os.MkdirAll(filepath.Dir(file(p)), 0755); err != nil {
					t.Error(err)
				}
				if err := os.WriteFile(file(p), []byte(body), 0644); err != nil {
					t.Error(err)
				}
			}
			const definition = "---\nmdnest-agent: true\nhandle: Guide\nmode: openrouter\nmodel: example\nknowledge: Shared\n---\n\n## Prompt\nCheck evidence.\n\n## Memory\nUse counts.\n"
			const room = "---\nmdnest-chat: true\n---\n\n#### owner · 2026-01-02T12:00:00Z\n\nEarlier question\n"
			write("Agents/Guide.md", definition)
			write("Agents/Personal.md", strings.NewReplacer("Guide", "Personal", "openrouter", "login").Replace(definition))
			write("Agents/Editor.md", strings.NewReplacer("Guide", "Editor", "mode:", "can-write: true\nmode:").Replace(definition))
			write("room.md", room)
			write("Shared/a.md", "Selected evidence")
			write("Shared/b.md", "Unselected evidence")
			write("Shared/chat.md", room)
			write("Private/a.md", "Forbidden")
			var calls atomic.Int32
			var revoked atomic.Bool
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				data, _ := io.ReadAll(r.Body)
				for _, want := range []string{"Selected evidence", "Earlier question", "Check evidence.", "Use counts.", "How many?"} {
					if !strings.Contains(string(data), want) {
						t.Errorf("missing %s in %s", want, data)
					}
				}
				for _, bad := range []string{"Unselected evidence", "Forbidden", `"tools":`} {
					if strings.Contains(string(data), bad) {
						t.Errorf("unexpected %s", bad)
					}
				}
				answer := "Evidence checked."
				switch scenario {
				case "stale source":
					write("Shared/a.md", "Changed")
				case "stale memory":
					write("Agents/Guide.md", definition+"More memory")
				case "stale room":
					write("room.md", room+"Later message")
				case "access revoked":
					revoked.Store(true)
				case "provider failure":
					w.WriteHeader(500)
					return
				case "write proposal":
					answer = `{"answer":"Done","memory":"Keep","writes":[{"path":"Shared/a.md","content":"replaced"}]}`
				}
				json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]string{"role": "assistant", "content": answer}}}})
			}))
			defer server.Close()
			st, err := storage.NewLocalStorage(root)
			if err != nil {
				t.Fatal(err)
			}
			chat := NewChatHandler(st, func(_ *http.Request, n []string) []string { return n }, func(_ *http.Request, _, p string) bool {
				return !revoked.Load() || !strings.HasSuffix(p, "Agents/Guide.md")
			}, "owner", false)
			chat.SetNotesFirst(root, nil, nil, nil)
			h := NewAgentsHandler(st, NewNoteHandler(st))
			h.SetExecution(chat, func(next http.Handler) http.Handler { return next })
			h.SetOpenRouter(AgentsOpenRouterConfig{Key: "test", BaseURL: server.URL, Models: []string{"example"}})
			post := func(body string) *httptest.ResponseRecorder {
				w := httptest.NewRecorder()
				h.HandleGuide(w, httptest.NewRequest("POST", "/api/agents/guide?ns=notes&path=room.md", strings.NewReader(body)))
				return w
			}
			list := post("{}").Body.String()
			if !strings.Contains(list, `"id":"Guide"`) || strings.Contains(list, "Personal") || strings.Contains(list, "Editor") {
				t.Fatal(list)
			}
			const ask = `{"id":"Guide","text":"How many?","sources":[{"ns":"notes","path":"Shared/a.md"}]}`
			for _, bad := range []string{"Private/a.md", "Shared/../Private/a.md", "Shared/chat.md", "Agents/Guide.md"} {
				if post(strings.Replace(ask, "Shared/a.md", bad, 1)).Code == 200 {
					t.Fatal(bad)
				}
			}
			if calls.Load() != 0 {
				t.Fatal("called provider for invalid source")
			}
			w := post(ask)
			data, _ := os.ReadFile(file("room.md"))
			doc := ParseChat(string(data))
			if scenario == "answer" {
				if w.Code != 200 || len(doc.Messages) != 3 || doc.Messages[2].ReplyTo != doc.Messages[1].ID || !strings.Contains(doc.Messages[2].Text, "[[Shared/a.md]]") {
					t.Fatalf("%d %s %s", w.Code, w.Body, data)
				}
				if retry := post(ask); retry.Code != 200 {
					t.Fatal(retry.Body)
				}
			} else if w.Code == 200 || strings.Contains(string(data), "How many?") || strings.Contains(string(data), "Evidence checked.") {
				t.Fatalf("unexpected post %d %s", w.Code, data)
			}
			if calls.Load() != 1 {
				t.Fatalf("calls %d", calls.Load())
			}
		})
	}
}

// guideFixture is one workspace with a Guide agent, a room and one source.
// gate, when set, holds each provider call until it is closed.
func guideFixture(t *testing.T, dailyLimit int, gate chan struct{}) (post func(room, body string) *httptest.ResponseRecorder, write func(p, body string), calls *atomic.Int32) {
	t.Helper()
	post, write, calls, _ = guideFixtureChat(t, dailyLimit, gate)
	return post, write, calls
}

func guideFixtureChat(t *testing.T, dailyLimit int, gate chan struct{}) (post func(room, body string) *httptest.ResponseRecorder, write func(p, body string), calls *atomic.Int32, chat *ChatHandler) {
	t.Helper()
	root := t.TempDir()
	write = func(p, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(root, "notes", p)), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, "notes", p), []byte(body), 0644); err != nil {
			t.Fatal(err)
		}
	}
	write("Agents/Guide.md", "---\nmdnest-agent: true\nhandle: Guide\nmode: openrouter\nmodel: example\nknowledge: Shared\n---\n\n## Prompt\nCheck evidence.\n\n## Memory\nUse counts.\n")
	write("room.md", guideRoom)
	write("Shared/a.md", "Selected evidence")
	calls = &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if gate != nil {
			<-gate
		}
		json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"finish_reason": "stop", "message": map[string]string{"role": "assistant", "content": "Evidence checked."}}}})
	}))
	t.Cleanup(server.Close)
	st, err := storage.NewLocalStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	chat = NewChatHandler(st, func(_ *http.Request, n []string) []string { return n }, func(*http.Request, string, string) bool { return true }, "owner", false)
	chat.SetNotesFirst(root, nil, nil, nil)
	h := NewAgentsHandler(st, NewNoteHandler(st))
	chat.SetGlobalAgents(h)
	h.SetExecution(chat, func(next http.Handler) http.Handler { return next })
	h.SetOpenRouter(AgentsOpenRouterConfig{Key: "test", BaseURL: server.URL, Models: []string{"example"}, DailyLimit: dailyLimit})
	post = func(room, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.HandleGuide(w, httptest.NewRequest("POST", "/api/agents/guide?ns=notes&path="+room, strings.NewReader(body)))
		return w
	}
	return post, write, calls, chat
}

const (
	guideRoom = "---\nmdnest-chat: true\n---\n\n#### owner · 2026-01-02T12:00:00Z\n\nEarlier question\n"
	guideAsk  = `{"id":"Guide","text":"How many?","sources":[{"ns":"notes","path":"Shared/a.md"}]}`
)

// Where a Guide may be asked, and with what. Each refusal must come before
// anything is sent to the provider.
func TestGuideRefusesTheWrongRoomOrRequest(t *testing.T) {
	post, write, calls := guideFixture(t, 0, nil)
	write("plain.md", "# just a note\n")
	write("Agents/room.md", guideRoom)
	write("ask.md", strings.Replace(guideRoom, "mdnest-chat: true", "mdnest-chat: true\nmdnest-agent-ask: Guide", 1))
	write("crew.md", setCoordination(guideRoom, ChatCoordination{MaxTurns: 5, Human: "owner", Status: "active"}))
	for name, w := range map[string]*httptest.ResponseRecorder{
		"a note that is not a chat":     post("plain.md", guideAsk),
		"a chat in the Agents folder":   post("Agents/room.md", guideAsk),
		"someone's private ask chat":    post("ask.md", guideAsk),
		"a room with a turn limit":      post("crew.md", guideAsk),
		"a room that does not exist":    post("missing.md", guideAsk),
		"the handle in another case":    post("room.md", strings.Replace(guideAsk, `"Guide"`, `"guide"`, 1)),
		"the same source twice":         post("room.md", `{"id":"Guide","text":"How many?","sources":[{"ns":"notes","path":"Shared/a.md"},{"ns":"notes","path":"Shared/a.md"}]}`),
		"a source in another workspace": post("room.md", strings.Replace(guideAsk, `"ns":"notes"`, `"ns":"other"`, 1)),
	} {
		if w.Code < 400 {
			t.Errorf("%s: %d %s", name, w.Code, strings.TrimSpace(w.Body.String()))
		}
	}
	if n := calls.Load(); n != 0 {
		t.Errorf("%d provider calls for refused requests", n)
	}
	if w := post("room.md", guideAsk); w.Code != 200 || calls.Load() != 1 {
		t.Fatalf("the plain request must still work: %d %s (%d calls)", w.Code, w.Body.String(), calls.Load())
	}
}

// One ask per agent and room at a time, and the install's daily limit holds.
func TestGuideOneAtATimeAndDailyLimit(t *testing.T) {
	gate := make(chan struct{})
	post, _, calls := guideFixture(t, 1, gate)
	codes := make([]int, 2)
	var wg sync.WaitGroup
	for i := range codes {
		wg.Add(1)
		go func() { defer wg.Done(); codes[i] = post("room.md", guideAsk).Code }()
	}
	for deadline := time.Now().Add(3 * time.Second); calls.Load() == 0 && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond) // let the second request reach the guard
	close(gate)
	wg.Wait()
	slices.Sort(codes)
	if !slices.Equal(codes, []int{200, 409}) || calls.Load() != 1 {
		t.Fatalf("two identical asks at once: %v with %d provider calls, want one answer and one 409", codes, calls.Load())
	}
	if w := post("room.md", strings.Replace(guideAsk, "How many?", "And why?", 1)); w.Code != http.StatusTooManyRequests || calls.Load() != 1 {
		t.Fatalf("an ask past the daily limit of 1: %d %s (%d calls)", w.Code, strings.TrimSpace(w.Body.String()), calls.Load())
	}
}

// Everyone in the chat sees that an agent is answering an Ask agent question,
// only in that chat, and it stops when the answer comes or fails.
func TestAskAgentShowsInTheChatWhileItAnswers(t *testing.T) {
	gate := make(chan struct{})
	post, write, calls, chat := guideFixtureChat(t, 1, gate)
	write("other.md", guideRoom)
	working := func(room string) []ChatStatus {
		t.Helper()
		var got chatResponse
		w := chatDo(t, chat.Handle, "GET", "/api/chat?ns=notes&path="+room, "", nil)
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatalf("read: %d %s", w.Code, w.Body)
		}
		return got.Working
	}
	done := make(chan int)
	go func() { done <- post("room.md", guideAsk).Code }()
	for deadline := time.Now().Add(3 * time.Second); calls.Load() == 0 && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
	}
	if got := working("room.md"); len(got) != 1 || got[0].Author != "Guide" || got[0].Kind != statusAnswering {
		t.Fatalf("while it answers: %+v", got)
	}
	if got := working("other.md"); len(got) != 0 {
		t.Fatalf("another chat: %+v", got)
	}
	close(gate)
	if code := <-done; code != 200 {
		t.Fatalf("ask: %d", code)
	}
	if got := working("room.md"); len(got) != 0 {
		t.Fatalf("after the answer: %+v", got)
	}
	// Past the daily limit it fails, and must not stay either.
	if code := post("room.md", strings.Replace(guideAsk, "How many?", "And why?", 1)).Code; code != 429 {
		t.Fatalf("over the limit: %d", code)
	}
	if got := working("room.md"); len(got) != 0 {
		t.Fatalf("after a failure: %+v", got)
	}
}

// Team mode: a source may be used only when everyone who can read the room
// can read it too.
func TestNotesAudienceNeedsEveryRoomReaderOnTheSource(t *testing.T) {
	h, dir := decisionFixture(t)
	grants := &decisionGrants{grants: []store.Grant{
		{UserID: 1, Namespace: "team", Path: "/", Permission: "write"},
		{UserID: 2, Namespace: "team", Path: "/room.md", Permission: "read"},
	}}
	members := &decisionMembers{}
	pc := middleware.NewPermissionChecker(grants, nil, nil)
	pc.SetStorage(h.store)
	pc.SetChatMembers(members)
	h.multiMode = true
	h.canRead = pc.CheckRead
	h.members = members
	h.SetNotesFirst(filepath.Dir(dir), grants, decisionAdmins{}, decisionGroups{})
	allowed := func() (ok bool) {
		pc.Attach(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, ok = h.notesAudience(middleware.WithUser(r, &middleware.UserContext{ID: 1, Username: "author"}), "team", "room.md", "evidence.md")
		})).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/", nil))
		return ok
	}
	if allowed() {
		t.Fatal("a source one room reader cannot open was allowed")
	}
	grants.grants[1].Path = "/"
	if !allowed() {
		t.Fatal("a source every room reader can open was refused")
	}
}
