#!/usr/bin/env bash
#
# The sync service and the app's Sync button on one repository.
#
# Both commit to the same git repository: the git-sync service on its own
# timer, the backend when somebody presses Sync. This runs the real sync.sh in
# the real alpine/git image, the real backend, and a small SSH git server that
# answers as github.com, then edits notes, presses Sync and pushes from
# "another machine" all at the same time. No commit may delete a note nobody
# deleted, no press may be refused because git was busy, and in the end the
# disk, the history and the remote hold the same notes.
#
# No git author name is set anywhere, which is what setup.sh writes by
# default, so it also checks that such an install makes its commits.
#
# Usage:   tests/e2e-git-sync.sh
#          SYNC_STRESS_SECONDS=120  how long the stress part runs (default 40)
#          SYNC_PRESS_EVERY=0.2     seconds between presses of Sync
#          SYNC_SERVICE_EVERY=0.2   seconds between rounds of the service
#          SYNC_AUTHOR=name         set an author name everywhere (an older
#                                   version's button cannot commit without)
#          SYNC_NOTES_ON=volume     keep the notes on a Docker volume, not in a
#                                   folder of this machine
#          MDNEST_BUILD_ROOT=DIR    test another checkout (an older version)
# Exit:    0 pass, 1 fail, 2 docker missing.
set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1
command -v docker >/dev/null 2>&1 || { echo "SKIP: docker not found"; exit 2; }
# shellcheck source=tests/lib/e2e-images.sh
. "$REPO_ROOT/tests/lib/e2e-images.sh"
ROOT="${MDNEST_BUILD_ROOT:-$REPO_ROOT}"
SECS="${SYNC_STRESS_SECONDS:-40}"
PRESS="${SYNC_PRESS_EVERY:-0.2}"
EVERY="${SYNC_SERVICE_EVERY:-0.2}"
NOTES=60
AUTHOR="${SYNC_AUTHOR:-}"; MAIL="${AUTHOR:+$AUTHOR@example.com}"

LOGS="$(mktemp -d "${TMPDIR:-/tmp}/mdnest-git-sync.XXXXXX")"
WORK="$(e2e_notes_dir "$REPO_ROOT")"
NOTES_AT="$WORK/notes"
ID="mdnest-gitsync-$$"
[ "${SYNC_NOTES_ON:-folder}" = volume ] && NOTES_AT="$ID-notes"
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); echo "  PASS $1"; }
bad() { FAIL=$((FAIL+1)); echo "  FAIL $1: $2"; }
cleanup() {
  touch "$LOGS/stop"
  docker rm -f -v "$ID-be" "$ID-sync" "$ID-git" "$ID-other" >/dev/null 2>&1
  docker network rm "$ID" >/dev/null 2>&1
  docker volume rm "$ID-notes" >/dev/null 2>&1
  e2e_rm_dirs "$WORK"
  [ "${KEEP_LOGS:-0}" = 1 ] && echo "logs: $LOGS" || rm -rf "$LOGS"
}
trap cleanup EXIT

IMAGE="$(e2e_backend_image "$ROOT" "$LOGS")" || { echo "FAIL: backend image build"; exit 1; }
mkdir -p "$WORK/notes/work" "$WORK/keys"
docker run --rm -v "$WORK/keys:/k" --entrypoint sh alpine/git:latest -c 'ssh-keygen -q -t ed25519 -N "" -f /k/default' \
  || { echo "FAIL: could not make a key"; exit 1; }
docker network create "$ID" >/dev/null

# The git server. The service rewrites remotes on hosts it does not know to
# github.com, so this one answers to that name inside the test's own network.
docker run -d --name "$ID-git" --network "$ID" --network-alias github.com \
  -v "$WORK/keys/default.pub:/key.pub:ro" alpine:latest sh -c '
    apk add --no-cache openssh-server git >/dev/null 2>&1 && ssh-keygen -A >/dev/null
    adduser -D -s /bin/sh git && sed -i "s/^git:!/git:*/" /etc/shadow
    mkdir -p /home/git/.ssh && cp /key.pub /home/git/.ssh/authorized_keys
    git init -q --bare -b main /home/git/work.git
    chown -R git:git /home/git && chmod 700 /home/git/.ssh && chmod 600 /home/git/.ssh/authorized_keys
    touch /ready; exec /usr/sbin/sshd -D -e' >/dev/null
for _ in $(seq 1 60); do docker exec "$ID-git" test -e /ready 2>/dev/null && break; sleep 1; done
sleep 1

docker run --rm -v "$NOTES_AT:/data/notes" --entrypoint sh alpine/git:latest -c '
  mkdir -p /data/notes/work && cd /data/notes/work && git init -q -b main && git remote add origin git@github.com:work.git
  for i in $(seq 1 '"$NOTES"'); do printf "# Note %s\n\nStart.\n" "$i" > "note-$i.md"; done' || exit 1

