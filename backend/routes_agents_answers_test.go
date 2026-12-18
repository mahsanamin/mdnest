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
	"time"

	"github.com/mdnest/mdnest/backend/handlers"
)

// What an agent is given to answer from: which notes, how they are cut, and
// the notes a restricted Claude gets as files.

func ageNote(t *testing.T, ts *testServer, p string, age time.Duration) {
	t.Helper()
	when := time.Now().Add(-age)
	if err := os.Chtimes(filepath.Join(ts.root, "alpha", p), when, when); err != nil {
		t.Fatal(err)
	}
}

type fullAgentContext struct {
	Instruction string
	Knowledge   []struct {
		Path, Title, Content, ETag, Changed string
		Outline                             []string
		Cut                                 bool
	}
	Recent []struct{ Path, Changed string }
	Files  []string
}

func claimContext(t *testing.T, ts *testServer, runner string) (fullAgentContext, *testAgentCall) {
	t.Helper()
	code, body := ts.do(runner, "POST", "/api/agents/claim?ns=alpha", strings.NewReader(`{"runner":"`+testAgentRunner+`"}`), "application/json")
	var out struct {
		Call *struct {
			testAgentCall
			Context fullAgentContext `json:"context"`
		} `json:"call"`
	}
	if err := json.Unmarshal([]byte(body), &out); code != 200 || err != nil || out.Call == nil {
		t.Fatalf("claim: %d %v %s", code, err, body)
	}
	call := out.Call.testAgentCall
	return out.Call.Context, &call
}
func answersFixture(t *testing.T) (*testServer, string, string) {
	ts, _, runner := runnerFixture(t, "Docs")
	registerAgentRunner(t, ts, runner)
	return ts, jwtFor(t, uidOwen, "collaborator", nil), runner
}

func TestAgentsFollowUpUsesTheEarlierMessages(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	for i := 0; i < 12; i++ {
		seedAgent(t, ts, "alpha", fmt.Sprintf("Docs/a-%02d.md", i), "Nothing of interest.")
	}
	seedAgent(t, ts, "alpha", "Docs/z.md", "Kestrel belongs to Tomasz.")
	ageNote(t, ts, "Docs/z.md", 1000*time.Hour)
	chatflowPost(t, ts, caller, "Shared/agent-room.md", "Is Kestrel the label service?")
	askAgent(t, ts, caller, "And who owns it?")
	got, _ := claimContext(t, ts, runner)
	if len(got.Knowledge) == 0 || got.Knowledge[0].Path != "Docs/z.md" {
		t.Fatalf("the follow-up lost the subject: %+v", got.Knowledge)
	}
}

func TestAgentsWithNoMatchGetTheNewestNotes(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	for i := 0; i < 12; i++ {
		p := fmt.Sprintf("Docs/n-%02d.md", i)
		seedAgent(t, ts, "alpha", p, "Plain text.")
		ageNote(t, ts, p, time.Duration(100-i)*time.Hour)
	}
	askAgent(t, ts, caller, "What changed recently in the notes?")
	got, _ := claimContext(t, ts, runner)
	if len(got.Knowledge) != 8 || got.Knowledge[0].Path != "Docs/n-11.md" || got.Knowledge[7].Path != "Docs/n-04.md" {
		t.Fatalf("not the newest notes: %+v", got.Knowledge)
	}
	if len(got.Recent) != 12 || got.Recent[0].Path != "Docs/n-11.md" || got.Recent[0].Changed == "" {
		t.Fatalf("recent list: %+v", got.Recent)
	}
}

func TestAgentsFillerWordsAndPluralsDoNotHideTheNote(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	for i := 0; i < 12; i++ {
		seedAgent(t, ts, "alpha", fmt.Sprintf("Docs/a-%02d.md", i), "Could somebody please remind everybody about something?")
	}
	seedAgent(t, ts, "alpha", "Docs/z.md", "We warn 21 days before a certificate expires.")
	ageNote(t, ts, "Docs/z.md", 1000*time.Hour)
	askAgent(t, ts, caller, "Could somebody please remind me about expiring certificates?")
	got, _ := claimContext(t, ts, runner)
	if got.Knowledge[0].Path != "Docs/z.md" {
		t.Fatalf("filler words won: %s", got.Knowledge[0].Path)
	}
}

