package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/mdnest/mdnest/backend/gitproc"
	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/store"
)

// SyncHandler handles git pull and cache refresh for namespaces.
type SyncHandler struct {
	notesDir        string
	invalidateCache func(ns string)
	// nsAdminStore is consulted to allow namespace-scoped admins to sync
	// only the namespaces they administer. Nil in single-user mode.
	nsAdminStore store.NamespaceAdminStore
}

// NewSyncHandler creates a new sync handler. nsAdminStore may be nil in
// single-user mode — sync auth in that case is left entirely to the
// caller (no user context, full access).
func NewSyncHandler(notesDir string, invalidateCache func(string), nsAdminStore store.NamespaceAdminStore) *SyncHandler {
	return &SyncHandler{notesDir: notesDir, invalidateCache: invalidateCache, nsAdminStore: nsAdminStore}
}

// callerCanSync returns true if the request's user is allowed to sync the
// given namespace: superadmins always; namespace admins only on their
// own namespaces; collaborators never (they should never reach here —
// the outer route gate is RequireAdmin).
func (h *SyncHandler) callerCanSync(r *http.Request, ns string) bool {
	uc := middleware.UserFromContext(r.Context())
	if uc == nil {
		return true // single-user mode
	}
	if uc.Role == "superadmin" {
		return true
	}
	if uc.Role == "admin" && h.nsAdminStore != nil && ns != "" {
		ok, _ := h.nsAdminStore.IsAdminOf(uc.ID, ns)
		return ok
	}
	return false
}

type syncStatusResponse struct {
	IsGitRepo  bool   `json:"isGitRepo"`
	HasRemote  bool   `json:"hasRemote"`
	RemoteURL  string `json:"remoteUrl,omitempty"`
	Branch     string `json:"branch,omitempty"`
	LastCommit string `json:"lastCommit,omitempty"` // date of last commit
	HasSSHKey  bool   `json:"hasSSHKey"`
	// Daemon health — read from the git-sync daemon's self-reported
	// .mdnest-sync-status.json. Lets the UI surface a broken background sync
	// (stuck / diverged / push rejected) that the last-commit date alone hides.
	DaemonState   string `json:"daemonState,omitempty"` // "ok" | "error" | "local-only"
	DaemonMessage string `json:"daemonMessage,omitempty"`
	DaemonUpdated string `json:"daemonUpdated,omitempty"`
	Behind        int    `json:"behind"`
	Ahead         int    `json:"ahead"`
}

// daemonSyncStatus mirrors the JSON the git-sync daemon writes per namespace
// to .mdnest-sync-status.json (git-excluded).
type daemonSyncStatus struct {
	State   string `json:"state"`
	Message string `json:"message"`
	Ahead   int    `json:"ahead"`
	Behind  int    `json:"behind"`
	Updated string `json:"updated"`
}

// HandleSyncStatus handles GET /api/admin/sync-status?ns=<namespace>.
// Returns git repo status without pulling.
func (h *SyncHandler) HandleSyncStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}

	ns := r.URL.Query().Get("ns")
	if ns == "" {
		http.Error(w, `{"error":"ns parameter is required"}`, http.StatusBadRequest)
		return
	}

	if strings.Contains(ns, "/") || strings.Contains(ns, "..") || strings.HasPrefix(ns, ".") {
		http.Error(w, `{"error":"invalid namespace"}`, http.StatusBadRequest)
		return
	}

	nsDir := filepath.Join(h.notesDir, ns)
	info, err := os.Stat(nsDir)
	if err != nil || !info.IsDir() {
		http.Error(w, `{"error":"namespace not found"}`, http.StatusNotFound)
		return
	}

	resp := syncStatusResponse{}
	gitDir := findGitDir(nsDir)

	if gitDir != "" {
		resp.IsGitRepo = true

		// Get remote URL
		if out, err := gitCmd(gitDir, "remote", "get-url", "origin"); err == nil {
			resp.RemoteURL = redactRemoteURL(out)
			resp.HasRemote = true
		}

		// Get branch
		if out, err := gitCmd(gitDir, "rev-parse", "--abbrev-ref", "HEAD"); err == nil {
			resp.Branch = out
		}

		// Get last commit date
		if out, err := gitCmd(gitDir, "log", "-1", "--format=%ci"); err == nil {
			resp.LastCommit = out
		}

		// Check SSH key — same resolution chain as gitSSHEnv
		if _, err := os.Stat("/keys/" + ns); err == nil {
			resp.HasSSHKey = true
		} else if _, err := os.Stat("/keys/default"); err == nil {
			resp.HasSSHKey = true
		} else if _, err := os.Stat("/root/.ssh/deploy_key"); err == nil {
			resp.HasSSHKey = true
		}
	}

	// Overlay the git-sync daemon's self-reported health, if it has written one.
	// The file is git-excluded, so it reflects the live background sync (stuck /
	// diverged / push rejected) rather than a commit — surfacing failures the
	// last-commit date alone would hide.
	if raw, err := os.ReadFile(filepath.Join(nsDir, ".mdnest-sync-status.json")); err == nil {
		var ds daemonSyncStatus
		if json.Unmarshal(raw, &ds) == nil {
			resp.DaemonState = ds.State
			resp.DaemonMessage = ds.Message
			resp.DaemonUpdated = ds.Updated
			resp.Ahead = ds.Ahead
			resp.Behind = ds.Behind
		}
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(resp)
}

