package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
	"github.com/mdnest/mdnest/backend/store"
)

// askGrantSourcePath keeps the disk spelling before deletion/rename. An exact
// match wins on case-sensitive storage; a folded fallback handles macOS mounts.
// Grants themselves are case-sensitive, so deleting a distinct chats/ folder
// must never revoke grants on Chats/.
func askGrantSourcePath(ctx context.Context, st storage.Storage, ns, p string) string {
	parts := strings.Split(p, "/")
	if len(parts) == 0 || !strings.EqualFold(parts[0], "Chats") {
		return p
	}
	parent := ""
	for _, part := range parts {
		entries, err := st.ReadDir(ctx, ns, parent)
		if err != nil {
			return p
		}
		chosen := ""
		for _, entry := range entries {
			if entry.Name == part {
				chosen = part
				break
			}
			if chosen == "" && strings.EqualFold(entry.Name, part) {
				chosen = entry.Name
			}
		}
		if chosen == "" {
			return p
		}
		if parent != "" {
			parent += "/"
		}
		parent += chosen
	}
	return parent
}

type agentSelectionCreateKey struct{}

// AskChatGrantStore can create labelled grants only for one service-created
// file. Generic namespace/folder grants are not part of this capability.
type AskChatGrantStore interface {
	CreateAskChatGrant(userID int, namespace, path, permission, handle string, grantedBy *int) (*store.Grant, error)
	DeleteAskChatGrants(namespace, prefix string) error
	GetGrantsForPath(namespace, path string) ([]store.GrantWithUser, error)
}

func (h *AgentsHandler) SetAskGrantStore(grants AskChatGrantStore) {
	h.askGrants = grants
	if h.note != nil {
		h.note.SetAskGrantCleanup(grants)
	}
}

func (h *AgentsHandler) selectionRunnerIDs(ns string, a Agent) []int {
	if a.Mode != "login" || h.runtime == nil {
		return nil
	}
	// A management-only or blocked runner cannot join a namespace chat. Do not
	// let one such registration make every new ask-chat fail its member check.
	eligible := map[int]bool{}
	if h.chat != nil && h.chat.users != nil {
		users, err := h.chat.users.UsersForNamespace(ns)
		if err != nil {
			return nil
		}
		for _, user := range users {
			eligible[user.ID] = true
		}
	}
	rt := h.runtime
	rt.mu.Lock()
	defer rt.mu.Unlock()
	seen := map[int]bool{}
	var ids []int
	for key, runner := range rt.runners {
		if strings.HasPrefix(key, ns+"\x00") && runner.clis[a.CLI] && rt.now().Sub(runner.seen) < 90*time.Second {
			if id, err := strconv.Atoi(strings.TrimPrefix(runner.owner, "user:")); err == nil && id > 0 && eligible[id] && !seen[id] {
				seen[id] = true
				ids = append(ids, id)
			}
		}
	}
	return ids
}
func agentCanWrite(r *http.Request, ns, p string) bool {
	if pc := middleware.CheckerFrom(r.Context()); pc != nil {
		return pc.CheckWrite(r, ns, "/"+p)
	}
	return middleware.UserFromContext(r.Context()) == nil
}

// askChatPath names the caller's one ask-chat with an agent, or answers why
// there can be none.
func (h *AgentsHandler) askChatPath(w http.ResponseWriter, r *http.Request, a Agent) (string, bool) {
	uc := middleware.UserFromContext(r.Context())
	user := "single"
	if uc != nil {
		user = strconv.Itoa(uc.ID)
		if uc.ID <= 0 || h.askGrants == nil || h.chat.members == nil {
			chatJSONError(w, 409, "private ask-chat permissions are unavailable")
			return "", false
		}
	}
	p := "Chats/ask-" + a.Handle + "-" + user + ".md"
	p, ok := SafeRelPath(p)
	if !ok {
		chatJSONError(w, 400, "invalid ask-chat path")
		return "", false
	}
	return p, true
}

