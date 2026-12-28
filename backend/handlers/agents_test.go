package handlers

import (
	"context"
	"encoding/json"
	"io"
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

func TestAgentsConfigAndUnknownModes(t *testing.T) {
	for _, enabled := range []bool{false, true} {
		cfg := NewConfigHandler("single", false, "", false)
		if enabled {
			cfg.SetAgents(NewAgentsHandler(nil, nil))
		}
		res := httptest.NewRecorder()
		cfg.HandleConfig(res, httptest.NewRequest("GET", "/api/config", nil))
		var body struct {
			Agents struct {
				Enabled bool     `json:"enabled"`
				Modes   []string `json:"modes"`
			} `json:"agents"`
		}
		if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if body.Agents.Enabled != enabled {
			t.Fatalf("agents config: %s", res.Body.String())
		}
		if enabled && (len(body.Agents.Modes) != 1 || body.Agents.Modes[0] != "manual") {
			t.Fatal(body.Agents.Modes)
		}
	}
	for _, mode := range []string{"login", "openrouter", "unknown", ""} {
		content := "---\nmdnest-agent: true\nhandle: Expert\nmode: " + mode + "\n---\n"
		a, ok := parseAgent("Agents/Expert.md", content)
		if !ok || a.Runnable || a.WhyNot == "" {
			t.Fatalf("mode %q must fail closed: %+v", mode, a)
		}
	}
	a, _ := parseAgent("Agents/Expert.md", "---\nmdnest-agent: true\nhandle: Expert\nmode: manual\nknowledge: ../private\n---\n")
	if a.Runnable || !strings.Contains(a.WhyNot, "knowledge") {
		t.Fatal("unsafe knowledge must not run")
	}
}

func TestAgentsBoundedProtocolDoesNotBorrowDefinitionLocks(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "notes/Agents"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "notes/Agents/room.md"), []byte("---\nmdnest-chat: true\n---\n"), 0644); err != nil {
		t.Fatal(err)
	}
	st, err := storage.NewLocalStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	h := NewAgentsHandler(st, NewNoteHandler(st))
	for _, path := range []string{"/api/agents/memory", "/api/agents/result", "/api/agents/selection", "/api/agents/ask-chat", "/api/agents/claim", "/api/agents/ask", "/api/chat"} {
		t.Run(path, func(t *testing.T) {
			request := httptest.NewRequest("POST", path+"?ns=notes&path=Agents/room.md", strings.NewReader("{}"))
			if path == "/api/chat" {
				request.Header.Set(AgentCallHeader, "bounded-call")
			}
			h.Guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if agentRequest(r).locked {
					t.Error("protocol borrowed a definition lock before its own bounded operations")
				}
				w.WriteHeader(204)
			})).ServeHTTP(httptest.NewRecorder(), request)
		})
	}
}

func TestAgentsAskGrantCleanupPrefersExactDiskSpelling(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"Chats", "chats"} {
		if err := os.MkdirAll(filepath.Join(root, "notes", dir), 0755); err != nil {
			t.Fatal(err)
		}
	}
	// A Mac disk keeps one folder for both names, so there is nothing to tell apart.
	if dirs, err := os.ReadDir(filepath.Join(root, "notes")); err != nil {
		t.Fatal(err)
	} else if len(dirs) != 2 {
		t.Skip("this disk treats Chats and chats as one name; the check runs Go tests in a container, where they are two")
	}
	if err := os.WriteFile(filepath.Join(root, "notes/Chats/ask-Expert-2.md"), []byte("example"), 0644); err != nil {
		t.Fatal(err)
	}
	st, err := storage.NewLocalStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	for input, expected := range map[string]string{"chats": "chats", "Chats": "Chats", "cHaTs/ASK-EXPERT-2.MD": "Chats/ask-Expert-2.md", "Shared": "Shared"} {
		if actual := askGrantSourcePath(context.Background(), st, "notes", input); actual != expected {
			t.Fatalf("%q resolved to %q, want %q", input, actual, expected)
		}
	}
}

type agentSlowBody struct {
	entered, release chan struct{}
	once             sync.Once
}

func (b *agentSlowBody) Read(_ []byte) (int, error) {
	b.once.Do(func() { close(b.entered) })
	<-b.release
	return 0, io.EOF
}