// HandleSync handles POST /api/admin/sync?ns=<namespace>.
func (h *SyncHandler) HandleSync(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}

	ns := r.URL.Query().Get("ns")
	if ns == "" {
		http.Error(w, `{"error":"ns parameter is required"}`, http.StatusBadRequest)
		return
	}

	if strings.Contains(ns, "/") || strings.Contains(ns, "..") || strings.HasPrefix(ns, ".") {
		http.Error(w, `{"error":"invalid namespace"}`, http.StatusBadRequest)
		return
	}

	if !h.callerCanSync(r, ns) {
		http.Error(w, `{"error":"you don't admin that namespace"}`, http.StatusForbidden)
		return
	}

	nsDir := filepath.Join(h.notesDir, ns)
	info, err := os.Stat(nsDir)
	if err != nil || !info.IsDir() {
		http.Error(w, `{"error":"namespace not found"}`, http.StatusNotFound)
		return
	}

	gitOutput := ""
	lastCommit := ""
	// syncError: the pull or push failed. The request itself still answers
	// 200 (the commit may have worked), so the app needs this to say so;
	// before it, a failed manual Sync looked like one that had nothing to do.
	syncError := ""
	syncBusy := false

	gitDir := findGitDir(nsDir)
	if gitDir != "" {
		// The git-sync service commits to this repository too. Without the
		// lock the two shared one index file, and one of their commits could
		// record every note as deleted.
		ctx, cancel := context.WithTimeout(r.Context(), syncLockWait)
		unlock, err := gitproc.LockRepo(ctx, gitDir)
		cancel()
		if err != nil {
			log.Printf("sync [%s]: %v", ns, err)
			gitDir = ""
			if errors.Is(err, gitproc.ErrRepoBusy) {
				syncBusy = true
			} else {
				syncError = "could not lock the repository: " + firstLine(err.Error())
			}
		} else {
			defer unlock()
		}
	}
	if gitDir != "" {
		sshEnv := gitSSHEnv(ns)

		// Fix SSH host aliases (users configure git with ~/.ssh/config aliases
		// on the host, but the container doesn't have that config)
		fixRemoteURL(gitDir, ns)

		// 1. Commit any pending changes
		if out, err := gitRunIn(gitDir, nil, "add", "-A"); err != nil {
			// Without this it looks like there was nothing to commit.
			log.Printf("git add failed for %s: %s", ns, out)
			syncError = "commit failed: " + gitReason(out)
		}
		if _, err := gitRunIn(gitDir, nil, "diff", "--cached", "--quiet"); err != nil {
			// There are staged changes — commit them
			ident := gitproc.CommitEnv(r.Context(), gitDir, "mdnest", "mdnest@localhost")
			out, err := gitRunIn(gitDir, ident, "commit", "-m", "mdnest sync")
			if err != nil {
				syncError = "commit failed: " + gitReason(out)
			}
			if out != "" {
				gitOutput += out + "\n"
			}
			log.Printf("git commit for %s: %s", ns, out)
		}

		// 2. Pull
		pullOut, err := gitRunIn(gitDir, sshEnv, "pull", "--ff-only")
		if err != nil {
			log.Printf("git pull failed for %s: %s", ns, pullOut)
			gitOutput += "pull: " + pullOut + "\n"
			if syncError == "" {
				syncError = "pull failed: " + firstLine(pullOut)
			}
		} else {
			log.Printf("git pull for %s: %s", ns, pullOut)
			gitOutput += pullOut + "\n"
		}

		// 3. Push
		pushOut, err := gitRunIn(gitDir, sshEnv, "push")
		if err != nil {
			log.Printf("git push failed for %s: %s", ns, pushOut)
			gitOutput += "push failed: " + pushOut
			if syncError == "" {
				syncError = "push failed: " + firstLine(pushOut)
			}
		} else if pushOut != "" {
			log.Printf("git push for %s: %s", ns, pushOut)
			gitOutput += pushOut
		}

		gitOutput = strings.TrimSpace(gitOutput)

		if err := gitproc.CleanUp(context.Background(), gitDir); err != nil {
			log.Printf("sync [%s]: %v", ns, err)
		}

		// Get last commit date
		if out, err := gitCmd(gitDir, "log", "-1", "--format=%ci"); err == nil {
			lastCommit = out
		}
	}

	if h.invalidateCache != nil {
		h.invalidateCache(ns)
	}

	w.Header().Set("Content-Type", "application/json")
	resp := map[string]string{
		"status":     "ok",
		"git":        gitOutput,
		"lastCommit": lastCommit,
		"syncError":  syncError,
	}
	if syncBusy {
		// Nothing is wrong: the service is syncing this workspace right now.
		resp["syncBusy"] = "true"
	}
	json.NewEncoder(w).Encode(resp)
}

