package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/mdnest/mdnest/backend/storage"
)

// What a chat is for and where it stands, so nobody has to read the whole
// conversation to find out. Both are kept in the note's front matter, like
// the agents' roles (chat_traits.go), so they last as long as the chat and
// read fine in any markdown viewer:
//
//	chat-goal: "Agree the autumn menu and print the cards."
//	chat-now: "Soups are agreed.\nWaiting for the allergen table."
//	chat-now-by: "coda"
//	chat-now-at: "2026-12-29T09:30:00Z"
//
// Saving one adds no message, so it does not wake an agent that waits. Set
// with POST /api/chat/work?set=goal|now, or by posting "/goal ..." or
// "/now ..." from any CLI, the same rule as /role and /status.

const (
	chatGoalKey  = "chat-goal"
	chatNowKey   = "chat-now"
	chatNowByKey = "chat-now-by"
	chatNowAtKey = "chat-now-at"

	maxChatGoal = 300  // characters: one or two sentences, on one line
	maxChatNow  = 2000 // characters: a short text, not a second conversation
)

// ChatNow is the "where things stand" text.
type ChatNow struct {
	Text string `json:"text"`
	By   string `json:"by,omitempty"`
	At   string `json:"at,omitempty"`
	// Since is how many messages were posted after it was written, so a
	// reader can see whether it is old.
	Since int `json:"since"`
}

// ChatWork is everything GET /api/chat/work answers, and the same fields are
// on GET /api/chat.
type ChatWork struct {
	Goal string   `json:"goal"`
	Now  *ChatNow `json:"now,omitempty"`
	// Queue is what waits for an agent (chat_queue.go).
	Queue ChatQueue `json:"queue"`
}

// quotedFrontMatter reads a value written with strconv.Quote. A value someone
// typed by hand, that is not a valid quoted string, is returned as it is.
func quotedFrontMatter(fm, key string) string {
	raw, _ := frontMatterValue(fm, key)
	if v, err := strconv.Unquote(`"` + raw + `"`); err == nil {
		return v
	}
	return raw
}

// setFrontMatter writes key as a quoted value in place, adds it at the end, or
// with an empty value removes it. Every other line stays as it was.
func setFrontMatter(content, key, value string) string {
	fm, rest, _ := splitFrontMatter(content)
	var b strings.Builder
	b.WriteString("---\n")
	written := value == ""
	put := func() {
		if !written {
			b.WriteString(key + ": " + strconv.Quote(value) + "\n")
			written = true
		}
	}
	for _, line := range strings.Split(strings.TrimSuffix(fm, "\n"), "\n") {
		if k, _, _ := strings.Cut(line, ":"); k == key {
			put()
			continue
		}
		b.WriteString(line + "\n")
	}
	put()
	b.WriteString("---\n")
	return b.String() + rest
}

func readChatWork(content string, messages []ChatMessage) ChatWork {
	fm, _, _ := splitFrontMatter(content)
	work := ChatWork{Goal: quotedFrontMatter(fm, chatGoalKey), Queue: readChatQueue(content, messages)}
	if text := quotedFrontMatter(fm, chatNowKey); text != "" {
		now := &ChatNow{Text: text, By: quotedFrontMatter(fm, chatNowByKey), At: quotedFrontMatter(fm, chatNowAtKey)}
		// By time, not by number: deleting an old message renumbers the rest.
		if at, err := time.Parse(time.RFC3339, now.At); err == nil {
			for _, m := range messages {
				if posted, err := time.Parse(time.RFC3339, m.Time); err == nil && posted.After(at) {
					now.Since++
				}
			}
		}
		work.Now = now
	}
	return work
}