# An empty name and email, exactly as the generated .env has them.
docker run -d --name "$ID-sync" --network "$ID" \
  -e GIT_AUTHOR_NAME="$AUTHOR" -e GIT_AUTHOR_EMAIL="$MAIL" -e GIT_COMMITTER_NAME="$AUTHOR" -e GIT_COMMITTER_EMAIL="$MAIL" \
  -e GIT_TRACE=/tmp/git-trace -e GIT_SYNC_INTERVAL="$EVERY" -v "$NOTES_AT:/data/notes" -v "$WORK/keys:/keys:ro" \
  -v "$ROOT/git-sync/sync.sh:/sync.sh:ro" -w /data/notes --entrypoint /bin/sh alpine/git:latest /sync.sh >/dev/null
docker run -d --name "$ID-be" --network "$ID" -p 127.0.0.1:0:8080 \
  -e AUTH_MODE=single -e MDNEST_USER=e2e -e MDNEST_PASSWORD=e2epass123 -e MDNEST_JWT_SECRET=e2e-test-secret \
  -e GIT_AUTHOR_NAME="$AUTHOR" -e GIT_AUTHOR_EMAIL="$MAIL" -e NOTES_DIR=/data/notes \
  -v "$NOTES_AT:/data/notes" -v "$WORK/keys:/keys:ro" "$IMAGE" >/dev/null
BASE="http://127.0.0.1:$(docker port "$ID-be" 8080/tcp | head -1 | sed 's/.*://')/api"
for _ in $(seq 1 30); do curl -fsS "$BASE/config" >/dev/null 2>&1 && break; sleep 1; done
TOKEN="$(curl -fsS -X POST "$BASE/auth/login" -H 'Content-Type: application/json' \
  -d '{"username":"e2e","password":"e2epass123"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[ -n "$TOKEN" ] || { echo "FAIL: could not sign in"; docker logs "$ID-be"; exit 1; }
g() { docker exec "$ID-be" git -C /data/notes/work "$@"; }
save()  { curl -sS -o /dev/null -w '%{http_code}\n' -X PUT -H "Authorization: Bearer $TOKEN" --data-binary "$2" "$BASE/note?ns=work&path=$1"; }
press() { curl -sS -X POST -H "Authorization: Bearer $TOKEN" "$BASE/admin/sync?ns=work"; echo; }

# ── No author name ───────────────────────────────────────────────────────────
for _ in $(seq 1 20); do g rev-parse -q --verify origin/main >/dev/null 2>&1 && break; sleep 1; done
if g rev-parse -q --verify HEAD >/dev/null 2>&1; then
  ok "the service makes its first commit with no author name set ($(g log -1 --format='%an <%ae>'))"
else
  bad "the service makes its first commit with no author name set" "$(docker logs "$ID-sync" 2>&1 | grep -v 'nothing to' | tail -3 | tr '\n' ' ')"
  # Go on with a name, so the rest still says something.
  docker rm -f "$ID-sync" >/dev/null
  docker run -d --name "$ID-sync" --network "$ID" -e GIT_TRACE=/tmp/git-trace -e GIT_SYNC_INTERVAL="$EVERY" \
    -v "$NOTES_AT:/data/notes" -v "$WORK/keys:/keys:ro" -v "$ROOT/git-sync/sync.sh:/sync.sh:ro" \
    -w /data/notes --entrypoint /bin/sh alpine/git:latest /sync.sh >/dev/null
  for _ in $(seq 1 20); do g rev-parse -q --verify origin/main >/dev/null 2>&1 && break; sleep 1; done
fi
# Told to stop, the service finishes what it is on and leaves by itself. A kill
# (exit code 137) could cut git off in the middle.
docker stop -t 10 "$ID-sync" >/dev/null
code="$(docker inspect -f '{{.State.ExitCode}}' "$ID-sync")"
[ "$code" = 0 ] && ok "the service leaves by itself when it is stopped" || bad "the service leaves by itself when it is stopped" "exit code $code"
save note-1.md "# Pressed" >/dev/null
answer="$(press)"
if g log -1 --format=%s -- note-1.md | grep -q '^mdnest sync$'; then
  ok "the Sync button commits with no author name set ($(g log -1 --format='%an <%ae>'))"
else
  bad "the Sync button commits with no author name set" "$answer"
fi
docker start "$ID-sync" >/dev/null

# A commit git refuses is said in the app, not only in the service's log.
docker exec "$ID-be" sh -c 'cd /data/notes/work/.git/hooks && printf "#!/bin/sh\necho fatal: refused by the test\nexit 1\n" > pre-commit && chmod +x pre-commit'
save note-2.md "# Refused" >/dev/null
for _ in $(seq 1 10); do
  status="$(curl -sS -H "Authorization: Bearer $TOKEN" "$BASE/admin/sync-status?ns=work")"
  case "$status" in *'commit failed: fatal: refused by the test'*) break ;; esac; sleep 1