// syncLockWait is how long a press of Sync waits for the git-sync service to
// finish its round. A var so tests can shorten it.
var syncLockWait = 20 * time.Second

// firstLine is the first non-empty line of git's output, for a short message.
func firstLine(s string) string {
	for _, l := range strings.Split(s, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			return l
		}
	}
	return "no output"
}

// gitReason is the line that says why git refused: its "fatal:" line when there
// is one (advice comes before it), else the first line.
func gitReason(s string) string {
	for _, l := range strings.Split(s, "\n") {
		if l = strings.TrimSpace(l); strings.HasPrefix(l, "fatal:") {
			return l
		}
	}
	return firstLine(s)
}

// fixRemoteURL detects SSH host aliases in the remote URL and rewrites them
// to git@github.com:user/repo.git. Users configure git on the host with
// ~/.ssh/config aliases, but the Docker container doesn't have that config.
func fixRemoteURL(gitDir, ns string) {
	url, err := gitCmd(gitDir, "remote", "get-url", "origin")
	if err != nil || url == "" {
		return
	}
	// Skip HTTPS URLs
	if strings.HasPrefix(url, "http://") || strings.HasPrefix(url, "https://") {
		return
	}
	// Extract host — handle both "git@host:path" and "host:path"
	hostPart := url
	if idx := strings.Index(hostPart, "@"); idx >= 0 {
		hostPart = hostPart[idx+1:]
	}
	colonIdx := strings.Index(hostPart, ":")
	if colonIdx < 0 {
		return
	}
	host := hostPart[:colonIdx]
	// Known hosts — no fix needed
	switch host {
	case "github.com", "gitlab.com", "bitbucket.org":
		return
	}
	// Rewrite to github.com
	repoPath := hostPart[colonIdx+1:]
	newURL := "git@github.com:" + repoPath
	if _, err := gitRunIn(gitDir, nil, "remote", "set-url", "origin", newURL); err == nil {
		log.Printf("sync [%s]: rewrote remote URL from '%s' to '%s' (SSH alias '%s' doesn't work in Docker)", ns, url, newURL, host)
	}
}

// gitSSHEnv resolves the SSH key for a namespace using the same chain as git-sync:
// per-namespace key (/keys/<ns>) > shared key (/keys/default) > legacy single key (/root/.ssh/deploy_key)
func gitSSHEnv(ns string) []string {
	sshOpts := "-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/tmp/known_hosts -o LogLevel=QUIET"
	keyPath := ""

	// 1. Per-namespace key (matches git-sync/keys/<namespace>)
	if ns != "" {
		candidate := "/keys/" + ns
		if _, err := os.Stat(candidate); err == nil {
			keyPath = candidate
		}
	}
	// 2. Shared default key
	if keyPath == "" {
		if _, err := os.Stat("/keys/default"); err == nil {
			keyPath = "/keys/default"
		}
	}
	// 3. Legacy single key (from SSH_KEY_PATH mount)
	if keyPath == "" {
		if _, err := os.Stat("/root/.ssh/deploy_key"); err == nil {
			keyPath = "/root/.ssh/deploy_key"
		}
	}

	if keyPath != "" {
		return []string{
			"GIT_SSH_COMMAND=ssh -i " + keyPath + " " + sshOpts,
			"HOME=/root",
		}
	}
	return []string{"HOME=/root"}
}

// gitOpTimeout bounds every git subprocess run through gitRunIn/gitCmd. Pull
// and push here have no other deadline, so a stalled remote would otherwise
// hang the request goroutine, and its OS thread, forever. A var so tests can
// shorten it.
var gitOpTimeout = 2 * time.Minute

func gitRunIn(dir string, extraEnv []string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), gitOpTimeout)
	defer cancel()
	cmd := gitproc.Command(ctx, args...)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "HOME=/root")
	for _, e := range extraEnv {
		cmd.Env = append(cmd.Env, e)
	}
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func gitCmd(dir string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), gitOpTimeout)
	defer cancel()
	cmd := gitproc.Command(ctx, args...)
	cmd.Dir = dir
	out, err := cmd.Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

func findGitDir(dir string) string {
	for {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

// redactRemoteURL drops the userinfo of a URL-style remote. A remote written
// as https://user:token@host/... carries a credential in .git/config, and the
// status endpoint is readable by anyone with access to the namespace. An
// scp-style SSH remote (git@host:path) names a login, not a secret, and is
// kept as is.
func redactRemoteURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme == "" || u.Host == "" {
		if strings.Contains(raw, "://") {
			return "" // unparseable URL-style remote: show nothing rather than a secret
		}
		return raw
	}
	u.User = nil
	return u.String()
}
