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

// A reader of the room is not enough: both actions can add to the room, so the
// route itself asks for write. Gus can read alpha:/Shared and nothing more.
func TestNotesFirstActionsNeedWriteOnTheRoom(t *testing.T) {
	ts := newTestServer(t, true, withAgents, func(c *contentRoutes, _ storage.Storage, _ *middleware.PermissionChecker) {
		c.notesFirst = true
	})
	reader := jwtFor(t, uidGus, "collaborator", nil)
	for _, route := range []string{"/api/chat/decision", "/api/agents/guide"} {
		code, body := ts.do(reader, http.MethodPost, route+"?ns=alpha&path=Shared/a.md", strings.NewReader("{}"), "application/json")
		if code != http.StatusForbidden {
			t.Errorf("%s as a reader of the room: %d %s, want 403 from the route", route, code, body)
		}
	}
}

// With the flag off none of the three routes exists, for a writer too.
func TestNotesFirstRoutesAreNotRegisteredWhenOff(t *testing.T) {
	routes := []string{
		"/api/chat/decision?ns=alpha&path=Shared/a.md",
		"/api/agents/guide?ns=alpha&path=Shared/a.md",
		"/api/agents/selection-audience?ns=alpha&path=Shared/a.md&handle=Expert",
	}
	for _, enabled := range []bool{false, true} {
		ts := newTestServer(t, true, withAgents, func(c *contentRoutes, _ storage.Storage, _ *middleware.PermissionChecker) {
			c.notesFirst = enabled
		})
		writer := jwtFor(t, uidPat, "collaborator", nil)
		for _, route := range routes {
			code, body := ts.do(writer, http.MethodPost, route, strings.NewReader("{}"), "application/json")
			unregistered := code == http.StatusNotFound && strings.Contains(body, "404 page not found")
			if unregistered == enabled {
				t.Errorf("enabled=%v POST %s: %d %s", enabled, route, code, strings.TrimSpace(body))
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
