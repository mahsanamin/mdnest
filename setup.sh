#!/bin/bash
set -e

CONF="mdnest.conf"
SAMPLE="mdnest.conf.sample"

if [ ! -f "$CONF" ]; then
  if [ -f "$SAMPLE" ]; then
    cp "$SAMPLE" "$CONF"
    echo "Created $CONF from $SAMPLE"
    echo "Edit $CONF with your settings, then run ./mdnest-server rebuild."
    exit 0
  else
    echo "Error: $SAMPLE not found."
    exit 1
  fi
fi

echo "Reading $CONF..."

# The compose file below gives the frontend build a second, named context
# (`additional_contexts`, so the image can serve the repo-root CLI). Compose
# learned that key in 2.17; an older one fails every command with a schema
# error that names neither the key's purpose nor the version. Say it plainly
# instead. Skipped when docker is absent or the version can't be read: this
# script also runs on machines that only generate the files.
compose_ver=$(docker compose version --short 2>/dev/null) || compose_ver=""
compose_ver="${compose_ver#v}"
if [ -n "$compose_ver" ]; then
  cv_major="${compose_ver%%.*}"; cv_rest="${compose_ver#*.}"; cv_minor="${cv_rest%%.*}"
  cv_major="${cv_major//[!0-9]/}"; cv_minor="${cv_minor//[!0-9]/}"
  if [ -n "$cv_major" ] && [ -n "$cv_minor" ] &&
     { [ "$cv_major" -lt 2 ] || { [ "$cv_major" -eq 2 ] && [ "$cv_minor" -lt 17 ]; }; }; then
    echo "Error: mdnest needs Docker Compose 2.17 or newer; this machine has ${compose_ver}." >&2
    echo "Update Docker (or the docker-compose-plugin package), then run this again." >&2
    exit 1
  fi
fi

# Short git commit of the current checkout. Baked into the backend binary at
# build time (via docker-compose build arg → Dockerfile ldflags) so /api/config
# can report exactly which build is running. Falls back to "unknown" outside a
# git checkout (e.g. a tarball install).
GIT_COMMIT=$(git rev-parse --short HEAD 2>/dev/null || echo unknown)
# UTC build timestamp (ISO-8601), baked in alongside the commit so /api/config
# can report when the running build was produced.
BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Parse config
MDNEST_USER=""
MDNEST_PASSWORD=""
MDNEST_JWT_SECRET=""
FRONTEND_ORIGIN=""
BACKEND_PORT=""
FRONTEND_PORT=""
GIT_AUTHOR_NAME=""
GIT_AUTHOR_EMAIL=""
# Optional — only emitted to .env when mdnest.conf sets it. Initialised
# empty here so a value left over in the shell environment can't leak
# in and silently rename containers on rebuild.
COMPOSE_PROJECT_NAME=""
# SSO switches that widen or narrow who can sign in. Same reason: an exported
# shell variable must not quietly turn one on.
SSO_DISABLE_PASSWORD_LOGIN=""
SSO_AUTOPROVISION_USERS=""
OIDC_GROUPS_CLAIM=""
API_TOKEN_GROUPS_MAX_AGE=""
# Agent approvals let a browser answer an agent's permission prompt, so an
# exported shell variable must not turn them on either.
ENABLE_AGENT_APPROVALS=""
ENABLE_NOTES_FIRST=""
ENABLE_AGENTS=""
AGENTS_OPENROUTER_KEY=""
AGENTS_OPENROUTER_KEY_FILE=""
AGENTS_OPENROUTER_BASE_URL=""
AGENTS_OPENROUTER_MODELS=""
AGENTS_OPENROUTER_TIMEOUT_SECONDS=""
AGENTS_OPENROUTER_MAX_TOKENS=""
AGENTS_OPENROUTER_DAILY_LIMIT=""
AGENTS_ALLOW_TRUSTED_RUNNERS=""
# Shared editing: only mdnest.conf sets it.
SHARED_EDITING=""
# Folder download / transfer limits: only mdnest.conf sets them.
DOWNLOAD_MAX_FILES=""
DOWNLOAD_MAX_MB=""
DOWNLOAD_MAX_CONCURRENT=""
ENABLE_PAGES=""
PAGES_IN_GIT=""
PAGES_DIR=""
PAGES_ORIGIN=""
PAGES_NETWORK=""
PAGES_MAX_MB=""
PAGES_MAX_FILES=""
PAGES_PORT=""
declare -a MOUNT_NAMES=()
declare -a MOUNT_PATHS=()

