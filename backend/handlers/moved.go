package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/mdnest/mdnest/backend/middleware"
)

// Where did a note go? A page asks when its open note answers 404 (T-160).
// The server knows in two cases: it moved the note itself (kept in memory,
// gone at a restart), or the workspace has a git history that shows the
// rename. Anything else, such as a rename on the disk of a workspace without
// git, it cannot tell from a delete, and says nothing.
//
// A wrong answer is worse than none: the page would merge what was typed into
// another note. So the page says which version it holds (etag) and how long
// ago it last saw the note at that path (age, in ms). What happened under the
// name before that is about another note, and the note at the new place must
// hold exactly that version.
//
//	GET /api/note/moved?ns=&path=&etag=&age=

const (
	// The app's own moves that are remembered, the oldest dropped first.
	movedRemembered = 1000
	// A larger age is this one: it must not overflow a Duration.
	movedMaxAge = 365 * 24 * time.Hour
)

// etag is the version of the note that was moved.
type pastMove struct {
	ns, from, toNs, to, by, etag string
	at                           time.Time
}

type moveLog struct {
	mu    sync.Mutex
	items []pastMove
}

type movedAnswer struct {
	Ns   string `json:"ns,omitempty"`
	Path string `json:"path,omitempty"`
	By   string `json:"by,omitempty"`
}

// NoteMoved records a move made through the app, note by note. It is a
// MovedFunc.
func (h *HistoryHandler) NoteMoved(ns, from, toNs, to, by string) {
	toDir := filepath.Join(h.notesDir, toNs)
	now := time.Now()
	var moved []pastMove
	add := func(rest string) {
		if etag := fileETag(toDir, to+rest); etag != "" {
			moved = append(moved, pastMove{ns, from + rest, toNs, to + rest, by, etag, now})
		}
	}
	if root := SafePath(toDir, to); root != "" {
		filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil || len(moved) >= movedRemembered {
				return filepath.SkipAll
			}
			if rest := filepath.ToSlash(strings.TrimPrefix(p, root)); d.Type().IsRegular() && listedAsNote(to+rest) {
				add(rest)
			}
			return nil
		})
	}
	h.moves.mu.Lock()
	defer h.moves.mu.Unlock()
	h.moves.items = append(h.moves.items, moved...)
	if n := len(h.moves.items) - movedRemembered; n > 0 {
		h.moves.items = append([]pastMove(nil), h.moves.items[n:]...)
	}
}

// follow goes through the moves made since `since`, oldest first. `known` is
// false when the name moved with another version than the reader's: that was
// another note, or this one after a change the reader never saw.
func (l *moveLog) follow(ns, p, etag string, since time.Time) (at movedAnswer, found, known bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	at = movedAnswer{Ns: ns, Path: p}
	for _, m := range l.items {
		if m.at.Before(since) || m.ns != at.Ns || m.from != at.Path {
			continue
		}
		if m.etag != etag {
			return movedAnswer{}, false, false
		}
		at, found = movedAnswer{Ns: m.toNs, Path: m.to, By: m.by}, true
	}
	return at, found, true
}

