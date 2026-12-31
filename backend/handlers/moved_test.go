package handlers

import (
	"net/url"
	"os"
	"strconv"
	"testing"
	"time"
)

func held(text string) string { return contentETag([]byte(canonicalForETag(text))) }

// moved asks as a page does: the version it holds, and when it last saw the
// note at that path.
func (g *gitNs) moved(path, text string, seen time.Time) movedAnswer {
	g.t.Helper()
	var out movedAnswer
	g.get(g.h.HandleMoved, "&path="+url.QueryEscape(path)+"&etag="+url.QueryEscape(held(text))+
		"&age="+strconv.FormatInt(time.Since(seen).Milliseconds(), 10), &out)
	return out
}

// Commit times are whole seconds: what follows is in a later one.
func sighted() time.Time {
	time.Sleep(10 * time.Millisecond) // the server allows 1 ms of rounding
	at := time.Now()
	time.Sleep(1100 * time.Millisecond)
	return at
}

const movedText1 = "# Plan\n\none\ntwo\nthree\nfour\nfive\nsix\n"

func TestMoved_ARenameOnTheDiskAndThroughGit(t *testing.T) {
	g := newGitNs(t)
	g.write("Trips/Plan é.md", movedText1)
	g.write("Other.md", "other\n")
	g.sync()
	seen := sighted()
	if got := g.moved("Trips/Plan é.md", movedText1, seen); got.Path != "" {
		t.Fatalf("a note that is there has not moved: %+v", got)
	}

	// On the disk, not committed yet.
	if err := os.Rename(g.dir+"/Trips/Plan é.md", g.dir+"/Trips/Final.md"); err != nil {
		t.Fatal(err)
	}
	if got := g.moved("Trips/Plan é.md", movedText1, seen); got.Ns != "alpha" || got.Path != "Trips/Final.md" {
		t.Fatalf("not committed: %+v", got)
	}
	// git-sync committed it, and then it was renamed again.
	g.sync()
	if got := g.moved("Trips/Plan é.md", movedText1, seen); got.Path != "Trips/Final.md" {
		t.Fatalf("committed: %+v", got)
	}
	g.write("Archive/Final.md", movedText1)
	g.rm("Trips")
	g.sync()
	if got := g.moved("Trips/Plan é.md", movedText1, seen); got.Path != "Archive/Final.md" {
		t.Fatalf("renamed twice: %+v", got)
	}
	// Edited after the move: it may not be what the reader typed into.
	g.write("Archive/Final.md", movedText1+"seven\n")
	if got := g.moved("Trips/Plan é.md", movedText1, seen); got.Path != "" {
		t.Fatalf("edited after the move: %+v", got)
	}
}

func TestMoved_SavedSinceTheLastSyncThenRenamed(t *testing.T) {
	g := newGitNs(t)
	g.write("A.md", movedText1)
	g.sync()
	now := "something else entirely\n"
	seen := sighted()
	g.rm("A.md")
	g.write("B.md", now)
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("nothing says B is A: %+v", got)
	}
	// Nor when B holds the reader's text: an older file may hold it too.
	if got := g.moved("A.md", now, seen); got.Path != "" {
		t.Fatalf("by the text alone: %+v", got)
	}
}

func TestMoved_SaysNothingWhenItCannotKnow(t *testing.T) {
	g := newGitNs(t)
	g.write("Gone.md", movedText1)
	g.write("Two.md", "twin\n")
	g.sync()
	seen := sighted()
	g.rm("Gone.md")
	if got := g.moved("Gone.md", movedText1, seen); got.Path != "" {
		t.Fatalf("deleted: %+v", got)
	}
	g.rm("Two.md")
	g.write("x.md", "twin\n")
	g.write("y.md", "twin\n")
	if got := g.moved("Two.md", "twin\n", seen); got.Path != "" {
		t.Fatalf("two files could be it: %+v", got)
	}
}

// A name used again is another note, whatever happened under it before.
func TestMoved_ACommittedRenameOfAnEarlierNoteOfThatName(t *testing.T) {
	g := newGitNs(t)
	g.write("A.md", movedText1)
	g.sync()
	g.write("B.md", movedText1)
	g.rm("A.md")
	g.sync()
	seen := sighted()
	g.write("A.md", "a new note\n")
	g.rm("A.md")
	if got := g.moved("A.md", "a new note\n", seen); got.Path != "" {
		t.Fatalf("B was never this note: %+v", got)
	}
}

func TestMoved_ANewNoteWithTheSameTextIsNotARename(t *testing.T) {
	g := newGitNs(t)
	g.write("Empty.md", "")
	g.write("Meeting.md", movedText1)
	g.sync()
	seen := sighted()
	g.rm("Empty.md")
	g.rm("Meeting.md")
	g.write("Someone elses.md", "")
	g.write("From the template.md", movedText1)
	for path, text := range map[string]string{"Empty.md": "", "Never.md": "", "Meeting.md": movedText1, "Nowhere.md": movedText1} {
		if got := g.moved(path, text, seen); got.Path != "" {
			t.Fatalf("%s: %+v", path, got)
		}
	}
}

