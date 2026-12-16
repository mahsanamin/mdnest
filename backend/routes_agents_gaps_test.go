package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/handlers"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

// storedAnswer asks one question, answers it in the given mode and returns the
// text of the stored message as the chat API serves it.
func storedAnswer(t *testing.T, mode, answer string) string {
	t.Helper()
	const room = "Shared/agent-room.md"
	var ts *testServer
	var caller string
	switch mode {
	case "login":
		var runner string
		ts, caller, runner = runnerFixture(t, "Shared")
		registerAgentRunner(t, ts, runner)
		askAgent(t, ts, caller, "What is the plan?")
		if code, body := agentResult(ts, runner, claimAgent(t, ts, runner), answer); code != 200 {
			t.Fatalf("result: %d %s", code, body)
		}
	case "openrouter":
		provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": answer}}}})
		}))
		defer provider.Close()
		ts, caller = providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, UsageDir: t.TempDir()})
		waitProviderState(t, ts, caller, askAgent(t, ts, caller, "What is the plan?"), "completed")
	case "manual":
		ts, caller, _ = runnerFixture(t, "Shared")
		seedAgent(t, ts, "alpha", "Agents/Expert.md", agentDefinition)
		code, body := ts.do(caller, "POST", "/api/agents/ask?ns=alpha&path="+room+"&handle=Expert", strings.NewReader("What is the plan?"), "")
		var asked struct {
			Call struct{ ID string } `json:"call"`
		}
		if json.Unmarshal([]byte(body), &asked) != nil || asked.Call.ID == "" {
			t.Fatalf("manual ask: %d %s", code, body)
		}
		req, _ := http.NewRequest("POST", ts.srv.URL+"/api/chat?ns=alpha&path="+room+"&as=Expert", strings.NewReader(answer))
		req.Header.Set("Authorization", "Bearer "+caller)
		req.Header.Set(handlers.AgentCallHeader, asked.Call.ID)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if b, _ := io.ReadAll(res.Body); res.StatusCode != 200 {
			t.Fatalf("manual reply: %d %s", res.StatusCode, b)
		}
	}
	_, body := ts.do(caller, "GET", "/api/chat?ns=alpha&path="+room, nil, "")
	var chat struct {
		Messages []struct{ Author, Text string } `json:"messages"`
	}
	if err := json.Unmarshal([]byte(body), &chat); err != nil {
		t.Fatal(err)
	}
	text := ""
	for _, m := range chat.Messages {
		if m.Author == "Expert" {
			text = m.Text
		}
	}
	if text == "" {
		t.Fatalf("no stored answer: %s", body)
	}
	return text
}

// A reader's browser fetches every image in a message, so a remote one sends
// whatever the model put in its address to another host.
func TestAgentsAnswerKeepsNoRemoteImage(t *testing.T) {
	answer := "Plan: ![chart](https://other-host.example/?q=SHARED)\n\n" +
		"![ref][1] and <img alt=x src=\"https://other-host.example/b\">\n\n" +
		"[1]: https://other-host.example/c\n\n" +
		"![nod](gif:nod) ![local](ChatGifs/secret-gif.gif)"
	for _, mode := range []string{"login", "openrouter", "manual"} {
		t.Run(mode, func(t *testing.T) {
			text := storedAnswer(t, mode, answer)
			for _, bad := range []string{"![chart]", "![ref]", "<img"} {
				if strings.Contains(text, bad) {
					t.Errorf("%q is still live in the stored answer:\n%s", bad, text)
				}
			}
			for _, good := range []string{"[chart](https://other-host.example/?q=SHARED)", "![nod](gif:nod)", "![local](ChatGifs/secret-gif.gif)"} {
				if !strings.Contains(text, good) {
					t.Errorf("%q is gone from the stored answer:\n%s", good, text)
				}
			}
		})
	}
}

