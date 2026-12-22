package handlers

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

func colorChat(t *testing.T) (*ChatHandler, string) {
	t.Helper()
	h, root := newChatTestHandler(t)
	h.multiMode = true
	h.SetColors(store.NewFileChatColorStore(t.TempDir()))
	doc := ConvertToChat("", "Team")
	doc = AppendChatMessage(doc, RenderChatMessage("mina", "", fixedChatTime, "Hello"))
	doc = AppendChatMessage(doc, RenderChatMessage("omar", "", fixedChatTime, "Hi"))
	doc = AppendChatMessage(doc, RenderChatMessage("Guide", "mina", fixedChatTime, "I can help"))
	if err := os.WriteFile(filepath.Join(root, "work", "team.md"), []byte(doc), 0o644); err != nil {
		t.Fatal(err)
	}
	// A second chat whose names must never reach someone reading team.md.
	hidden := AppendChatMessage(ConvertToChat("", "Hidden"), RenderChatMessage("secretive", "", fixedChatTime, "psst"))
	if err := os.WriteFile(filepath.Join(root, "work", "hidden.md"), []byte(hidden), 0o644); err != nil {
		t.Fatal(err)
	}
	return h, "/api/chat?ns=work&path=team.md"
}

func readColors(t *testing.T, h *ChatHandler, url string, uc *middleware.UserContext) map[string]int {
	t.Helper()
	w := chatDo(t, h.Handle, "GET", url, "", uc)
	var got struct {
		Colors map[string]int `json:"colors"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
		t.Fatalf("read: %d %s", w.Code, w.Body)
	}
	return got.Colors
}

func TestChatReadReturnsTheSameColorsToEveryone(t *testing.T) {
	h, url := colorChat(t)
	mina := &middleware.UserContext{ID: 1, Username: "mina"}
	omar := &middleware.UserContext{ID: 2, Username: "omar"}
	// The hidden chat is read first, so its name already holds a color.
	readColors(t, h, "/api/chat?ns=work&path=hidden.md", mina)
	a, b := readColors(t, h, url, mina), readColors(t, h, url, omar)
	if len(a) != 3 || a["mina"] == a["omar"] || a["mina"] == a["Guide"] {
		t.Fatalf("want three distinct colors, got %v", a)
	}
	for name, hue := range a {
		if b[name] != hue {
			t.Fatalf("two readers disagree: %v vs %v", a, b)
		}
	}
	if _, leaked := a["secretive"]; leaked {
		t.Fatalf("a name from another chat leaked: %v", a)
	}
}

func TestChatColorChangeRules(t *testing.T) {
	h, url := colorChat(t)
	mina := &middleware.UserContext{ID: 1, Username: "mina"}
	omar := &middleware.UserContext{ID: 2, Username: "omar"}
	admin := &middleware.UserContext{ID: 3, Username: "root", Role: "superadmin"}
	colors := readColors(t, h, url, mina)
	put := func(uc *middleware.UserContext, body string) int {
		return chatDo(t, h.HandleColors, "PUT", "/api/chat/colors?ns=work&path=team.md", body, uc).Code
	}
	free := 0
	for used := true; used; {
		used = false
		for _, hue := range colors {
			if hue == free {
				free, used = free+1, true
			}
		}
	}
	body := func(name string, hue int) string {
		b, _ := json.Marshal(map[string]any{"name": name, "hue": hue})
		return string(b)
	}
	if code := put(omar, body("mina", free)); code != http.StatusForbidden {
		t.Fatalf("changing someone else's color: got %d", code)
	}
	if code := put(omar, body("Guide", free)); code != http.StatusForbidden {
		t.Fatalf("changing an agent someone else runs: got %d", code)
	}
	if code := put(mina, body("mina", colors["omar"])); code != http.StatusConflict {
		t.Fatalf("taking a used color: got %d", code)
	}
	if code := put(mina, body("secretive", free)); code != http.StatusNotFound {
		t.Fatalf("a name from another chat: got %d", code)
	}
	if code := put(mina, `{"name":"mina","hue":360}`); code != http.StatusBadRequest {
		t.Fatalf("hue out of range: got %d", code)
	}
	if code := put(mina, body("mina", free)); code != 200 {
		t.Fatalf("changing your own color: got %d", code)
	}
	if got := readColors(t, h, url, omar)["mina"]; got != free {
		t.Fatalf("omar still sees mina as %d, want %d", got, free)
	}
	// "via mina" is text in the note, not proof: only an admin changes an agent.
	guide := (free + 180) % 360
	for guide == colors["omar"] || guide == free {
		guide++
	}
	if code := put(mina, body("Guide", guide)); code != http.StatusForbidden {
		t.Fatalf("an agent's color changed on the word of a via label: got %d", code)
	}
	if code := put(admin, body("Guide", guide)); code != 200 {
		t.Fatalf("an admin changing a color: got %d", code)
	}
	var got struct {
		ColorNames []string `json:"colorNames"`
	}
	json.Unmarshal(chatDo(t, h.Handle, "GET", url, "", omar).Body.Bytes(), &got)
	if len(got.ColorNames) != 1 || got.ColorNames[0] != "omar" {
		t.Fatalf("omar should be offered only his own name, got %v", got.ColorNames)
	}
}

func TestChatColorsOffLeavesTheReadAlone(t *testing.T) {
	h, url := colorChat(t)
	h.SetColors(nil)
	if got := readColors(t, h, url, &middleware.UserContext{ID: 1, Username: "mina"}); got != nil {
		t.Fatalf("colors returned with the store off: %v", got)
	}
	if w := chatDo(t, h.HandleColors, "PUT", "/api/chat/colors?ns=work&path=team.md", `{"name":"mina","hue":1}`, nil); w.Code != 404 {
		t.Fatalf("PUT with the store off: got %d", w.Code)
	}
}

type colorAdmins struct{ store.NamespaceAdminStore }

func (colorAdmins) IsAdminOf(id int, ns string) (bool, error) { return id == 5 && ns == "work", nil }

// "A workspace admin can change any name": the workspace admin branch, an
// admin of another workspace, and a token that maps to no user.
func TestChatColorChangeByWorkspaceAdmin(t *testing.T) {
	h, _ := colorChat(t)
	pc := middleware.NewPermissionChecker(nil, colorAdmins{}, nil)
	put := func(uc *middleware.UserContext, hue string) int {
		w := httptest.NewRecorder()
		pc.Attach(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if uc != nil {
				r = middleware.WithUser(r, uc)
			}
			h.HandleColors(w, r)
		})).ServeHTTP(w, httptest.NewRequest("PUT", "/api/chat/colors?ns=work&path=team.md", strings.NewReader(`{"name":"mina","hue":`+hue+`}`)))
		return w.Code
	}
	for _, tc := range []struct {
		who  string
		uc   *middleware.UserContext
		hue  string
		want int
	}{
		{"admin of this workspace", &middleware.UserContext{ID: 5, Username: "boss", Role: "admin"}, "10", 200},
		{"admin of another workspace", &middleware.UserContext{ID: 6, Username: "other", Role: "admin"}, "11", 403},
		{"another member", &middleware.UserContext{ID: 7, Username: "omar"}, "12", 403},
		{"a token that maps to no user", nil, "13", 403},
		{"a hue below the range", &middleware.UserContext{ID: 1, Username: "mina"}, "-1", 400},
		{"a hue above the range", &middleware.UserContext{ID: 1, Username: "mina"}, "360", 400},
	} {
		if got := put(tc.uc, tc.hue); got != tc.want {
			t.Errorf("%s: %d, want %d", tc.who, got, tc.want)
		}
	}
}

type brokenColors struct{}

func (brokenColors) Ensure(string, []string) (map[string]int, error) {
	return nil, errors.New("store is down")
}
func (brokenColors) Set(string, string, int, []string) error { return errors.New("store is down") }

// Colors are a convenience: a store that fails must not fail the chat read.
func TestChatReadSurvivesAColorStoreFailure(t *testing.T) {
	h, _ := colorChat(t)
	h.SetColors(brokenColors{})
	w := chatDo(t, h.Handle, "GET", "/api/chat?ns=work&path=team.md", "", &middleware.UserContext{ID: 1, Username: "mina"})
	if w.Code != 200 || strings.Contains(w.Body.String(), `"colors"`) {
		t.Fatalf("read with a failing color store: %d %s", w.Code, w.Body.String())
	}
}
