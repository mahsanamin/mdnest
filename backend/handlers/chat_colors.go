package handlers

import (
	"encoding/json"
	"errors"
	"net/http"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

// Shared name colors (store/chat_colors.go). A chat's read returns the color
// of each name that posted in it, and only those: someone who cannot open a
// private chat never receives its names. A name's color is changed by its
// own account or a workspace admin.

// SetColors turns shared name colors on. Nil leaves colors to each browser.
func (h *ChatHandler) SetColors(s store.ChatColorStore) { h.colors = s }

func chatAuthors(doc ChatDoc) []string {
	names := []string{}
	seen := map[string]bool{}
	for _, m := range doc.Messages {
		if m.Author != "" && !seen[m.Author] {
			seen[m.Author] = true
			names = append(names, m.Author)
		}
	}
	return names
}

// chatColors returns the shared colors of the names in a chat, or nil when
// shared colors are off or the store failed (the browser then picks its own).
func (h *ChatHandler) chatColors(ns string, doc ChatDoc) map[string]int {
	shared := h.colorStore()
	if shared == nil {
		return nil
	}
	colors, err := shared.Ensure(ns, chatAuthors(doc))
	if err != nil {
		return nil
	}
	return colors
}

// ownsChatName reports whether the caller may change a name's color: their
// own account name, or any name for a workspace admin. Single mode has one
// owner. The "via" on a message is NOT proof of ownership: it is text in a
// note anyone with write access can edit, and a label is only a display name
// (two accounts can post under the same one). So an agent's color is an
// admin's to change until agents have an owner record of their own.
func ownsChatName(r *http.Request, ns, name string) bool {
	uc := middleware.UserFromContext(r.Context())
	pc := middleware.CheckerFrom(r.Context())
	if uc == nil {
		return pc == nil
	}
	if uc.Role == "superadmin" || (pc != nil && pc.HasAdminScope(uc, ns)) {
		return true
	}
	account := sanitizeChatLabel(uc.Username)
	return account != "" && name == account
}

// editableColors lists the names in this chat whose color the caller may
// change, so the browser only offers the picker where it will work.
func (h *ChatHandler) editableColors(r *http.Request, ns string, doc ChatDoc) []string {
	if h.colorStore() == nil {
		return nil
	}
	names := []string{}
	for _, name := range chatAuthors(doc) {
		if ownsChatName(r, ns, name) {
			names = append(names, name)
		}
	}
	return names
}

// HandleColors: PUT /api/chat/colors?ns=&path= {"name":"…","hue":0..359}
// changes the shared color of a name in this chat.
func (h *ChatHandler) HandleColors(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut {
		chatJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	shared := h.colorStore()
	if shared == nil {
		chatJSONError(w, http.StatusNotFound, "not found")
		return
	}
	ns, relPath, ok := h.chatTarget(w, r)
	if !ok {
		return
	}
	var body struct {
		Name string `json:"name"`
		Hue  *int   `json:"hue"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil ||
		body.Hue == nil || *body.Hue < 0 || *body.Hue > 359 || body.Name == "" || body.Name != sanitizeChatLabel(body.Name) {
		chatJSONError(w, http.StatusBadRequest, "name and a hue from 0 to 359 are required")
		return
	}
	readUnlock := lockNote(ns, relPath)
	data, err := h.store.ReadFile(r.Context(), ns, relPath)
	readUnlock()
	if errors.Is(err, storage.ErrNotExist) {
		chatJSONError(w, http.StatusNotFound, "not found")
		return
	} else if err != nil {
		chatJSONError(w, http.StatusInternalServerError, "failed to read chat")
		return
	}
	doc := ParseChat(string(data))
	if !doc.IsChat {
		chatJSONError(w, http.StatusBadRequest, "this note is not a chat")
		return
	}
	// Only a name that posted in this chat: the caller can read those, and a
	// name from a chat they cannot open is never confirmed or changed here.
	authors := chatAuthors(doc)
	inChat := false
	for _, name := range authors {
		if name == body.Name {
			inChat = true
			break
		}
	}
	if !inChat {
		chatJSONError(w, http.StatusNotFound, "that name has not posted in this chat")
		return
	}
	if !ownsChatName(r, ns, body.Name) {
		chatJSONError(w, http.StatusForbidden, "only "+body.Name+" or a workspace admin can change this color")
		return
	}
	// Compared with the names of this chat only (store.ChatColorStore.Set).
	if err := shared.Set(ns, body.Name, *body.Hue, authors); errors.Is(err, store.ErrChatColorTaken) {
		chatJSONError(w, http.StatusConflict, "that color is already used in this chat, pick another")
		return
	} else if errors.Is(err, store.ErrChatColorsFull) {
		chatJSONError(w, http.StatusConflict, "this chat has too many names for another color")
		return
	} else if err != nil {
		chatJSONError(w, http.StatusInternalServerError, "failed to save the color")
		return
	}
	// Open chats pick the change up on their next read.
	h.WakeNamespace(ns)
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"colors": h.chatColors(ns, doc)})
}
