//go:build !unix

package gitproc

import "os"

// The git-sync service only exists in the Linux containers, so a build for
// another system has nobody to lock out.
func tryLock(*os.File) (bool, error) { return true, nil }

func releaseLock(*os.File) {}
