package handlers

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/mdnest/mdnest/backend/gitproc"
	"github.com/mdnest/mdnest/backend/middleware"
)

// What was deleted, and what a delete would lose, read from the git history
// a workspace already has. Both endpoints only read: no commit, no index
// refresh (a second program writing the index clashes with git-sync), and
// nothing stored anywhere.
//
//	GET /api/note/deleted?ns=         notes deleted recently that can be restored
//	GET /api/note/unsaved?ns=&path=   files whose text is in no commit yet

const (
	// The list is the recent deletions, not an archive: it reads this many
	// commits and returns at most this many notes, so opening it costs the
	// same in a workspace with ten years of history.
	deletedMaxCommits = 500
	deletedMaxNotes   = 100
	unsavedMaxNames   = 20
	// Moved but not committed yet: at most this many new files are compared.
	movedMaxFiles = 200
)

type deletedNote struct {
	Path string `json:"path"`
	// Ref is a commit that still has the note: read it with /api/note/at.
	Ref string `json:"ref"`
	// UnixTS is when the deletion was committed; 0 while it is not.
	UnixTS int64 `json:"unix_ts"`
	blob   string
}

// HandleDeleted lists notes deleted recently, newest first. The caller only
// sees names they could read as notes (ReadFilterFor, the filter search and
// the chat list use). Chats are left out whoever asks: who may read one is
// not in the file. So are page handles, whose page is deleted for good.
func (h *HistoryHandler) HandleDeleted(w http.ResponseWriter, r *http.Request) {
	nsDir, gitDir, rel, ok := h.gitScope(w, r, "")
	if !ok {
		return
	}
	if gitDir == "" {
		http.Error(w, `{"error":"git-sync is not configured for this namespace"}`, http.StatusNotFound)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), gitOpTimeout)
	defer cancel()
	canRead := middleware.ReadFilterFor(r, r.URL.Query().Get("ns"))
	prefix := ""
	if rel != "." {
		prefix = filepath.ToSlash(rel) + "/"
	}

	seen := map[string]bool{}
	found := []deletedNote{}
	add := func(n deletedNote, mode string) {
		p, inNs := strings.CutPrefix(n.Path, prefix)
		if !inNs || seen[p] {
			return
		}
		// The newest deletion of a path speaks for it.
		seen[p] = true
		if mode != "100644" && mode != "100755" || !listedAsNote(p) || !canRead(p) {
			return
		}
		if _, err := os.Lstat(filepath.Join(nsDir, filepath.FromSlash(p))); err == nil {
			return // there is a note there again
		}
		n.Path = p
		found = append(found, n)
	}

	pending, err := pendingDeletions(ctx, gitDir, rel)
	if err == nil {
		for _, d := range pending {
			add(d.deletedNote, d.mode)
		}
		err = committedDeletions(ctx, gitDir, rel, func(d deletion) { add(d.deletedNote, d.mode) })
	}
	if err == nil {
		found, err = withoutChats(ctx, gitDir, found)
	}
	if err != nil {
		http.Error(w, `{"error":"failed to read git history"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"notes": found})
}

// HandleUnsaved says which files at a path (a note, or everything in a
// folder) have text that is in no commit yet, so a delete would lose it.
func (h *HistoryHandler) HandleUnsaved(w http.ResponseWriter, r *http.Request) {
	nsDir, gitDir, rel, ok := h.gitScope(w, r, r.URL.Query().Get("path"))
	if !ok {
		return
	}
	if gitDir == "" {
		// The app asks this before every delete, so "no history" is an answer
		// (null), not an error. Access was checked before the handler.
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte("null\n"))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), gitOpTimeout)
	defer cancel()
	nsRel, err := filepath.Rel(gitDir, nsDir)
	if err != nil {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	changed, err := changedFiles(ctx, gitDir, rel)
	if err != nil {
		http.Error(w, `{"error":"failed to read git history"}`, http.StatusInternalServerError)
		return
	}
	canRead := middleware.ReadFilterFor(r, r.URL.Query().Get("ns"))
	names, count := []string{}, 0
	for _, c := range changed {
		p, err := filepath.Rel(nsRel, filepath.FromSlash(c.path))
		if c.deleted || err != nil || hiddenName(filepath.ToSlash(p)) || !canRead(filepath.ToSlash(p)) {
			continue
		}
		count++
		if len(names) < unsavedMaxNames {
			names = append(names, filepath.ToSlash(p))
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"count": count, "paths": names})
}

// gitScope checks the request and finds the repository: the namespace folder,
// the folder holding .git, and the asked path relative to it. gitDir is empty
// where the namespace has no history. When it returns
// false the response is written (or came from the writer).
func (h *HistoryHandler) gitScope(w http.ResponseWriter, r *http.Request, reqPath string) (nsDir, gitDir, rel string, ok bool) {
	if r.Method != http.MethodGet {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}
	if h.writerProxy != nil {
		h.writerProxy.ServeHTTP(w, r)
		return
	}
	nsDir = RequireNamespace(h.notesDir, w, r)
	if nsDir == "" {
		return
	}
	target := nsDir
	if reqPath != "" {
		if target = SafePath(nsDir, reqPath); target == "" {
			http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
			return
		}
	}
	gitDir = findGitDir(nsDir)
	if gitDir == "" {
		return nsDir, "", "", true
	}
	rel, err := filepath.Rel(gitDir, target)
	if err != nil {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	return nsDir, gitDir, rel, true
}

func hiddenName(p string) bool {
	for _, part := range strings.Split(p, "/") {
		if strings.HasPrefix(part, ".") {
			return true
		}
	}
	return false
}

// listedAsNote is what the file tree would have shown, minus page handles.
func listedAsNote(p string) bool {
	return !hiddenName(p) && isTextFileExt(strings.ToLower(path.Ext(p))) && !IsPageHandlePath(p)
}

type deletion struct {
	deletedNote
	mode string
}

func gitRead(ctx context.Context, dir string, stdin io.Reader, args ...string) (string, error) {
	// --no-optional-locks: reading must not take the index lock from git-sync.
	// --literal-pathspecs: a folder called ":x" or "[a]" is that folder.
	cmd := gitproc.Command(ctx, append([]string{"--no-optional-locks", "--literal-pathspecs"}, args...)...)
	cmd.Dir = dir
	cmd.Stdin = stdin
	out, err := cmd.Output()
	return string(out), err
}

// headCommit is "" in a repository with no commit yet. Any other failure is an
// error, so an unreadable repository never looks like "nothing was deleted".
func headCommit(ctx context.Context, gitDir string) (string, error) {
	out, err := gitRead(ctx, gitDir, nil, "rev-parse", "--verify", "-q", "HEAD")
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 {
		return "", nil
	}
	return strings.TrimSpace(out), err
}

// eachRaw walks `--raw -z` output: ":oldmode newmode oldsha newsha STATUS",
// then the path, and a second path for a rename or copy. Any other token is
// handed to header.
func eachRaw(out string, header func(string), change func(mode, blob, status, p string)) {
	tokens := strings.Split(out, "\x00")
	for i := 0; i < len(tokens); i++ {
		t := strings.TrimLeft(tokens[i], "\n")
		if !strings.HasPrefix(t, ":") {
			if t != "" && header != nil {
				header(t)
			}
			continue
		}
		f := strings.Fields(t[1:])
		if len(f) < 5 || i+1 >= len(tokens) {
			continue
		}
		change(f[0], f[2], f[4], tokens[i+1])
		i++
		if f[4][0] == 'R' || f[4][0] == 'C' {
			i++
		}
	}
}

// committedDeletions reads the last commits. A note that was moved or renamed
// is not a deletion (-M).
func committedDeletions(ctx context.Context, gitDir, rel string, each func(deletion)) error {
	if head, err := headCommit(ctx, gitDir); err != nil || head == "" {
		return err
	}
	out, err := gitRead(ctx, gitDir, nil, "log", "-n", strconv.Itoa(deletedMaxCommits), "-M", "--raw", "--no-abbrev", "-z",
		"--format=%x01%P%x09%ct", "--", rel)
	if err != nil {
		return err
	}
	var parent string
	var ts int64
	eachRaw(out, func(h string) {
		parents, when, _ := strings.Cut(strings.TrimPrefix(h, "\x01"), "\t")
		parent, _, _ = strings.Cut(parents, " ")
		ts, _ = strconv.ParseInt(when, 10, 64)
	}, func(mode, blob, status, p string) {
		if status == "D" && parent != "" {
			each(deletion{deletedNote{Path: p, Ref: parent, UnixTS: ts, blob: blob}, mode})
		}
	})
	return nil
}

// pendingDeletions are notes gone from the disk but still in the last commit:
// the next sync has not run yet. One whose text is in a new file was moved.
func pendingDeletions(ctx context.Context, gitDir, rel string) ([]deletion, error) {
	head, err := headCommit(ctx, gitDir)
	if err != nil || head == "" {
		return nil, err
	}
	out, err := gitRead(ctx, gitDir, nil, "diff-index", "--raw", "--no-renames", "--no-abbrev", "-z", "HEAD", "--", rel)
	if err != nil {
		return nil, err
	}
	var gone []deletion
	eachRaw(out, nil, func(mode, blob, status, p string) {
		if status == "D" {
			gone = append(gone, deletion{deletedNote{Path: p, Ref: head, blob: blob}, mode})
		}
	})
	if len(gone) == 0 {
		return nil, nil
	}
	changed, err := changedFiles(ctx, gitDir, rel)
	if err != nil {
		return nil, err
	}
	var added []string
	for _, c := range changed {
		if c.added && !strings.Contains(c.path, "\n") && len(added) < movedMaxFiles {
			added = append(added, c.path)
		}
	}
	moved := map[string]bool{}
	if len(added) > 0 {
		// Without -w this only computes the ids. A file that vanished in
		// between makes it fail; then a move may show as a deletion for one
		// sync, which loses nothing.
		ids, _ := gitRead(ctx, gitDir, strings.NewReader(strings.Join(added, "\n")+"\n"), "hash-object", "--stdin-paths")
		for _, id := range strings.Fields(ids) {
			moved[id] = true
		}
	}
	kept := gone[:0]
	for _, d := range gone {
		if !moved[d.blob] {
			kept = append(kept, d)
		}
	}
	return kept, nil
}

type changedFile struct {
	path           string
	added, deleted bool
}

// changedFiles are the files under rel that differ from the last commit,
// ignored ones included: git-sync never saves those.
func changedFiles(ctx context.Context, gitDir, rel string) ([]changedFile, error) {
	out, err := gitRead(ctx, gitDir, nil, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored", "--no-renames", "--", rel)
	if err != nil {
		return nil, err
	}
	var files []changedFile
	for _, t := range strings.Split(out, "\x00") {
		if len(t) < 4 {
			continue
		}
		xy := t[:2]
		files = append(files, changedFile{
			path:    t[3:],
			added:   xy == "??" || xy[0] == 'A',
			deleted: xy[1] == 'D' || xy == "D ",
		})
	}
	return files, nil
}

// withoutChats reads the deleted texts and drops every chat, and anything
// that cannot be read, up to the size of the list.
func withoutChats(ctx context.Context, gitDir string, notes []deletedNote) ([]deletedNote, error) {
	kept := []deletedNote{}
	if len(notes) == 0 {
		return kept, nil
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := gitproc.Command(ctx, "cat-file", "--batch")
	cmd.Dir = gitDir
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	// Ending early (the list is full) stops git; its error means nothing then.
	defer func() { cancel(); in.Close(); cmd.Wait() }()
	br := bufio.NewReader(stdout)
	for _, n := range notes {
		if len(kept) == deletedMaxNotes {
			break
		}
		text, err := readBlob(in, br, n.blob)
		if errors.Is(err, errNoBlob) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if _, clean := ExtractNoteID(text); !IsChatNote(clean) && !IsChatNote(text) {
			kept = append(kept, n)
		}
	}
	return kept, nil
}

var errNoBlob = errors.New("no such text")

// readBlob asks a running `git cat-file --batch` for one text. Over the note
// size limit it is not a note that could be restored.
func readBlob(in io.Writer, out *bufio.Reader, id string) (string, error) {
	if _, err := fmt.Fprintln(in, id); err != nil {
		return "", err
	}
	head, err := out.ReadString('\n')
	if err != nil {
		return "", err
	}
	f := strings.Fields(head)
	if len(f) != 3 {
		return "", errNoBlob
	}
	size, err := strconv.ParseInt(f[2], 10, 64)
	if err != nil {
		return "", err
	}
	if size > maxNoteSize {
		_, err := io.CopyN(io.Discard, out, size+1)
		return "", errors.Join(errNoBlob, err)
	}
	buf := make([]byte, size+1) // and the newline git adds
	if _, err := io.ReadFull(out, buf); err != nil {
		return "", err
	}
	return string(buf[:size]), nil
}