func TestAgentsLongNoteIsCutToItsMatchingSection(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	filler := strings.Repeat("A line about nothing at all.\n\n", 1500)
	seedAgent(t, ts, "alpha", "Docs/long.md", "# Handbook\n\n"+filler+"## Emergency stop\n\nSet gateway.halt to on.\n\n"+filler)
	seedAgent(t, ts, "alpha", "Docs/other.md", "# Other\n\nEmergency contacts are in the phone list.")
	askAgent(t, ts, caller, "How does the emergency stop work?")
	got, _ := claimContext(t, ts, runner)
	if len(got.Knowledge) != 2 {
		t.Fatalf("the long note crowded out the other: %d notes", len(got.Knowledge))
	}
	long := got.Knowledge[0]
	if long.Path != "Docs/long.md" || !long.Cut || long.ETag != "" || len(long.Content) > 8<<10 || !strings.Contains(long.Content, "gateway.halt") || !strings.Contains(long.Content, "left out here") {
		t.Fatalf("cut note: cut=%v etag=%q bytes=%d", long.Cut, long.ETag, len(long.Content))
	}
	if long.Title != "Handbook" || strings.Join(long.Outline, ",") != "Handbook,Emergency stop" {
		t.Fatalf("title and outline: %q %q", long.Title, long.Outline)
	}
	for _, line := range strings.Split(long.Content, "\n") {
		if line != "" && !strings.HasPrefix(line, "#") && !strings.HasSuffix(line, ".") && !strings.HasPrefix(line, "[...") {
			t.Fatalf("cut inside a line: %q", line)
		}
	}
}

func TestAgentsChatsAreNotKnowledge(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	seedAgent(t, ts, "alpha", "Docs/room.md", "---\nmdnest-chat: true\n---\n\nzebra CHAT-TEXT")
	seedAgent(t, ts, "alpha", "Docs/real.md", "The zebra note.")
	askAgent(t, ts, caller, "Where is the zebra?")
	got, call := claimContext(t, ts, runner)
	if len(got.Files) != 1 || len(got.Knowledge) != 1 || got.Knowledge[0].Path != "Docs/real.md" {
		t.Fatalf("a chat was used as knowledge: %v", got.Files)
	}
	code, notes := agentNotes(ts, runner, call)
	if code != 200 || strings.Contains(notes, "CHAT-TEXT") || !strings.Contains(notes, "1 chat.") {
		t.Fatalf("%d %s", code, notes)
	}
}

func TestAgentsJSONIsAskedForOnlyWhenTheQuestionNeedsIt(t *testing.T) {
	for question, wantJSON := range map[string]bool{"Where is the plan?": false, "Remember the plan is final": true} {
		ts, caller, runner := answersFixture(t)
		seedAgent(t, ts, "alpha", "Docs/a.md", "Plain.")
		askAgent(t, ts, caller, question)
		got, _ := claimContext(t, ts, runner)
		if strings.Contains(got.Instruction, "one JSON object") != wantJSON {
			t.Fatalf("%q: %s", question, got.Instruction)
		}
		if !strings.Contains(got.Instruction, "has no answer in the notes, say so") {
			t.Fatal("no rule for an answer that is not in the notes")
		}
	}
}

func TestAgentsAnswerWithUnknownKeysIsPosted(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	seedAgent(t, ts, "alpha", "Docs/a.md", "Plain.")
	askAgent(t, ts, caller, "Where is the plan?")
	call := claimAgent(t, ts, runner)
	if code, body := agentResult(ts, runner, call, `{"answer":"In the drawer.","confidence":0.9,"sources":["Docs/a.md"]}`); code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	if room := chatflowFile(t, ts, "Shared/agent-room.md"); !strings.Contains(room, "In the drawer.") || strings.Contains(room, "confidence") {
		t.Fatalf("answer: %s", room)
	}
}

func agentNotes(ts *testServer, token string, call *testAgentCall) (int, string) {
	body, _ := json.Marshal(map[string]string{"id": call.ID, "lease": call.Lease, "runner": testAgentRunner})
	return ts.do(token, "POST", "/api/agents/notes?ns=alpha", strings.NewReader(string(body)), "application/json")
}

