package storage

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The same as for the Sync button (handlers/sync_cleanup_test.go): git's own
// cleanup runs inside the round, never in the background after it.
func TestGitStorage_LeavesNoGitCleanupBehind(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	ctx := context.Background()
	root := t.TempDir()
	c := NewIntervalCommitter(root, time.Hour, time.Hour, "", "", remoteConfig{})
	defer c.Close()
	g, err := NewGitStorage(root, c)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(root, "team"), 0o755); err != nil {
		t.Fatal(err)
	}
	trace := filepath.Join(t.TempDir(), "trace")
	t.Setenv("GIT_TRACE", trace)
	if err := g.WriteFile(ctx, "team", "hello.md", []byte("one")); err != nil {
		t.Fatal(err)
	}
	if err := c.Flush(ctx); err != nil {
		t.Fatal(err)
	}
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
