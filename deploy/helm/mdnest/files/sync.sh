#!/bin/sh

SYNC_INTERVAL="${GIT_SYNC_INTERVAL:-600}"
KEYS_DIR="/keys"
SSH_OPTS="-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=/root/.ssh/known_hosts -o LogLevel=QUIET"
# A dead connection ends after about a minute instead of never: the lock below
# is held while it lasts. A slow one that still moves is left alone.
SSH_OPTS="$SSH_OPTS -o ConnectTimeout=30 -o ServerAliveInterval=15 -o ServerAliveCountMax=4"

# The generated .env sets these to nothing when nobody chose a name, and git
# refuses to commit with an empty one, whatever the repository's config says.
export GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-mdnest}"
export GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-mdnest@localhost}"
export GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-$GIT_AUTHOR_NAME}"
export GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-$GIT_AUTHOR_EMAIL}"

# Trust all mounted directories
git config --global safe.directory '*'

# git commit, merge and fetch start git's own cleanup in the background by
# default. It moves and deletes object files after the round gave the lock back,
# and with the next round writing at that moment, git lost commits. In the
# foreground it is part of the round.
git config --global maintenance.autoDetach false
git config --global gc.autoDetach false

echo "git-sync: starting sync loop (every ${SYNC_INTERVAL}s)"

# The line that says why git refused. Advice can come before it.
git_reason() {
  printf '%s\n' "$1" | grep -m1 '^fatal:' || printf '%s\n' "$1" | head -1
}

# Always a new commit, also when the last one is not pushed yet. Amending an
# unpushed sync commit dropped the text it held: a note restored to an older
# version while the push was failing lost what History had just shown.
commit_changes() {
  name="$1"
  TIMESTAMP=$(date -u '+%Y-%m-%d %H:%M:%S UTC')

  # Nothing added looks the same as nothing to commit, so write_status tells
  # the app. The round goes on: notes from elsewhere can still arrive.
  if ! ADD_OUT=$(git add -A 2>&1); then
    ADD_FAILED=$(git_reason "$ADD_OUT")
    echo "git-sync [$name]: commit failed: $ADD_FAILED"
  fi

  if git diff --cached --quiet; then
    [ -n "$ADD_FAILED" ] || echo "git-sync [$name]: nothing to commit at ${TIMESTAMP}"
    return
  fi

  if ! COMMIT_ERR=$(git commit -q -m "sync: ${TIMESTAMP}" 2>&1); then
    # The app shows this next to the workspace (write_status).
    REASON=$(git_reason "$COMMIT_ERR")
    echo "git-sync [$name]: commit failed: $REASON"
    write_status "$name" error "commit failed: $REASON"
    return 1
  fi
  echo "git-sync [$name]: committed at ${TIMESTAMP}"
}

