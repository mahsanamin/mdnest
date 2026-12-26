package storage

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/gitproc"
)

// While the Sync button works in a repository, the backend's own commit keeps
// out of it, and the change is committed once the button is done.
func TestGitStorage_WaitsForTheSyncButton(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	old := repoLockWait
	repoLockWait = 300 * time.Millisecond
	t.Cleanup(func() { repoLockWait = old })

	ctx := context.Background()
	root := t.TempDir()
	dir := filepath.Join(root, "team")
	c := NewIntervalCommitter(root, time.Hour, time.Hour, "", "", remoteConfig{})
	defer c.Close()
	g, err := NewGitStorage(root, c)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(text string) {
		t.Helper()
		if err := g.WriteFile(ctx, "team", "hello.md", []byte(text)); err != nil {
			t.Fatal(err)
		}
	}
	commits := func() string {
		return strings.TrimSpace(gitOut(t, dir, "rev-list", "--count", "HEAD"))
	}
	write("one")
	if err := c.Flush(ctx); err != nil {
		t.Fatal(err)
	}

	unlock, err := gitproc.LockRepo(ctx, dir) // the button, mid-round
	if err != nil {
		t.Fatal(err)
	}
	write("two")
	err = c.Flush(ctx)
	during := commits()
	unlock()
	if during != "1" {
		t.Fatalf("committed while the button held the repository: %s commits", during)
	}
	if !errors.Is(err, gitproc.ErrRepoBusy) {
		t.Fatalf("flush: %v", err)
	}
	if err := c.flushDue(ctx, time.Now()); err != nil { // still due
		t.Fatal(err)
	}
	if n := commits(); n != "2" {
		t.Fatalf("after the button: %s commits, want 2", n)
	}

	// The lock cannot even be asked for (here: its path is a folder): that is
	// not "nobody holds it".
	lock := filepath.Join(dir, ".git", "mdnest-sync.lock")
	if err := os.Remove(lock); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(lock, 0o755); err != nil {
		t.Fatal(err)
	}
	write("three")
	if err := c.Flush(ctx); err == nil || commits() != "2" {
		t.Fatalf("committed without knowing who holds the repository: %v, %s commits", err, commits())
	}
}
