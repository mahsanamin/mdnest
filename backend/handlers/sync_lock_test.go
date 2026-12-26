package handlers

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/mdnest/mdnest/backend/gitproc"
)

func syncLockRepo(t *testing.T) (notes, ns string) {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	notes = t.TempDir()
	ns = filepath.Join(notes, "work")
	if err := os.MkdirAll(ns, 0o755); err != nil {
		t.Fatal(err)
	}
	gitT(t, ns, "init", "-q", "-b", "main")
	gitT(t, ns, "config", "user.name", "t")
	gitT(t, ns, "config", "user.email", "t@t")
	if err := os.WriteFile(filepath.Join(ns, "a.md"), []byte("one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitT(t, ns, "add", "-A")
	gitT(t, ns, "commit", "-q", "-m", "first")
	return notes, ns
}

func head(t *testing.T, dir string) string {
	t.Helper()
	out, err := gitCmd(dir, "rev-parse", "HEAD")
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// While the git-sync service holds the repository, a press of Sync waits, and
// when the service does not finish in time it writes nothing and says so.
func TestSyncKeepsOutOfTheServicesWay(t *testing.T) {
	notes, ns := syncLockRepo(t)
	old := syncLockWait
	syncLockWait = 300 * time.Millisecond
	t.Cleanup(func() { syncLockWait = old })

	unlock, err := gitproc.LockRepo(context.Background(), ns)
	if err != nil {
		t.Fatal(err)
	}
	before := head(t, ns)
	if err := os.WriteFile(filepath.Join(ns, "a.md"), []byte("two\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	m := runSync(t, notes)
	if got := head(t, ns); got != before {
		t.Fatalf("Sync committed while the service held the repository: %s", m["git"])
	}
	if m["syncBusy"] != "true" || m["syncError"] != "" {
		t.Fatalf("a busy repository must be reported as busy, not as an error: %v", m)
	}

	// The service finishes while the next press waits.
	syncLockWait = 10 * time.Second
	time.AfterFunc(300*time.Millisecond, unlock)
	m = runSync(t, notes)
	if got := head(t, ns); got == before || m["syncBusy"] != "" {
		t.Fatalf("Sync did not go on once the service was done: %v", m)
	}
}

// The service takes the lock with flock(1) on a file it names itself, so the
// two sides must agree on the file. Runs only where that tool exists.
func TestSyncLockIsTheServicesLock(t *testing.T) {
	if _, err := exec.LookPath("flock"); err != nil {
		t.Skip("flock not installed")
	}
	_, ns := syncLockRepo(t)
	script, err := os.ReadFile("../../git-sync/sync.sh")
	if err != nil {
		t.Skip("git-sync/sync.sh is not in this checkout")
	}
	if !strings.Contains(string(script), "/mdnest-sync.lock") {
		t.Fatal("sync.sh does not name the lock file the backend uses")
	}
	unlock, err := gitproc.LockRepo(context.Background(), ns)
	if err != nil {
		t.Fatal(err)
	}
	lock := filepath.Join(ns, ".git", "mdnest-sync.lock")
	if exec.Command("flock", "-n", lock, "true").Run() == nil {
		t.Fatal("flock(1) got the lock the backend holds")
	}
	unlock()
	if err := exec.Command("flock", "-n", lock, "true").Run(); err != nil {
		t.Fatalf("the lock was not given back: %v", err)
	}
}