while IFS= read -r line; do
  # Skip comments and empty lines
  [[ "$line" =~ ^[[:space:]]*# ]] && continue
  [[ -z "${line// }" ]] && continue

  key="${line%%=*}"
  value="${line#*=}"

  case "$key" in
    MDNEST_USER) MDNEST_USER="$value" ;;
    MDNEST_PASSWORD) MDNEST_PASSWORD="$value" ;;
    MDNEST_JWT_SECRET) MDNEST_JWT_SECRET="$value" ;;
    SERVER_ALIAS) SERVER_ALIAS="$value" ;;
    FRONTEND_ORIGIN) FRONTEND_ORIGIN="$value" ;;
    BACKEND_PORT) BACKEND_PORT="$value" ;;
    FRONTEND_PORT) FRONTEND_PORT="$value" ;;
    BIND_ADDRESS) BIND_ADDRESS="$value" ;;
    GIT_AUTHOR_NAME) GIT_AUTHOR_NAME="$value" ;;
    GIT_AUTHOR_EMAIL) GIT_AUTHOR_EMAIL="$value" ;;
    GIT_SYNC_INTERVAL) GIT_SYNC_INTERVAL="$value" ;;
    AUTH_MODE) AUTH_MODE="$value" ;;
    POSTGRES_HOST) POSTGRES_HOST="$value" ;;
    POSTGRES_PORT) POSTGRES_PORT="$value" ;;
    POSTGRES_DB) POSTGRES_DB="$value" ;;
    POSTGRES_USER) POSTGRES_USER="$value" ;;
    POSTGRES_PASSWORD) POSTGRES_PASSWORD="$value" ;;
    ENABLE_LIVE_COLLAB) ENABLE_LIVE_COLLAB="$value" ;;
    SHARED_EDITING) SHARED_EDITING="$value" ;;
    ENABLE_TASK_BOARD) ENABLE_TASK_BOARD="$value" ;;
    ENABLE_MARP) ENABLE_MARP="$value" ;;
    ENABLE_MARP_THEMES) ENABLE_MARP_THEMES="$value" ;;
    ENABLE_EXCALIDRAW) ENABLE_EXCALIDRAW="$value" ;;
    ENABLE_CHAT) ENABLE_CHAT="$value" ;;
    ENABLE_NOTES_FIRST) ENABLE_NOTES_FIRST="$value" ;;
    ENABLE_AGENTS) ENABLE_AGENTS="$value" ;;
    AGENTS_OPENROUTER_KEY) AGENTS_OPENROUTER_KEY="$value" ;;
    AGENTS_OPENROUTER_KEY_FILE) AGENTS_OPENROUTER_KEY_FILE="$value" ;;
    AGENTS_OPENROUTER_BASE_URL) AGENTS_OPENROUTER_BASE_URL="$value" ;;
    AGENTS_OPENROUTER_MODELS) AGENTS_OPENROUTER_MODELS="$value" ;;
    AGENTS_OPENROUTER_TIMEOUT_SECONDS) AGENTS_OPENROUTER_TIMEOUT_SECONDS="$value" ;;
    AGENTS_OPENROUTER_MAX_TOKENS) AGENTS_OPENROUTER_MAX_TOKENS="$value" ;;
    AGENTS_OPENROUTER_DAILY_LIMIT) AGENTS_OPENROUTER_DAILY_LIMIT="$value" ;;
    AGENTS_ALLOW_TRUSTED_RUNNERS) AGENTS_ALLOW_TRUSTED_RUNNERS="$value" ;;
    ENABLE_AGENT_APPROVALS) ENABLE_AGENT_APPROVALS="$value" ;;
    ENABLE_PAGES) ENABLE_PAGES="$value" ;;
    PAGES_IN_GIT) PAGES_IN_GIT="$value" ;;
    PAGES_DIR) PAGES_DIR="$value" ;;
    PAGES_ORIGIN) PAGES_ORIGIN="$value" ;;
    PAGES_NETWORK) PAGES_NETWORK="$value" ;;
    PAGES_MAX_MB) PAGES_MAX_MB="$value" ;;
    PAGES_MAX_FILES) PAGES_MAX_FILES="$value" ;;
    PAGES_PORT) PAGES_PORT="$value" ;;
    DEFAULT_THEME) DEFAULT_THEME="$value" ;;
    EXCALIDRAW_LIBRARIES) EXCALIDRAW_LIBRARIES="$value" ;;
    REQUIRE_2FA) REQUIRE_2FA="$value" ;;
    TOTP_ISSUER) TOTP_ISSUER="$value" ;;
    CADDY_DOMAIN) CADDY_DOMAIN="$value" ;;
    SSH_KEY_PATH) SSH_KEY_PATH="$value" ;;
    SEARCH_MAX_RESULTS) SEARCH_MAX_RESULTS="$value" ;;
    SEARCH_MAX_FILE_SIZE) SEARCH_MAX_FILE_SIZE="$value" ;;
    SEARCH_WORKERS) SEARCH_WORKERS="$value" ;;
    SEARCH_CACHE_TTL) SEARCH_CACHE_TTL="$value" ;;
    DOWNLOAD_MAX_FILES) DOWNLOAD_MAX_FILES="$value" ;;
    DOWNLOAD_MAX_MB) DOWNLOAD_MAX_MB="$value" ;;
    DOWNLOAD_MAX_CONCURRENT) DOWNLOAD_MAX_CONCURRENT="$value" ;;
    USER_PROVIDER) USER_PROVIDER="$value" ;;
    FIREBASE_PROJECT_ID) FIREBASE_PROJECT_ID="$value" ;;
    FIREBASE_SERVICE_ACCOUNT) FIREBASE_SERVICE_ACCOUNT="$value" ;;
    FIREBASE_WEB_CONFIG) FIREBASE_WEB_CONFIG="$value" ;;
    ADMIN_EMAILS) ADMIN_EMAILS="$value" ;;
    SSO_ISSUER_URL) SSO_ISSUER_URL="$value" ;;
    SSO_CLIENT_ID) SSO_CLIENT_ID="$value" ;;
    SSO_CLIENT_SECRET) SSO_CLIENT_SECRET="$value" ;;
    SSO_REDIRECT_URL) SSO_REDIRECT_URL="$value" ;;
    SSO_ALLOWED_DOMAINS) SSO_ALLOWED_DOMAINS="$value" ;;
    SSO_PROVIDER_LABEL) SSO_PROVIDER_LABEL="$value" ;;
    SSO_DISABLE_PASSWORD_LOGIN) SSO_DISABLE_PASSWORD_LOGIN="$value" ;;
    SSO_AUTOPROVISION_USERS) SSO_AUTOPROVISION_USERS="$value" ;;
    OIDC_GROUPS_CLAIM) OIDC_GROUPS_CLAIM="$value" ;;
    API_TOKEN_GROUPS_MAX_AGE) API_TOKEN_GROUPS_MAX_AGE="$value" ;;
    INSECURE_DEV_LOGIN) INSECURE_DEV_LOGIN="$value" ;;
    GRANT_MAX_DEPTH) GRANT_MAX_DEPTH="$value" ;;
    ENABLE_MCP) ENABLE_MCP="$value" ;;
    MCP_TOKEN) MCP_TOKEN="$value" ;;
    MCP_HTTP_PORT) MCP_HTTP_PORT="$value" ;;
    MCP_AUTH_MODE) MCP_AUTH_MODE="$value" ;;
    MCP_PUBLIC_URL) MCP_PUBLIC_URL="$value" ;;
    MCP_OAUTH_SECRET) MCP_OAUTH_SECRET="$value" ;;
    MCP_SSO_AUTHORIZE_URL) MCP_SSO_AUTHORIZE_URL="$value" ;;
    MCP_ALLOWED_REDIRECT_ORIGINS) MCP_ALLOWED_REDIRECT_ORIGINS="$value" ;;
    COMPOSE_PROJECT_NAME) COMPOSE_PROJECT_NAME="$value" ;;
    MOUNT_*)
      name="${key#MOUNT_}"
      MOUNT_NAMES+=("$name")
      MOUNT_PATHS+=("$value")
      ;;
  esac
