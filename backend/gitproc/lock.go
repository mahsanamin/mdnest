package gitproc

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// repoLockName is the lock file inside a repository's git directory. The
// git-sync service (git-sync/sync.sh and its Helm copy) takes the same lock on
// the same file, so the name is a contract between the two.
const repoLockName = "mdnest-sync.lock"

// ErrRepoBusy: somebody else held the repository for the whole wait.
var ErrRepoBusy = errors.New("another sync is working on this repository")

// ErrNoLocks: the volume has no file locks. Any other error (no permission, too
// many open files) says nothing about whether somebody holds the repository.
var ErrNoLocks = errors.New("this volume has no file locks")

// LockRepo waits until no other mdnest process is committing to, merging in or
// pushing the repository dir is in, and keeps it that way until unlock is
// called. git's own index.lock is not enough: it covers one git command, while
// a sync is several (add, commit, pull, push) that share one index file.
//
// The lock is flock(2), so it ends with the process that holds it and a crash
// leaves nothing to clean up. It returns ErrRepoBusy when ctx ends first, and
// ErrNoLocks when the volume has no file locks: then the Sync button may not
// write, because the service could be writing too.
func LockRepo(ctx context.Context, dir string) (unlock func(), err error) {
	cmd := Command(ctx, "rev-parse", "--absolute-git-dir")
	cmd.Dir = dir
	out, err := cmd.Output()
	if ctx.Err() != nil {
		return nil, ErrRepoBusy
	}
	if err != nil {
		return nil, fmt.Errorf("find the git directory of %s: %w", dir, err)
	}
	path := filepath.Join(strings.TrimSpace(string(out)), repoLockName)
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	for {
		got, err := tryLock(f)
		if err != nil {
			f.Close()
			return nil, fmt.Errorf("lock %s: %w", path, err)
		}
		if got {
			// Unlock before closing: a git helper still running may have
			// been forked with a copy of the descriptor.
			return func() { releaseLock(f); f.Close() }, nil
		}
		select {
		case <-ctx.Done():
			f.Close()
			return nil, ErrRepoBusy
		case <-time.After(100 * time.Millisecond):
		}
	}
}