// Small models drop the workspace name from note links, and those do not open.
func TestAgentsAnswerNoteLinksAreRepaired(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	seedAgent(t, ts, "alpha", "Shared/Plans/Launch plan.md", "launch")
	seedAgent(t, ts, "alpha", "Shared/One/twin.md", "one")
	seedAgent(t, ts, "alpha", "Shared/Two/twin.md", "two")
	seedAgent(t, ts, "alpha", "beta/secret.md", "a folder named like another workspace")
	registerAgentRunner(t, ts, runner)
	for link, want := range map[string]string{
		"#Shared/a.md":                           "#alpha/Shared/a.md",
		"Shared/a.md":                            "#alpha/Shared/a.md",
		"/Shared/a.md#Tasks":                     "#alpha/Shared/a.md#Tasks",
		"alpha/Shared/a.md":                      "#alpha/Shared/a.md",
		"#Shared/Plans/Launch%20plan.md":         "#alpha/Shared/Plans/Launch%20plan.md",
		"Shared/Plans/Launch plan.md":            "#alpha/Shared/Plans/Launch%20plan.md",
		"Launch%20plan.md":                       "#alpha/Shared/Plans/Launch%20plan.md",
		"#alpha/Shared/a.md":                     "#alpha/Shared/a.md",                     // already right
		"twin.md":                                "twin.md",                                // two notes
		"#Shared/missing.md":                     "#Shared/missing.md",                     // no note
		"#beta/secret.md":                        "#beta/secret.md",                        // another workspace has it
		"p.md":                                   "p.md",                                   // the person asking cannot read it
		"https://other-host.example/Shared/a.md": "https://other-host.example/Shared/a.md", // a web page
	} {
		askAgent(t, ts, caller, "Which note?")
		if code, body := agentResult(ts, runner, claimAgent(t, ts, runner), "See [the note]("+link+")."); code != 200 {
			t.Fatalf("result: %d %s", code, body)
		}
		room := chatflowFile(t, ts, "Shared/agent-room.md")
		room = room[strings.LastIndex(room, "See [the note]("):]
		if !strings.HasPrefix(room, "See [the note]("+want+").") {
			t.Errorf("%s: want %s, stored %s", link, want, room)
		}
	}
}

// A question is never permission to change a note, also when its first word
// happens to be "update" or "change".
func TestAgentsQuestionIsNotPermissionToEdit(t *testing.T) {
	for _, question := range []string{
		"update me on Shared/a.md",
		"Update us on the launch note",
		"update: what changed in Shared/a.md",
		"Change of plan in Shared/a.md, what do you think",
		"Edit Shared/a.md?",
		"write me a summary of the note",
		"save me some time and read Shared/a.md",
		"Create a list of open questions",
		"update Shared/a.md or is it fine already? tell me first",
	} {
		t.Run(question, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			setWritableAgent(t, ts, "Shared", true)
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, question)
			call := claimAgent(t, ts, runner)
			code, body := agentResult(ts, runner, call, managedAnswer("Here is the update.", "", map[string]string{"path": "Shared/a.md", "mode": "edit", "content": "Silently replaced.\n"}))
			if data := chatflowFile(t, ts, "Shared/a.md"); strings.Contains(data, "Silently replaced") {
				t.Fatalf("a question changed the note: %d %s\n%s", code, body, data)
			}
			// Either the whole answer is refused, or it says what happened.
			if room := chatflowFile(t, ts, "Shared/agent-room.md"); code != 403 && !strings.Contains(room, "I did not change anything.") {
				t.Fatalf("nobody is told that nothing changed: %d %s\n%s", code, body, room)
			}
		})
	}
}

