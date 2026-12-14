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
printf '%s' 'fake-provider-key' > "$SANDBOX/provider.key"
chmod 600 "$SANDBOX/provider.key"
printf 'MOUNT_test=%s/notes\nENABLE_AGENTS=true\nAGENTS_OPENROUTER_KEY_FILE=%s/provider.key\nAGENTS_OPENROUTER_BASE_URL=https://gateway.example/v1\nAGENTS_OPENROUTER_MODELS=chat,smart\nAGENTS_OPENROUTER_TIMEOUT_SECONDS=12\nAGENTS_OPENROUTER_MAX_TOKENS=100\nAGENTS_OPENROUTER_DAILY_LIMIT=3\n' "$SANDBOX" "$SANDBOX" > "$SANDBOX/mdnest.conf"
(cd "$SANDBOX" && bash setup.sh >/dev/null)
grep -qx 'AGENTS_OPENROUTER_KEY_FILE=/run/secrets/mdnest-agents-openrouter-key' "$SANDBOX/.env"
grep -qx 'AGENTS_OPENROUTER_BASE_URL=https://gateway.example/v1' "$SANDBOX/.env"
grep -qx 'AGENTS_OPENROUTER_MODELS=chat,smart' "$SANDBOX/.env"
grep -qx 'AGENTS_OPENROUTER_TIMEOUT_SECONDS=12' "$SANDBOX/.env"
grep -qx 'AGENTS_OPENROUTER_MAX_TOKENS=100' "$SANDBOX/.env"
grep -qx 'AGENTS_OPENROUTER_DAILY_LIMIT=3' "$SANDBOX/.env"
if grep -q '^AGENTS_ALLOW_TRUSTED_RUNNERS=' "$SANDBOX/.env"; then printf '%s\n' 'FAIL: trusted runners allowed without the setting' >&2; exit 1; fi
printf 'AGENTS_ALLOW_TRUSTED_RUNNERS=true\n' >> "$SANDBOX/mdnest.conf"
(cd "$SANDBOX" && bash setup.sh >/dev/null)
grep -qx 'AGENTS_ALLOW_TRUSTED_RUNNERS=true' "$SANDBOX/.env"
grep -q 'target: /run/secrets/mdnest-agents-openrouter-key' "$SANDBOX/docker-compose.yml"
grep -q 'read_only: true' "$SANDBOX/docker-compose.yml"
if grep -q 'fake-provider-key' "$SANDBOX/.env" "$SANDBOX/docker-compose.yml"; then printf '%s\n' 'FAIL: a key value was copied instead of mounting its file' >&2; exit 1; fi
printf '%s\n' 'PASS: provider settings and the trusted-runner switch reach .env and the key file is mounted read-only without copying its value'