// openAskChat makes sure the caller's ask-chat at p exists and is theirs. The
// caller holds its "agent-selection" lock. On false the response is written.
func (h *AgentsHandler) openAskChat(w http.ResponseWriter, r *http.Request, ns, p string, a Agent, confirmed []store.NamespaceUser) bool {
	uc := middleware.UserFromContext(r.Context())
	user := "single"
	if uc != nil {
		user = strconv.Itoa(uc.ID)
	}
	existing, readErr := h.store.ReadFile(r.Context(), ns, p)
	created := errors.Is(readErr, storage.ErrNotExist)
	if readErr != nil && !created {
		chatJSONError(w, 500, "could not inspect ask chat")
		return false
	}
	if !created {
		fm, _, _ := splitFrontMatter(string(existing))
		handle, _ := frontMatterValue(fm, "mdnest-agent-ask")
		owner, _ := frontMatterValue(fm, "ask-user")
		if !IsChatNote(string(existing)) || handle != a.Handle || owner != user || (uc != nil && ChatOwner(string(existing)) != requestOwnerName(r)) {
			chatJSONError(w, 409, "the ask-chat path already holds another note or chat")
			return false
		}
		if uc != nil {
			members, err := h.chat.members.Members(ns, "/"+p)
			private := false
			for _, id := range members {
				if id == uc.ID {
					private = true
				}
			}
			if err != nil || !private {
				chatJSONError(w, 409, "the existing chat is not this private ask chat")
				return false
			}
		}
		// An administrator's revocation must not be silently undone on reuse.
		if !agentCanRead(r, ns, p) || !agentCanWrite(r, ns, p) {
			middleware.DenyJSON(w)
			return false
		}
		// Someone else may have made this chat and invited the caller into it.
		if uc != nil && h.askChatRecord(uc.ID, ns, p, a.Handle) == nil {
			chatJSONError(w, 409, "the existing chat is not this private ask chat")
			return false
		}
	}
	runners := h.selectionRunnerIDs(ns, a)
	if confirmed != nil {
		current, ok := h.selectionAudience(r, ns, p, a, runners)
		if !ok || !slices.Equal(current, confirmed) {
			chatJSONError(w, http.StatusConflict, "The private chat audience changed. Check the accounts again.")
			return false
		}
	}
	var creationSnapshot []byte
	setupReady := false
	defer func() {
		if setupReady || len(creationSnapshot) == 0 {
			return
		}
		lock := lockNote(ns, p)
		defer lock()
		current, err := h.store.ReadFile(context.WithoutCancel(r.Context()), ns, p)
		// Undo only our unchanged new chat, never a concurrent person's edit.
		if err == nil && bytes.Equal(current, creationSnapshot) {
			if h.store.Remove(context.WithoutCancel(r.Context()), ns, p) == nil && h.askGrants != nil {
				_ = h.askGrants.DeleteAskChatGrants(ns, "/"+p)
			}
		}
		// Core chat deletion retains member restrictions to protect git history.
	}()
	if created {
		req := r.Clone(context.WithValue(r.Context(), agentSelectionCreateKey{}, true))
		u := *r.URL
		req.URL = &u
		q := u.Query()
		q.Set("path", p)
		q.Set("title", "Ask "+a.Handle)
		q.Del("members")
		if uc != nil {
			q.Set("private", "1")
			var values []string
			for _, id := range runners {
				if id != uc.ID {
					values = append(values, strconv.Itoa(id))
				}
			}
			if len(values) > 0 {
				q.Set("members", strings.Join(values, ","))
			}
		}
		req.URL.RawQuery = q.Encode()
		req.Body = io.NopCloser(strings.NewReader(""))
		res := &agentResponse{}
		h.chat.HandleConvert(res, req)
		if res.status >= 300 {
			chatJSONError(w, res.status, "could not create the private ask chat")
			return false
		}
		lock := lockNote(ns, p)
		data, err := h.store.ReadFile(r.Context(), ns, p)
		if err == nil {
			creationSnapshot = append([]byte(nil), data...)
			fm, body, _ := splitFrontMatter(string(data))
			data = []byte("---\n" + strings.TrimRight(fm, "\r\n") + "\nmdnest-agent-ask: " + a.Handle + "\nask-user: " + user + "\n---\n" + body)
			err = h.store.WriteFile(r.Context(), ns, p, data)
			if err == nil {
				creationSnapshot = append([]byte(nil), data...)
			}
		}
		lock()
		if err != nil {
			chatJSONError(w, 500, "could not label the private ask chat")
			return false
		}
		if uc != nil {
			if _, err := h.askGrants.CreateAskChatGrant(uc.ID, ns, "/"+p, "write", a.Handle, &uc.ID); err != nil {
				chatJSONError(w, 500, "the private chat was created but its access grant failed")
				return false
			}
		}
	}
	// Only the new chat delegates access. Reusing it never restores a revoked
	// grant or membership, and never shares its history with a new runner account.
	if uc != nil && created {
		for _, id := range runners {
			if id == uc.ID {
				continue
			}
			if _, err := h.askGrants.CreateAskChatGrant(id, ns, "/"+p, "read", a.Handle, &uc.ID); err != nil {
				chatJSONError(w, 500, "could not grant the runner access to this ask chat")
				return false
			}
		}
	}
	setupReady = true
	return true
}