done
docker exec "$ID-be" rm /data/notes/work/.git/hooks/pre-commit
case "$status" in
  *'"daemonState":"error"'*'commit failed: fatal: refused by the test'*) ok "a commit the service cannot make is reported to the app" ;;
  *) bad "a commit the service cannot make is reported to the app" "$status" ;;
esac

# ── Stopped or killed in the middle of a round ───────────────────────────────
# A hook that takes a while holds a round open for as long as a case needs.
in_repo() { docker exec "$ID-be" sh -c "cd /data/notes/work && $1"; }
slow_commit() { in_repo "printf '#!/bin/sh\ntouch /data/notes/work/.git/in-hook\nsleep $1\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit"; }
in_hook() { for _ in $(seq 1 60); do in_repo 'test -e .git/in-hook' && return; sleep 0.5; done; return 1; }
# The first line of a note in the history; the app adds its id at the end.
saved() { g show "HEAD:$1" 2>/dev/null | head -1; }
hook_off() { in_repo 'rm -f .git/hooks/pre-commit .git/in-hook'; }
# Seconds until the service had stopped, and its exit code.
stop_took() { local t0=$SECONDS; docker stop -t 10 "$ID-sync" >/dev/null; echo "$((SECONDS - t0)) $(docker inspect -f '{{.State.ExitCode}}' "$ID-sync")"; }

# The refused note is committed first, so the round held open is the one with note 3.
for _ in $(seq 1 30); do [ -z "$(g status --porcelain)" ] && break; sleep 1; done
slow_commit 3; save note-3.md "# Stopped in a round" >/dev/null; in_hook
read -r took code <<<"$(stop_took)"; hook_off
if [ "$code" = 0 ] && [ "$(saved note-3.md)" = "# Stopped in a round" ]; then
  ok "stopped in the middle of a round, it finishes the round first (${took}s)"
else
  bad "stopped in the middle of a round, it finishes the round first" "exit code $code after ${took}s, history has: $(saved note-3.md)"
fi

slow_commit 60; docker start "$ID-sync" >/dev/null; save note-4.md "# Slow round" >/dev/null; in_hook
read -r took code <<<"$(stop_took)"; hook_off
[ "$code" = 0 ] && ok "a round that takes too long is ended before Docker kills it (${took}s)" \
  || bad "a round that takes too long is ended before Docker kills it" "exit code $code after ${took}s"

# Killed in a round, with the lock file git leaves when that happens in a write.
slow_commit 60; docker start "$ID-sync" >/dev/null; save note-4.md "# Killed round" >/dev/null; in_hook
docker kill "$ID-sync" >/dev/null; hook_off
# It is new, so it stays until git is at work in the folder. Then it gets old.
in_repo 'touch .git/index.lock'
docker start "$ID-sync" >/dev/null
docker exec -d -w /data/notes/work "$ID-sync" sh -c 'sleep 1000 | git cat-file --batch'
for _ in $(seq 1 20); do docker exec "$ID-sync" pgrep git >/dev/null && break; sleep 0.5; done
in_repo 'touch -d "2020-01-01 00:00:00" .git/index.lock'; sleep 4
if docker exec "$ID-sync" pgrep -f cat-file >/dev/null && in_repo 'test -e .git/index.lock'; then
  ok "a lock file stays while a git process works in the folder"
else
  bad "a lock file stays while a git process works in the folder" "$(docker logs --tail 3 "$ID-sync" 2>&1 | tr '\n' ' ')"
fi
docker exec "$ID-sync" pkill -f 'sleep 1000'
for _ in $(seq 1 20); do [ "$(saved note-4.md)" = "# Killed round" ] && break; sleep 1; done
said="$(docker logs "$ID-sync" 2>&1 | grep -m1 'removed .*index\.lock, left [0-9]*s ago')"
if [ "$(saved note-4.md)" = "# Killed round" ] && [ -n "$said" ]; then
  ok "after a kill the left-over lock file goes and sync works again"
else
  bad "after a kill the left-over lock file goes and sync works again" "$(docker logs --tail 3 "$ID-sync" 2>&1 | tr '\n' ' ')"
fi