// cleanWorkText drops control and direction characters and spaces at the end
// of lines. Line breaks stay: "where things stand" is often a short list.
func cleanWorkText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\n':
			return r
		case r == '\t':
			return ' '
		case unicode.IsControl(r), r >= 0x202A && r <= 0x202E, r >= 0x2066 && r <= 0x2069, r == 0x200E, r == 0x200F:
			return -1
		}
		return r
	}, s)
	lines := strings.Split(s, "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " ")
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

// slashWork recognises a post that is a /goal, /now or /take command and
// returns which one and its text ("" removes a goal or a now text). "/goals"
// is an ordinary message.
func slashWork(text string) (set, value string, ok bool) {
	for _, set := range []string{"goal", "now", "take"} {
		rest, found := strings.CutPrefix(text, "/"+set)
		if found && (rest == "" || strings.ContainsAny(rest[:1], " \t\n")) {
			return set, strings.TrimSpace(rest), true
		}
	}
	return "", "", false
}

// HandleWork: GET /api/chat/work?ns=&path=[&format=text] reads the goal and
// where things stand; POST with set=goal or set=now saves the body as one of
// them, and an empty body removes it. The other values of set change the queue
// (changeQueue), and GET with ?as=NAME adds NAME's queue to the text, or with
// view=queue prints only that. Reading needs what reading the chat
// needs, saving what posting needs.
func (h *ChatHandler) HandleWork(w http.ResponseWriter, r *http.Request) {
	ns, relPath, ok := h.chatTarget(w, r)
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodGet:
		data, err := h.store.ReadFile(r.Context(), ns, relPath)
		if errors.Is(err, storage.ErrNotExist) {
			chatJSONError(w, http.StatusNotFound, "chat not found")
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
		work := readChatWork(string(data), doc.Messages)
		if q := r.URL.Query(); q.Get("format") == "text" {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			if q.Get("view") != "queue" {
				io.WriteString(w, chatWorkText(work))
			}
			if name := q.Get("as"); name != "" {
				io.WriteString(w, chatQueueText(name, work.Queue.waitingFor(name, doc.Messages)))
			}
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(work)
	case http.MethodPost:
		set := r.URL.Query().Get("set")
		switch set {
		case "goal", "now", "join", "leave", "take", "queue", "unqueue":
		default:
			chatJSONError(w, http.StatusBadRequest, "set must be goal, now, join, leave, take, queue or unqueue")
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, 16<<10+1))
		if err != nil {
			chatJSONError(w, http.StatusBadRequest, "failed to read body")
			return
		}
		if len(body) > 16<<10 {
			chatJSONError(w, http.StatusRequestEntityTooLarge, "text is too long")
			return
		}
		label, via, ok := h.author(r)
		if !ok {
			chatJSONError(w, http.StatusForbidden, "cannot attribute this change to a user")
			return
		}
		if set != "goal" && set != "now" {
			h.changeQueue(w, r, ns, relPath, label, via, set, string(body))
			return
		}
		h.saveWork(w, r, ns, relPath, label, via, set, string(body))
	default:
		chatJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

// chatWorkText is what the CLI prints as it is.
func chatWorkText(work ChatWork) string {
	var b strings.Builder
	goal := work.Goal
	if goal == "" {
		goal = "(not set)"
	}
	b.WriteString("Goal: " + goal + "\n")
	if work.Now == nil {
		b.WriteString("Now: (nothing written yet)\n")
	} else {
		note := work.Now.By
		if work.Now.At != "" {
			note += ", " + work.Now.At
		}
		note += fmt.Sprintf(", %d messages since", work.Now.Since)
		b.WriteString("Now (" + strings.TrimPrefix(note, ", ") + "):\n" + work.Now.Text + "\n")
	}
	return terminalSafe(b.String())
}

// saveWork answers the request itself. ?was= is the time of the text the
// writer started from: when someone saved another one meanwhile, theirs is
// kept and the writer is told (409).
func (h *ChatHandler) saveWork(w http.ResponseWriter, r *http.Request, ns, relPath, label, via, set, raw string) {
	text := cleanWorkText(raw)
	limit, what := maxChatNow, "where things stand"
	if set == "goal" {
		text = strings.Join(strings.Fields(text), " ")
		limit, what = maxChatGoal, "the goal"
	}
	if n := len([]rune(text)); n > limit {
		chatJSONError(w, http.StatusBadRequest, fmt.Sprintf("%s can be at most %d characters (this is %d)", what, limit, n))
		return
	}
	updated, doc, ok := h.changeChat(w, r, ns, relPath, func(content string, _ ChatDoc) (string, int, string) {
		if set == "goal" {
			return setFrontMatter(content, chatGoalKey, text), 0, ""
		}
		if q := r.URL.Query(); q.Has("was") {
			at := ""
			if now := readChatWork(content, nil).Now; now != nil {
				at = now.At
			}
			if at != q.Get("was") {
				return "", http.StatusConflict, "this text was changed while you were writing"
			}
		}
		// Signed like a message: a name that is not the account shows it.
		by, at := chatSignature(label, via), h.now().UTC().Format(time.RFC3339)
		if text == "" {
			by, at = "", ""
		}
		content = setFrontMatter(content, chatNowKey, text)
		content = setFrontMatter(content, chatNowByKey, by)
		return setFrontMatter(content, chatNowAtKey, at), 0, ""
	})
	if !ok {
		return
	}
	status := set + " saved"
	if text == "" {
		status = set + " removed"
	}
	answerWork(w, status, updated, doc)
}

// answerWork: count keeps an older CLI's "posted #N" line meaningful when the
// change arrived as a slash post.
func answerWork(w http.ResponseWriter, status, content string, doc ChatDoc) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"status": status, "count": len(doc.Messages), "work": readChatWork(content, doc.Messages)})
}

// changeChat rewrites a chat note under its lock and tells open pages. change
// returns the new content, or a status and a reason to refuse. On any error
// the request is already answered and ok is false.
func (h *ChatHandler) changeChat(w http.ResponseWriter, r *http.Request, ns, relPath string, change func(string, ChatDoc) (string, int, string)) (string, ChatDoc, bool) {
	fail := func(status int, msg string) (string, ChatDoc, bool) {
		chatJSONError(w, status, msg)
		return "", ChatDoc{}, false
	}
	content, updated, doc, status, msg := func() (string, string, ChatDoc, int, string) {
		defer lockNote(ns, relPath)()
		data, err := h.store.ReadFile(r.Context(), ns, relPath)
		if errors.Is(err, storage.ErrNotExist) {
			return "", "", ChatDoc{}, http.StatusNotFound, "chat not found"
		} else if err != nil {
			return "", "", ChatDoc{}, http.StatusInternalServerError, "failed to read chat"
		}
		content := string(data)
		doc := ParseChat(content)
		if !doc.IsChat {
			return "", "", doc, http.StatusBadRequest, "this note is not a chat"
		}
		updated, status, msg := change(content, doc)
		if status != 0 {
			return "", "", doc, status, msg
		}
		if len(updated) > maxNoteSize {
			return "", "", doc, http.StatusRequestEntityTooLarge, "chat is full (10MB), start a new one"
		}
		if updated != content {
			if err := h.store.WriteFile(r.Context(), ns, relPath, []byte(updated)); err != nil {
				return "", "", doc, http.StatusInternalServerError, "failed to write chat"
			}
		}
		return content, updated, doc, 0, ""
	}()
	if status != 0 {
		return fail(status, msg)
	}
	if updated != content {
		h.notify(r, ns, relPath, updated)
	}
	return updated, doc, true
}
