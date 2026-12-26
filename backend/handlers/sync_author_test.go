package handlers

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The generated .env sets the git author to an empty string when nobody chose
// one. git refuses to commit with that, and the button did not say so.
func TestSyncCommitsWithNoAuthorName(t *testing.T) {
	notes, ns := syncLockRepo(t)
	for _, k := range []string{"GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(k, "")
	}
	gitT(t, ns, "config", "--unset", "user.name")
	gitT(t, ns, "config", "--unset", "user.email")
	before := head(t, ns)
	if err := os.WriteFile(filepath.Join(ns, "a.md"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := runSync(t, notes)
	if head(t, ns) == before {
		t.Fatalf("nothing was committed: %v", m)
	}
	if who, _ := gitCmd(ns, "log", "-1", "--format=%an <%ae> %cn"); who != "mdnest <mdnest@localhost> mdnest" {
		t.Fatalf("committed as %q", who)
	}
}

// A git killed in the middle leaves index.lock behind, and then "git add"
// fails every time. That looked like having nothing to commit.
func TestSyncReportsFilesItCouldNotAdd(t *testing.T) {
	notes, ns := syncLockRepo(t)
	if err := os.WriteFile(filepath.Join(ns, ".git", "index.lock"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ns, "a.md"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if m := runSync(t, notes); !strings.Contains(m["syncError"], "commit failed: fatal: Unable to create") {
		t.Fatalf("a failed git add was not reported: %v", m)
	}
}

func TestSyncReportsACommitGitRefused(t *testing.T) {
	notes, ns := syncLockRepo(t)
	hook := "#!/bin/sh\necho some advice\necho fatal: refused by the test\nexit 1\n"
	if err := os.WriteFile(filepath.Join(ns, ".git", "hooks", "pre-commit"), []byte(hook), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ns, "a.md"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if m := runSync(t, notes); !strings.Contains(m["syncError"], "commit failed: fatal: refused by the test") {
		t.Fatalf("a refused commit was not reported: %v", m)
	}
}
