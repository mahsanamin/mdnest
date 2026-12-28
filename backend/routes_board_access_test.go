package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// T-170: the web app now offers the board's buttons to a person who may write
// in one folder. It only shows or hides them, so the server has to refuse
// everything outside that folder on each of the board's own endpoints. Pat may
// write in alpha:/Shared and nowhere else.
func TestRoutes_BoardStaysInsideFolderGrant(t *testing.T) {
	ts := newTestServer(t, true)
	pat := jwtFor(t, uidPat, "collaborator", nil)
	put := func(rel, body string) {
		t.Helper()
		p := filepath.Join(ts.root, "alpha", filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	const note = "# Tasks\n\n- [ ] Water the beans\n"
	const outside = "Private/rota.md"
	put("Shared/rota.md", note)
	put(outside, note)
	put("SharedX/rota.md", note) // only shares the start of the name
	send := func(method, url string, body map[string]any) (int, string) {
		t.Helper()
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		return ts.do(pat, method, url, strings.NewReader(string(b)), "application/json")
	}
	line := func(extra map[string]any) map[string]any {
		m := map[string]any{"line": 3, "raw": "- [ ] Water the beans"}
		for k, v := range extra {
			m[k] = v
		}
		return m
	}
	changes := map[string]map[string]any{
		"move to a column": line(map[string]any{"toColumn": "doing"}),
		"tick":             line(map[string]any{"checked": true}),
		"retitle":          line(map[string]any{"text": "Mine now"}),
		"set a field":      line(map[string]any{"setField": map[string]any{"key": "milestone", "value": "spring"}}),
		"save the form":    line(map[string]any{"replace": map[string]any{"title": "Mine now", "column": "todo"}}),
	}

	// Refused outside the folder, and nothing is written.
	for _, target := range []string{outside, "SharedX/rota.md", "Shared/../" + outside} {
		for name, body := range changes {
			if code, out := send("PATCH", "/api/tasks?ns=alpha&path="+target, body); code != 403 {
				t.Errorf("%s on %s: got %d %s, want 403", name, target, code, out)
			}
		}
		if code, out := send("DELETE", "/api/tasks?ns=alpha&path="+target, line(nil)); code != 403 {
			t.Errorf("delete on %s: got %d %s, want 403", target, code, out)
		}
		if code, out := send("POST", "/api/tasks?ns=alpha&path="+target, map[string]any{"note": target, "title": "Mine"}); code != 403 {
			t.Errorf("add to %s: got %d %s, want 403", target, code, out)
		}
		// The address names a note Pat may write to, the body another one.
		if code, out := send("POST", "/api/tasks?ns=alpha&path=Shared/rota.md", map[string]any{"note": target, "title": "Mine"}); code != 403 {
			t.Errorf("add to %s behind an allowed address: got %d %s, want 403", target, code, out)
		}
	}
	for _, rel := range []string{outside, "SharedX/rota.md"} {
		if got := ts.readFile("alpha/" + rel); got != note {
			t.Errorf("%s was changed: %q", rel, got)
		}
	}
	// Board settings and milestones are one file for the whole workspace.
	for name, body := range map[string]map[string]any{
		"board settings": {"version": 1, "columns": []map[string]any{{"id": "mine", "title": "Mine"}}, "defaultNote": "Shared/rota.md"},
		"milestones":     {"version": 1, "columns": []map[string]any{{"id": "todo", "title": "To Do"}}, "milestones": []map[string]any{{"id": "m", "title": "Mine"}}},
	} {
		for _, url := range []string{"/api/board?ns=alpha", "/api/board?ns=alpha&path=Shared/rota.md"} {
			if code, out := send("PUT", url, body); code != 403 {
				t.Errorf("%s through %s: got %d %s, want 403", name, url, code, out)
			}
		}
	}
	if got := ts.readFile("alpha/.mdnest/board.json"); strings.Contains(got, "ine\"") {
		t.Errorf("the board settings were changed: %s", got)
	}

	// Allowed inside it.
	if code, out := send("PATCH", "/api/tasks?ns=alpha&path=Shared/rota.md", changes["tick"]); code != 200 {
		t.Errorf("tick in the folder: %d %s", code, out)
	}
	if code, out := send("POST", "/api/tasks?ns=alpha&path=Shared/tasks.md", map[string]any{"note": "Shared/tasks.md", "title": "Buy seeds"}); code != 201 {
		t.Errorf("add in the folder: %d %s", code, out)
	}
	if got := ts.readFile("alpha/Shared/rota.md"); !strings.Contains(got, "- [x] Water the beans") {
		t.Errorf("the tick is not in the note: %q", got)
	}
	if got := ts.readFile("alpha/Shared/tasks.md"); !strings.Contains(got, "- [ ] Buy seeds") {
		t.Errorf("the new task is not in the note: %q", got)
	}
}