// HandleAskChat opens the caller's own ask-chat with an agent, creating it when
// needed, and posts nothing. Like a selection it needs read access to the note
// the person came from.
func (h *AgentsHandler) HandleAskChat(w http.ResponseWriter, r *http.Request) {
	ns := RequireNamespaceStore(r.Context(), h.store, w, r)
	if ns == "" {
		return
	}
	if r.Method != http.MethodPost {
		chatJSONError(w, 405, "method not allowed")
		return
	}
	source, ok := SafeRelPath(r.URL.Query().Get("path"))
	if !ok {
		chatJSONError(w, 400, "invalid source path")
		return
	}
	if !agentCanRead(r, ns, source) {
		middleware.DenyJSON(w)
		return
	}
	a, ok := h.find(r, ns, r.URL.Query().Get("handle"))
	if !ok || !agentHandleRE.MatchString(a.Handle) {
		chatJSONError(w, 404, "agent not found")
		return
	}
	if h.chat == nil {
		chatJSONError(w, 409, "chat is disabled")
		return
	}
	p, ok := h.askChatPath(w, r, a)
	if !ok {
		return
	}
	unlock := lockNote("agent-selection:"+ns, p)
	defer unlock()
	if !h.openAskChat(w, r, ns, p, a, nil) {
		return
	}
	if h.changed != nil {
		h.changed(ns)
	}
	agentJSON(w, map[string]any{"chat": map[string]string{"ns": ns, "path": p}})
}

// Existing ask chats keep their original members. A new chat includes just
// the eligible runners seen at creation. Never list another owner's members.
func (h *AgentsHandler) selectionAudience(r *http.Request, ns, p string, a Agent, runners []int) ([]store.NamespaceUser, bool) {
	result := []store.NamespaceUser{}
	uc := middleware.UserFromContext(r.Context())
	if uc == nil {
		return result, !h.chat.multiMode
	}
	if h.chat.users == nil || h.chat.members == nil {
		return nil, false
	}
	ids := runners
	if data, err := h.store.ReadFile(r.Context(), ns, p); err == nil {
		if !agentCanRead(r, ns, p) || !h.ownAskChat(r, ns, p, string(data)) {
			return nil, false
		}
		ids, err = h.chat.members.Members(ns, "/"+p)
		if err != nil || !slices.Contains(ids, uc.ID) {
			return nil, false
		}
	} else if !errors.Is(err, storage.ErrNotExist) {
		return nil, false
	}
	users, err := h.chat.users.UsersForNamespace(ns)
	if err != nil {
		return nil, false
	}
	names := make(map[int]string)
	for _, user := range users {
		names[user.ID] = user.Username
	}
	slices.Sort(ids)
	for _, id := range ids {
		if id != uc.ID {
			if names[id] == "" {
				return nil, false
			}
			result = append(result, store.NamespaceUser{ID: id, Username: names[id]})
		}
	}
	return result, true
}