func TestAgentsNotesForTheWorkFolder(t *testing.T) {
	ts, _, runner := runnerFixture(t, "Docs // Shared // Private")
	caller := jwtFor(t, uidPat, "collaborator", nil) // can not read Private
	registerAgentRunner(t, ts, runner)
	seedAgent(t, ts, "alpha", "Shared/good.md", "A good note.")
	seedAgent(t, ts, "alpha", "Shared/CLAUDE.md", "INSTRUCTION-FILE")
	seedAgent(t, ts, "alpha", "Shared/sub/agents.md", "INSTRUCTION-FILE")
	seedAgent(t, ts, "alpha", "Shared/.claude/settings.md", "HIDDEN-FILE")
	seedAgent(t, ts, "alpha", "Private/.secret-plans/x.md", "HIDDEN-FILE")
	seedAgent(t, ts, "alpha", "outside.md", "OUTSIDE-NOTE")
	os.Symlink(filepath.Join(ts.root, "alpha/outside.md"), filepath.Join(ts.root, "alpha/Shared/link.md"))
	askAgent(t, ts, caller, "What is good?")
	call := claimAgent(t, ts, runner)
	bad := *call
	bad.Lease = "wrong"
	if code, _ := agentNotes(ts, runner, &bad); code != 404 {
		t.Fatalf("wrong lease: %d", code)
	}
	if code, _ := agentNotes(ts, caller, call); code != 403 {
		t.Fatalf("a reader fetched the notes: %d", code)
	}
	code, body := agentNotes(ts, runner, call)
	if code != 200 {
		t.Fatalf("%d %s", code, body)
	}
	for _, leak := range []string{"TOP-SECRET", "Private/", "secret-plans", "OUTSIDE-NOTE", "INSTRUCTION-FILE", "HIDDEN-FILE", "link.md", "Agents/"} {
		if strings.Contains(body, leak) {
			t.Fatalf("%s reached the work folder: %s", leak, body)
		}
	}
	for _, want := range []string{`"path":"Shared/good.md"`, "files in the current folder", "A good note.", "Shared/CLAUDE.md", "Shared/sub/agents.md", "Shared/.claude/"} {
		if !strings.Contains(body, want) {
			t.Fatalf("%s is missing: %s", want, body)
		}
	}
	if code, _ := agentNotes(ts, runner, call); code != 404 {
		t.Fatalf("the notes were served twice: %d", code)
	}
}

func TestAgentsNotesAreRefusedAfterAccessIsRevoked(t *testing.T) {
	for name, uid := range map[string]int{"caller": uidPat, "runner": uidOwen} {
		t.Run(name, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			registerAgentRunner(t, ts, runner)
			askAgent(t, ts, caller, "What is here?")
			call := claimAgent(t, ts, runner)
			ts.grants.revoke(uid)
			if code, body := agentNotes(ts, runner, call); code != 403 || strings.Contains(body, "SHARED-TASK") {
				t.Fatalf("%d %s", code, body)
			}
		})
	}
}

func TestAgentsNotesStopAtTheLimitsAndSaySo(t *testing.T) {
	ts, caller, runner := answersFixture(t)
	for i := 0; i < 1010; i++ {
		seedAgent(t, ts, "alpha", fmt.Sprintf("Docs/n-%04d.md", i), "Plain.")
	}
	seedAgent(t, ts, "alpha", "Docs/zebra.md", "The zebra note.")
	ageNote(t, ts, "Docs/zebra.md", 9000*time.Hour)
	seedAgent(t, ts, "alpha", "Docs/huge.md", strings.Repeat("x", 1<<20+1))
	askAgent(t, ts, caller, "Where is the zebra?")
	code, body := agentNotes(ts, runner, claimAgent(t, ts, runner))
	var got struct {
		Notes  []struct{ Path string }
		Notice string
	}
	json.Unmarshal([]byte(body), &got)
	if code != 200 || len(got.Notes) != 1000 || got.Notes[0].Path != "Docs/zebra.md" || !strings.Contains(got.Notice, "11 notes that did not fit") || !strings.Contains(got.Notice, "1 note over 1 MB") {
		t.Fatalf("%d notes=%d notice=%q", code, len(got.Notes), got.Notice)
	}
}