# ── The two at the same time ─────────────────────────────────────────────────
start="$(g rev-parse HEAD)"
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"  # the lock file above is in its log too
echo "  both at once for ${SECS}s (press every ${PRESS}s, service every ${EVERY}s)"
( n=0; while [ ! -e "$LOGS/stop" ]; do n=$((n+1)); save "note-$((n % NOTES + 1)).md" "# Edit $n" >>"$LOGS/saves"; sleep 0.05; done ) &
( while [ ! -e "$LOGS/stop" ]; do press >>"$LOGS/presses"; sleep "$PRESS"; done ) &
# Another machine, which adds one note at a time and pushes it.
docker run -d --name "$ID-other" --network "$ID" -v "$WORK/keys:/keys:ro" --entrypoint sh alpine/git:latest -c '
  export GIT_SSH_COMMAND="ssh -i /keys/default -o StrictHostKeyChecking=no -o LogLevel=QUIET"
  git config --global user.name other; git config --global user.email other@example.com
  git clone -q git@github.com:work.git /w && cd /w || exit 1
  i=0; while :; do i=$((i+1)); echo "from away $i" > "away-$i.md"; git add -A; git commit -qm "away $i"
    git pull -q --rebase && git push -q; sleep 3; done' >/dev/null
sleep "$SECS"
touch "$LOGS/stop"; wait
docker rm -f "$ID-other" >/dev/null
sleep 3; press >"$LOGS/last"; sleep 3
docker stop -t 10 "$ID-sync" >/dev/null 2>&1
docker logs --since "$since" "$ID-sync" >"$LOGS/service" 2>&1
docker cp -q "$ID-sync:/tmp/git-trace" "$LOGS/trace" >/dev/null

commits="$(g rev-list --count "$start..HEAD")"
presses="$(grep -c . "$LOGS/presses")"
saves="$(grep -c '^200' "$LOGS/saves")"
by_button="$(g log --format=%s "$start..HEAD" | grep -c '^mdnest sync$')"
echo "  $saves saves, $presses presses, $commits commits ($by_button by the button)"
[ "$presses" -gt 5 ] && [ "$commits" -gt 10 ] && [ "$by_button" -gt 0 ] \
  && ok "both wrote commits" || bad "both wrote commits" "too little happened to mean anything"

# Nothing here ever deletes a note, so no commit may, against any parent.
deleting="$(g log -m --diff-filter=D --format='commit %h %s' --name-only "$start..HEAD" | grep -c '^commit' || true)"
empty="$(for c in $(g rev-list "$start..HEAD"); do echo "$c"; done | docker exec -i "$ID-be" sh -c '
  cd /data/notes/work; while read -r c; do [ -n "$(git ls-tree "$c")" ] || echo "$c"; done' | grep -c .)"
[ "$deleting" = 0 ] && [ "$empty" = 0 ] && ok "no commit deletes a note" \
  || bad "no commit deletes a note" "$deleting commits delete notes, $empty commits hold no files at all"

# "remote: error: cannot lock ref" is the server turning down a push because the
# other machine pushed at that moment. That is not a clash here.
clashes() { sed 's/remote: error: cannot lock ref//g' "$1" | grep -cE 'index\.lock|cannot lock ref|unable to (write|create)|Another git process'; }
busy="$(clashes "$LOGS/presses")"
[ "$busy" = 0 ] && ok "no press of Sync ran into the service" || bad "no press of Sync ran into the service" "$busy of $presses presses"
busy="$(clashes "$LOGS/service")"
[ "$busy" = 0 ] && ok "no round of the service ran into the button" || bad "no round of the service ran into the button" "$busy lines in its log"

# git's own cleanup in the background would go on after the round gave the lock
# back, and damages the history once in a while. The damage is rare, this is not.
if grep -q 'maintenance run --auto' "$LOGS/trace" && ! grep -q -- '--detach' "$LOGS/trace"; then
  ok "the service leaves no git cleanup running behind it"
else
  bad "the service leaves no git cleanup running behind it" "$(grep -m1 'maintenance run' "$LOGS/trace")"
fi

if [ -z "$(g log --all --format= --name-only | grep -E 'mdnest-sync\.(running|lock)')" ]; then
  ok "no commit holds the service's own marker or lock"
else
  bad "no commit holds the service's own marker or lock" "it is in the history"
fi

left="$(g status --porcelain | grep -v 'sync-status' | head -5)"
[ -z "$left" ] && ok "everything on disk is committed" || bad "everything on disk is committed" "$left"
g fsck --connectivity-only >"$LOGS/fsck" 2>&1 && ok "the repository is sound" || bad "the repository is sound" "$(head -3 "$LOGS/fsck"; h="$(g rev-parse HEAD)"; docker exec "$ID-be" ls -la "/data/notes/work/.git/objects/${h:0:2}" 2>&1)"
remote="$(docker exec "$ID-git" git --git-dir=/home/git/work.git -c safe.directory='*' rev-parse main)"
[ "$remote" = "$(g rev-parse HEAD)" ] && ok "the remote holds the same history" || bad "the remote holds the same history" "remote $remote, here $(g rev-parse HEAD), last press: $(cat "$LOGS/last")"

echo "=== $PASS passed, $FAIL failed ==="
[ "$FAIL" -eq 0 ]