resolve_conflicts() {
  name="$1"
  TIMESTAMP=$(date -u '+%Y-%m-%d %H:%M:%S UTC')
  CONFLICT_TAG=$(date -u '+%Y%m%d-%H%M%S')

  echo "git-sync [$name]: conflict detected, saving both versions..."

  git diff --name-only --diff-filter=U | while IFS= read -r file; do
    case "$file" in
      .mdnest/*|*/.mdnest/*)
        # Private app data is never a note to resolve in the editor. Keep a
        # complete remote file, without markers or extra .sync-conflict files.
        git checkout --theirs -- "$file" 2>/dev/null || git rm -f -- "$file"
        continue ;;
    esac
    if [ -f "$file" ]; then
      CONFLICT_COPY="${file}.sync-conflict-${CONFLICT_TAG}"
      if ! git show :2:"$file" > "$CONFLICT_COPY" 2>/dev/null; then
        echo "git-sync [$name]: WARNING — could not extract local version of $file, saving working tree copy (may contain conflict markers)"
        cp "$file" "$CONFLICT_COPY"
      fi
      echo "git-sync [$name]: saved local version as $CONFLICT_COPY"
      git checkout --theirs "$file"
    fi
  done

  git add -A
  git commit -m "sync: resolved conflict at ${TIMESTAMP} (local copies saved as .sync-conflict)"
  echo "git-sync [$name]: conflict resolved — local versions saved as .sync-conflict files"
}

pull_remote() {
  name="$1"

  # Skip if no remote configured
  if ! git remote | grep -q .; then
    echo "git-sync [$name]: no remote configured, skipping pull/push"
    return 1
  fi

  # Fresh repo — no upstream branch yet, skip pull (first push will create it)
  UPSTREAM=$(git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null)
  if [ -z "$UPSTREAM" ]; then
    echo "git-sync [$name]: no upstream branch yet, will push to create it"
    return 0
  fi

  # Refresh remote refs so HEAD..@{u} is accurate.
  if ! git fetch --quiet origin 2>/dev/null; then
    echo "git-sync [$name]: fetch failed, will retry next cycle"
    return 1
  fi

  BEHIND=$(git rev-list --count HEAD..@{u} 2>/dev/null || echo 0)
  if [ "$BEHIND" = "0" ]; then
    return 0   # nothing remote to integrate (may still be ahead → push)
  fi

  # A live-collab autosave can re-dirty the working tree right after
  # commit_changes ran, which makes `git merge` refuse to start ("would be
  # overwritten"). Stash those changes (tracked + untracked) so the merge
  # always proceeds, then re-apply them on top of the merged result.
  STASHED=0
  if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
    if git stash push -u -m "git-sync-autostash" >/dev/null 2>&1; then
      STASHED=1
    fi
  fi

  # Merge-only (no rebase): integrate the remote. Capture stderr so a failure
  # to *start* the merge is distinguishable from a real content conflict.
  MERGE_ERR=$(git merge --no-edit "@{u}" 2>&1)
  MERGE_RC=$?
  if [ "$MERGE_RC" != "0" ]; then
    if [ -f .git/MERGE_HEAD ] || [ -n "$(git ls-files -u 2>/dev/null)" ]; then
      # A genuine merge with content conflicts — keep remote, save local copies.
      resolve_conflicts "$name"
    else
      # The merge never started (e.g. still-dirty tree). Don't fabricate a
      # "resolved" commit — log the real reason, restore a clean state, bail.
      echo "git-sync [$name]: merge could not start: $(echo "$MERGE_ERR" | head -1)"
      git merge --abort 2>/dev/null
      [ "$STASHED" = "1" ] && git stash pop >/dev/null 2>&1
      return 1
    fi
  fi

  # Re-apply the stashed live-collab edits.
  if [ "$STASHED" = "1" ]; then
    if ! git stash pop >/dev/null 2>&1; then
      # The local edit collides with the freshly-merged remote. Keep the merged
      # (remote) version, save the local edit as a recoverable patch, drop stash.
      TAG=$(date -u '+%Y%m%d-%H%M%S')
      git stash show -p stash@{0} > ".mdnest-sync-autostash-${TAG}.patch" 2>/dev/null
      git checkout -- . 2>/dev/null
      git reset --hard HEAD >/dev/null 2>&1
      git stash drop >/dev/null 2>&1
      echo "git-sync [$name]: live edit conflicted with remote — kept remote, saved local as .mdnest-sync-autostash-${TAG}.patch"
    fi
  fi
  return 0
}

# Fix SSH host aliases in remote URLs. Users often configure git on the host
# with aliases like "gh-myrepo" in ~/.ssh/config, but the container doesn't
# have that config. Detect and rewrite to git@github.com:user/repo.git.
fix_remote_url() {
  name="$1"
  REMOTE_URL=$(git remote get-url origin 2>/dev/null)
  [ -z "$REMOTE_URL" ] && return

  # Skip HTTPS URLs — no SSH alias issue
  case "$REMOTE_URL" in http://*|https://*) return ;; esac

  # Extract host from either "git@host:path" or "host:path" format
  REMOTE_HOST=$(echo "$REMOTE_URL" | sed 's/^.*@//' | sed 's/:.*//')
  [ -z "$REMOTE_HOST" ] && return

  # Known git hosts — no fix needed
  case "$REMOTE_HOST" in
    github.com|gitlab.com|bitbucket.org) return ;;
  esac

  # Unknown host (likely an SSH alias) — rewrite to git@github.com:user/repo.git
  REPO_PATH=$(echo "$REMOTE_URL" | sed 's/^[^:]*://')
  NEW_URL="git@github.com:${REPO_PATH}"
  git remote set-url origin "$NEW_URL"
  echo "git-sync [$name]: rewrote remote URL from '$REMOTE_URL' to '$NEW_URL'"
  echo "git-sync [$name]: (SSH host alias '$REMOTE_HOST' doesn't work inside Docker)"
}

