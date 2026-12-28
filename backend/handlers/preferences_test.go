package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

func req(t *testing.T, method, body string, userID int) *httptest.ResponseRecorder {
	t.Helper()
	var r *http.Request
	if body == "" {
		r = httptest.NewRequest(method, "/api/preferences", nil)
	} else {
		r = httptest.NewRequest(method, "/api/preferences", strings.NewReader(body))
	}
	r = middleware.WithUser(r, &middleware.UserContext{ID: userID, Username: "u", Role: "collaborator"})
	w := httptest.NewRecorder()
	NewPreferencesHandler(store.NewFilePreferenceStore(t.TempDir()), true).Handle(w, r)
	return w
}

// handlerOn builds a handler over one store so a test can make several calls
// against the same state.
func handlerOn(s store.PreferenceStore, method, body string, userID int) *httptest.ResponseRecorder {
	var r *http.Request
	if body == "" {
		r = httptest.NewRequest(method, "/api/preferences", nil)
	} else {
		r = httptest.NewRequest(method, "/api/preferences", strings.NewReader(body))
	}
	r = middleware.WithUser(r, &middleware.UserContext{ID: userID, Username: "u", Role: "collaborator"})
	w := httptest.NewRecorder()
	NewPreferencesHandler(s, true).Handle(w, r)
	return w
}

func TestPreferencesGetEmpty(t *testing.T) {
	w := req(t, http.MethodGet, "", 0)
	if w.Code != http.StatusOK {
		t.Fatalf("got %d, want 200", w.Code)
	}
	var got map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("body is not a JSON object: %v (%s)", err, w.Body.String())
	}
	if len(got) != 0 {
		t.Fatalf("a user with no preferences should get {}, got %v", got)
	}
}

func TestPreferencesPatchRoundTrip(t *testing.T) {
	s := store.NewFilePreferenceStore(t.TempDir())

	w := handlerOn(s, http.MethodPatch, `{"theme":"light"}`, 0)
	if w.Code != http.StatusOK {
		t.Fatalf("PATCH got %d, want 200 (%s)", w.Code, w.Body.String())
	}
	// PATCH echoes the merged state back, so a client needs one round trip.
	var echoed map[string]string
	json.Unmarshal(w.Body.Bytes(), &echoed)
	if echoed["theme"] != "light" {
		t.Fatalf("PATCH should echo the stored value, got %v", echoed)
	}

	w = handlerOn(s, http.MethodGet, "", 0)
	var got map[string]string
	json.Unmarshal(w.Body.Bytes(), &got)
	if got["theme"] != "light" {
		t.Fatalf("GET after PATCH: got %v, want theme=light", got)
	}
}

// Preferences are per-user. A shared store must not leak one user's theme to
// another — the multi-mode table is keyed the same way, so this pins the
// contract both backends implement.
func TestPreferencesAreScopedToTheUser(t *testing.T) {
	s := store.NewFilePreferenceStore(t.TempDir())
	handlerOn(s, http.MethodPatch, `{"theme":"light"}`, 1)

	w := handlerOn(s, http.MethodGet, "", 2)
	var got map[string]string
	json.Unmarshal(w.Body.Bytes(), &got)
	if _, ok := got["theme"]; ok {
		t.Fatalf("user 2 must not see user 1's preference, got %v", got)
	}
}

// The endpoint is writable by any authenticated user, so an unknown key is a
// 400 rather than a stored blob. Rejecting the whole request (not the bad key
// alone) keeps a 200 from meaning "some of what you sent was saved".
func TestPreferencesRejectsUnknownAndOversized(t *testing.T) {
	cases := map[string]string{
		"unknown key":      `{"wallpaper":"cats.png"}`,
		"oversized value":  `{"theme":"` + strings.Repeat("x", store.MaxPreferenceValue+1) + `"}`,
		"empty object":     `{}`,
		"oversized pins":   `{"chat_pins":"` + strings.Repeat("x", store.MaxChatPinsValue+1) + `"}`,
		"oversized agents": `{"saved_agents":"` + strings.Repeat("x", store.MaxSavedAgentsValue+1) + `"}`,
		// theme keeps its own small cap even though chat_pins is larger
		"theme past its cap": `{"theme":"` + strings.Repeat("x", 100) + `"}`,
		"not an object":      `["theme"]`,
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			w := req(t, http.MethodPatch, body, 0)
			if w.Code != http.StatusBadRequest {
				t.Fatalf("got %d, want 400 (%s)", w.Code, w.Body.String())
			}
		})
	}
}

