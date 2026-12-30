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

# A round killed between setting edits aside in the stash and putting them back
# left the older text on disk, and no later round looked at the stash. Real
# rounds on a real repository, and the round is really killed after its merge.
stash_case() { # <folder> <script> <what happens between the kill and the next round>
  export GIT_CONFIG_GLOBAL="$1/gitconfig" GIT_CONFIG_SYSTEM=/dev/null
  set +u  # sync.sh runs without it
  sed '/^while true; do/,$d' "$2" > "$1/round.sh"
  # shellcheck disable=SC1091
  . "$1/round.sh" >/dev/null
  git config --global user.name test; git config --global user.email test@example.com
  git config --global init.defaultBranch main
  git init -q --bare "$1/remote.git"
  git clone -q "$1/remote.git" "$1/ns" 2>/dev/null; cd "$1/ns" || return
  printf 'one\ntwo\nthree\nfour\nfive\n' > Trip.md; echo old > Gone.md
  git add -A; git commit -qm start; git push -q -u origin main 2>/dev/null
  git clone -q "$1/remote.git" "$1/other" 2>/dev/null
  ( cd "$1/other" && echo far > Far.md && git add -A && git commit -qm far && git push -q )
  KEYS_DIR="$1/keys"; mkdir "$KEYS_DIR"; touch "$KEYS_DIR/default"
  fix_remote_url() { :; }  # the remote is a folder here
  echo mine > mine.txt; git stash push -u -q -m "my own stash"

  # Notes are saved while the fetch runs, and the service dies after the merge.
  ( sh -c 'echo $PPID' > "$1/pid"
    git() {
      case "$1" in
        fetch) printf 'one\ntwo\nthree\nfour\nEDITED\n' > Trip.md; echo 'brand new' > 'New note.md'; rm Gone.md
               command git "$@" ;;
        merge) command git "$@"; kill -9 "$(cat "$pidfile")" ;;
        *) command git "$@" ;;
      esac
    }
    pidfile="$1/pid"; sync_repo "$1/ns" ) >/dev/null 2>&1
  [ "$(git stash list | grep -c git-sync-autostash)" = 1 ] && [ ! -e 'New note.md' ] && echo "CUT OFF"

  eval "$3"
  (sync_repo "$1/ns") >/dev/null 2>&1
  echo "TRIP $(tr '\n' ' ' < Trip.md)"
  echo "NEW $(cat 'New note.md' 2>/dev/null)"
  [ -e Gone.md ] || echo "STILL GONE"
  echo "COMMITTED $(git show HEAD:Trip.md | tr '\n' ' ')/ $(git show 'HEAD:New note.md' 2>/dev/null)"
  echo "COPY $(cat Trip.md.sync-conflict-* 2>/dev/null | tr '\n' ' ')"
  echo "STASHES $(git stash list | sed 's/.*: //' | tr '\n' ',')"
}

# A repository with a stash made by hand, then recover_stashes alone on it.
put_back_case() { # <folder> <script> <case>
  export GIT_CONFIG_GLOBAL="$1/gitconfig" GIT_CONFIG_SYSTEM=/dev/null
  set +u
  sed '/^while true; do/,$d' "$2" > "$1/round.sh"
  # shellcheck disable=SC1091
  . "$1/round.sh" >/dev/null
  git config --global user.name test; git config --global user.email test@example.com
  git init -q "$1/ns"; cd "$1/ns" || return
  "$3"
}
commit_all() { git add -A; git commit -qm "$1"; }
set_aside() { git stash push -u -q -m git-sync-autostash; }
# A name that fits, while the name of its conflict copy is too long to write.
long="$(printf 'n%.0s' $(seq 1 240)).md"

case_pattern_name() {
  echo old > 'Notes [1].md'; echo old > 'Notes 1.md'; commit_all start
  echo stashed > 'Notes [1].md'; set_aside
  echo newer > 'Notes 1.md'; commit_all newer
  recover_stashes ns >/dev/null 2>&1
  echo "$(cat 'Notes [1].md') $(cat 'Notes 1.md') $(git stash list | wc -l | tr -d ' ')"
}
case_dash_name() {
  printf 'a\nb\nc\nd\ne\n' > ./-d.md; commit_all start
  printf 'a\nb\nc\nd\nE\n' > ./-d.md; set_aside
  printf 'A\nb\nc\nd\ne\n' > ./-d.md; commit_all later
  recover_stashes ns >/dev/null 2>&1
  echo "$(tr '\n' ' ' < ./-d.md)$(git stash list | wc -l | tr -d ' ')"
}
case_one_file_fails() {
  echo old > "$long"; echo old > Gone.md; commit_all start
  echo mine > "$long"; echo brand > new.md; rm Gone.md; set_aside
  echo later > "$long"; commit_all later
  recover_stashes ns >/dev/null 2>&1
  echo "FIRST new=$(cat new.md 2>/dev/null) gone=$([ -e Gone.md ] && echo back || echo deleted)"
  commit_all round
  echo old > Gone.md; rm -f new.md; commit_all 'the user undoes both'
  recover_stashes ns >/dev/null 2>&1
  echo "THEN new=$(cat new.md 2>/dev/null) gone=$([ -e Gone.md ] && echo back || echo deleted)"
  ref="$(git for-each-ref --format='%(refname)' refs/git-sync/kept)"
  echo "KEPT $(git show "$ref:$long" 2>/dev/null)"
}