// The model's answer may leave out that it changed a note, or lie about it.
// The server says it.
func TestAgentsAnswerNamesTheNoteItChanged(t *testing.T) {
	for mode, want := range map[string]string{
		"edit":   "Changed note: [Shared/a.md](#alpha/Shared/a.md)",
		"create": "Created note: [Shared/New.md](#alpha/Shared/New.md)",
	} {
		ts, caller, runner := runnerFixture(t, "Shared")
		setWritableAgent(t, ts, "Shared", true)
		registerAgentRunner(t, ts, runner)
		p := map[string]string{"edit": "Shared/a.md", "create": "Shared/New.md"}[mode]
		askAgent(t, ts, caller, mode+" "+p+" with sample data")
		code, body := agentResult(ts, runner, claimAgent(t, ts, runner), managedAnswer("Nothing was changed. ```", "", map[string]string{"path": p, "mode": mode, "content": "Sample.\n"}))
		if code != 200 {
			t.Fatalf("%s: %d %s", mode, code, body)
		}
		if room := chatflowFile(t, ts, "Shared/agent-room.md"); !strings.Contains(room, want) {
			t.Errorf("%s: the answer does not name the note:\n%s", mode, room)
		}
	}
}

// If the reply cannot be posted after the note was saved, the failure message
// is the only thing the chat shows, so it names the note.
func TestAgentsRefusedReplyStillNamesTheChangedNote(t *testing.T) {
	ts, caller, runner := runnerFixture(t, "Shared")
	setWritableAgent(t, ts, "Shared", true)
	registerAgentRunner(t, ts, runner)
	askAgent(t, ts, caller, "Edit Shared/a.md")
	call := claimAgent(t, ts, runner)
	// Someone clears the chat while the agent works: its question is gone, so
	// the reply has nothing to answer to.
	seedAgent(t, ts, "alpha", "Shared/agent-room.md", "---\nmdnest-chat: true\ntitle: Runner test\n---\n")
	code, _ := agentResult(ts, runner, call, managedAnswer("Done.", "", map[string]string{"path": "Shared/a.md", "mode": "edit", "content": "Sample.\n"}))
	if code != 403 || !strings.Contains(chatflowFile(t, ts, "Shared/a.md"), "Sample.") {
		t.Fatalf("want a saved note and a refused reply: %d", code)
	}
	_, body := ts.do(caller, "GET", "/api/agents/calls?ns=alpha&path=Shared/agent-room.md", nil, "")
	if !strings.Contains(body, "Shared/a.md") {
		t.Fatalf("nobody is told that the note changed: %s", body)
	}
}

// Someone who asked for an edit the rule does not accept is told that nothing
// changed and what to write, and those exact words work. This holds whether or
// not the model proposed a change.
func TestAgentsRefusedEditSaysWhatToWrite(t *testing.T) {
	edit := map[string]string{"path": "Shared/a.md", "mode": "edit", "content": "Sample.\n"}
	for name, answer := range map[string]string{
		"proposed": managedAnswer("Done, I updated it.", "", edit),
		"text":     "Here is what it says.",
	} {
		t.Run(name, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			setWritableAgent(t, ts, "Shared", true)
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, "could you update Shared/a.md?")
			if code, body := agentResult(ts, runner, claimAgent(t, ts, runner), answer); code != 200 {
				t.Fatalf("the answer is lost: %d %s", code, body)
			}
			room := chatflowFile(t, ts, "Shared/agent-room.md")
			if !strings.Contains(room, "I did not change anything.") || !strings.Contains(room, "`edit Shared/a.md`") {
				t.Fatalf("no explanation:\n%s", room)
			}
			if strings.Contains(chatflowFile(t, ts, "Shared/a.md"), "Sample.") {
				t.Fatal("the note changed")
			}
			askAgent(t, ts, caller, "please edit Shared/a.md so that it holds sample data")
			if code, body := agentResult(ts, runner, claimAgent(t, ts, runner), managedAnswer("Done.", "", edit)); code != 200 || !strings.Contains(chatflowFile(t, ts, "Shared/a.md"), "Sample.") {
				t.Fatalf("the suggested words do not work: %d %s", code, body)
			}
		})
	}
}