// A rejected PATCH must leave the previous value alone.
func TestPreferencesRejectedPatchDoesNotClobber(t *testing.T) {
	s := store.NewFilePreferenceStore(t.TempDir())
	handlerOn(s, http.MethodPatch, `{"theme":"dark"}`, 0)
	handlerOn(s, http.MethodPatch, `{"theme":"light","wallpaper":"x"}`, 0)

	w := handlerOn(s, http.MethodGet, "", 0)
	var got map[string]string
	json.Unmarshal(w.Body.Bytes(), &got)
	if got["theme"] != "dark" {
		t.Fatalf("a rejected PATCH changed stored state: got %v, want theme=dark", got)
	}
}

// Pinned chats are a longer value than a theme, under their own cap.
func TestPreferencesStoresChatPins(t *testing.T) {
	s := store.NewFilePreferenceStore(t.TempDir())
	pins := `[\"work/Chats/a.md\",\"work/Chats/b.md\"]`
	if w := handlerOn(s, http.MethodPatch, `{"chat_pins":"`+pins+`"}`, 0); w.Code != http.StatusOK {
		t.Fatalf("pins: %d %s", w.Code, w.Body)
	}
	w := handlerOn(s, http.MethodGet, "", 0)
	var got map[string]string
	json.Unmarshal(w.Body.Bytes(), &got)
	if got["chat_pins"] != `["work/Chats/a.md","work/Chats/b.md"]` {
		t.Fatalf("got %v", got)
	}
}

// A pins value right at its cap still fits in the request once JSON escapes
// its quotes, and a theme saved later does not drop it.
func TestPreferencesChatPinsAtTheCap(t *testing.T) {
	s := store.NewFilePreferenceStore(t.TempDir())
	var b strings.Builder
	b.WriteString("[")
	for b.Len() < store.MaxChatPinsValue-40 {
		if b.Len() > 1 {
			b.WriteString(",")
		}
		b.WriteString(`"work/Chats/a-long-chat-name.md"`)
	}
	b.WriteString("]")
	value := b.String()
	body, _ := json.Marshal(map[string]string{"chat_pins": value})
	if w := handlerOn(s, http.MethodPatch, string(body), 0); w.Code != http.StatusOK {
		t.Fatalf("pins at the cap (%d bytes, body %d): %d %s", len(value), len(body), w.Code, w.Body)
	}
	handlerOn(s, http.MethodPatch, `{"theme":"dark"}`, 0)
	w := handlerOn(s, http.MethodGet, "", 0)
	var got map[string]string
	json.Unmarshal(w.Body.Bytes(), &got)
	if got["chat_pins"] != value || got["theme"] != "dark" {
		t.Fatalf("a theme save must keep the pins: %d bytes of pins, theme %q", len(got["chat_pins"]), got["theme"])
	}
}

// T-198: a full list of saved agents fits, is private to the account, survives
// another setting being saved, and is only sent to a client that asks for it.
func TestPreferencesSavedAgents(t *testing.T) {
	s := store.NewFilePreferenceStore(t.TempDir())
	var agents []map[string]string
	for i := 0; i < 50; i++ {
		agents = append(agents, map[string]string{"id": "own-0123456789abcdef", "name": strings.Repeat("n", 40), "job": strings.Repeat("نے", 1000)})
	}
	list, _ := json.Marshal(agents)
	body, _ := json.Marshal(map[string]string{"saved_agents": string(list)})
	w := handlerOn(s, http.MethodPatch, string(body), 1)
	if w.Code != http.StatusOK {
		t.Fatalf("50 agents (%d bytes): %d %s", len(list), w.Code, w.Body)
	}
	if strings.Contains(w.Body.String(), "saved_agents") {
		t.Error("saving must not send the whole list back")
	}
	handlerOn(s, http.MethodPatch, `{"theme":"dark"}`, 1)
	read := func(query string, user int) map[string]string {
		h := NewPreferencesHandler(s, true)
		r := httptest.NewRequest(http.MethodGet, "/api/preferences"+query, nil)
		r = middleware.WithUser(r, &middleware.UserContext{ID: user, Username: "u", Role: "collaborator"})
		w := httptest.NewRecorder()
		h.Handle(w, r)
		var got map[string]string
		json.Unmarshal(w.Body.Bytes(), &got)
		return got
	}
	if got := read("", 1); got["theme"] != "dark" || got["saved_agents"] != "" {
		t.Errorf("a page load gets the theme without the agents, got %d bytes of agents", len(got["saved_agents"]))
	}
	if got := read("?with=saved_agents", 1); got["saved_agents"] != string(list) {
		t.Errorf("the list came back changed: %d bytes, want %d", len(got["saved_agents"]), len(list))
	}
	if got := read("?with=saved_agents", 2); got["saved_agents"] != "" {
		t.Error("another account sees the list")
	}
}

