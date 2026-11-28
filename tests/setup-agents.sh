#!/usr/bin/env bash
# ENABLE_AGENTS is opt-in and must reach the backend without growing the default install.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SANDBOX="$(mktemp -d)"
trap 'rm -rf "$SANDBOX"' EXIT
cp "$ROOT/setup.sh" "$ROOT/mdnest.conf.sample" "$SANDBOX/"
printf 'MOUNT_test=%s/notes\nENABLE_AGENTS=true\n' "$SANDBOX" > "$SANDBOX/mdnest.conf"
(cd "$SANDBOX" && bash setup.sh >/dev/null)
grep -qx 'ENABLE_AGENTS=true' "$SANDBOX/.env"
cp "$SANDBOX/docker-compose.yml" "$SANDBOX/enabled-compose"
printf 'MOUNT_test=%s/notes\n' "$SANDBOX" > "$SANDBOX/mdnest.conf"
(cd "$SANDBOX" && ENABLE_AGENTS=true bash setup.sh >/dev/null)
if grep -q '^ENABLE_AGENTS=' "$SANDBOX/.env"; then
  printf '%s\n' 'FAIL: ambient flag enabled agents' >&2
  exit 1
fi
cmp "$SANDBOX/enabled-compose" "$SANDBOX/docker-compose.yml"
printf '%s\n' 'PASS: named agents are opt-in, reach .env and add no service or mount'