// HandleMoved answers {} unless it is sure where this note is now. Only someone
// who may read the old path is told anything, decided before any lookup, and
// the new place only to someone who may read it there.
func (h *HistoryHandler) HandleMoved(w http.ResponseWriter, r *http.Request) {
	arrived := time.Now() // `age` counts back from here
	nsDir, gitDir, _, ok := h.gitScope(w, r, "")
	if !ok {
		return
	}
	q := r.URL.Query()
	ns, etag := q.Get("ns"), strings.TrimPrefix(q.Get("etag"), "W/")
	rel, ok := SafeRelPath(q.Get("path"))
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	answer := movedAnswer{}
	ms, err := strconv.ParseInt(q.Get("age"), 10, 64)
	// An empty note could be any empty note.
	if err == nil && ms >= 0 && etag != "" && etag != textETag("") && etag != textETag("\n") &&
		middleware.ReadFilterFor(r, ns)(rel) && !isFile(nsDir, rel) {
		age := time.Duration(min(ms, movedMaxAge.Milliseconds())) * time.Millisecond
		since := arrived.Add(-age - time.Millisecond) // age is whole ms
		to, found, known := h.moves.follow(ns, rel, etag, since)
		if !found && known && gitDir != "" {
			ctx, cancel := context.WithTimeout(r.Context(), gitOpTimeout)
			defer cancel()
			// An error is "cannot tell", which is what {} means.
			if p, err := gitMovedTo(ctx, nsDir, gitDir, rel, etag, since); err == nil && p != "" {
				to, found = movedAnswer{Ns: ns, Path: p}, true
			}
		}
		if found && ValidNamespaceName(to.Ns) {
			toDir := filepath.Join(filepath.Dir(nsDir), to.Ns)
			if isFile(toDir, to.Path) && listedAsNote(to.Path) && middleware.ReadFilterFor(r, to.Ns)(to.Path) &&
				fileETag(toDir, to.Path) == etag {
				answer = to
			}
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(answer)
}

func isFile(nsDir, rel string) bool {
	abs := SafePath(nsDir, rel)
	if abs == "" {
		return false
	}
	st, err := os.Lstat(abs)
	return err == nil && st.Mode().IsRegular()
}

// fileETag is the version GET /api/note would give the file, "" if unreadable.
func fileETag(nsDir, rel string) string {
	if !isFile(nsDir, rel) {
		return ""
	}
	abs := SafePath(nsDir, rel)
	if st, err := os.Stat(abs); err != nil || st.Size() > maxNoteSize {
		return ""
	}
	data, err := os.ReadFile(abs)
	if err != nil {
		return ""
	}
	return textETag(string(data))
}

// textETag is the version of a note with this text.
func textETag(text string) string {
	_, clean := ExtractNoteID(text)
	return contentETag([]byte(canonicalForETag(clean)))
}

// One rename or delete of a commit, with the text before and after it.
type rename struct {
	status, from, to, was, is string
	when                      int64
}

// gitMovedTo is where git shows the note went since `since`, as a path in the
// namespace, or "": first through the commits, then among the files not
// committed yet.
func gitMovedTo(ctx context.Context, nsDir, gitDir, rel, etag string, since time.Time) (string, error) {
	nsRel, err := filepath.Rel(gitDir, nsDir)
	if err != nil {
		return "", err
	}
	prefix := ""
	if nsRel != "." {
		prefix = filepath.ToSlash(nsRel) + "/"
	}
	head, err := headCommit(ctx, gitDir)
	if err != nil || head == "" {
		return "", err
	}
	out, err := gitRead(ctx, gitDir, nil, "log", "-n", strconv.Itoa(deletedMaxCommits), "-M", "--raw", "--no-abbrev", "-z",
		"--format=%x01%ct", "--", nsRel)
	if err != nil {
		return "", err
	}
	blobETag := func(id string) string {
		text, err := gitRead(ctx, gitDir, nil, "cat-file", "blob", id)
		if err != nil {
			return ""
		}
		return textETag(text)
	}
	at, moved := followRenames(parseRenames(out), prefix+rel, since.Unix(), func(c rename) bool {
		return blobETag(c.was) == etag || blobETag(c.is) == etag
	})
	if p, ok := strings.CutPrefix(at, prefix); moved && ok && isFile(nsDir, p) {
		return p, nil
	}
	if at == "" {
		return "", nil
	}
	return pendingRename(ctx, nsDir, gitDir, head, prefix, at, etag, blobETag)
}

// parseRenames reads `git log --raw -z --format=%x01%ct`, newest first.
func parseRenames(out string) []rename {
	var found []rename
	var when int64
	tokens := strings.Split(out, "\x00")
	for i := 0; i < len(tokens); i++ {
		tok := tokens[i]
		if j := strings.IndexByte(tok, '\x01'); j >= 0 {
			num, rest, _ := strings.Cut(tok[j+1:], "\n")
			when, _ = strconv.ParseInt(num, 10, 64)
			tok = rest
		}
		f := strings.Fields(strings.TrimLeft(tok, "\n"))
		if len(f) < 5 || !strings.HasPrefix(f[0], ":") || i+1 >= len(tokens) {
			continue
		}
		c := rename{status: f[4][:1], from: tokens[i+1], was: f[2], is: f[3], when: when}
		i++
		if c.status == "R" || c.status == "C" {
			if i+1 >= len(tokens) {
				break
			}
			c.to = tokens[i+1]
			i++
		}
		if c.status == "R" || c.status == "D" {
			found = append(found, c)
		}
	}
	return found
}

// followRenames applies what was committed to p after `since`, oldest first.
// The first rename must be of the reader's version (`holds`). "" means cannot
// tell: deleted, or another version moved.
func followRenames(changes []rename, p string, since int64, holds func(rename) bool) (at string, moved bool) {
	for i := len(changes) - 1; i >= 0; i-- {
		c := changes[i]
		if c.when <= since || c.from != p {
			continue
		}
		if c.status != "R" || (!moved && !holds(c)) {
			return "", false
		}
		p, moved = c.to, true
	}
	return p, moved
}

// pendingRename looks for `at` renamed since the last commit: one new file
// that is the committed file itself, not only its text, and the text the
// reader has. Two that match could be either, so neither is named. A name that
// was never committed, or a note saved since the commit, cannot tell.
func pendingRename(ctx context.Context, nsDir, gitDir, head, prefix, at, etag string, blobETag func(string) string) (string, error) {
	blob, err := gitRead(ctx, gitDir, nil, "rev-parse", "--verify", "-q", head+":"+at)
	if err != nil {
		return "", nil
	}
	blob = strings.TrimSpace(blob)
	if blobETag(blob) != etag {
		return "", nil
	}
	wasFile, err := indexedFile(ctx, gitDir, at)
	if err != nil {
		return "", err
	}
	scope := strings.TrimSuffix(prefix, "/")
	if scope == "" {
		scope = "."
	}
	changed, err := changedFiles(ctx, gitDir, scope)
	if err != nil {
		return "", err
	}
	var added []string
	for _, c := range changed {
		if p, ok := strings.CutPrefix(c.path, prefix); ok && c.added && !strings.Contains(c.path, "\n") &&
			listedAsNote(p) && len(added) < movedMaxFiles {
			added = append(added, c.path)
		}
	}
	if len(added) == 0 {
		return "", nil
	}
	ids, err := gitRead(ctx, gitDir, strings.NewReader(strings.Join(added, "\n")+"\n"), "hash-object", "--stdin-paths")
	if err != nil {
		return "", err
	}
	var same []string
	for i, id := range strings.Fields(ids) {
		if i >= len(added) || id != blob {
			continue
		}
		p := strings.TrimPrefix(added[i], prefix)
		if st, err := os.Stat(SafePath(nsDir, p)); err == nil && wasFile(st) {
			same = append(same, p)
		}
	}
	if len(same) == 1 {
		return same[0], nil
	}
	return "", nil
}

// indexedFile tells whether a file is the one git's index has at `at`: a
// rename keeps its modification time (to the nanosecond) and size, a new file
// with the same text does not.
func indexedFile(ctx context.Context, gitDir, at string) (func(os.FileInfo) bool, error) {
	out, err := gitRead(ctx, gitDir, nil, "ls-files", "--debug", "--", at)
	if err != nil {
		return nil, err
	}
	var mtime string
	var size int64 = -1
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) >= 2 && f[0] == "mtime:" {
			mtime = f[1]
		}
		if len(f) >= 2 && f[0] == "size:" {
			size, _ = strconv.ParseInt(f[1], 10, 64)
		}
	}
	return func(st os.FileInfo) bool {
		t := st.ModTime()
		return st.Size() == size && mtime == fmt.Sprintf("%d:%d", t.Unix(), t.Nanosecond())
	}, nil
}
