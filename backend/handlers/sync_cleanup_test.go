package handlers

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// git commit, pull and fetch start git's own cleanup in the background by
// default. It moves and deletes object files, and it would still be at it after
// the round gave the lock back: the next round then lost commits.
func TestSyncLeavesNoGitCleanupBehind(t *testing.T) {
	notes, ns := syncLockRepo(t)
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	if err := os.WriteFile(filepath.Join(ns, "a.md"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runSync(t, notes)
	out, err := os.ReadFile(trace)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "--detach") {
		t.Fatalf("a cleanup was started in the background:\n%s", out)
	}
	if !strings.Contains(string(out), "maintenance run --auto") {
		t.Fatalf("the repository is never cleaned up:\n%s", out)
	}
}
