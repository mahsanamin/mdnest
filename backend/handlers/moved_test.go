package handlers

import (
	"net/url"
	"testing"
)

func (g *gitNs) moved(path, etag string) movedAnswer {
	g.t.Helper()
	var out movedAnswer
	g.get(g.h.HandleMoved, "&path="+url.QueryEscape(path)+"&etag="+url.QueryEscape(etag), &out)
	return out
}

const movedText1 = "# Plan\n\none\ntwo\nthree\nfour\nfive\nsix\n"

func TestMoved_ARenameOnTheDiskAndThroughGit(t *testing.T) {
	g := newGitNs(t)
	g.write("Trips/Plan é.md", movedText1)
	g.write("Other.md", "other\n")
	g.sync()
	if got := g.moved("Trips/Plan é.md", ""); got.Path != "" {
		t.Fatalf("a note that is there has not moved: %+v", got)
	}

	// On the disk, not committed yet.
	g.git("mv", "Trips/Plan é.md", "Trips/Final.md")
	g.git("reset", "-q")
	if got := g.moved("Trips/Plan é.md", ""); got.Ns != "alpha" || got.Path != "Trips/Final.md" {
		t.Fatalf("not committed: %+v", got)
	}
	// git-sync committed it, with an edit, and then it was renamed again.
	g.write("Trips/Final.md", movedText1+"seven\n")
	g.sync()
	if got := g.moved("Trips/Plan é.md", ""); got.Path != "Trips/Final.md" {
		t.Fatalf("committed: %+v", got)
	}
	g.write("Archive/Final.md", movedText1+"seven\n")
	g.rm("Trips")
	g.sync()
	if got := g.moved("Trips/Plan é.md", ""); got.Path != "Archive/Final.md" {
		t.Fatalf("renamed twice: %+v", got)
	}
}

func TestMoved_SavedSinceTheLastSyncThenRenamed(t *testing.T) {
	g := newGitNs(t)
	g.write("A.md", movedText1)
	g.sync()
	now := "something else entirely\n"
	g.rm("A.md")
	g.write("B.md", now)
	if got := g.moved("A.md", ""); got.Path != "" {
		t.Fatalf("nothing says B is A: %+v", got)
	}
	// The reader holds the text that is now in B.
	if got := g.moved("A.md", contentETag([]byte(canonicalForETag(now)))); got.Path != "B.md" {
		t.Fatalf("by the version the reader has: %+v", got)
	}
}

func TestMoved_SaysNothingWhenItCannotKnow(t *testing.T) {
	g := newGitNs(t)
	g.write("Gone.md", movedText1)
	g.write("Two.md", "twin\n")
	g.sync()
	g.rm("Gone.md")
	if got := g.moved("Gone.md", ""); got.Path != "" {
		t.Fatalf("deleted: %+v", got)
	}
	g.rm("Two.md")
	g.write("x.md", "twin\n")
	g.write("y.md", "twin\n")
	if got := g.moved("Two.md", ""); got.Path != "" {
		t.Fatalf("two files could be it: %+v", got)
	}
}

func TestMoved_AMoveTheAppMade(t *testing.T) {
	// No git at all: the server still knows what it moved itself.
	g := &gitNs{t: t, dir: t.TempDir() + "/alpha"}
	g.write("New/Note.md", "text\n")
	g.h = NewHistoryHandler(g.dir + "/..")
	if got := g.moved("Old/Note.md", ""); got.Path != "" {
		t.Fatalf("before the move is known: %+v", got)
	}
	g.h.NoteMoved("alpha", "Old", "alpha", "New", "bo")
	if got := g.moved("Old/Note.md", ""); got.Path != "New/Note.md" || got.By != "bo" {
		t.Fatalf("a moved folder: %+v", got)
	}
}