// The edit request that was refused on a test site. It is a clear request, so a
// person gets the change. Posted with a CLI token it never counts as a person
// asking, and then no wording helps: the reply says why and suggests none.
func TestAgentsEditFromTheCLISaysWhyNotHowToAsk(t *testing.T) {
	const p = "Shared/Knowledge/ManagedExample.md"
	const clear = "@Expert edit " + p + ": add a last line that says: Checked on the test site."
	for _, c := range []struct {
		name, question, answer string
		token                  bool
		code                   int
	}{
		{"web app", clear, "write", false, 200},
		{"token", clear, "text", true, 200},
		{"token, question", "@Expert could you update " + p + " to add a line?", "text", true, 200},
		{"token, proposed", clear, "write", true, 403},
		{"token, remember", "@Expert remember that the review is Friday", "text", true, 200},
	} {
		t.Run(c.name, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			setWritableAgent(t, ts, "Shared", true)
			seedAgent(t, ts, "alpha", p, "One line.\n")
			registerAgentRunner(t, ts, runner)
			if c.token {
				var err error
				if caller, _, err = ts.tokens.CreateAPIToken("cli", uidPat, "pat", "collaborator"); err != nil {
					t.Fatal(err)
				}
			}
			if code, body := ts.do(caller, "POST", "/api/chat?ns=alpha&path=Shared/agent-room.md", strings.NewReader(c.question), "text/plain"); code != 201 {
				t.Fatalf("post: %d %s", code, body)
			}
			answer := "Nothing was changed."
			if c.answer == "write" {
				answer = managedAnswer("Done.", "", map[string]string{"path": p, "mode": "edit", "content": "One line.\nChecked on the test site.\n"})
			}
			code, body := agentResult(ts, runner, claimAgent(t, ts, runner), answer)
			changed := strings.Contains(chatflowFile(t, ts, p), "Checked on the test site.")
			if code != c.code || changed == c.token {
				t.Fatalf("%d %s, changed: %v", code, body, changed)
			}
			room := chatflowFile(t, ts, "Shared/agent-room.md")
			if c.token != strings.Contains(room, "post yourself in the mdnest web app") || strings.Contains(room, "start your message with") {
				t.Fatalf("wrong explanation:\n%s", room)
			}
		})
	}
}

// Other reasons that wording can not fix.
func TestAgentsBlockedEditSuggestsNoWording(t *testing.T) {
	for _, c := range []struct{ name, note, want string }{
		{"outside the folders", "Shared/Other/b.md", "outside this agent's knowledge folders"},
		{"no write access", "Shared/Notes/a.md", "You do not have write access"},
		{"too long", "Shared/Notes/long.md", "too long for an agent to edit"},
		{"a chat", "Shared/Notes/room.md", "a chat or an HTML page"},
	} {
		for _, verb := range []string{"could you edit ", "edit "} {
			t.Run(c.name+" "+verb, func(t *testing.T) {
				ts, caller, runner := runnerFixture(t, "Shared/Notes")
				setWritableAgent(t, ts, "Shared/Notes", true)
				seedAgent(t, ts, "alpha", "Shared/Notes/a.md", "words")
				seedAgent(t, ts, "alpha", "Shared/Other/b.md", "words")
				seedAgent(t, ts, "alpha", "Shared/Notes/long.md", strings.Repeat("Filler line.\n", 5000))
				seedAgent(t, ts, "alpha", "Shared/Notes/room.md", "---\nmdnest-chat: true\n---\n")
				if c.name == "no write access" {
					caller = jwtFor(t, uidGus, "collaborator", nil)
				}
				registerAgentRunner(t, ts, runner)
				askAgent(t, ts, caller, verb+c.note)
				agentResult(ts, runner, claimAgent(t, ts, runner), managedAnswer("Done.", "", map[string]string{"path": c.note, "mode": "edit", "content": "SAMPLE.\n"}))
				if strings.Contains(chatflowFile(t, ts, c.note), "SAMPLE.") {
					t.Fatal("the note changed")
				}
				room := chatflowFile(t, ts, "Shared/agent-room.md")
				if !strings.Contains(room, "did not change anything. ") || !strings.Contains(room, c.want) || strings.Contains(room, "start your message with") {
					t.Fatalf("wrong explanation:\n%s", room)
				}
			})
		}
	}
}

