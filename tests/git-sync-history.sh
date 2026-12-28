#!/usr/bin/env bash
# git-sync-history.sh: git-sync never drops a version that is in the history.
#
# Runs the commit step of both copies of sync.sh (compose and Helm) on a real
# repository with an upstream that cannot be reached, the state of an install
# that is offline or whose push is refused: sync, restore an older version,
# sync again. The text restored over must still be in the history.
#
# Usage: bash tests/git-sync-history.sh   (needs only git, a few seconds)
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

# A lock file left by a round that was cut off goes away by itself; any other
# one stays. Real rounds on a real repository, and the round that is cut off is
# really killed. One copy is enough, the first check says they are the same.
# The cases run side by side, each in its own folder.
lock_case() { # <folder> <what happens before the round that has to decide>
  export GIT_CONFIG_GLOBAL="$1/gitconfig" GIT_CONFIG_SYSTEM=/dev/null
  set +u  # sync.sh runs without it
  proc="$1/proc"; mkdir -p "$proc" "$1/ns"
  sed '/^while true; do/,$d' "$REPO_ROOT/git-sync/sync.sh" | sed "s#/proc/#$proc/#g" > "$1/round.sh"
  # shellcheck disable=SC1091
  . "$1/round.sh" >/dev/null
  # A Mac has no flock command; the shared lock itself is not under test.
  command -v flock >/dev/null || flock() { :; }
  cd "$1/ns" || return
  git init -q; ns="$(pwd -P)"; lock="$ns/.git/index.lock"; pidfile="$1/pid"
  round() { sync_repo_locked "$ns" 2>&1; }
  cut_off() {
    # "git add" leaves its lock, and the next git call kills the whole round.
    ( git() {
        case "$1" in
          add) touch .git/index.lock; return 128 ;;
          # shellcheck disable=SC2016
          diff) sh -c 'echo $PPID' > "$pidfile"; kill -9 "$(cat "$pidfile")" ;;
          *) command git "$@" ;;
        esac
      }; round; [ "$?" = 137 ] || echo "NOT CUT OFF" >&3 ) 3>&1 >/dev/null 2>&1
    [ -e "$lock" ] && [ -e .git/mdnest-sync.running ] || echo "NOT CUT OFF"
  }
  old() { touch -t 202001010000 "$lock"; }
  git_process() {
    mkdir "$proc/77"; echo git > "$proc/77/comm"; echo "State: S" > "$proc/77/status"
    echo git > "$proc/77/cmdline"; ln -s "$1" "$proc/77/cwd"
  }
  echo first > Trip.md; round >/dev/null
  echo second > Trip.md
  eval "$2"
  round
  if [ -e "$lock" ]; then echo "RESULT kept"; else echo "RESULT removed"; fi
  [ "$(git show HEAD:Trip.md)" = second ] && echo "NOTE committed"
  [ "$(cat Trip.md)" = second ] || echo "NOTE CHANGED ON DISK"
  # The marker is in .git and nowhere else, so no commit holds it.
  git ls-tree -r --name-only HEAD | grep -v '^Trip.md$' && echo "EXTRA FILE COMMITTED"
  find . -name '*mdnest-sync.running*' -not -path './.git/*' | grep . && echo "MARKER OUTSIDE .git"
  [ -e "$lock" ] || [ ! -e .git/mdnest-sync.running ] || echo "MARKER LEFT AFTER A FULL ROUND"
}
cases="$(mktemp -d)"; DIRS+=("$cases"); n=0
while IFS='|' read -r want label setup; do
  n=$((n + 1)); mkdir "$cases/$n"; printf '%s\n%s\n' "$want" "$label" > "$cases/$n/case"
  (lock_case "$cases/$n" "$setup") > "$cases/$n/out" 2>&1 &
done <<'CASES'
removed|a lock left by a round that was cut off is removed, and the note is committed|cut_off; old
removed|a lock found too young is removed by a later round|cut_off; round >/dev/null; old
kept|a lock younger than 10 minutes stays|cut_off
kept|a lock stays when no round was cut off (no marker)|touch "$lock"; old
kept|a lock stays when the volume has no shared lock|cut_off; old; flock() { return 1; }
kept|a lock stays while git works in the folder|cut_off; old; git_process "$ns"
kept|a lock stays while git works in a folder of the workspace|mkdir sub; cut_off; old; git_process "$ns/sub"
removed|git at work in another folder does not matter|cut_off; old; git_process "$proc"
CASES
wait
for i in $(seq 1 "$n"); do
  { read -r want; read -r label; } < "$cases/$i/case"
  out="$(cat "$cases/$i/out")"; good=1
  case "$out" in *"RESULT $want"*) ;; *) good=0 ;; esac
  case "$out" in *"NOT CUT OFF"*|*"CHANGED ON DISK"*|*EXTRA*|*MARKER*) good=0 ;; esac
  if [ "$want" = removed ]; then
    case "$out" in *"removed "*"/.git/index.lock, left "[0-9]*"s ago"*"NOTE committed"*) ;; *) good=0 ;; esac
  fi
  if [ "$good" = 1 ]; then ok "$label"; else bad "$label" "$(printf '%s' "$out" | tr '\n' ' ')"; fi
done

echo "=== $PASS passed, $FAIL failed ==="
[ "$FAIL" -eq 0 ]
