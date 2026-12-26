package handlers

import (
	"os"
	"path/filepath"
	"strings"
)

// PathSurvivesRebuild reports whether files under path outlive the container.
// The shared slide themes are the one switchable feature with app data of its
// own under NOTES_DIR. A container without a volume there keeps that data in
// its writable layer, and the next rebuild deletes it, so the switch asks this
// first. Outside a container, or when it cannot tell, the answer is yes.
func PathSurvivesRebuild(path string) bool {
	inContainer := false
	for _, marker := range []string{"/.dockerenv", "/run/.containerenv"} {
		if _, err := os.Stat(marker); err == nil {
			inContainer = true
		}
	}
	mounts, err := os.ReadFile("/proc/self/mountinfo")
	if !inContainer || err != nil {
		return true
	}
	return underMount(string(mounts), path)
}

// underMount says whether path is on a mount other than the container's root.
// The mount point is the fifth field of a mountinfo line.
func underMount(mountinfo, path string) bool {
	path = filepath.Clean(path)
	for _, line := range strings.Split(mountinfo, "\n") {
		f := strings.Fields(line)
		if len(f) < 5 || f[4] == "/" {
			continue
		}
		if path == f[4] || strings.HasPrefix(path, f[4]+"/") {
			return true
		}
	}
	return false
}
