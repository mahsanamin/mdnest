package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type gitNs struct {
	t   *testing.T
	dir string
	h   *HistoryHandler
}

func newGitNs(t *testing.T) *gitNs {
	t.Helper()
	root := t.TempDir()
	g := &gitNs{t: t, dir: filepath.Join(root, "alpha"), h: NewHistoryHandler(root)}
	if err := os.Mkdir(g.dir, 0o755); err != nil {
		t.Fatal(err)
	}
	g.git("init", "-q")
	return g
}

func (g *gitNs) git(args ...string) {
	g.t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@e"}, args...)...)
	cmd.Dir = g.dir
	if out, err := cmd.CombinedOutput(); err != nil {
		g.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}
func (g *gitNs) sync() {
	g.t.Helper()
	g.git("add", "-A")
	g.git("commit", "-q", "--allow-empty", "-m", "sync")
}
func (g *gitNs) write(p, text string) {
	g.t.Helper()
	abs := filepath.Join(g.dir, filepath.FromSlash(p))
	if err := os.MkdirAll(filepath.Dir(abs), 0o755); err != nil {
		g.t.Fatal(err)
	}
	if err := os.WriteFile(abs, []byte(text), 0o644); err != nil {
		g.t.Fatal(err)
	}
}
func (g *gitNs) rm(p string) {
	g.t.Helper()
	if err := os.RemoveAll(filepath.Join(g.dir, filepath.FromSlash(p))); err != nil {
		g.t.Fatal(err)
	}
}
func (g *gitNs) get(fn http.HandlerFunc, query string, into any) {
	g.t.Helper()
	rec := httptest.NewRecorder()
	fn(rec, httptest.NewRequest(http.MethodGet, "/x?ns=alpha"+query, nil))
	if rec.Code != http.StatusOK {
		g.t.Fatalf("%d %s", rec.Code, rec.Body)
	}
	if err := json.Unmarshal(rec.Body.Bytes(), into); err != nil {
		g.t.Fatal(err)
	}
}
func (g *gitNs) deleted() []deletedNote {
	g.t.Helper()
	var out struct{ Notes []deletedNote }
	g.get(g.h.HandleDeleted, "", &out)
	return out.Notes
}
func (g *gitNs) names() []string {
	g.t.Helper()
	names := []string{}
	for _, n := range g.deleted() {
		names = append(names, n.Path)
	}
	return names
}
func (g *gitNs) at(n deletedNote) string {
	g.t.Helper()
	rec := httptest.NewRecorder()
	g.h.HandleNoteAt(rec, httptest.NewRequest(http.MethodGet, "/x?ns=alpha&path="+url.QueryEscape(n.Path)+"&ref="+n.Ref, nil))
	return rec.Body.String()
}

func TestDeleted_FindsANoteBeforeAndAfterTheSync(t *testing.T) {
	g := newGitNs(t)
	if got := g.names(); len(got) != 0 {
		t.Fatalf("a repository with no commit: %v", got)
	}
	g.write("Trips/Plan é.md", "old\n")
	g.sync()
	g.write("Trips/Plan é.md", "the plan\n")
	g.write("Keep.md", "keep\n")
	g.sync()
	g.rm("Trips")
	for _, when := range []string{"not synced", "synced"} {
		got := g.deleted()
		if len(got) != 1 || got[0].Path != "Trips/Plan é.md" {
			t.Fatalf("%s: %v", when, got)
		}
		if (got[0].UnixTS == 0) != (when == "not synced") {
			t.Errorf("%s: time %d", when, got[0].UnixTS)
		}
		if text := g.at(got[0]); text != "the plan\n" {
			t.Errorf("%s: the ref gives %q", when, text)
		}
		g.sync()
	}
	// Brought back: no longer deleted. Deleted again: once in the list, with
	// its last text.
	g.write("Trips/Plan é.md", "second life\n")
	if got := g.names(); len(got) != 0 {
		t.Errorf("a note that is there again is listed: %v", got)
	}
	g.sync()
	g.rm("Trips")
	g.sync()
	got := g.deleted()
	if len(got) != 1 || g.at(got[0]) != "second life\n" {
		t.Errorf("deleted twice: %v", got)
	}
}

func TestDeleted_LeavesOutWhatIsNotADeletedNote(t *testing.T) {
	g := newGitNs(t)
	g.write("Moved.md", "a text long enough to be recognised\n")
	g.write("MovedNow.md", "another text, moved before the sync\n")
	g.write("Room.md", "---\nmdnest-chat: true\ntitle: Room\n---\n\n#### ann · 2026-01-01T00:00:00Z\n\nhi\n")
	g.write("Report.page.md", "---\npage: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n---\n")
	g.write(".mdnest/comments/x.md", "private\n")
	g.write("photo.png", "PNG")
	g.write("Real.md", "real\n")
	if err := os.Symlink("Real.md", filepath.Join(g.dir, "Link.md")); err != nil {
		t.Fatal(err)
	}
	g.sync()
	g.git("mv", "Moved.md", "Elsewhere.md")
	g.sync()
	for _, p := range []string{"Room.md", "Report.page.md", ".mdnest", "photo.png", "Real.md", "Link.md"} {
		g.rm(p)
	}
	if err := os.Rename(filepath.Join(g.dir, "MovedNow.md"), filepath.Join(g.dir, "There.md")); err != nil {
		t.Fatal(err)
	}
	for _, when := range []string{"not synced", "synced"} {
		if got := g.names(); !slices.Equal(got, []string{"Real.md"}) {
			t.Errorf("%s: %v", when, got)
		}
		g.sync()
	}
}

func TestDeleted_IsBounded(t *testing.T) {
	g := newGitNs(t)
	for i := range deletedMaxNotes + 20 {
		g.write(fmt.Sprintf("n%03d.md", i), fmt.Sprintf("note %d\n", i))
	}
	g.sync()
	for i := range deletedMaxNotes + 20 {
		g.rm(fmt.Sprintf("n%03d.md", i))
	}
	g.sync()
	if got := g.names(); len(got) != deletedMaxNotes {
		t.Errorf("%d notes listed, want %d", len(got), deletedMaxNotes)
	}
	// Further back than the commits it reads: not listed, by design.
	for range deletedMaxCommits {
		g.git("commit", "-q", "--allow-empty", "-m", "x")
	}
	g.write("later.md", "x\n")
	g.sync()
	if got := g.names(); len(got) == 0 {
		// An empty commit does not touch the folder, so it is not counted.
		t.Errorf("empty commits pushed the deletions out")
	}
}

func TestDeletedAndUnsaved_ANamespaceInsideALargerRepository(t *testing.T) {
	root := t.TempDir()
	g := &gitNs{t: t, dir: root, h: NewHistoryHandler(root)}
	g.git("init", "-q")
	g.write("alpha/a.md", "a\n")
	g.write("beta/b.md", "b\n")
	g.sync()
	g.rm("alpha/a.md")
	g.rm("beta/b.md")
	g.write("alpha/new.md", "n\n")
	if got := g.names(); !slices.Equal(got, []string{"a.md"}) {
		t.Errorf("deleted: %v", got)
	}
	var u struct {
		Count int
		Paths []string
	}
	g.get(g.h.HandleUnsaved, "", &u)
	if u.Count != 1 || !slices.Equal(u.Paths, []string{"new.md"}) {
		t.Errorf("unsaved: %+v", u)
	}
}

func TestUnsaved_NamesTextThatIsInNoCommit(t *testing.T) {
	g := newGitNs(t)
	g.write(".gitignore", "ignored.md\n")
	g.write("Trips/saved.md", "s\n")
	g.write("Trips/changed.md", "one\n")
	g.write("Trips/staged.md", "one\n")
	g.write("Trips/gone.md", "one\n")
	g.write("Other/changed.md", "one\n")
	g.sync()
	g.write("Trips/changed.md", "two\n")
	g.write("Trips/staged.md", "two\n")
	g.git("add", "Trips/staged.md")
	g.write("Trips/new.md", "n\n")
	g.write("Trips/ignored.md", "i\n")
	g.write("Trips/.gitkeep", "")
	g.write("Other/changed.md", "two\n")
	g.rm("Trips/gone.md")
	index, _ := os.ReadFile(filepath.Join(g.dir, ".git/index"))
	var u struct {
		Count int
		Paths []string
	}
	g.get(g.h.HandleUnsaved, "&path=Trips", &u)
	slices.Sort(u.Paths)
	if want := []string{"Trips/changed.md", "Trips/ignored.md", "Trips/new.md", "Trips/staged.md"}; u.Count != 4 || !slices.Equal(u.Paths, want) {
		t.Errorf("%+v, want %v", u, want)
	}
	g.get(g.h.HandleUnsaved, "&path=Trips/saved.md", &u)
	if u.Count != 0 {
		t.Errorf("a saved note: %+v", u)
	}
	if after, _ := os.ReadFile(filepath.Join(g.dir, ".git/index")); string(after) != string(index) {
		t.Error("reading wrote the git index")
	}
}

func TestDeleted_AnUnreadableRepositoryIsAnError(t *testing.T) {
	g := newGitNs(t)
	g.write(".git/HEAD", "broken")
	rec := httptest.NewRecorder()
	g.h.HandleDeleted(rec, httptest.NewRequest(http.MethodGet, "/x?ns=alpha", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Errorf("%d %s", rec.Code, rec.Body)
	}
}

func TestDeletedAndUnsaved_WithoutHistoryAndOnAnAppReplica(t *testing.T) {
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "alpha"), 0o755)
	h := NewHistoryHandler(dir)
	for _, want := range []struct {
		name string
		fn   http.HandlerFunc
		code int
		body string
	}{
		{"deleted", h.HandleDeleted, http.StatusNotFound, "not configured"},
		// The app asks this before every delete: no history is an answer.
		{"unsaved", h.HandleUnsaved, http.StatusOK, "null"},
	} {
		rec := httptest.NewRecorder()
		want.fn(rec, httptest.NewRequest(http.MethodGet, "/x?ns=alpha&path=a.md", nil))
		if rec.Code != want.code || !strings.Contains(rec.Body.String(), want.body) {
			t.Errorf("no git, %s: %d %s", want.name, rec.Code, rec.Body)
		}
	}
	h.SetWriterProxy(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) }))
	for _, fn := range []http.HandlerFunc{h.HandleDeleted, h.HandleUnsaved} {
		rec := httptest.NewRecorder()
		fn(rec, httptest.NewRequest(http.MethodGet, "/x?ns=alpha&path=a.md", nil))
		if rec.Code != http.StatusTeapot {
			t.Errorf("not sent to the writer: %d", rec.Code)
		}
	}
}