done < "$CONF"

# Defaults
BACKEND_PORT="${BACKEND_PORT:-8286}"
FRONTEND_PORT="${FRONTEND_PORT:-3236}"
MDNEST_USER="${MDNEST_USER:-admin}"
MDNEST_PASSWORD="${MDNEST_PASSWORD:-changeme}"
MDNEST_JWT_SECRET="${MDNEST_JWT_SECRET:-changeme}"
BIND_ADDRESS="${BIND_ADDRESS:-127.0.0.1}"
FRONTEND_ORIGIN="${FRONTEND_ORIGIN:-http://localhost:$FRONTEND_PORT}"
AUTH_MODE="${AUTH_MODE:-single}"

# Validate multi mode config
if [ "$AUTH_MODE" = "multi" ]; then
  POSTGRES_HOST="${POSTGRES_HOST:-postgres}"
  POSTGRES_PORT="${POSTGRES_PORT:-5432}"
  POSTGRES_DB="${POSTGRES_DB:-mdnest}"
  POSTGRES_USER="${POSTGRES_USER:-mdnest}"
  if [ -z "$POSTGRES_PASSWORD" ]; then
    echo "Error: AUTH_MODE=multi requires POSTGRES_PASSWORD to be set in $CONF."
    exit 1
  fi
  echo "Auth mode: multi (PostgreSQL-backed users & permissions)"
  echo "  Database: ${POSTGRES_USER}@${POSTGRES_HOST}:${POSTGRES_PORT}/${POSTGRES_DB}"
else
  echo "Auth mode: single (file-based, default)"
fi

# Validate Firebase mode config — see docs/firebase-setup.md for how to
# create the project and download these two files.
USER_PROVIDER="${USER_PROVIDER:-local}"
if [ "$USER_PROVIDER" = "firebase" ]; then
  if [ "$AUTH_MODE" != "multi" ]; then
    echo "Error: USER_PROVIDER=firebase requires AUTH_MODE=multi."
    exit 1
  fi
  if [ -z "$FIREBASE_PROJECT_ID" ]; then
    echo "Error: USER_PROVIDER=firebase requires FIREBASE_PROJECT_ID in $CONF."
    exit 1
  fi
  if [ -z "$FIREBASE_SERVICE_ACCOUNT" ] || [ ! -f "$FIREBASE_SERVICE_ACCOUNT" ]; then
    echo "Error: FIREBASE_SERVICE_ACCOUNT must point to an existing service-account JSON file."
    echo "       See docs/firebase-setup.md step 4 for how to download it."
    exit 1
  fi
  if [ -z "$FIREBASE_WEB_CONFIG" ] || [ ! -f "$FIREBASE_WEB_CONFIG" ]; then
    echo "Error: FIREBASE_WEB_CONFIG must point to an existing firebase-web-config JSON file."
    echo "       See docs/firebase-setup.md step 5 for how to save it."
    exit 1
  fi
  echo "User provider: firebase (federated identity across mdnest servers)"
  echo "  Project: $FIREBASE_PROJECT_ID"
fi

# Validate SSO mode config — see docs/sso-setup.md for how to create the
# OAuth client, configure redirect URIs, etc.
if [ "$USER_PROVIDER" = "sso" ]; then
  if [ "$AUTH_MODE" != "multi" ]; then
    echo "Error: USER_PROVIDER=sso requires AUTH_MODE=multi."
    exit 1
  fi
  if [ -z "$SSO_ISSUER_URL" ]; then
    echo "Error: USER_PROVIDER=sso requires SSO_ISSUER_URL in $CONF."
    echo "       Google: https://accounts.google.com"
    echo "       Okta:   https://<your-org>.okta.com"
    exit 1
  fi
  if [ -z "$SSO_CLIENT_ID" ] || [ -z "$SSO_CLIENT_SECRET" ]; then
    echo "Error: USER_PROVIDER=sso requires SSO_CLIENT_ID and SSO_CLIENT_SECRET in $CONF."
    echo "       Ask your devops for the OAuth client credentials, or see docs/sso-setup.md."
    exit 1
  fi
  echo "User provider: sso (generic OIDC — 2FA is delegated to the IdP)"
  echo "  Issuer: $SSO_ISSUER_URL"
  if [ -n "$SSO_ALLOWED_DOMAINS" ]; then
    echo "  Allowed email domains: $SSO_ALLOWED_DOMAINS"
  fi
  case "${SSO_DISABLE_PASSWORD_LOGIN:-false}" in
    true)  echo "  Password login: disabled (SSO and API tokens only)" ;;
    false) ;;
    *)
      echo "Error: SSO_DISABLE_PASSWORD_LOGIN must be true or false (got '${SSO_DISABLE_PASSWORD_LOGIN}')."
      exit 1
      ;;
  esac
  case "${SSO_AUTOPROVISION_USERS:-false}" in
    true)  echo "  Auto-provisioning: unknown IdP-authenticated emails get a collaborator account" ;;
    false) ;;
    *)
      echo "Error: SSO_AUTOPROVISION_USERS must be true or false (got '${SSO_AUTOPROVISION_USERS}')."
      exit 1
      ;;
  esac
fi

case "${SHARED_EDITING:-true}" in
  true|false) ;;
  *)
    echo "Error: SHARED_EDITING must be true or false (got '${SHARED_EDITING}')."
    exit 1
    ;;
esac

case "${ENABLE_AGENT_APPROVALS:-false}" in
  true)  echo "Agent approvals: on (experimental). Agents on opted-in machines can ask for approval here." ;;
  false) ;;
  *)
    echo "Error: ENABLE_AGENT_APPROVALS must be true or false (got '${ENABLE_AGENT_APPROVALS}')."
    exit 1
    ;;
esac