# Per-namespace daemon health, written to a git-excluded file the backend can
# read (so the UI can surface "sync broken"). state = ok | error.
write_status() {
  name="$1"; state="$2"; msg="$3"
  if [ -n "$ADD_FAILED" ] && [ "$state" != error ]; then
    state=error; msg="commit failed: $ADD_FAILED"
  fi
  ahead=$(git rev-list --count "@{u}"..HEAD 2>/dev/null || echo 0)
  behind=$(git rev-list --count HEAD.."@{u}" 2>/dev/null || echo 0)
  esc=$(printf '%s' "$msg" | sed 's/\\/\\\\/g; s/"/\\"/g')
  # Field names match backend/handlers/sync.go daemonSyncStatus (state, ahead,
  # behind, message, updated) so /api/admin/sync-status can overlay it.
  printf '{"namespace":"%s","state":"%s","ahead":%s,"behind":%s,"message":"%s","updated":"%s"}\n' \
    "$name" "$state" "$ahead" "$behind" "$esc" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" \
    > .mdnest-sync-status.json 2>/dev/null
}

# Keep sync bookkeeping files out of git so `git add -A` never commits/pushes
# them. Local-only (.git/info/exclude), idempotent.
ensure_excludes() {
  EX=.git/info/exclude
  [ -d .git ] || return
  for pat in ".mdnest-sync-status.json" ".mdnest-sync-autostash-*.patch" "*.sync-conflict-*"; do
    grep -qxF "$pat" "$EX" 2>/dev/null || echo "$pat" >> "$EX"
  done
}

# The backend commits to the same repository when somebody presses Sync in the
# app. Two programs using one git index at once can record every note as
# deleted, so each takes this lock for its whole round (LockRepo in
# backend/gitproc/lock.go: the same file, the same flock). It ends with the
# process, so a crash leaves nothing behind.
sync_repo_locked() {
  (
    lock="$(cd "$1" && git rev-parse --absolute-git-dir)/mdnest-sync.lock"
    if touch "$lock" 2>/dev/null; then
      exec 9>>"$lock"
      # Without file locks on this volume the backend refuses to write, so
      # this stays the only writer.
      flock 9 || echo "git-sync [$(basename "$1")]: no file locks here, the Sync button is off for it"
    fi
    sync_repo "$1"
    # By hand: a git process still running in the background has a copy of
    # the descriptor, and would keep the lock.
    flock -u 9 2>/dev/null
  )
}

sync_repo() {
  dir="$1"
  name="$(basename "$dir")"

  cd "$dir" || { echo "git-sync [$name]: cannot cd to $dir, skipping"; return; }

  # Clear what the previous iteration left
  unset GIT_SSH_COMMAND ADD_FAILED

  ensure_excludes

  # Configure git identity per-repo
  git config user.name  "$GIT_AUTHOR_NAME"
  git config user.email "$GIT_AUTHOR_EMAIL"

  # Commit local changes. When that fails, pulling on top of them would only
  # hide it.
  commit_changes "$name" || return

  # Resolve SSH key: per-namespace key > default key > SSH_KEY_PATH mount > skip
  if [ -f "$KEYS_DIR/$name" ]; then
    export GIT_SSH_COMMAND="ssh -i '$KEYS_DIR/$name' $SSH_OPTS"
  elif [ -f "$KEYS_DIR/default" ]; then
    export GIT_SSH_COMMAND="ssh -i '$KEYS_DIR/default' $SSH_OPTS"
  elif [ -f "/ssh-key" ]; then
    export GIT_SSH_COMMAND="ssh -i '/ssh-key' $SSH_OPTS"
  else
    echo "git-sync [$name]: no SSH key found — committed locally, skipping push/pull"
    echo "git-sync [$name]: set SSH_KEY_PATH in mdnest.conf or add keys to git-sync/keys/"
    write_status "$name" local-only ""
    return
  fi

  # Fix SSH host aliases before pull/push
  fix_remote_url "$name"

  if pull_remote "$name"; then
    # Only push when HEAD actually contains the remote (fast-forward), so we
    # never spin on non-fast-forward rejections. After a successful merge this
    # holds; if it doesn't, the pull didn't converge — report and skip.
    if [ -z "$(git rev-parse --abbrev-ref --symbolic-full-name @{u} 2>/dev/null)" ] \
       || git merge-base --is-ancestor "@{u}" HEAD 2>/dev/null; then
      if git push 2>/dev/null || git push --set-upstream origin "$(git branch --show-current)" 2>/dev/null; then
        write_status "$name" ok ""
      else
        write_status "$name" error "push rejected"
        echo "git-sync [$name]: push failed, will retry next cycle"
      fi
    else
      write_status "$name" error "diverged from upstream (not fast-forward) — sync did not converge"
      echo "git-sync [$name]: HEAD is not a descendant of upstream after pull; skipping push to avoid a non-fast-forward loop"
    fi
  else
    write_status "$name" error "pull/merge failed"
  fi
}

while true; do
  for dir in /data/notes/*/; do
    [ -d "$dir/.git" ] && sync_repo_locked "$dir"
  done

  sleep "${SYNC_INTERVAL}"
done