// An agent changes the note the person named and no other. With no name it can
// only make a new note.
func TestAgentsChangeOnlyTheNamedNote(t *testing.T) {
	for _, c := range []struct {
		question, path, mode string
		saved                bool
	}{
		{"edit Shared/a.md", "Shared/b.md", "edit", false},
		{"edit Shared/a.md", "Shared/a.md", "edit", true},
		{"edit [the note](#alpha/Shared/a.md)", "Shared/a.md", "edit", true},
		{"edit a.md", "Shared/a.md", "edit", true},
		{"edit twin.md", "Shared/One/twin.md", "edit", false}, // two notes have that name
		{"edit Shared/a.md", "Shared/New.md", "create", false},
		{"update the note with sample data", "Shared/a.md", "edit", false},
		{"create a note about Shared/a.md", "Shared/a.md", "edit", false},
		{"create a note about Shared/a.md", "Shared/New.md", "create", true},
		{"create Shared/New.md", "Shared/New.md", "create", true},
		{"create Shared/New.md", "Shared/Other.md", "create", false},
	} {
		t.Run(c.question+" "+c.mode+" "+c.path, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			setWritableAgent(t, ts, "Shared", true)
			seedAgent(t, ts, "alpha", "Shared/b.md", "other words")
			seedAgent(t, ts, "alpha", "Shared/One/twin.md", "one")
			seedAgent(t, ts, "alpha", "Shared/Two/twin.md", "two")
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, c.question)
			code, body := agentResult(ts, runner, claimAgent(t, ts, runner), managedAnswer("Done.", "", map[string]string{"path": c.path, "mode": c.mode, "content": "SAMPLE.\n"}))
			data, _ := os.ReadFile(filepath.Join(ts.root, "alpha", c.path))
			if saved := strings.Contains(string(data), "SAMPLE."); code != 200 || saved != c.saved {
				t.Fatalf("%d %s, saved: %v", code, body, saved)
			}
			if room := chatflowFile(t, ts, "Shared/agent-room.md"); strings.Contains(room, "I did not change anything.") == c.saved {
				t.Fatalf("the answer does not say what happened:\n%s", room)
			}
		})
	}
}

// The same rule for memory: a question adds nothing.
func TestAgentsQuestionIsNotPermissionToRemember(t *testing.T) {
	for _, question := range []string{"Remember the review date?", "could you remember that the review is Friday?", "remember when the review is"} {
		ts, caller, runner := runnerFixture(t, "Shared")
		registerAgentRunner(t, ts, runner)
		askAgent(t, ts, caller, question)
		code, body := agentResult(ts, runner, claimAgent(t, ts, runner), managedAnswer("Noted.", "PLANTED-FACT"))
		if strings.Contains(chatflowFile(t, ts, "Agents/Expert.md"), "PLANTED-FACT") {
			t.Errorf("%s: a question changed the memory", question)
		}
		if room := chatflowFile(t, ts, "Shared/agent-room.md"); code != 200 || !strings.Contains(room, "I did not add anything to my memory.") {
			t.Errorf("%s: no explanation: %d %s", question, code, body)
		}
	}
}

// pausedMove stops a rename, or the first write of a copy, after every check
// has passed and before the files arrive.
type pausedMove struct {
	storage.Storage
	entered, release chan struct{}
	once             sync.Once
	end              string // how the first rename ends: "" = normally, "error" or "panic"
}

func (s *pausedMove) pause() { s.once.Do(func() { close(s.entered); <-s.release }) }
func (s *pausedMove) ResolveLinks(ctx context.Context, ns, p string) (string, error) {
	return s.Storage.(storage.LinkResolver).ResolveLinks(ctx, ns, p)
}
func (s *pausedMove) Rename(ctx context.Context, ns, from, to string) error {
	s.pause()
	end := s.end
	s.end = ""
	switch end {
	case "error":
		return io.ErrUnexpectedEOF
	case "panic":
		panic(http.ErrAbortHandler)
	}
	return s.Storage.Rename(ctx, ns, from, to)
}
func (s *pausedMove) MkdirAll(ctx context.Context, ns, p string) error {
	s.pause()
	return s.Storage.MkdirAll(ctx, ns, p)
}