// No git at all: the server still knows what it moved itself.
func newPlainNs(t *testing.T) *gitNs {
	g := &gitNs{t: t, dir: t.TempDir() + "/alpha"}
	g.write("keep.md", "keep\n")
	g.h = NewHistoryHandler(g.dir + "/..")
	return g
}

// move does what /api/move does: the file, then the record of it.
func (g *gitNs) move(from, to string) {
	g.t.Helper()
	g.write(to, g.read(from))
	g.rm(from)
	g.h.NoteMoved("alpha", from, "alpha", to, "bo")
}

func (g *gitNs) read(rel string) string {
	g.t.Helper()
	data, err := os.ReadFile(g.dir + "/" + rel)
	if err != nil {
		g.t.Fatal(err)
	}
	return string(data)
}

func TestMoved_AMoveTheAppMade(t *testing.T) {
	g := newPlainNs(t)
	g.write("Old/Note.md", "text\n")
	seen := sighted()
	if got := g.moved("Old/Gone.md", "text\n", seen); got.Path != "" {
		t.Fatalf("nothing moved it: %+v", got)
	}
	g.write("New/Note.md", "text\n")
	g.rm("Old")
	g.h.NoteMoved("alpha", "Old", "alpha", "New", "bo")
	if got := g.moved("Old/Note.md", "text\n", seen); got.Path != "New/Note.md" || got.By != "bo" {
		t.Fatalf("a moved folder: %+v", got)
	}
	// Saved after the move: it may not be what the reader typed into.
	g.write("New/Note.md", "text\nmore\n")
	if got := g.moved("Old/Note.md", "text\n", seen); got.Path != "" {
		t.Fatalf("edited since: %+v", got)
	}
}

func TestMoved_ANameTheAppSawBefore(t *testing.T) {
	g := newPlainNs(t)
	g.write("Untitled.md", "trip plan\n")
	g.move("Untitled.md", "Trip.md")
	seen := sighted()
	g.write("Untitled.md", "secret\n")
	g.rm("Untitled.md")
	if got := g.moved("Untitled.md", "secret\n", seen); got.Path != "" {
		t.Fatalf("a deleted note is not where an earlier one went: %+v", got)
	}
	g.write("Untitled.md", "budget\n")
	g.move("Untitled.md", "Budget.md")
	if got := g.moved("Untitled.md", "budget\n", seen); got.Path != "Budget.md" {
		t.Fatalf("the later note's own move: %+v", got)
	}
}

func TestMoved_TheNewPlaceHoldsOtherText(t *testing.T) {
	// git: renamed and edited, a new note from the same template, deleted,
	// and only then committed.
	g := newGitNs(t)
	g.write("Meeting.md", movedText1)
	g.sync()
	g.rm("Meeting.md")
	g.write("Q3 budget.md", movedText1+"figures\n")
	g.write("Meeting.md", movedText1)
	seen := sighted()
	g.rm("Meeting.md")
	g.sync()
	if got := g.moved("Meeting.md", movedText1, seen); got.Path != "" {
		t.Fatalf("git: %+v", got)
	}
	// The app: what it moved is gone, and something else has its new name.
	a := newPlainNs(t)
	a.write("A.md", movedText1)
	at := sighted()
	a.move("A.md", "B.md")
	a.rm("B.md")
	a.write("B.md", "unrelated\n")
	if got := a.moved("A.md", movedText1, at); got.Path != "" {
		t.Fatalf("app: %+v", got)
	}
}

func TestMoved_AnOlderFileWithTheSameTextIsNotTheNote(t *testing.T) {
	g := newGitNs(t)
	g.write("Draft.md", movedText1)
	g.write("Same.md", movedText1)
	g.write("Edited.md", "edited\n")
	old := time.Now().Add(-time.Hour)
	for _, f := range []string{"Same.md", "Edited.md"} {
		if err := os.Chtimes(g.dir+"/"+f, old, old); err != nil {
			t.Fatal(err)
		}
	}
	g.git("add", "Draft.md")
	g.git("commit", "-q", "-m", "draft")
	seen := sighted()
	g.rm("Draft.md")
	for _, text := range []string{movedText1, "edited\n"} {
		if got := g.moved("Draft.md", text, seen); got.Path != "" {
			t.Fatalf("%q: %+v", text, got)
		}
	}
}