func TestAgentsDoNotSerializeUnrelatedWrites(t *testing.T) {
	body := &agentSlowBody{entered: make(chan struct{}), release: make(chan struct{})}
	h := NewAgentsHandler(nil, nil)
	next := h.Guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/upload" {
			io.Copy(io.Discard, r.Body)
		}
		w.WriteHeader(204)
	}))
	done := make(chan struct{})
	go func() {
		next.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("POST", "/api/upload?ns=notes&path=Shared/file.bin", body))
		close(done)
	}()
	<-body.entered
	defer func() { close(body.release); <-done }()
	wrote := make(chan struct{})
	go func() {
		next.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/note?ns=other&path=Shared/note.md", strings.NewReader("ordinary")))
		close(wrote)
	}()
	select {
	case <-wrote:
	case <-time.After(time.Second):
		t.Error("a slow unrelated upload blocked every namespace's writes")
	}
}

type agentPausedRead struct {
	storage.Storage
	entered, release chan struct{}
	once             sync.Once
}

func (s *agentPausedRead) ReadFile(ctx context.Context, ns, p string) ([]byte, error) {
	data, err := s.Storage.ReadFile(ctx, ns, p)
	if p == "Agents/Expert.md" {
		s.once.Do(func() { close(s.entered); <-s.release })
	}
	return data, err
}
func TestAgentsDefinitionLockPrecedesNoteLock(t *testing.T) {
	root := t.TempDir()
	ns := t.Name()
	p := "Agents/Expert.md"
	os.MkdirAll(filepath.Join(root, ns, "Agents"), 0755)
	content := "---\nmdnest-agent: true\nhandle: Expert\nmode: manual\nknowledge: Shared\n---\n\n## Prompt\nHelp.\n"
	os.WriteFile(filepath.Join(root, ns, p), []byte(content), 0644)
	base, _ := storage.NewLocalStorage(root)
	st := &agentPausedRead{Storage: base, entered: make(chan struct{}), release: make(chan struct{})}
	note := NewNoteHandler(st)
	agents := NewAgentsHandler(st, note)
	done := make(chan struct{})
	go func() {
		agents.Guard(http.HandlerFunc(note.Handle)).ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("PUT", "/api/note?ns="+ns+"&path="+p, strings.NewReader(content)))
		close(done)
	}()
	<-st.entered
	if agents.mutation.TryLock() {
		agents.mutation.Unlock()
		t.Error("a definition edit took its note lock before the definition lock; chat/move writers can deadlock it")
	}
	close(st.release)
	<-done
}

func TestAgentsPromptAndQuotedFieldsRoundTrip(t *testing.T) {
	title := `Project "X" \\ notes`
	encoded, _ := json.Marshal(title)
	content := "---\nmdnest-agent: true\nhandle: Expert\nmode: manual\ntitle: " + string(encoded) + "\n---\n\n## Prompt\n\nBe brief.\n## Rules\n- cite notes\n\n## Memory\n\nA fact.\n## Details\nMore context.\n"
	a, ok := parseAgent("Agents/Expert.md", InjectNoteID(content, "aaaaaaaa-1111-4111-8111-111111111111"))
	if !ok || a.Title != title {
		t.Fatalf("quoted field changed: %q want %q", a.Title, title)
	}
	if a.Prompt != "Be brief.\n## Rules\n- cite notes" || a.Memory != "A fact.\n## Details\nMore context." {
		t.Fatalf("sections lost content or include the note identity: %+v", a)
	}
	escaped := strings.Replace(content, "Be brief.\n## Rules\n- cite notes", "A prompt\n\\## Memory\nStill a prompt\n\\\\## Prompt", 1)
	a, _ = parseAgent("Agents/Expert.md", escaped)
	if a.Prompt != "A prompt\n## Memory\nStill a prompt\n\\## Prompt" {
		t.Fatalf("reserved headings did not round-trip: %q", a.Prompt)
	}
}

func TestAgentsParseAndList(t *testing.T) {
	content := "---\nmdnest-agent: true\nhandle: Expert\nmode: manual\nknowledge: Shared\n---\n\n## Prompt\nHelp.\n"
	a, ok := parseAgent("Agents/Expert.md", content)
	if !ok || !a.Runnable || a.Prompt != "Help." {
		t.Fatalf("parse: %v %+v", ok, a)
	}
	root := t.TempDir()
	os.MkdirAll(filepath.Join(root, "notes", "Agents"), 0755)
	os.WriteFile(filepath.Join(root, "notes", "Agents", "Expert.md"), []byte(content), 0644)
	st, _ := storage.NewLocalStorage(root)
	got := NewAgentsHandler(st, NewNoteHandler(st)).list(httptest.NewRequest("GET", "/api/agents?ns=notes", nil), "notes")
	if len(got) != 1 {
		t.Fatalf("list: %+v", got)
	}
}