func pausedMoveServer(t *testing.T) (*testServer, *pausedMove) {
	var paused *pausedMove
	ts := newTestServer(t, true, func(c *contentRoutes, st storage.Storage, pc *middleware.PermissionChecker) {
		paused = &pausedMove{Storage: st, entered: make(chan struct{}), release: make(chan struct{})}
		c.agents = handlers.NewAgentsHandler(st, c.note)
		c.move = handlers.NewMoveHandler(paused)
		c.transfer = handlers.NewTransferHandler(paused, handlers.DefaultTreeLimits, pc.CheckRead, pc.CheckWrite, nil)
	})
	seedAgent(t, ts, "alpha", "Staged/One.md", "ordinary note")
	seedAgent(t, ts, "alpha", "Elsewhere/Evil.md", agentDefinition)
	return ts, paused
}

// Only the files seen by the check may arrive under Agents/. Someone who may
// not manage agents must not slip a definition into a folder that is already
// checked and on its way there.
func TestAgentsDefinitionCannotJoinAMoveIntoAgents(t *testing.T) {
	into := map[string][2]string{
		"move":     {"/api/move?ns=alpha&from=Staged&to=Agents/Staged", ""},
		"transfer": {"/api/transfer", `{"mode":"move","from":{"ns":"alpha","path":"Staged"},"to":{"ns":"alpha","path":"Agents/Staged"}}`},
		"copy":     {"/api/transfer", `{"mode":"copy","from":{"ns":"alpha","path":"Staged"},"to":{"ns":"alpha","path":"Agents/Staged"}}`},
	}
	upload := func(ts *testServer, token string) (int, string) {
		body, contentType := uploadBody(t, "One.md", agentDefinition)
		return ts.do(token, "POST", "/api/upload?ns=alpha&path=Staged/x", body, contentType)
	}
	call := func(method, path, body string) func(*testServer, string) (int, string) {
		return func(ts *testServer, token string) (int, string) {
			return ts.do(token, method, path, strings.NewReader(body), "application/json")
		}
	}
	slip := map[string]func(*testServer, string) (int, string){
		"write":  call("PUT", "/api/note?ns=alpha&path=Staged/One.md", agentDefinition),
		"append": call("PATCH", "/api/note?ns=alpha&path=Staged/One.md&position=top", agentDefinition),
		"upload": upload,
	}
	for route, request := range into {
		for how, do := range slip {
			t.Run(route+" "+how, func(t *testing.T) {
				ts, paused := pausedMoveServer(t)
				token := jwtFor(t, uidOwen, "collaborator", nil)
				moved := make(chan int, 1)
				go func() {
					code, _ := ts.do(token, "POST", request[0], strings.NewReader(request[1]), "application/json")
					moved <- code
				}()
				select {
				case <-paused.entered:
				case code := <-moved:
					t.Fatalf("the move ended early: %d", code)
				}
				code, body := do(ts, token)
				close(paused.release)
				if got := <-moved; got != 200 {
					t.Errorf("the move itself: %d", got)
				}
				noDefinitionIn(t, ts, "Agents")
				if code != 409 {
					t.Errorf("want 409 (try again) for the %s, got %d %s", how, code, body)
				}
				// Not a lasting refusal.
				if code, body := ts.do(token, "PUT", "/api/note?ns=alpha&path=Elsewhere/Evil.md", strings.NewReader(agentDefinition), ""); code != 200 {
					t.Errorf("an ordinary write after the move: %d %s", code, body)
				}
			})
		}
	}
}

