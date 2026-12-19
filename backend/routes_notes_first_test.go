package main

import (
	"net/http"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

func TestNotesFirstRequiresOptInAndRoomWrite(t *testing.T) {
	for _, enabled := range []bool{false, true} {
		ts := newTestServer(t, true, withAgents, func(c *contentRoutes, _ storage.Storage, _ *middleware.PermissionChecker) {
			c.notesFirst = enabled
		})
		reader := jwtFor(t, uidGus, "collaborator", nil)
		for _, route := range []string{"/api/chat/decision", "/api/agents/guide"} {
			url := route + "?ns=alpha&path=Private/room.md"
			code, body := ts.do(reader, http.MethodPost, url, strings.NewReader("{}"), "application/json")
			want := http.StatusNotFound
			if enabled {
				want = http.StatusForbidden
			}
			if code != want || strings.Contains(body, "SECRET-ROOM") {
				t.Fatalf("enabled=%v %s: %d %s", enabled, route, code, body)
			}
		}
	}
}

func TestSelectionChecksRunnerAudienceBeforePosting(t *testing.T) {
	ts, grants, reader := selectionFixture(t)
	seedAgent(t, ts, "alpha", "Agents/Expert.md", strings.Replace(agentDefinition, "mode: manual", "mode: login\ncli: claude", 1))
	const query = "?ns=alpha&path=Shared/a.md&handle=Expert"
	preview := func() string {
		t.Helper()
		code, body := ts.do(reader, http.MethodPost, "/api/agents/selection-audience"+query, nil, "")
		if code != 200 {
			t.Fatalf("preview: %d %s", code, body)
		}
		return body
	}
	if !strings.Contains(preview(), `"accounts":[]`) {
		t.Fatal("unexpected recipient before runner connected")
	}
	registerAgentRunner(t, ts, jwtFor(t, uidPat, "superadmin", nil))
	send := func(accounts string) (int, string) {
		json := `{"selection":"shared words","question":"Explain","accounts":` + accounts + `}`
		return ts.do(reader, http.MethodPost, "/api/agents/selection"+query, strings.NewReader(json), "application/json")
	}
	if code, body := send("[]"); code != 409 || countAskGrants(grants) != 0 {
		t.Fatalf("stale audience created a share: %d %s", code, body)
	}
	if !strings.Contains(preview(), "user1") {
		t.Fatal("runner account missing")
	}
	if code, body := send(`[{"id":1,"username":"user1"}]`); code != 200 {
		t.Fatalf("confirmed send: %d %s", code, body)
	}
	if !strings.Contains(preview(), "user1") {
		t.Fatal("existing chat member missing")
	}
}