func TestPreferencesMethodNotAllowed(t *testing.T) {
	for _, m := range []string{http.MethodPut, http.MethodDelete, http.MethodPost} {
		if w := req(t, m, `{"theme":"dark"}`, 0); w.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s got %d, want 405", m, w.Code)
		}
	}
}

// The file store must survive a restart — that is the entire reason it exists
// rather than an in-memory map.
func TestFilePreferenceStorePersistsAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	if err := store.NewFilePreferenceStore(dir).Set(3, store.Preferences{"theme": "light"}); err != nil {
		t.Fatalf("set: %v", err)
	}
	got, err := store.NewFilePreferenceStore(dir).Get(3)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if got["theme"] != "light" {
		t.Fatalf("preference did not survive reopen: %v", got)
	}
}

// A corrupt file must not stop the server booting; a lost cosmetic preference
// is strictly better than a crash loop.
func TestFilePreferenceStoreToleratesCorruptFile(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "preferences.json"), []byte("{not json"), 0600); err != nil {
		t.Fatal(err)
	}
	got, err := store.NewFilePreferenceStore(dir).Get(0)
	if err != nil {
		t.Fatalf("a corrupt file should read as empty, got error: %v", err)
	}
	if len(got) != 0 {
		t.Fatalf("want empty, got %v", got)
	}
}

// DEFAULT_THEME is an operator convenience. A typo must not stop the server —
// it falls back to "auto" — and the field is always present because the login
// screen renders before any authenticated call.
func TestConfigDefaultTheme(t *testing.T) {
	for in, want := range map[string]string{
		"light": "light", "dark": "dark", "auto": "auto",
		"Light": "auto", "": "auto", "nonsense": "auto",
	} {
		h := NewConfigHandler("single", false, "", false)
		h.SetDefaultTheme(in)

		w := httptest.NewRecorder()
		h.HandleConfig(w, httptest.NewRequest(http.MethodGet, "/api/config", nil))

		var got map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &got)
		if got["defaultTheme"] != want {
			t.Fatalf("DEFAULT_THEME=%q: got %v, want %q", in, got["defaultTheme"], want)
		}
	}
}

// An operator who never sets DEFAULT_THEME still gets the field.
func TestConfigDefaultThemeAlwaysPresent(t *testing.T) {
	w := httptest.NewRecorder()
	NewConfigHandler("single", false, "", false).
		HandleConfig(w, httptest.NewRequest(http.MethodGet, "/api/config", nil))

	var got map[string]interface{}
	json.Unmarshal(w.Body.Bytes(), &got)
	if got["defaultTheme"] != "auto" {
		t.Fatalf("unset DEFAULT_THEME should serve auto, got %v", got["defaultTheme"])
	}
}

// Single mode reaches this handler with NO user context: the auth middleware
// only attaches one in multi mode, because single mode has no user identities
// to attach. Every test above injects a context by hand, so all of them passed
// while every real single-mode request failed with a 500 and no preference was
// ever stored. This is the test that would have caught it — it calls the
// handler the way the middleware actually does.
func TestPreferencesWorkWithoutAUserContext(t *testing.T) {
	s := store.NewFilePreferenceStore(t.TempDir())
	h := NewPreferencesHandler(s, false) // single mode

	w := httptest.NewRecorder()
	h.Handle(w, httptest.NewRequest(http.MethodPatch, "/api/preferences",
		strings.NewReader(`{"theme":"light"}`)))
	if w.Code != http.StatusOK {
		t.Fatalf("single-mode PATCH got %d, want 200 (%s)", w.Code, w.Body.String())
	}

	w = httptest.NewRecorder()
	h.Handle(w, httptest.NewRequest(http.MethodGet, "/api/preferences", nil))
	var got map[string]string
	json.Unmarshal(w.Body.Bytes(), &got)
	if got["theme"] != "light" {
		t.Fatalf("single-mode preference did not persist: %v", got)
	}
}

// In multi mode a missing context means an authenticated API token the
// resolver could not map to a user. Pooling those into one bucket would be
// wrong, so it is refused rather than silently accepted.
func TestPreferencesRefuseAnUnattributableMultiModeRequest(t *testing.T) {
	h := NewPreferencesHandler(store.NewFilePreferenceStore(t.TempDir()), true)
	w := httptest.NewRecorder()
	h.Handle(w, httptest.NewRequest(http.MethodGet, "/api/preferences", nil))
	if w.Code != http.StatusInternalServerError {
		t.Fatalf("got %d, want 500 for a multi-mode request with no user context", w.Code)
	}
}
