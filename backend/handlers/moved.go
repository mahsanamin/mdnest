package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	"github.com/mdnest/mdnest/backend/middleware"
)

// Where did a note go? A page asks when its open note answers 404 (T-160).
// The server knows in two cases: it moved the note itself (kept in memory,
// gone at a restart), or the workspace has a git history that shows the
// rename. Anything else, such as a rename on the disk of a workspace without
// git, it cannot tell from a delete, and says nothing.
//
//	GET /api/note/moved?ns=&path=&etag=

// The app's own moves that are remembered, the oldest dropped first.
const movedRemembered = 1000

type pastMove struct{ ns, from, toNs, to, by string }

type moveLog struct {
	mu    sync.Mutex
	items []pastMove
}

type movedAnswer struct {
	Ns   string `json:"ns,omitempty"`
	Path string `json:"path,omitempty"`
	By   string `json:"by,omitempty"`
}

// NoteMoved records a move made through the app. It is a MovedFunc.
func (h *HistoryHandler) NoteMoved(ns, from, toNs, to, by string) {
	h.moves.mu.Lock()
	defer h.moves.mu.Unlock()
	h.moves.items = append(h.moves.items, pastMove{ns, from, toNs, to, by})
	if n := len(h.moves.items) - movedRemembered; n > 0 {
		h.moves.items = append([]pastMove(nil), h.moves.items[n:]...)
	}
}

// follow applies the remembered moves to ns/p, oldest first.
func (l *moveLog) follow(ns, p string) (movedAnswer, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	at, found := movedAnswer{Ns: ns, Path: p}, false
	for _, m := range l.items {
		rest, ok := strings.CutPrefix(at.Path, m.from)
		if m.ns != at.Ns || !ok || (rest != "" && rest[0] != '/') {
			continue
		}
		at, found = movedAnswer{Ns: m.toNs, Path: m.to + rest, By: m.by}, true
	}
	return at, found
}

// HandleMoved answers {} unless it knows where the note is now. The new place
// is named only to someone who may read it there, the rule of the live
// note-moved message (collab.Hub.NoteMoved), and who either may read the old
// path or holds the note's text (etag): a guessed path tells nothing.
func (h *HistoryHandler) HandleMoved(w http.ResponseWriter, r *http.Request) {
	nsDir, gitDir, _, ok := h.gitScope(w, r, "")
	if !ok {
		return
	}
	q := r.URL.Query()
	ns, etag := q.Get("ns"), q.Get("etag")
	rel, ok := SafeRelPath(q.Get("path"))
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	answer := movedAnswer{}
	if !isFile(nsDir, rel) {
		to, found := h.moves.follow(ns, rel)
		if !found && gitDir != "" {
			ctx, cancel := context.WithTimeout(r.Context(), gitOpTimeout)
			defer cancel()
			// An error is "cannot tell", which is what {} means.
			if p, err := gitMovedTo(ctx, nsDir, gitDir, rel, etag); err == nil && p != "" {
				to, found = movedAnswer{Ns: ns, Path: p}, true
			}
		}
		if found && ValidNamespaceName(to.Ns) {
			toDir := filepath.Join(filepath.Dir(nsDir), to.Ns)
			if isFile(toDir, to.Path) && listedAsNote(to.Path) && middleware.ReadFilterFor(r, to.Ns)(to.Path) &&
				(middleware.ReadFilterFor(r, ns)(rel) || (etag != "" && fileETag(toDir, to.Path) == etag)) {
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
	_, clean := ExtractNoteID(string(data))
	return contentETag([]byte(canonicalForETag(clean)))
}

type rename struct{ status, from, to string }

// gitMovedTo is where git shows the note went, as a path in the namespace, or
// "": first through the commits, then among the files not committed yet.
func gitMovedTo(ctx context.Context, nsDir, gitDir, rel, etag string) (string, error) {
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
	at := prefix + rel
	if _, err := gitRead(ctx, gitDir, nil, "cat-file", "-e", head+":"+at); err != nil {
		// Not in the last commit: an earlier one renamed it, or it never was
		// committed.
		out, err := gitRead(ctx, gitDir, nil, "log", "-n", strconv.Itoa(deletedMaxCommits), "-M", "--raw", "--no-abbrev", "-z",
			"--format=%x01", "--", nsRel)
		if err != nil {
			return "", err
		}
		at = followRenames(parseRenames(out), at)
	}
	if p, ok := strings.CutPrefix(at, prefix); ok && isFile(nsDir, p) {
		return p, nil
	}
	return pendingRename(ctx, nsDir, gitDir, head, prefix, at, etag)
}

// parseRenames reads `git log --raw -z`, newest first.
func parseRenames(out string) []rename {
	var found []rename
	tokens := strings.Split(out, "\x00")
	for i := 0; i < len(tokens); i++ {
		f := strings.Fields(strings.TrimLeft(tokens[i], "\x01\n"))
		if len(f) < 5 || !strings.HasPrefix(f[0], ":") || i+1 >= len(tokens) {
			continue
		}
		c := rename{status: f[4][:1], from: tokens[i+1]}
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

// followRenames starts at the newest time p was renamed away or deleted and
// applies what happened to it since.
func followRenames(changes []rename, p string) string {
	start := -1
	for i, c := range changes {
		if c.from == p {
			start = i
			break
		}
	}
	for i := start; i >= 0; i-- {
		if c := changes[i]; c.from == p {
			if c.status != "R" {
				return p
			}
			p = c.to
		}
	}
	return p
}

// pendingRename looks for a file that was renamed since the last commit: one
// new file with the committed text of `at`, or with the text the reader has.
// Two that match could be either, so neither is named.
func pendingRename(ctx context.Context, nsDir, gitDir, head, prefix, at, etag string) (string, error) {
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
	var same []string
	if blob, err := gitRead(ctx, gitDir, nil, "rev-parse", "--verify", "-q", head+":"+at); err == nil {
		ids, _ := gitRead(ctx, gitDir, strings.NewReader(strings.Join(added, "\n")+"\n"), "hash-object", "--stdin-paths")
		for i, id := range strings.Fields(ids) {
			if i < len(added) && id == strings.TrimSpace(blob) {
				same = append(same, strings.TrimPrefix(added[i], prefix))
			}
		}
	}
	if len(same) == 0 && etag != "" {
		for _, p := range added {
			if p = strings.TrimPrefix(p, prefix); fileETag(nsDir, p) == etag {
				same = append(same, p)
			}
		}
	}
	if len(same) == 1 {
		return same[0], nil
	}
	return "", nil
}