func (h *AgentsHandler) HandleSelection(w http.ResponseWriter, r *http.Request) {
	ns := RequireNamespaceStore(r.Context(), h.store, w, r)
	if ns == "" {
		return
	}
	if r.Method != http.MethodPost {
		chatJSONError(w, 405, "method not allowed")
		return
	}
	source, ok := SafeRelPath(r.URL.Query().Get("path"))
	if !ok {
		chatJSONError(w, 400, "invalid source path")
		return
	}
	if !agentCanRead(r, ns, source) {
		middleware.DenyJSON(w)
		return
	}
	a, ok := h.find(r, ns, r.URL.Query().Get("handle"))
	if !ok || !agentHandleRE.MatchString(a.Handle) {
		chatJSONError(w, 404, "agent not found")
		return
	}
	if h.chat == nil {
		chatJSONError(w, 409, "chat is disabled")
		return
	}
	if r.URL.Path == "/api/agents/selection-audience" {
		p, ok := h.askChatPath(w, r, a)
		if !ok {
			return
		}
		users, ok := h.selectionAudience(r, ns, p, a, h.selectionRunnerIDs(ns, a))
		if !ok {
			chatJSONError(w, 409, "Could not verify the members of this private chat.")
			return
		}
		agentJSON(w, map[string]any{"accounts": users})
		return
	}
	var input struct {
		Accounts  []store.NamespaceUser `json:"accounts"`
		Selection string                `json:"selection"`
		Heading   string                `json:"heading"`
		Question  string                `json:"question"`
	}
	if !agentDecode(w, r, &input) {
		return
	}
	input.Selection = strings.TrimSpace(input.Selection)
	input.Question = strings.TrimSpace(input.Question)
	if input.Selection == "" || input.Question == "" || len(input.Selection) > 8<<10 || len(input.Question) > 8<<10 {
		chatJSONError(w, 400, "selection and question must be non-empty and at most 8 KB each")
		return
	}
	sourceData, err := h.store.ReadFile(r.Context(), ns, source)
	if err != nil {
		chatJSONError(w, 404, "source note not found")
		return
	}
	p, ok := h.askChatPath(w, r, a)
	if !ok {
		return
	}
	// This key serializes only this caller's one ask-chat, not other notes.
	unlock := lockNote("agent-selection:"+ns, p)
	defer unlock()
	if !h.openAskChat(w, r, ns, p, a, input.Accounts) {
		return
	}
	if input.Accounts != nil {
		current, ok := h.selectionAudience(r, ns, p, a, nil)
		if !ok || !slices.Equal(current, input.Accounts) {
			chatJSONError(w, 409, "The private chat audience changed. Check the accounts again.")
			return
		}
	}
	heading := strings.Join(strings.Fields(input.Heading), " ")
	if len(heading) > 200 {
		heading = heading[:200]
	}
	if index := strings.Index(string(sourceData), input.Selection); index >= 0 {
		for _, line := range strings.Split(string(sourceData[:index]), "\n") {
			if strings.HasPrefix(line, "#") {
				heading = strings.TrimSpace(strings.TrimLeft(line, "#"))
			}
		}
	}
	fence := "```"
	for strings.Contains(input.Selection, fence) {
		fence += "`"
	}
	quote := "Selected text from " + source
	if heading != "" {
		quote += " (" + heading + ")"
	}
	quote += "\n\n" + fence + "text\n" + input.Selection + "\n" + fence
	label, via, ok := h.chat.authorFor(r, "")
	if !ok {
		middleware.DenyJSON(w)
		return
	}
	if _, status, _ := h.chat.appendStructuredMessage(r, ns, p, label, via, quote, chatPostOptions{agentWrite: true}); status != 0 {
		chatJSONError(w, status, "could not quote the selection")
		return
	}
	req := r.Clone(context.WithoutCancel(r.Context()))
	u := *r.URL
	req.URL = &u
	q := u.Query()
	q.Set("path", p)
	q.Set("handle", a.Handle)
	req.URL.RawQuery = q.Encode()
	req.Body = io.NopCloser(strings.NewReader(input.Question))
	res := &agentResponse{}
	h.HandleAsk(res, req)
	if res.status >= 300 {
		chatJSONError(w, res.status, "the private chat was created but the agent call was refused")
		return
	}
	var response map[string]any
	if json.Unmarshal(res.body.Bytes(), &response) != nil {
		chatJSONError(w, 500, "invalid agent response")
		return
	}
	response["chat"] = map[string]string{"ns": ns, "path": p}
	if h.changed != nil {
		h.changed(ns)
	}
	agentJSON(w, response)
}
