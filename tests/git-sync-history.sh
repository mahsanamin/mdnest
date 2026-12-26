#!/usr/bin/env bash
# git-sync-history.sh: git-sync never drops a version that is in the history.
#
# Runs the commit step of both copies of sync.sh (compose and Helm) on a real
# repository with an upstream that cannot be reached, the state of an install
# that is offline or whose push is refused: sync, restore an older version,
# sync again. The text restored over must still be in the history.
#
# Usage: bash tests/git-sync-history.sh   (needs only git, under 2 seconds)
set -uo pipefail
# Git sets these when it runs a hook, and this runs in the pre-push hook: with
# them set, the commits below would go to the real repository.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_PREFIX GIT_OBJECT_DIRECTORY
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0; FAIL=0; DIRS=()
ok() { PASS=$((PASS+1)); echo "  PASS $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL $1: $2"; }
cleanup() { local d; for d in ${DIRS[@]+"${DIRS[@]}"}; do rm -rf "$d"; done; }
trap cleanup EXIT

if cmp -s "$REPO_ROOT/git-sync/sync.sh" "$REPO_ROOT/deploy/helm/mdnest/files/sync.sh"; then
  ok "the compose and Helm copies of sync.sh are the same"
else
  bad "the compose and Helm copies of sync.sh are the same" "they differ"
fi

for script in git-sync/sync.sh deploy/helm/mdnest/files/sync.sh; do
  work="$(mktemp -d)"; DIRS+=("$work")
  awk '/^commit_changes\(\)/ { copy=1 } copy { print } copy && /^}/ { exit }' "$REPO_ROOT/$script" > "$work/commit.sh"
  out="$(
    mkdir "$work/ns" && cd "$work/ns" || exit 1
    export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
    git init -q || exit 1
    [ "$(git rev-parse --absolute-git-dir)" = "$(pwd -P)/.git" ] || exit 1
    git config user.name test; git config user.email test@example.com
    printf 'start\n' > Trip.md; git add -A; git commit -qm start
    # An upstream that was pushed once and cannot be reached now.
    git remote add origin "$work/not-there.git"
    branch="$(git branch --show-current)"
    git update-ref "refs/remotes/origin/$branch" HEAD
    git branch -q --set-upstream-to="origin/$branch"
    # shellcheck disable=SC1091
    . "$work/commit.sh"
    printf 'version one\n' > Trip.md; commit_changes ns
    printf 'version two\n' > Trip.md; commit_changes ns
    printf 'version one\n' > Trip.md; commit_changes ns
    echo "HISTORY"
    for c in $(git log --format=%H -- Trip.md); do git show "$c:Trip.md"; done
  )"
  versions="$(printf '%s\n' "$out" | sed '1,/^HISTORY$/d')"
  if [ "$versions" = "$(printf 'version one\nversion two\nversion one\nstart')" ]; then
    ok "$script keeps the text that was restored over while the push fails"
  else
    bad "$script keeps the text that was restored over while the push fails" "history holds: $(printf '%s' "$versions" | tr '\n' ',')"
  fi

  # A git killed in the middle leaves index.lock behind: every later "git add"
  # fails, and the app must hear it. One whole round, with no SSH key.
  status="$(
    export GIT_CONFIG_GLOBAL="$work/gitconfig" GIT_CONFIG_SYSTEM=/dev/null
    sed '/^while true; do/,$d' "$REPO_ROOT/$script" > "$work/round.sh"
    # shellcheck disable=SC1091
    . "$work/round.sh" >/dev/null
    cd "$work/ns" || exit 1
    printf 'version three\n' > Trip.md; touch .git/index.lock
    (sync_repo "$work/ns") >/dev/null 2>&1
    cat .mdnest-sync-status.json
  )"
  case "$status" in
    *'"state":"error"'*'commit failed: fatal: Unable to create'*) ok "$script tells the app when it cannot add the notes" ;;
    *) bad "$script tells the app when it cannot add the notes" "$status" ;;
  esac
done

echo "=== $PASS passed, $FAIL failed ==="
[ "$FAIL" -eq 0 ]
