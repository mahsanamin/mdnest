// Package gitproc builds git commands that talk to a remote, so that a stalled
// remote cannot block the caller forever.
package gitproc

import (
	"context"
	"fmt"
	"os/exec"
	"time"
)

// waitDelay bounds how long Wait keeps reading output pipes after git exits or
// is killed, in case a helper outlived it while still holding them.
const waitDelay = 5 * time.Second

// Command is exec.CommandContext("git", args...) for network operations. When
// ctx ends, the whole process group is killed, not just git: the transport
// helpers git spawns (git-remote-https, ssh) hold the socket and git's output
// pipes, and would otherwise keep Wait (and the caller) blocked forever.
//
// It never starts git's own cleanup, see CleanUp.
func Command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, "git", append([]string{"-c", "maintenance.auto=false"}, args...)...)
	killProcessGroupOnCancel(cmd)
	cmd.WaitDelay = waitDelay
	return cmd
}

// cleanUpTimeout: a cleanup that takes longer is stopped and tried again after
// the next round. git leaves the repository usable when that happens.
const cleanUpTimeout = 2 * time.Minute

// CleanUp lets git pack its object files when enough of them piled up; most
// calls do nothing. By default commit, merge and fetch start this by themselves
// and leave it running in the background, where it moves and deletes files after
// the caller gave LockRepo back: with the next round writing at that moment, git
// lost commits. So Command turns that off, and whoever holds the lock calls this
// at the end of the round. dir is the repository. A failure costs disk space
// only, so callers log it and go on.
func CleanUp(ctx context.Context, dir string) error {
	ctx, cancel := context.WithTimeout(ctx, cleanUpTimeout)
	defer cancel()
	cmd := Command(ctx, "-c", "maintenance.autoDetach=false", "-c", "gc.autoDetach=false",
		"maintenance", "run", "--auto", "--quiet")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("git maintenance in %s: %w: %s", dir, err, out)
	}
	return nil
}
