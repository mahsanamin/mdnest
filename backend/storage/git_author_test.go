package storage

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// STORAGE_BACKEND=git with the generated .env and no author chosen: git is
// handed an empty GIT_AUTHOR_NAME, which it refuses to commit with.
func TestGitStorage_CommitsWithNoAuthorName(t *testing.T) {
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git not installed")
	}
	for _, k := range []string{"GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"} {
		t.Setenv(k, "")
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
	if err := g.WriteFile(ctx, "team", "hello.md", []byte("hi")); err != nil {
		t.Fatal(err)
	}
	if err := c.Flush(ctx); err != nil {
		t.Fatalf("flush: %v", err)
	}
	if who := gitOut(t, filepath.Join(root, "team"), "log", "-1", "--format=%an <%ae>"); who != "mdnest <mdnest@localhost>\n" {
		t.Fatalf("committed as %q", who)
	}
}
