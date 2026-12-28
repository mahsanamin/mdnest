#!/usr/bin/env bash
#
# The limit on wrong passwords at sign-in (T-180), behind the real nginx
# ────────────────────────────────────────────────────────────────────────
# The limit counts per account and visitor address, and the address comes from
# our own nginx. Whether the backend really recognises that nginx, and nobody
# else, only shows with real containers: two visitors behind it, and one that
# talks to the backend directly and makes an address up.
#
# Usage:  tests/e2e-signin-limit.sh
# Needs:  docker, curl. Exit 0 if every check passes.

set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT" || exit 1

# shellcheck source=tests/lib/e2e-images.sh
. "$REPO_ROOT/tests/lib/e2e-images.sh"
LOGS="$(mktemp -d "${TMPDIR:-/tmp}/mdnest-e2e-build.XXXXXX")"
NET="mdnest-e2e-signin-net-$$"
BE="mdnest-e2e-signin-be-$$"
FE="mdnest-e2e-signin-fe-$$"
ANN="mdnest-e2e-signin-ann-$$"
EVE="mdnest-e2e-signin-eve-$$"
FAILED=0

ok() { printf '  \033[32mPASS\033[0m %s\n' "$1"; }
bad() { printf '  \033[31mFAIL\033[0m %s\n' "$1"; FAILED=1; }

cleanup() {
  rm -rf "$LOGS"
  docker rm -f -v "$ANN" "$EVE" "$FE" "$BE" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker info >/dev/null 2>&1 || { echo "docker is required" >&2; exit 2; }
echo "▶ building backend and frontend from the working tree"
BE_IMAGE="$(e2e_backend_image "$REPO_ROOT" "$LOGS")" || exit 1
FE_IMAGE="$(e2e_frontend_image "$REPO_ROOT" "$LOGS")" || exit 1

docker network create "$NET" >/dev/null
# The names are the ones in the compose file setup.sh writes.
docker run -d --name "$BE" --network "$NET" --network-alias backend -p 127.0.0.1:0:8080 \
  -e MDNEST_USER=admin -e MDNEST_PASSWORD=adminpass123 -e MDNEST_JWT_SECRET=e2e-signin-secret \
  -e NOTES_DIR=/notes "$BE_IMAGE" >/dev/null
docker run -d --name "$FE" --network "$NET" --network-alias frontend "$FE_IMAGE" >/dev/null
# Two visitors with an address each. The nginx image has curl.
for c in "$ANN" "$EVE"; do
  docker run -d --name "$c" --network "$NET" --entrypoint sleep "$FE_IMAGE" 600 >/dev/null
done
for _ in $(seq 1 40); do docker exec "$ANN" curl -fsS http://frontend/api/config >/dev/null 2>&1 && break; sleep 1; done
docker exec "$ANN" curl -fsS http://frontend/api/config >/dev/null || { docker logs "$BE" | tail -30; exit 1; }

DIRECT="http://$(docker port "$BE" 8080/tcp | head -1)"
ANN_IP="$(docker exec "$ANN" hostname -i | awk '{print $1}')"

# signin WHO URL PASSWORD [FAKED ADDRESS]: the status. WHO "host" is this machine.
signin() {
  local run=(docker exec "$1") extra=()
  [ "$1" = host ] && run=()
  [ -n "${4:-}" ] && extra=(-H "X-Real-IP: $4")
  ${run[@]+"${run[@]}"} curl -s -o /dev/null -w '%{http_code}' "$2/api/auth/login" \
    ${extra[@]+"${extra[@]}"} -H 'Content-Type: application/json' -d "{\"username\":\"admin\",\"password\":\"$3\"}"
}
expect() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1: $2, want $3"; fi; }
# five_wrong WHO URL [PREFIX]: five wrong passwords, each with its own faked address.
five_wrong() {
  local i out=""
  for i in 1 2 3 4 5; do out="$out$(signin "$1" "$2" wrong "${3:+$3$i}") "; done
  expect "five wrong passwords are looked at" "$out" "401 401 401 401 401 "
}

echo "── behind nginx"
five_wrong "$EVE" http://frontend
expect "the next one has to wait" "$(signin "$EVE" http://frontend wrong)" 429
expect "a faked address does not get past nginx" "$(signin "$EVE" http://frontend wrong 203.0.113.9)" 429
expect "another visitor is not held up" "$(signin "$ANN" http://frontend adminpass123)" 200
said="$(docker exec "$EVE" curl -s http://frontend/api/auth/login -d '{"username":"admin","password":"adminpass123"}')"
if [[ "$said" =~ Try\ again\ in\ [0-9]+\ second ]]; then ok "the answer says how long to wait"; else bad "the answer says how long to wait: $said"; fi
sleep 6
expect "the right password works after the wait" "$(signin "$EVE" http://frontend adminpass123)" 200

echo "── past nginx, straight to the backend"
five_wrong "$EVE" http://backend:8080 203.0.113.
expect "a new faked address for every guess does not move the limit" "$(signin "$EVE" http://backend:8080 wrong 203.0.113.99)" 429
expect "nor does the address of nginx itself" "$(signin "$EVE" http://backend:8080 wrong "$(docker exec "$FE" hostname -i | awk '{print $1}')")" 429
five_wrong host "$DIRECT" 203.0.113.
expect "the same through the published port" "$(signin host "$DIRECT" wrong "$ANN_IP")" 429
expect "the visitor whose address was faked signs in" "$(signin "$ANN" http://frontend adminpass123)" 200

exit "$FAILED"