# HTML pages (optional, off by default). Nothing below changes the generated
# files unless ENABLE_PAGES=true; the second port or hostname is added only in
# script mode (PAGES_ORIGIN set). PAGES_PORT is the host port for the pages
# listener; it defaults to the port in PAGES_ORIGIN and is needed only when the
# public address has none (your own proxy in front).
case "${ENABLE_PAGES:-false}" in
  true)
    case "${PAGES_IN_GIT:-false}" in
      true|false) ;;
      *) echo "Error: PAGES_IN_GIT must be true or false (got '${PAGES_IN_GIT}')."; exit 1 ;;
    esac
    case "${PAGES_NETWORK:-strict}" in
      strict|open) ;;
      *) echo "Error: PAGES_NETWORK must be strict or open (got '${PAGES_NETWORK}')."; exit 1 ;;
    esac
    for v in PAGES_MAX_MB PAGES_MAX_FILES PAGES_PORT; do
      val="${!v}"
      if [ -n "$val" ] && ! [[ "$val" =~ ^[1-9][0-9]*$ ]]; then
        echo "Error: $v must be a whole number above 0 (got '$val')."
        exit 1
      fi
    done
    if [ "${PAGES_MAX_MB:-20}" -gt 30 ]; then
      echo "  Warning: PAGES_MAX_MB=${PAGES_MAX_MB} is above 30. The web server in front of"
      echo "           mdnest accepts uploads up to 32 MB, so a larger page is refused there."
    fi
    if [ -n "$PAGES_ORIGIN" ]; then
      if ! [[ "$PAGES_ORIGIN" =~ ^https?://[^/:]+(:[0-9]+)?/?$ ]]; then
        echo "Error: PAGES_ORIGIN must be a bare origin like http://localhost:3237 or https://pages.example.com (got '${PAGES_ORIGIN}')."
        exit 1
      fi
      PAGES_ORIGIN="${PAGES_ORIGIN%/}"
      if [ "$PAGES_ORIGIN" = "${FRONTEND_ORIGIN%/}" ]; then
        echo "Error: PAGES_ORIGIN must differ from FRONTEND_ORIGIN (another hostname or port)."
        echo "       On the same origin a page's script could act as the person viewing it."
        exit 1
      fi
      pages_hostport="${PAGES_ORIGIN#*://}"
      if [ -z "$PAGES_PORT" ] && [[ "$pages_hostport" == *:* ]]; then PAGES_PORT="${pages_hostport##*:}"; fi
      if [ -z "$CADDY_DOMAIN" ] && [ -z "$PAGES_PORT" ]; then
        echo "Error: PAGES_ORIGIN=${PAGES_ORIGIN} has no port. Without CADDY_DOMAIN, either use a"
        echo "       second port (PAGES_ORIGIN=http://localhost:3237), or keep the hostname and set"
        echo "       PAGES_PORT=3237 for your own proxy to send that hostname to."
        exit 1
      fi
      echo "HTML pages: on, script mode (pages served from ${PAGES_ORIGIN}, network ${PAGES_NETWORK:-strict})."
    else
      echo "HTML pages: on, static mode (scripts off). Set PAGES_ORIGIN to let page scripts run."
    fi
    ;;
  false) ;;
  *)
    echo "Error: ENABLE_PAGES must be true or false (got '${ENABLE_PAGES}')."
    exit 1
    ;;
esac