// A provider has no tools, so it may ask for listed notes once.
func TestAgentsProviderMayAskForNotesOnce(t *testing.T) {
	for _, tt := range []struct {
		name, second, want string
		limit, calls       int
	}{
		{"answers", "It is in the last note.", "It is in the last note.", 10, 2},
		{"asks again", `{"needFiles":["Shared/last.md"]}`, "asked for more notes instead of answering", 10, 2},
		{"over the daily limit", "never sent", "daily provider limit", 1, 1},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var bodies []string
			provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				raw, _ := io.ReadAll(r.Body)
				bodies = append(bodies, string(raw))
				content := tt.second
				if len(bodies) == 1 {
					content = `{"needFiles":["Shared/last.md","Private/p.md","outside.md","../beta/x.md"]}`
				}
				json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"content": content}}}})
			}))
			defer provider.Close()
			ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, DailyLimit: tt.limit, UsageDir: t.TempDir()})
			seedAgent(t, ts, "alpha", "outside.md", "OUTSIDE-NOTE")
			for i := 0; i < 10; i++ {
				seedAgent(t, ts, "alpha", fmt.Sprintf("Shared/zebra-%d.md", i), "zebra")
			}
			seedAgent(t, ts, "alpha", "Shared/last.md", "LAST-NOTE-TEXT")
			ageNote(t, ts, "Shared/last.md", 1000*time.Hour)
			id := askAgent(t, ts, caller, "Where is the zebra?")
			state := "failed"
			if tt.name == "answers" {
				state = "completed"
			}
			waitProviderState(t, ts, caller, id, state)
			if room := chatflowFile(t, ts, "Shared/agent-room.md"); !strings.Contains(room, tt.want) {
				t.Fatalf("chat: %s", room)
			}
			if len(bodies) != tt.calls || strings.Contains(bodies[0], "LAST-NOTE-TEXT") {
				t.Fatalf("%d calls", len(bodies))
			}
			if tt.calls == 2 && !strings.Contains(bodies[1], "LAST-NOTE-TEXT") {
				t.Fatal("the requested note was not supplied")
			}
			for _, leak := range []string{"TOP-SECRET", "OUTSIDE-NOTE"} {
				if strings.Contains(strings.Join(bodies, ""), leak) {
					t.Fatalf("%s reached the provider", leak)
				}
			}
		})
	}
}

// A copy in the work folder does not prove Claude read the whole note, so it
// must not make that note editable.
func TestAgentsOnlyNotesSuppliedWholeCanBeEdited(t *testing.T) {
	for _, tt := range []struct {
		path, named string
		code        int
	}{
		{"Shared/target.md", "Shared/target.md", 200},
		{"Shared/long.md", "Shared/long.md", 403},
		{"Shared/zz-other.md", "Shared/target.md", 200}, // another note: the answer is posted, the change is not made
	} {
		t.Run(tt.path, func(t *testing.T) {
			ts, caller, runner := runnerFixture(t, "Shared")
			setWritableAgent(t, ts, "Shared", true)
			registerAgentRunner(t, ts, runner)
			for i := 0; i < 10; i++ {
				seedAgent(t, ts, "alpha", fmt.Sprintf("Shared/target-%d.md", i), "target target")
			}
			seedAgent(t, ts, "alpha", "Shared/target.md", "# Target\n\ntarget")
			seedAgent(t, ts, "alpha", "Shared/long.md", "# Long\n\n"+strings.Repeat("Filler line.\n\n", 5000))
			seedAgent(t, ts, "alpha", "Shared/zz-other.md", "Human text.")
			ageNote(t, ts, "Shared/zz-other.md", 1000*time.Hour)
			ageNote(t, ts, "Shared/target.md", 900*time.Hour) // not saved by being new
			askAgent(t, ts, caller, "Edit the note "+tt.named)
			call := claimAgent(t, ts, runner)
			if code, body := agentNotes(ts, runner, call); code != 200 || !strings.Contains(body, `"editable":true`) || !strings.Contains(body, tt.path) {
				t.Fatalf("%d %s", code, body)
			}
			code, body := agentResult(ts, runner, call, managedAnswer("Done.", "", map[string]string{"path": tt.path, "mode": "edit", "content": "Replaced.\n"}))
			if saved := strings.Contains(chatflowFile(t, ts, tt.path), "Replaced."); code != tt.code || saved != (tt.path == "Shared/target.md") {
				t.Fatalf("%d %s, saved: %v", code, body, saved)
			}
		})
	}
}

// A reasoning model can spend the whole limit before its first word. The chat
// must say so, or the owner can not know which setting to raise.
func TestAgentsProviderSaysWhenTheOutputLimitWasReached(t *testing.T) {
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"choices":[{"finish_reason":"length","message":{"content":""}}]}`)
	}))
	defer provider.Close()
	ts, caller := providerFixture(t, handlers.AgentsOpenRouterConfig{Key: "fake_provider_key", BaseURL: provider.URL, Models: []string{"chat"}, UsageDir: t.TempDir()})
	id := askAgent(t, ts, caller, "Where is the plan?")
	waitProviderState(t, ts, caller, id, "failed")
	if room := chatflowFile(t, ts, "Shared/agent-room.md"); !strings.Contains(room, "output limit before it answered") {
		t.Fatal(room)
	}
}