// The same text under the old name, seen after the rename: another note.
func TestMoved_ACommitFromBeforeTheSighting(t *testing.T) {
	// Commits well before the sighting, whatever the clock does in between.
	t.Setenv("GIT_COMMITTER_DATE", strconv.FormatInt(time.Now().Add(-time.Hour).Unix(), 10)+" +0000")
	g := newGitNs(t)
	g.write("A.md", movedText1)
	g.sync()
	g.write("B.md", movedText1)
	g.rm("A.md")
	g.sync()
	g.write("A.md", movedText1)
	seen := sighted()
	g.rm("A.md")
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_AnEmptyNoteIsNeverFollowed(t *testing.T) {
	g := newPlainNs(t)
	g.write("Untitled.md", "")
	seen := sighted()
	g.move("Untitled.md", "Trip.md")
	if got := g.moved("Untitled.md", "", seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_AHugeAgeDoesNotWrapRound(t *testing.T) {
	g := newPlainNs(t)
	g.write("A.md", movedText1)
	g.move("A.md", "B.md")
	time.Sleep(1100 * time.Millisecond)
	var got movedAnswer
	g.get(g.h.HandleMoved, "&path=A.md&age=18446744074000&etag="+url.QueryEscape(held(movedText1)), &got)
	if got.Path != "B.md" {
		t.Fatalf("seen long before the move: %+v", got)
	}
}

// git renamed another version of the name: the new place holding the reader's
// text now does not make it the reader's note.
func TestMoved_TheFirstRenameIsOfTheReadersVersion(t *testing.T) {
	g := newGitNs(t)
	g.write("A.md", "another version\n")
	g.sync()
	seen := sighted()
	g.rm("A.md")
	g.write("B.md", "another version\n")
	g.sync()
	g.write("B.md", movedText1)
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_ADeleteEndsTheChain(t *testing.T) {
	g := newGitNs(t)
	g.write("A.md", movedText1)
	g.sync()
	seen := sighted()
	g.rm("A.md")
	g.sync()
	g.write("A.md", movedText1)
	g.sync()
	g.write("B.md", movedText1)
	g.rm("A.md")
	g.sync()
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_TwoFilesThatAreTheTrackedOne(t *testing.T) {
	g := newGitNs(t)
	g.write("A.md", movedText1)
	g.sync()
	seen := sighted()
	st, err := os.Stat(g.dir + "/A.md")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(g.dir+"/A.md", g.dir+"/B.md"); err != nil {
		t.Fatal(err)
	}
	g.write("C.md", movedText1)
	if err := os.Chtimes(g.dir+"/C.md", st.ModTime(), st.ModTime()); err != nil {
		t.Fatal(err)
	}
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("either could be it: %+v", got)
	}
}

func TestMoved_AnAgeBelowZeroAsksNothing(t *testing.T) {
	g := newGitNs(t)
	g.write("A.md", movedText1)
	g.sync()
	if err := os.Rename(g.dir+"/A.md", g.dir+"/B.md"); err != nil {
		t.Fatal(err)
	}
	var got movedAnswer
	g.get(g.h.HandleMoved, "&path=A.md&age=-1&etag="+url.QueryEscape(held(movedText1)), &got)
	if got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_ANoteThatIsThereHasNotMoved(t *testing.T) {
	g := newPlainNs(t)
	g.write("A.md", movedText1)
	seen := sighted()
	g.move("A.md", "B.md")
	g.write("A.md", "a new note\n")
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

// A moved folder takes what is in it, not a name that only starts like it.
func TestMoved_AFolderMoveIsNotOfItsNeighbours(t *testing.T) {
	g := newPlainNs(t)
	g.write("Old.md", movedText1)
	g.write("Newer.md", "x\n")
	seen := sighted()
	g.h.NoteMoved("alpha", "Ol", "alpha", "Newer", "bo")
	g.rm("Old.md")
	g.write("Newerd.md", movedText1)
	if got := g.moved("Old.md", movedText1, seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_AMoveInAnotherWorkspaceIsNotThisOne(t *testing.T) {
	g := newPlainNs(t)
	g.write("A.md", movedText1)
	seen := sighted()
	g.rm("A.md")
	g.write("B.md", movedText1)
	g.h.NoteMoved("beta", "A.md", "alpha", "B.md", "bo")
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_ANewPlaceThatIsNotANoteIsNotNamed(t *testing.T) {
	g := newPlainNs(t)
	g.write("A.md", movedText1)
	seen := sighted()
	g.move("A.md", "A.bin")
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("%+v", got)
	}
}

func TestMoved_OnlyTheLastThousandMovesAreRemembered(t *testing.T) {
	g := newPlainNs(t)
	g.write("A.md", movedText1)
	seen := sighted()
	g.move("A.md", "B.md")
	for i := 1; i < movedRemembered; i++ {
		g.h.NoteMoved("alpha", "x"+strconv.Itoa(i), "alpha", "y", "bo")
	}
	if got := g.moved("A.md", movedText1, seen); got.Path != "B.md" {
		t.Fatalf("still within the bound: %+v", got)
	}
	g.h.NoteMoved("alpha", "one more", "alpha", "y", "bo")
	if got := g.moved("A.md", movedText1, seen); got.Path != "" {
		t.Fatalf("past the bound: %+v", got)
	}
}