if [ ${#MOUNT_NAMES[@]} -eq 0 ]; then
  echo "Error: No MOUNT_ entries found in $CONF."
  echo "Add at least one line like: MOUNT_myrepo=/path/to/directory"
  exit 1
fi

# Strongly recommend (but don't force) a server alias. Without it, the
# mdnest CLI can't auto-pick an alias on `mdnest login <url> <token>` and
# will require every user to pass an explicit @alias.
if [ -z "$SERVER_ALIAS" ]; then
  echo "Warning: SERVER_ALIAS is not set in $CONF."
  echo "  Add a line like 'SERVER_ALIAS=work' so the CLI can name this"
  echo "  server automatically. Skipping for now (CLI users will need to"
  echo "  pass @alias on every login)."
fi

echo "Found ${#MOUNT_NAMES[@]} namespace(s):"
for i in "${!MOUNT_NAMES[@]}"; do
  if [ ! -d "${MOUNT_PATHS[$i]}" ]; then
    echo "  ${MOUNT_NAMES[$i]} -> ${MOUNT_PATHS[$i]} (creating directory)"
    mkdir -p "${MOUNT_PATHS[$i]}"
  else
    echo "  ${MOUNT_NAMES[$i]} -> ${MOUNT_PATHS[$i]}"
  fi
done

# HTML pages: the page files must live outside every namespace folder, and
# no namespace may live inside them. A page folder inside the notes would
# make every page file a readable note (shown, searched, synced to git).
# Symlinks are resolved on the part of each path that exists (portable: no
# realpath -m on macOS).
_real_path() {
  local p="$1" rest=""
  case "$p" in /*) ;; *) p="$PWD/$p" ;; esac
  while [ ! -d "$p" ] && [ "$p" != "/" ]; do
    rest="/$(basename "$p")$rest"
    p="$(dirname "$p")"
  done
  printf '%s%s' "$(cd "$p" && pwd -P)" "$rest"
}
if [ "$ENABLE_PAGES" = "true" ] && [ -n "$PAGES_DIR" ]; then
  _pages_real="$(_real_path "$PAGES_DIR")"
  for i in "${!MOUNT_NAMES[@]}"; do
    _mount_real="$(_real_path "${MOUNT_PATHS[$i]}")"
    case "$_pages_real/" in "$_mount_real"/*) _overlap=1 ;; *) _overlap=0 ;; esac
    case "$_mount_real/" in "$_pages_real"/*) _overlap=1 ;; esac
    if [ "$_overlap" = 1 ]; then
      echo "Error: PAGES_DIR ($PAGES_DIR) overlaps the folder of namespace ${MOUNT_NAMES[$i]} (${MOUNT_PATHS[$i]})."
      echo "  Page files must be stored outside every namespace folder. Pick another PAGES_DIR."
      exit 1
    fi
  done
fi

case "${DEFAULT_THEME:-auto}" in
  auto|dark|light) ;;
  *)
    echo "Error: DEFAULT_THEME must be auto, dark or light (got '${DEFAULT_THEME}')."
    exit 1
    ;;
esac

# Folder download / transfer limits must be positive whole numbers. The
# backend ignores a value it cannot use and falls back to its default, so a
# typo here would silently mean "the default" — refuse it instead.
for knob in DOWNLOAD_MAX_FILES DOWNLOAD_MAX_MB DOWNLOAD_MAX_CONCURRENT; do
  val="${!knob:-}"
  if [ -n "$val" ] && ! [[ "$val" =~ ^[1-9][0-9]*$ ]]; then
    echo "Error: $knob must be a positive whole number (got '$val')."
    exit 1
  fi
done

# Generate .env
cat > .env <<EOF
MDNEST_USER=$MDNEST_USER
MDNEST_PASSWORD=$MDNEST_PASSWORD
MDNEST_JWT_SECRET=$MDNEST_JWT_SECRET
FRONTEND_ORIGIN=$FRONTEND_ORIGIN
GIT_AUTHOR_NAME=$GIT_AUTHOR_NAME
GIT_AUTHOR_EMAIL=$GIT_AUTHOR_EMAIL
SEARCH_MAX_RESULTS=${SEARCH_MAX_RESULTS:-30}
SEARCH_MAX_FILE_SIZE=${SEARCH_MAX_FILE_SIZE:-1048576}
SEARCH_WORKERS=${SEARCH_WORKERS:-8}
SEARCH_CACHE_TTL=${SEARCH_CACHE_TTL:-30}
DOWNLOAD_MAX_FILES=${DOWNLOAD_MAX_FILES:-500}
DOWNLOAD_MAX_MB=${DOWNLOAD_MAX_MB:-100}
DOWNLOAD_MAX_CONCURRENT=${DOWNLOAD_MAX_CONCURRENT:-2}
AUTH_MODE=${AUTH_MODE}
ENABLE_LIVE_COLLAB=${ENABLE_LIVE_COLLAB:-false}
SHARED_EDITING=${SHARED_EDITING:-true}
ENABLE_TASK_BOARD=${ENABLE_TASK_BOARD:-false}
ENABLE_MARP=${ENABLE_MARP:-false}
ENABLE_MARP_THEMES=${ENABLE_MARP_THEMES:-false}
ENABLE_EXCALIDRAW=${ENABLE_EXCALIDRAW:-false}
ENABLE_CHAT=${ENABLE_CHAT:-true}
ENABLE_AGENT_APPROVALS=${ENABLE_AGENT_APPROVALS:-false}
EXCALIDRAW_LIBRARIES=${EXCALIDRAW_LIBRARIES:-}
DEFAULT_THEME=${DEFAULT_THEME:-auto}
REQUIRE_2FA=${REQUIRE_2FA:-false}
TOTP_ISSUER=${TOTP_ISSUER:-mdnest}
SERVER_ALIAS=${SERVER_ALIAS:-}
USER_PROVIDER=${USER_PROVIDER:-local}
INSECURE_DEV_LOGIN=${INSECURE_DEV_LOGIN:-false}
GRANT_MAX_DEPTH=${GRANT_MAX_DEPTH:-3}
GIT_COMMIT=${GIT_COMMIT}
BUILD_TIME=${BUILD_TIME}
EOF

# Same spellings as the backend (handlers.NotesFirstEnabled, ChatEnabled):
# on needs an explicit yes, and chat is on unless it is explicitly off.
case "$(printf '%s' "$ENABLE_NOTES_FIRST" | tr '[:upper:]' '[:lower:]')" in
  true|1|yes|on)
    case "$(printf '%s' "${ENABLE_CHAT:-true}" | tr '[:upper:]' '[:lower:]')" in
      false|0|no|off) ;;
      *) printf '%s\n' 'ENABLE_NOTES_FIRST=true' >> .env ;;
    esac ;;
esac
if [ "$ENABLE_AGENTS" = "true" ]; then
  printf '%s\n' 'ENABLE_AGENTS=true' >> .env
  printf '%s\n' "AGENTS_OPENROUTER_BASE_URL=${AGENTS_OPENROUTER_BASE_URL:-https://openrouter.ai/api/v1}" "AGENTS_OPENROUTER_MODELS=${AGENTS_OPENROUTER_MODELS:-}" "AGENTS_OPENROUTER_TIMEOUT_SECONDS=${AGENTS_OPENROUTER_TIMEOUT_SECONDS:-60}" "AGENTS_OPENROUTER_MAX_TOKENS=${AGENTS_OPENROUTER_MAX_TOKENS:-2000}" "AGENTS_OPENROUTER_DAILY_LIMIT=${AGENTS_OPENROUTER_DAILY_LIMIT:-200}" >> .env
  if [ "$AGENTS_ALLOW_TRUSTED_RUNNERS" = "true" ]; then printf '%s\n' 'AGENTS_ALLOW_TRUSTED_RUNNERS=true' >> .env; fi
  if [ -n "$AGENTS_OPENROUTER_KEY_FILE" ]; then
    if [ ! -f "$AGENTS_OPENROUTER_KEY_FILE" ]; then printf '%s\n' 'Error: the agent provider key file is missing.' >&2; exit 1; fi
    printf '%s\n' 'AGENTS_OPENROUTER_KEY_FILE=/run/secrets/mdnest-agents-openrouter-key' >> .env
  elif [ -n "$AGENTS_OPENROUTER_KEY" ]; then
    printf '%s\n' "AGENTS_OPENROUTER_KEY=$AGENTS_OPENROUTER_KEY" >> .env
  fi
  chmod 600 .env
fi

# Optional COMPOSE_PROJECT_NAME — pinned only when the operator sets one
# in mdnest.conf. Lets two parallel installs in differently-named (or
# similarly-named!) directories run side-by-side without their docker
# compose projects colliding. When unset, docker compose falls back to
# the default behavior (project name = current dir basename).
if [ -n "$COMPOSE_PROJECT_NAME" ]; then
  echo "COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME}" >> .env
fi

if [ "$ENABLE_PAGES" = "true" ]; then
  cat >> .env <<EOF
ENABLE_PAGES=true
PAGES_IN_GIT=${PAGES_IN_GIT:-false}
PAGES_DIR=/data/pages
PAGES_NETWORK=${PAGES_NETWORK:-strict}
PAGES_MAX_MB=${PAGES_MAX_MB:-20}
PAGES_MAX_FILES=${PAGES_MAX_FILES:-500}
EOF
  if [ -n "$PAGES_ORIGIN" ]; then
    cat >> .env <<EOF
PAGES_ORIGIN=${PAGES_ORIGIN}
PAGES_LISTEN_PORT=8081
EOF
  fi
fi

if [ "$USER_PROVIDER" = "firebase" ]; then
  cat >> .env <<EOF
FIREBASE_PROJECT_ID=${FIREBASE_PROJECT_ID}
FIREBASE_SERVICE_ACCOUNT=/etc/mdnest/firebase-service-account.json
FIREBASE_WEB_CONFIG=/etc/mdnest/firebase-web-config.json
ADMIN_EMAILS=${ADMIN_EMAILS:-}
EOF
fi

if [ "$USER_PROVIDER" = "sso" ]; then
  cat >> .env <<EOF
SSO_ISSUER_URL=${SSO_ISSUER_URL}
SSO_CLIENT_ID=${SSO_CLIENT_ID}
SSO_CLIENT_SECRET=${SSO_CLIENT_SECRET}
SSO_REDIRECT_URL=${SSO_REDIRECT_URL:-}
SSO_ALLOWED_DOMAINS=${SSO_ALLOWED_DOMAINS:-}
SSO_PROVIDER_LABEL=${SSO_PROVIDER_LABEL:-}
SSO_DISABLE_PASSWORD_LOGIN=${SSO_DISABLE_PASSWORD_LOGIN:-false}
SSO_AUTOPROVISION_USERS=${SSO_AUTOPROVISION_USERS:-false}
OIDC_GROUPS_CLAIM=${OIDC_GROUPS_CLAIM:-}
API_TOKEN_GROUPS_MAX_AGE=${API_TOKEN_GROUPS_MAX_AGE:-}
ADMIN_EMAILS=${ADMIN_EMAILS:-}
EOF
fi

if [ "$AUTH_MODE" = "multi" ]; then
  cat >> .env <<EOF
POSTGRES_HOST=${POSTGRES_HOST}
POSTGRES_PORT=${POSTGRES_PORT}
POSTGRES_DB=${POSTGRES_DB}
POSTGRES_USER=${POSTGRES_USER}
POSTGRES_PASSWORD=${POSTGRES_PASSWORD}
EOF
fi

# Optional MCP server (AI agents) — opt-in, off by default. Emitted to .env so
# both the compose service and mdnest-server (which adds --profile mcp) can see
# it. Secrets live in .env; docker-compose.yml references them via ${...}.
if [ "$ENABLE_MCP" = "true" ]; then
  cat >> .env <<EOF
MCP_ENABLED=true
MCP_TOKEN=${MCP_TOKEN:-}
MCP_AUTH_MODE=${MCP_AUTH_MODE:-service}
MCP_PUBLIC_URL=${MCP_PUBLIC_URL:-}
MCP_OAUTH_SECRET=${MCP_OAUTH_SECRET:-}
MCP_SSO_AUTHORIZE_URL=${MCP_SSO_AUTHORIZE_URL:-}
MCP_ALLOWED_REDIRECT_ORIGINS=${MCP_ALLOWED_REDIRECT_ORIGINS:-}
EOF
fi

echo "Generated .env"

# Build volume mount lines for backend
BACKEND_VOLUMES=""
GITSYNC_VOLUMES=""
for i in "${!MOUNT_NAMES[@]}"; do
  BACKEND_VOLUMES="$BACKEND_VOLUMES      - ${MOUNT_PATHS[$i]}:/data/notes/${MOUNT_NAMES[$i]}
"
  GITSYNC_VOLUMES="$GITSYNC_VOLUMES      - ${MOUNT_PATHS[$i]}:/data/notes/${MOUNT_NAMES[$i]}
"
done

if [ "$ENABLE_AGENTS" = "true" ] && [ -n "$AGENTS_OPENROUTER_KEY_FILE" ]; then
  AGENTS_KEY_SOURCE="$(cd -P "$(dirname "$AGENTS_OPENROUTER_KEY_FILE")" && pwd)/$(basename "$AGENTS_OPENROUTER_KEY_FILE")" || exit 1
  AGENTS_KEY_SOURCE="${AGENTS_KEY_SOURCE//\\/\\\\}"
  AGENTS_KEY_SOURCE="${AGENTS_KEY_SOURCE//\"/\\\"}"
  BACKEND_VOLUMES="${BACKEND_VOLUMES}      - type: bind
        source: \"${AGENTS_KEY_SOURCE}\"
        target: /run/secrets/mdnest-agents-openrouter-key
        read_only: true
"
fi

# Firebase mode: mount the service-account JSON (backend-only, reads for
# Admin SDK) and the web-config JSON (backend reads it, serves it inline
# via /api/config so the frontend can init the Firebase SDK).
if [ "$USER_PROVIDER" = "firebase" ]; then
  BACKEND_VOLUMES="${BACKEND_VOLUMES}      - ${FIREBASE_SERVICE_ACCOUNT}:/etc/mdnest/firebase-service-account.json:ro
      - ${FIREBASE_WEB_CONFIG}:/etc/mdnest/firebase-web-config.json:ro
"
fi

# Marp theme catalog: app-managed data that is NOT user notes. NOTES_DIR itself
# is not a volume here (each MOUNT_ namespace is bind-mounted individually), so
# the catalog would land in the container's writable layer and be discarded by
# `mdnest-server rebuild` (compose up --force-recreate). Back it with a named
# volume declared up front — same pattern as mdnest-secrets — so it survives a
# rebuild. Always declared, and empty until themes are used: a superadmin can
# turn themes on from the Features screen without coming back here.
BACKEND_VOLUMES="${BACKEND_VOLUMES}      - mdnest-marp-themes:/data/notes/.marp-themes
"
MARP_THEMES_NAMED_VOLUME="  mdnest-marp-themes:"

# SSH key for git pull/push (backend sync button + git-sync sidecar)
# HTML pages: app data that is not notes, so it needs its own volume or a
# rebuild loses it. A host folder when PAGES_DIR is set, a named volume
# otherwise.
PAGES_NAMED_VOLUME=""
if [ "$ENABLE_PAGES" = "true" ]; then
  if [ -n "$PAGES_DIR" ]; then
    mkdir -p "$PAGES_DIR"
    BACKEND_VOLUMES="${BACKEND_VOLUMES}      - ${PAGES_DIR}:/data/pages
"
  else
    BACKEND_VOLUMES="${BACKEND_VOLUMES}      - mdnest-pages:/data/pages
"
    PAGES_NAMED_VOLUME="  mdnest-pages:"
  fi
fi

SSH_KEY_VOLUME=""
SSH_KEY_GITSYNC=""
if [ -n "$SSH_KEY_PATH" ]; then
  if [ -f "$SSH_KEY_PATH" ]; then
    SSH_KEY_VOLUME="      - ${SSH_KEY_PATH}:/root/.ssh/deploy_key:ro
"
    SSH_KEY_GITSYNC="      - ${SSH_KEY_PATH}:/ssh-key:ro
"
    BACKEND_VOLUMES="${BACKEND_VOLUMES}${SSH_KEY_VOLUME}"
    GITSYNC_VOLUMES="${GITSYNC_VOLUMES}${SSH_KEY_GITSYNC}"
    echo "SSH key: $SSH_KEY_PATH (mounted for git pull/push)"
  else
    echo "Warning: SSH_KEY_PATH=$SSH_KEY_PATH does not exist, skipping"
  fi
fi

# Check for deploy keys
if [ -d "git-sync/keys" ]; then
  KEY_COUNT=$(find git-sync/keys -maxdepth 1 -type f ! -name "*.pub" ! -name ".gitkeep" 2>/dev/null | wc -l | tr -d ' ')
  if [ "$KEY_COUNT" -gt 0 ]; then
    echo "Found $KEY_COUNT deploy key(s) in git-sync/keys/"
    # Mount keys into backend too (so sync button can use per-namespace keys)
    BACKEND_VOLUMES="${BACKEND_VOLUMES}      - ./git-sync/keys:/keys:ro
"
  else
    echo "Warning: git-sync/keys/ exists but has no private keys."
    echo "  Add a shared key:        ssh-keygen -t ed25519 -f git-sync/keys/default -N \"\""
    echo "  Or one per namespace:    ssh-keygen -t ed25519 -f git-sync/keys/<namespace> -N \"\""
  fi
else
  mkdir -p git-sync/keys
  echo "Created git-sync/keys/ — add SSH keys for git-sync to push:"
  echo "  Add a shared key:        ssh-keygen -t ed25519 -f git-sync/keys/default -N \"\""
  echo "  Or one per namespace:    ssh-keygen -t ed25519 -f git-sync/keys/<namespace> -N \"\""
fi

# Build backend depends_on and extra environment for multi mode
BACKEND_DEPENDS=""
BACKEND_EXTRA_ENV=""
POSTGRES_SERVICE=""
EXTRA_VOLUMES=""

if [ "$AUTH_MODE" = "multi" ]; then
  BACKEND_EXTRA_ENV="      - POSTGRES_HOST=${POSTGRES_HOST}
      - POSTGRES_PORT=${POSTGRES_PORT}
      - POSTGRES_DB=${POSTGRES_DB}
      - POSTGRES_USER=${POSTGRES_USER}
      - POSTGRES_PASSWORD=\${POSTGRES_PASSWORD}
"

  # Only add postgres container if using default internal hostname
  if [ "$POSTGRES_HOST" = "postgres" ]; then
    BACKEND_DEPENDS="    depends_on:
      postgres:
        condition: service_healthy
"
    POSTGRES_SERVICE="
  postgres:
    image: postgres:16-alpine
    environment:
      - POSTGRES_DB=${POSTGRES_DB}
      - POSTGRES_USER=${POSTGRES_USER}
      - POSTGRES_PASSWORD=\${POSTGRES_PASSWORD}
    volumes:
      - mdnest-pgdata:/var/lib/postgresql/data
    healthcheck:
      test: [\"CMD-SHELL\", \"pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}\"]
      interval: 5s
      timeout: 3s
      retries: 5
    restart: unless-stopped
"
    EXTRA_VOLUMES="  mdnest-pgdata:"
  fi
fi

# Caddy HTTPS proxy
CADDY_SERVICE=""
CADDY_VOLUMES=""
if [ -n "$CADDY_DOMAIN" ]; then
  echo "Caddy HTTPS: enabled for $CADDY_DOMAIN"

  # Generate Caddyfile
  cat > Caddyfile <<CADDYEOF
${CADDY_DOMAIN} {
    reverse_proxy frontend:80
}
CADDYEOF
  # Script-mode pages: their own site, straight to the backend's pages
  # listener, which serves page files and nothing else.
  CADDY_PAGES_PORT=""
  if [ "$ENABLE_PAGES" = "true" ] && [ -n "$PAGES_ORIGIN" ]; then
    cat >> Caddyfile <<CADDYEOF

${PAGES_ORIGIN} {
    reverse_proxy backend:8081
}
CADDYEOF
    case "$PAGES_PORT" in
      ""|80|443) ;;
      *) CADDY_PAGES_PORT="
      - \"${PAGES_PORT}:${PAGES_PORT}\"" ;;
    esac
  fi
  echo "Generated Caddyfile"

  # Backend/frontend use expose (internal only) when Caddy is in front
  BACKEND_PORT_LINE="    expose:
      - \"8080\""
  FRONTEND_PORT_LINE="    expose:
      - \"80\""

  CADDY_SERVICE="
  caddy:
    image: caddy:2-alpine
    ports:
      - \"80:80\"
      - \"443:443\"${CADDY_PAGES_PORT}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    depends_on:
      - frontend
    restart: unless-stopped
"
  CADDY_VOLUMES="  caddy-data:
  caddy-config:"
else
  # BIND_ADDRESS may be a single IP or a comma-separated list (e.g.
  # "127.0.0.1,100.73.118.115" to bind localhost + a Tailscale address).
  # Docker rejects a multi-IP value inside one port mapping, so emit one
  # mapping line per IP.
  BACKEND_PORT_LINE="    ports:"
  FRONTEND_PORT_LINE="    ports:"
  IFS=',' read -ra BIND_IPS <<< "$BIND_ADDRESS"
  BIND_FRAGILE=""
  for ip in "${BIND_IPS[@]}"; do
    ip="${ip// /}"
    [ -z "$ip" ] && continue
    BACKEND_PORT_LINE="${BACKEND_PORT_LINE}
      - \"${ip}:${BACKEND_PORT}:8080\""
    FRONTEND_PORT_LINE="${FRONTEND_PORT_LINE}
      - \"${ip}:${FRONTEND_PORT}:80\""
    # Script-mode pages: the backend's pages listener on the second port.
    if [ "$ENABLE_PAGES" = "true" ] && [ -n "$PAGES_PORT" ]; then
      BACKEND_PORT_LINE="${BACKEND_PORT_LINE}
      - \"${ip}:${PAGES_PORT}:8081\""
    fi
    # Docker only publishes a port if the IP is on an interface at the moment
    # the container starts. A Tailscale, VPN or DHCP address can come up after
    # Docker does (a reboot, a Docker restart), and then the container runs
    # with no port published and nothing logs it (issue #126).
    case "$ip" in
      127.0.0.1|0.0.0.0|::1|::) ;;
      *) BIND_FRAGILE="${BIND_FRAGILE:+$BIND_FRAGILE, }$ip" ;;
    esac
  done
  if [ -n "${BIND_FRAGILE:-}" ]; then
    echo "  Warning: BIND_ADDRESS includes $BIND_FRAGILE."
    echo "           Docker publishes a port only if that IP exists when the"
    echo "           container starts. After a reboot or a Docker restart the"
    echo "           address may not be up yet, and mdnest then runs with no port"
    echo "           published (connection refused, 502 from a proxy)."
    echo "           Safer: BIND_ADDRESS=127.0.0.1 with a reverse proxy in front"
    echo "           (Caddy, nginx, or 'tailscale serve'). See docs/setup.md."
  fi
fi

# MCP server (AI agents) — optional, opt-in via ENABLE_MCP=true. Gated behind
# the compose "mcp" profile so the service is only started when mdnest-server
# detects MCP_ENABLED (adds --profile mcp). Reaches the backend over the
# internal compose network; the /mcp endpoint is published on the host.
MCP_SERVICE=""
if [ "$ENABLE_MCP" = "true" ]; then
  MCP_AUTH_MODE="${MCP_AUTH_MODE:-service}"
  MCP_HTTP_PORT="${MCP_HTTP_PORT:-3000}"
  echo "MCP server: enabled (auth mode: ${MCP_AUTH_MODE}, endpoint :${MCP_HTTP_PORT}/mcp)"
  if [ "$MCP_AUTH_MODE" = "service" ] && [ -z "$MCP_TOKEN" ]; then
    echo "  Warning: MCP_TOKEN is empty. Create an API token in Settings > API"
    echo "           Tokens, set MCP_TOKEN in $CONF, then run ./mdnest-server rebuild."
  fi
  MCP_OAUTH_ENV=""
  if [ "$MCP_AUTH_MODE" = "oauth" ]; then
    MCP_OAUTH_ENV="      - MCP_PUBLIC_URL=\${MCP_PUBLIC_URL}
      - MCP_OAUTH_SECRET=\${MCP_OAUTH_SECRET}
      - MCP_SSO_AUTHORIZE_URL=\${MCP_SSO_AUTHORIZE_URL}
      - MCP_ALLOWED_REDIRECT_ORIGINS=\${MCP_ALLOWED_REDIRECT_ORIGINS}
"
  fi
  MCP_SERVICE="
  mcp:
    build: ./mcp-server
    profiles:
      - mcp
    depends_on:
      - backend
    environment:
      - MDNEST_URL=http://backend:8080
      - MDNEST_TOKEN=\${MCP_TOKEN}
      - MCP_TRANSPORT=http
      - MCP_HTTP_HOST=0.0.0.0
      - MCP_HTTP_PORT=3000
      - MCP_HTTP_PATH=/mcp
      - MCP_AUTH_MODE=${MCP_AUTH_MODE}
${MCP_OAUTH_ENV}    ports:
      - \"${MCP_HTTP_PORT}:3000\"
    restart: unless-stopped
"
fi

# Generate docker-compose.yml
cat > docker-compose.yml <<EOF
services:
  backend:
    build:
      context: ./backend
      args:
        GIT_COMMIT: \${GIT_COMMIT:-unknown}
        BUILD_TIME: \${BUILD_TIME:-unknown}
${BACKEND_PORT_LINE}
    env_file:
      - .env
${BACKEND_DEPENDS}    volumes:
${BACKEND_VOLUMES}      - mdnest-secrets:/data/secrets
    environment:
      - NOTES_DIR=/data/notes
      - SECRETS_DIR=/data/secrets
${BACKEND_EXTRA_ENV}    restart: unless-stopped

  frontend:
    build:
      context: ./frontend
      # The repo-root mdnest CLI, served at /cli/mdnest (needs Compose 2.17+).
      additional_contexts:
        cli: .
${FRONTEND_PORT_LINE}
    depends_on:
      - backend
    restart: unless-stopped
${POSTGRES_SERVICE}${CADDY_SERVICE}
  git-sync:
    image: alpine/git:latest
    profiles:
      - sync
    volumes:
${GITSYNC_VOLUMES}      - ./git-sync/sync.sh:/sync.sh:ro
      - ./git-sync/keys:/keys:ro
    environment:
      - GIT_AUTHOR_NAME=\${GIT_AUTHOR_NAME}
      - GIT_AUTHOR_EMAIL=\${GIT_AUTHOR_EMAIL}
      - GIT_COMMITTER_NAME=\${GIT_AUTHOR_NAME}
      - GIT_COMMITTER_EMAIL=\${GIT_AUTHOR_EMAIL}
      - GIT_SYNC_INTERVAL=${GIT_SYNC_INTERVAL:-600}
    working_dir: /data/notes
    entrypoint: /bin/sh
    command: ["/sync.sh"]
    restart: unless-stopped
${MCP_SERVICE}
volumes:
  mdnest-secrets:
${MARP_THEMES_NAMED_VOLUME}${PAGES_NAMED_VOLUME:+
$PAGES_NAMED_VOLUME}
${EXTRA_VOLUMES}
${CADDY_VOLUMES}
EOF

echo "Generated docker-compose.yml"
echo ""
echo "Ready! Run:"
echo "  ./mdnest-server start"
echo ""
if [ -n "$CADDY_DOMAIN" ]; then
  echo "Then open https://${CADDY_DOMAIN}"
else
  echo "Then open http://localhost:${FRONTEND_PORT}"
fi
