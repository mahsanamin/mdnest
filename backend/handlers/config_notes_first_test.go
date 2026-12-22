package handlers

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
)

// The browser offers Notes First only when /api/config says so, and the
// browser specs skip without it, so a lost flag would pass unnoticed.
func TestConfigReportsNotesFirstOnlyWithChat(t *testing.T) {
	for _, tc := range []struct{ chat, notesFirst, want bool }{
		{true, true, true},
		{true, false, false},
		{false, true, false},
	} {
		h := NewConfigHandler("single", false, "", false)
		h.SetChat(tc.chat)
		h.SetNotesFirst(tc.notesFirst)
		w := httptest.NewRecorder()
		h.HandleConfig(w, httptest.NewRequest("GET", "/api/config", nil))
		var got map[string]any
		if err := json.NewDecoder(w.Body).Decode(&got); err != nil {
			t.Fatal(err)
		}
		if on := got["notesFirst"] == true; on != tc.want {
			t.Errorf("chat=%v notesFirst=%v: /api/config notesFirst=%v, want %v", tc.chat, tc.notesFirst, got["notesFirst"], tc.want)
		}
	}
}
