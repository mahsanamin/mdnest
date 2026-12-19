package handlers

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/mdnest/mdnest/backend/storage"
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