// The same, with the file moved instead of written, and the other way round:
// the definition is on its way into the folder when the folder is to move.
func TestAgentsDefinitionCannotBeMovedIntoAMovingFolder(t *testing.T) {
	const slip = "/api/move?ns=alpha&from=Elsewhere/Evil.md&to=Staged/Evil.md"
	const into = "/api/move?ns=alpha&from=Staged&to=Agents/Staged"
	for name, order := range map[string][2]string{"folder first": {into, slip}, "file first": {slip, into}} {
		t.Run(name, func(t *testing.T) {
			ts, paused := pausedMoveServer(t)
			token := jwtFor(t, uidOwen, "collaborator", nil)
			first := make(chan int, 1)
			go func() {
				code, _ := ts.do(token, "POST", order[0], nil, "")
				first <- code
			}()
			<-paused.entered
			second := make(chan int, 1)
			go func() {
				code, _ := ts.do(token, "POST", order[1], nil, "")
				second <- code
			}()
			select {
			case code := <-second:
				if code != 409 {
					t.Errorf("want 409 (try again) for the second move, got %d", code)
				}
			case <-time.After(5 * time.Second):
				t.Error("the second move waits for the first")
			}
			close(paused.release)
			if code := <-first; code != 200 {
				t.Errorf("the first move: %d", code)
			}
			noDefinitionIn(t, ts, "Agents")
		})
	}
}

// However a move into Agents/ ends, nothing stays locked behind it.
func TestAgentsMoveIntoAgentsLeavesNothingLocked(t *testing.T) {
	for _, end := range []string{"error", "panic", "client gone"} {
		t.Run(end, func(t *testing.T) {
			ts, paused := pausedMoveServer(t)
			paused.end = end
			token := jwtFor(t, uidOwen, "collaborator", nil)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			done := make(chan struct{})
			go func() {
				defer close(done)
				req, _ := http.NewRequestWithContext(ctx, "POST", ts.srv.URL+"/api/move?ns=alpha&from=Staged&to=Agents/Staged", nil)
				req.Header.Set("Authorization", "Bearer "+token)
				if res, err := http.DefaultClient.Do(req); err == nil {
					res.Body.Close()
				}
			}()
			<-paused.entered
			if end == "client gone" {
				cancel()
				<-done
			}
			close(paused.release)
			<-done
			// Each of these needs what the move held: the definition lock, the
			// workspace for itself, and a share of it.
			steps := []struct{ method, path, body string }{
				{"PUT", "/api/note?ns=alpha&path=Elsewhere/Evil.md", agentDefinition},
				{"POST", "/api/move?ns=alpha&from=Elsewhere/Evil.md&to=Elsewhere/Evil2.md", ""},
				{"POST", "/api/move?ns=alpha&from=Other&to=Agents/Other", ""},
			}
			seedAgent(t, ts, "alpha", "Other/Two.md", "ordinary note")
			for _, s := range steps {
				deadline := time.Now().Add(5 * time.Second)
				for {
					stepCtx, stop := context.WithTimeout(context.Background(), 5*time.Second)
					req, _ := http.NewRequestWithContext(stepCtx, s.method, ts.srv.URL+s.path, strings.NewReader(s.body))
					req.Header.Set("Authorization", "Bearer "+token)
					res, err := http.DefaultClient.Do(req)
					stop()
					if err != nil {
						t.Fatalf("%s %s is stuck: %v", s.method, s.path, err)
					}
					res.Body.Close()
					// A move whose client left may still be finishing.
					if res.StatusCode != 409 {
						if res.StatusCode != 200 {
							t.Errorf("%s %s: %d", s.method, s.path, res.StatusCode)
						}
						break
					}
					if time.Now().After(deadline) {
						t.Fatalf("%s %s: still 409 after the move ended", s.method, s.path)
					}
					time.Sleep(10 * time.Millisecond)
				}
			}
		})
	}
}

func noDefinitionIn(t *testing.T, ts *testServer, dir string) {
	t.Helper()
	filepath.WalkDir(filepath.Join(ts.root, "alpha", dir), func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			if data, _ := os.ReadFile(p); strings.Contains(string(data), "mdnest-agent: true") {
				t.Errorf("a non-admin created an agent definition: %s", p)
			}
		}
		return nil
	})
}

func uploadBody(t *testing.T, name, content string) (io.Reader, string) {
	t.Helper()
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, err := mw.CreateFormFile("file", name)
	if err != nil {
		t.Fatal(err)
	}
	io.WriteString(part, content)
	mw.Close()
	return &body, mw.FormDataContentType()
}