# Whatever cannot be read for sure keeps the whole stash and writes nothing.
state() { echo "a=$(cat a.md) new=$(cat new.md 2>/dev/null) stashes=$(git stash list | wc -l | tr -d ' ') kept=$(git for-each-ref refs/git-sync/kept | wc -l | tr -d ' ')"; }
git_fails_on() { # <first two words of the git call that fails>
  echo old > a.md; commit_all start
  echo mine > a.md; echo brand > new.md; set_aside
  failing="$1"
  git() { [ "$1 $2" != "$failing" ] || return 128; command git "$@"; }
  recover_stashes ns >/dev/null 2>&1
  unset -f git
  state
}
case_diff_fails() { git_fails_on 'diff --no-renames'; }
case_new_list_fails() { git_fails_on 'ls-tree -r'; }
case_lookup_fails() { git_fails_on '--literal-pathspecs ls-tree'; }
case_name_with_line_break() {
  echo old > a.md; echo keep > real.md; commit_all start
  echo mine > a.md; printf x > "$(printf 'junk\nreal.md')"; set_aside
  recover_stashes ns >/dev/null 2>&1
  echo "real=$(cat real.md 2>/dev/null) $(state)"
}
case_folder_became_a_file() {
  echo old > a.md; commit_all start
  echo mine > a.md; mkdir d; echo brand > d/new.md; set_aside
  echo 'a note now' > d; commit_all later
  recover_stashes ns >/dev/null 2>&1
  echo "d=$(cat d 2>/dev/null) $(state)"
}

for script in git-sync/sync.sh deploy/helm/mdnest/files/sync.sh; do
  while IFS='|' read -r label run want; do
    work="$(mktemp -d)"; DIRS+=("$work")
    out="$(put_back_case "$work" "$REPO_ROOT/$script" "$run" 2>&1 | tr '\n' ';')"
    if [ "$out" = "$want" ]; then ok "$script $label"; else bad "$script $label" "$out"; fi
  done <<'CASES'
takes a name with brackets as that one file|case_pattern_name|stashed newer 0;
merges a name that starts with a dash|case_dash_name|A b c d E 0;
puts each file back on its own, once, and keeps what failed|case_one_file_fails|FIRST new=brand gone=deleted;THEN new= gone=back;KEPT mine;
keeps the stash whole when git cannot list the changes|case_diff_fails|a=old new= stashes=0 kept=1;
keeps the stash whole when git cannot list the new files|case_new_list_fails|a=old new= stashes=0 kept=1;
keeps the stash whole when git cannot look a file up|case_lookup_fails|a=old new= stashes=0 kept=1;
keeps the stash whole when a name has a line break|case_name_with_line_break|real=keep a=old new= stashes=0 kept=1;
keeps the stash whole when a folder is a file now|case_folder_became_a_file|d=a note now a=old new= stashes=0 kept=1;
CASES
  while IFS='|' read -r label between trip copy; do
    work="$(mktemp -d)"; DIRS+=("$work")
    out="$(stash_case "$work" "$REPO_ROOT/$script" "$between" 2>&1)"
    want="CUT OFF
TRIP $trip
NEW brand new
STILL GONE
COMMITTED $trip/ brand new
COPY $copy
STASHES my own stash,"
    if [ "$out" = "$want" ]; then ok "$script puts back edits after a killed round: $label"
    else bad "$script puts back edits after a killed round: $label" "$(printf '%s' "$out" | tr '\n' ';')"; fi
  done <<'CASES'
nothing changed since|:|one two three four EDITED |
another line was edited since|printf 'FIRST\ntwo\nthree\nfour\nfive\n' > Trip.md|FIRST two three four EDITED |
the same line was edited since|printf 'one\ntwo\nthree\nfour\nLATER\n' > Trip.md|one two three four LATER |one two three four EDITED 
CASES
  # A name with a line break cannot be read back line by line: the text must
  # stay in git then, set aside where no later round replays it.
  work="$(mktemp -d)"; DIRS+=("$work")
  out="$(stash_case "$work" "$REPO_ROOT/$script" \
    'git stash drop -q; printf x > "$(printf "a\nb.md")"; git stash push -u -q -m git-sync-autostash' 2>&1
    cd "$work/ns" && echo "KEPT $(git show "$(git for-each-ref --format='%(refname)' refs/git-sync/kept)^3:$(printf 'a\nb.md')")")"
  case "$out" in
    *"STASHES my own stash,"*"KEPT x") ok "$script keeps a stash it cannot put back whole" ;;
    *) bad "$script keeps a stash it cannot put back whole" "$(printf '%s' "$out" | tr '\n' ';')" ;;
  esac
done

echo "=== $PASS passed, $FAIL failed ==="
[ "$FAIL" -eq 0 ]
