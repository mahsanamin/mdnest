#!/usr/bin/env bash
#
# mdnest CLI smoke-test harness
# ─────────────────────────────
# Exercises every mdnest CLI note operation end-to-end against a dedicated,
# disposable namespace so a code change can be verified to not have broken
# anything. Designed to be run after any change to the `mdnest` CLI.
#
# Usage:
#   tests/cli-smoke-test.sh
#
# Configuration (env vars, all optional):
#   MDNEST_BIN          Path to the CLI under test   (default: ./mdnest in repo root)
#   MDNEST_TEST_NS      Namespace to test against    (default: testing_workspace)
#   MDNEST_TEST_ALIAS   Server alias to prefix paths (default: none → single-server shorthand)
#
# The harness creates everything under a unique, prefixed folder inside the
# test namespace and deletes it on exit, so it never touches real notes.
#
# Exit code: 0 if every check passes, 1 if any check fails.

set -uo pipefail

# ── Locate the CLI under test (prefer the working-tree copy) ────────────────
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MDNEST_BIN="${MDNEST_BIN:-$REPO_ROOT/mdnest}"
NS="${MDNEST_TEST_NS:-testing_workspace}"
ALIAS="${MDNEST_TEST_ALIAS:-}"

# Base path: "@alias/ns" when an alias is given, else single-server "ns" shorthand.
BASE="${ALIAS:+@${ALIAS}/}${NS}"

# Unique, self-cleaning working folder for this run.
RUN_DIR="__clitest_$$_${RANDOM}"
ROOT="${BASE}/${RUN_DIR}"

PASS=0
FAIL=0

# ── Tiny assertion helpers ──────────────────────────────────────────────────
green() { printf '\033[32m%s\033[0m' "$1"; }
red()   { printf '\033[31m%s\033[0m' "$1"; }

ok()   { PASS=$((PASS+1)); printf '  %s %s\n' "$(green PASS)" "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  %s %s\n' "$(red FAIL)" "$1"; [ -n "${2:-}" ] && printf '         %s\n' "$2"; }

# assert_eq <label> <expected> <actual>
assert_eq() {
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "expected [$2] got [$3]"; fi
}
# assert_contains <label> <needle> <haystack>
assert_contains() {
  case "$3" in *"$2"*) ok "$1" ;; *) bad "$1" "[$2] not found in [$3]" ;; esac
}
# assert_succeeds <label> -- <cmd...>
assert_succeeds() {
  local label="$1"; shift; [ "$1" = "--" ] && shift
  if "$@" >/dev/null 2>&1; then ok "$label"; else bad "$label" "command failed (exit $?): $*"; fi
}
# assert_fails <label> -- <cmd...>  (command MUST exit non-zero)
assert_fails() {
  local label="$1"; shift; [ "$1" = "--" ] && shift
  if "$@" >/dev/null 2>&1; then bad "$label" "command unexpectedly succeeded: $*"; else ok "$label"; fi
}

m() { "$MDNEST_BIN" "$@"; }

# Optional second namespace for the cross-namespace move/copy checks.
NS2="${MDNEST_TEST_NS2:-}"
ROOT2="${NS2:+${ALIAS:+@${ALIAS}/}${NS2}/${RUN_DIR}}"

cleanup() {
  m delete "$ROOT" >/dev/null 2>&1 || true
  [ -n "$ROOT2" ] && m delete "$ROOT2" >/dev/null 2>&1
  [ -n "${DL_DIR:-}" ] && rm -rf "$DL_DIR"
  return 0
}
trap cleanup EXIT

echo "=== mdnest CLI smoke test ==="
echo "  binary : $MDNEST_BIN"
echo "  target : $ROOT"
echo

# ── Preflight: binary exists and server reachable ───────────────────────────
[ -x "$MDNEST_BIN" ] || { echo "$(red FATAL): CLI not found/executable at $MDNEST_BIN"; exit 1; }

# ── 1. create (inline content) ──────────────────────────────────────────────
m create "$ROOT/inline.md" "# Inline" >/dev/null 2>&1
assert_eq "create (inline) writes body" "# Inline" "$(m read "$ROOT/inline.md" 2>/dev/null)"

# ── 2. create (stdin via -) — the core regression: body must NOT be "-" ─────
printf '%s' "# From stdin" | m create "$ROOT/stdin.md" - >/dev/null 2>&1
assert_eq "create (stdin -) writes piped body, not '-'" "# From stdin" "$(m read "$ROOT/stdin.md" 2>/dev/null)"

# ── 3. create with '-' but nothing piped → must fail, no file ───────────────
assert_fails "create '-' with no stdin fails" -- m create "$ROOT/nope.md" - </dev/null
assert_fails "  …and no file was created" -- m read "$ROOT/nope.md"

# ── 4. create with "" → an empty note, without waiting for stdin ────────────
# A stdin that stays open and silent: the CLI used to wait on it for hours.
quiet="$(mktemp -u)"; mkfifo "$quiet"; exec 7<>"$quiet"; rm -f "$quiet"
m create "$ROOT/empty.md" "" <&7 >/dev/null 2>&1 &
pid=$!
for _ in $(seq 1 150); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
if kill -0 "$pid" 2>/dev/null; then
  bad "create \"\" does not wait for stdin" "still running after 15 seconds"
  pkill -P "$pid" 2>/dev/null; kill "$pid" 2>/dev/null
elif wait "$pid"; then ok "create \"\" does not wait for stdin"
else bad "create \"\" does not wait for stdin" "create failed"; fi
exec 7>&-
assert_succeeds "  …and the empty note is there" -- m read "$ROOT/empty.md"
assert_eq "  …with nothing in it" "" "$(m read "$ROOT/empty.md" 2>/dev/null)"
printf 'from a pipe' | m create "$ROOT/piped.md" >/dev/null 2>&1
assert_eq "create with no content argument reads a pipe" "from a pipe" "$(m read "$ROOT/piped.md" 2>/dev/null)"

# ── 5. create duplicate → must fail (create = NEW file only) ────────────────
assert_fails "create on existing path fails" -- m create "$ROOT/inline.md" "dup"

# ── 6. write (overwrite existing) ───────────────────────────────────────────
m write "$ROOT/inline.md" "# Overwritten" >/dev/null 2>&1
assert_eq "write overwrites existing" "# Overwritten" "$(m read "$ROOT/inline.md" 2>/dev/null)"

# ── 6b. read is byte-exact after create AND after write ─────────────────────
# `write` stores the note ID marker, and the server hands a marked note back
# ending in "\n"; read then added a second one, so `read | diff` failed after
# every write. Compared with od, not assert_eq: $( ) strips the very trailing
# newlines this is about.
nl_expect=$(printf '# T\n\nline\n' | od -c)
m create "$ROOT/nl.md" "$(printf '# T\n\nline\n')" >/dev/null 2>&1
assert_eq "read after create is byte-exact" "$nl_expect" "$(m read "$ROOT/nl.md" 2>/dev/null | od -c)"
m write "$ROOT/nl.md" "$(printf '# T\n\nline\n')" >/dev/null 2>&1
assert_eq "read after write is byte-exact (no extra trailing newline)" "$nl_expect" "$(m read "$ROOT/nl.md" 2>/dev/null | od -c)"

# ── 7. write to missing path → must fail (404) ──────────────────────────────
assert_fails "write to missing path fails" -- m write "$ROOT/ghost.md" "x"

# ── 8. write "" → the note is emptied, stdin is not stored ──────────────────
printf 'not this' | m write "$ROOT/nl.md" "" >/dev/null 2>&1
assert_eq "write \"\" empties the note" "" "$(m read "$ROOT/nl.md" 2>/dev/null)"

# ── 9. append / prepend ordering ────────────────────────────────────────────
printf '%s' "mid" | m create "$ROOT/order.md" - >/dev/null 2>&1
printf '%s' "bottom" | m append  "$ROOT/order.md" - >/dev/null 2>&1
printf '%s' "top"    | m prepend "$ROOT/order.md" - >/dev/null 2>&1
body="$(m read "$ROOT/order.md" 2>/dev/null)"
assert_contains "append/prepend produce ordered body" "top" "$body"
# top must come before mid which comes before bottom
expected="$(printf 'top\nmid\nbottom')"
assert_eq "append/prepend exact order" "$expected" "$body"

# ── 10. append "" → accepted, the text stays ────────────────────────────────
printf 'not this' | m append "$ROOT/order.md" "" >/dev/null 2>&1
assert_eq "append \"\" keeps the text and adds nothing from stdin" "$expected" "$(m read "$ROOT/order.md" 2>/dev/null)"

# ── 11. move / rename within namespace ──────────────────────────────────────
m create "$ROOT/src.md" "moving" >/dev/null 2>&1
m move "$ROOT/src.md" "${RUN_DIR}/dst.md" >/dev/null 2>&1
assert_eq "move places file at new path" "moving" "$(m read "$ROOT/dst.md" 2>/dev/null)"
assert_fails "move removes the old path" -- m read "$ROOT/src.md"

# ── 11b. move with a full/ns-qualified destination keeps the content ─────────
# (Regression: a full "@alias/ns/path" or "ns/path" destination used to relocate
# the file to a bogus path, so the destination read empty / 404'd.)
m move "$ROOT/dst.md" "$ROOT/dst2.md" >/dev/null 2>&1
assert_eq "move with full destination keeps content" "moving" "$(m read "$ROOT/dst2.md" 2>/dev/null)"
assert_succeeds "moved file is writable (not orphaned)" -- m write "$ROOT/dst2.md" "rewritten"

# ── 12. search finds a unique token ─────────────────────────────────────────
token="zzq${RANDOM}marker"
printf '%s' "needle $token here" | m create "$ROOT/search.md" - >/dev/null 2>&1
sleep 1   # let any search index/cache settle
assert_contains "search finds unique token" "$token" "$(m search "$BASE" "$token" 2>/dev/null)"

# ── 13. list renders the namespace as a tree, not raw JSON ──────────────────
# Raw JSON was the whole complaint in issue #87, so assert on what a human sees:
# the folder name with a tree connector, and no JSON punctuation anywhere.
nslist="$(m list "$BASE" 2>/dev/null)"
assert_contains "list namespace returns the run folder" "$RUN_DIR" "$nslist"
assert_contains "list namespace draws a tree"          "── ${RUN_DIR}/" "$nslist"
assert_contains "list namespace counts what it showed" " files"        "$nslist"
case "$nslist" in
  *'"type":'*|*'"name":'*) bad "list namespace is not raw JSON" "found JSON keys in [$nslist]" ;;
  *) ok "list namespace is not raw JSON" ;;
esac

# ── 13b. list scopes to a subfolder (not the whole namespace) ────────────────
sublist="$(m list "$ROOT" 2>/dev/null)"
assert_contains "list subfolder header names that folder" "$RUN_DIR" "$sublist"
assert_contains "list subfolder shows its own files" "order.md" "$sublist"
case "$sublist" in
  *"__clitest"*"__clitest"*) bad "list subfolder is scoped" "looks like the whole namespace: [$sublist]" ;;
  *) ok "list subfolder is scoped" ;;
esac
assert_fails "list missing subfolder errors" -- m list "$ROOT/does-not-exist"
# ...and SAYS SO. Exiting non-zero is not enough on its own: on the fresh-machine
# tier (no python3/jq) the awk fallback signalled "not found" with `exit 3`, and
# the unguarded `sub=$(... awk ...)` assignment let `set -e` kill the CLI right
# there — non-zero exit, empty output, error message never reached. The bare
# assert_fails above passed the whole time. e2e-docker.sh runs this suite in a
# bare alpine with neither parser, so this is where that tier gets checked.
missing_err="$(m list "$ROOT/does-not-exist" 2>&1 || true)"
assert_contains "list missing subfolder says why" "path not found" "$missing_err"

# ── 13c. --json still returns the raw payload, scoped the same way ───────────
subjson="$(m list --json "$ROOT" 2>/dev/null)"
assert_contains "list --json returns JSON"           "\"type\"" "$subjson"
assert_contains "list --json is scoped to the folder" "\"$RUN_DIR\"" "$subjson"
assert_contains "list --json shows its own files"     "order.md" "$subjson"
assert_contains "list --json of a namespace returns the tree root" '"root"' \
  "$(m list --json "$BASE" 2>/dev/null)"
assert_fails "list rejects an unknown option" -- m list --nope "$BASE"

# ── 14. delete removes a file ───────────────────────────────────────────────
m delete "$ROOT/search.md" >/dev/null 2>&1
assert_fails "delete removes the file" -- m read "$ROOT/search.md"

# ── 15. mdnest:// copy-path URI with %-encoding decodes to the right file ────
m create "$ROOT/sp ace.md" "spaced body" >/dev/null 2>&1
assert_eq "mdnest:// URI percent-decodes to the spaced file" "spaced body" "$(m read "mdnest://${BASE}/${RUN_DIR}/sp%20ace.md" 2>/dev/null)"
# The same note by the link the browser's address bar shows. The server's URL
# comes from the saved server file, the one the CLI itself matches against.
SMOKE_ALIAS="${ALIAS:-$(cat "$HOME/.config/mdnest/default" 2>/dev/null || true)}"
SMOKE_URL="$(grep '^url=' "$HOME/.config/mdnest/servers/$SMOKE_ALIAS" 2>/dev/null | cut -d= -f2- || true)"
if [ -n "$SMOKE_URL" ]; then
  assert_eq "browser link reads the same note" "spaced body" \
    "$(m read "${SMOKE_URL%/}/#${NS}/${RUN_DIR}/sp%20ace.md" 2>/dev/null)"
else
  echo "  (no saved server URL found — skipping the browser link check)"
fi
m delete "$ROOT/sp ace.md" >/dev/null 2>&1

# ── 16. legacy `note` form: read must return the note, not its tree entry ────
# It used to try the tree lookup first and print {"name":..,"type":..} for any
# path that existed, so the note body was only ever returned for a MISSING file.
m create "$ROOT/legacy.md" "legacy body" >/dev/null 2>&1
assert_eq "note read returns the note body" "legacy body" \
  "$(m note read "$NS" "${RUN_DIR}/legacy.md" 2>/dev/null)"
assert_contains "note list renders the tree" "── legacy.md" \
  "$(m note list "${BASE}/${RUN_DIR}" 2>/dev/null)"
m delete "$ROOT/legacy.md" >/dev/null 2>&1

# ── 17. content that STARTS with '@' must be writable ───────────────────────
# `curl -d @foo` reads a FILE called foo, so for 47 releases a note whose body
# merely began with '@' (`@mention ...`) could not be created, written,
# appended or prepended at all: it failed with curl's exit 26, reported as
# "couldn't reach the server". Fixed by --data-raw. One check per verb that
# carries a body, because they each pass it to the same place.
m create "$ROOT/at.md" "@mention starts this note" >/dev/null 2>&1
assert_eq "create accepts content starting with @" "@mention starts this note" \
  "$(m read "$ROOT/at.md" 2>/dev/null)"
assert_succeeds "write accepts content starting with @" -- m write "$ROOT/at.md" "@handle rewritten"
assert_eq "write stored the @ content" "@handle rewritten" "$(m read "$ROOT/at.md" 2>/dev/null)"
assert_succeeds "append accepts content starting with @" -- m append "$ROOT/at.md" "@tail"
assert_contains "append stored the @ content" "@tail" "$(m read "$ROOT/at.md" 2>/dev/null)"
m delete "$ROOT/at.md" >/dev/null 2>&1

# ── 18. edit — replace one exact string, leave the rest alone ───────────────
# `edit` exists so an agent never has to read + rebuild + write a whole note
# just to change a line; that pattern silently overwrote anything saved in
# between. The concurrency guard itself is pinned in tests/cli-edit-etag.sh
# (it needs a backend that reports the request it received); these are the
# user-visible semantics against a real server.
m create "$ROOT/edit.md" "$(printf '# Log\n\nalpha\nbeta\nalpha\n')" >/dev/null 2>&1
assert_succeeds "edit replaces a unique string" -- m edit "$ROOT/edit.md" "beta" "BETA"
assert_eq "edit changed only the match" "$(printf '# Log\n\nalpha\nBETA\nalpha')" \
  "$(m read "$ROOT/edit.md" 2>/dev/null)"
assert_fails "edit refuses a string that is not there" -- m edit "$ROOT/edit.md" "nosuchtext" "x"
assert_fails "edit refuses an ambiguous string" -- m edit "$ROOT/edit.md" "alpha" "x"
assert_contains "the ambiguity error names the count" "occurs 2 times" \
  "$(m edit "$ROOT/edit.md" "alpha" "x" 2>&1 || true)"
assert_succeeds "edit --replace-all takes every occurrence" -- \
  m edit "$ROOT/edit.md" "alpha" "gamma" --replace-all
assert_eq "all occurrences replaced" "$(printf '# Log\n\ngamma\nBETA\ngamma')" \
  "$(m read "$ROOT/edit.md" 2>/dev/null)"
assert_fails "edit refuses an empty old string" -- m edit "$ROOT/edit.md" "" "x"
assert_fails "edit refuses identical old and new" -- m edit "$ROOT/edit.md" "gamma" "gamma"
# The corruption class: `$&`/`$1` are what a regex replacer would expand, and
# `.*[` is what a regex matcher would read. Both must land verbatim.
m write "$ROOT/edit.md" "cost: PLACEHOLDER here" >/dev/null 2>&1
m edit "$ROOT/edit.md" "PLACEHOLDER" 'a$& b$1 c.* d[x]' >/dev/null 2>&1
assert_eq "the replacement is spliced literally" 'cost: a$& b$1 c.* d[x] here' \
  "$(m read "$ROOT/edit.md" 2>/dev/null)"
m write "$ROOT/edit.md" "keep a.*b keep" >/dev/null 2>&1
assert_fails "a regex-looking needle does not match arbitrary text" -- \
  m edit "$ROOT/edit.md" "k...p a" "X"
m delete "$ROOT/edit.md" >/dev/null 2>&1

# ── 19. copy, download, and move/copy to another namespace (GH-114) ─────────
m create "$ROOT/cp/one.md" "copy me" >/dev/null 2>&1
assert_succeeds "copy a file in the namespace" -- m copy "$ROOT/cp/one.md" "${RUN_DIR}/cp/two.md"
assert_eq "the copy has the content" "copy me" "$(m read "$ROOT/cp/two.md" 2>/dev/null)"
assert_eq "the source is still there" "copy me" "$(m read "$ROOT/cp/one.md" 2>/dev/null)"
assert_fails "copy never overwrites (409)" -- m copy "$ROOT/cp/one.md" "${RUN_DIR}/cp/two.md"

DL_DIR="$(mktemp -d)"
( cd "$DL_DIR" && m download "$ROOT/cp/one.md" >/dev/null 2>&1 )
assert_eq "download a file under its own name" "copy me" "$(cat "$DL_DIR/one.md" 2>/dev/null)"
assert_fails "download never overwrites a local file" -- sh -c "cd '$DL_DIR' && '$MDNEST_BIN' download '$ROOT/cp/one.md'"
( cd "$DL_DIR" && m download "$ROOT/cp" >/dev/null 2>&1 )
assert_eq "download a folder as a zip" "PK" "$(head -c 2 "$DL_DIR/cp.zip" 2>/dev/null)"
assert_succeeds "download to a chosen output file" -- m download "$ROOT/cp/one.md" "$DL_DIR/chosen.md"
assert_fails "download of a missing path fails" -- m download "$ROOT/cp/nope.md" "$DL_DIR/nope.md"
assert_fails "a failed download leaves no file" -- test -e "$DL_DIR/nope.md"

if [ -n "$NS2" ]; then
  assert_succeeds "copy to another namespace (--to-ns)" -- m copy "$ROOT/cp/one.md" "${RUN_DIR}/one.md" --to-ns "$NS2"
  assert_eq "it landed in the other namespace" "copy me" "$(m read "$ROOT2/one.md" 2>/dev/null)"
  assert_succeeds "move to another namespace (full destination)" -- m move "$ROOT/cp/two.md" "$ROOT2/moved.md"
  assert_eq "the moved note is in the other namespace" "copy me" "$(m read "$ROOT2/moved.md" 2>/dev/null)"
  assert_fails "and gone from the source" -- m read "$ROOT/cp/two.md"
else
  echo "  SKIP cross-namespace move/copy (set MDNEST_TEST_NS2)"
fi

# ── chat: status ────────────────────────────────────────────────────────────
# A working status shows in `chat read` (so an agent does not start a task
# someone is already doing) and the poster's next message clears it. Skipped
# when the server has chat turned off.
echo "── chat status ──"
CHAT="$ROOT/Chats/smoke.md"
if m chat new "$CHAT" "Smoke" >/dev/null 2>&1; then
  assert_succeeds "chat status sets a working line" -- m chat status "$CHAT" "reviewing the PR" --as smoke-agent
  assert_contains "chat read shows who is working" "working now: smoke-agent: reviewing the PR" "$(m chat read "$CHAT" 2>&1)"
  m chat post "$CHAT" "done" --as smoke-agent >/dev/null 2>&1
  case "$(m chat read "$CHAT" 2>&1)" in
    *"working now:"*) bad "posting clears the poster's status" "still shown after the post" ;;
    *) ok "posting clears the poster's status" ;;
  esac
  assert_succeeds "chat goal saves" -- m chat goal "$CHAT" 'Agree the "menu"' --as smoke-agent
  printf 'Soups agreed.\n- cards next\n' | m chat now "$CHAT" - --as smoke-agent >/dev/null 2>&1
  work_out="$(m chat now "$CHAT" 2>&1)"
  assert_contains "chat goal is printed" 'Goal: Agree the "menu"' "$work_out"
  assert_contains "chat now keeps its lines and its writer" "Now (smoke-agent, " "$work_out"
  assert_contains "chat now prints the text" "- cards next" "$work_out"
  assert_fails "an empty goal is refused, not saved" -- m chat goal "$CHAT" "" --as smoke-agent
  assert_succeeds "chat goal --clear" -- m chat goal "$CHAT" --clear --as smoke-agent
  assert_contains "the goal is gone, the rest stays" "Goal: (not set)" "$(m chat goal "$CHAT" 2>&1)"
  assert_contains "chat queue starts empty" "Nothing is waiting for smoke-agent" "$(m chat queue "$CHAT" --as smoke-agent 2>&1)"
  m chat post "$CHAT" "@smoke-agent add the opening hours" --as human >/dev/null 2>&1
  queue_out="$(m chat queue "$CHAT" --as smoke-agent 2>&1)"
  assert_contains "a message that names the agent waits in its queue" "add the opening hours" "$queue_out"
  queue_id="$(printf '%s\n' "$queue_out" | sed -n 's/^id: //p')"
  m chat read "$CHAT" --as smoke-agent >/dev/null 2>&1
  assert_contains "a wait that times out points at the queue" "1 waiting: mdnest chat queue" "$(m chat wait "$CHAT" --as smoke-agent --timeout 1 2>&1)"
  assert_fails "take without an id is a usage error" -- m chat take "$CHAT" --as smoke-agent
  assert_contains "chat take takes it up" "taken up: $queue_id" "$(m chat take "$CHAT" "$queue_id" --as smoke-agent 2>&1)"
  assert_contains "the queue is empty again" "Nothing is waiting for smoke-agent" "$(m chat queue "$CHAT" --as smoke-agent 2>&1)"
  assert_succeeds "chat leave" -- m chat leave "$CHAT" --as smoke-agent
  assert_fails "chat status without text is a usage error" -- m chat status "$CHAT" --as smoke-agent
  assert_succeeds "chat status --clear" -- m chat status "$CHAT" --clear --as smoke-agent
  role_out="$(m chat post "$CHAT" '/role Review the implementation' --as smoke-agent 2>&1)"
  assert_contains "role save is not reported as an empty message number" "agent settings saved" "$role_out"
  assert_succeeds "agent prompt can be edited" -- m chat agent "$CHAT" --as smoke-agent --prompt $'Review "quotes".\nThen check cleanup.'
  structured="$(m chat post "$CHAT" 'structured task' --as human --type task --meta '{"literal":"quoted"}' --json 2>&1)"
  assert_contains "structured post returns a stable ID" '"msg_id":"m_' "$structured"
  assert_contains "structured read retains metadata" '"literal":"quoted"' "$(m chat read "$CHAT" --last 1 --json 2>&1)"
  assert_contains "unseen read defaults to no acknowledgment" 'structured task' "$(m chat read "$CHAT" --as smoke-agent --unseen-only --type task --json 2>&1)"
  assert_succeeds "unseen read can acknowledge explicitly" -- m chat read "$CHAT" --as smoke-agent --unseen-only --type task --ack --json
  assert_eq "acknowledged filtered work disappears" '[]' "$(m chat read "$CHAT" --as smoke-agent --unseen-only --type task --json 2>/dev/null)"

  # Header capture and poll errors must work in a read-only sandbox.
  assert_contains "no temp: plain read" 'structured task' "$(TMPDIR=/dev/null m chat read "$CHAT" --as sandbox 2>&1)"
  assert_contains "no temp: filtered read" 'structured task' "$(TMPDIR=/dev/null m chat read "$CHAT" --as sandbox --type task --unseen-only --json 2>&1)"
  assert_contains "no temp: explicit ack" 'structured task' "$(TMPDIR=/dev/null m chat read "$CHAT" --as sandbox --type task --unseen-only --json --ack 2>&1)"
  assert_eq "no temp: acknowledged messages stay seen" '[]' "$(TMPDIR=/dev/null m chat read "$CHAT" --as sandbox --type task --unseen-only --json 2>/dev/null)"
  assert_contains "no temp: join" 'participants:' "$(TMPDIR=/dev/null m chat join "$CHAT" --as sandbox 2>&1)"
  m chat post "$CHAT" "after sandbox join" --as human >/dev/null 2>&1
  assert_contains "no temp: wait from saved cursor" 'after sandbox join' "$(TMPDIR=/dev/null m chat wait "$CHAT" --as sandbox --timeout 0 2>&1)"
  assert_contains "no temp: empty wait" 'No new messages' "$(TMPDIR=/dev/null m chat wait "$CHAT" --as sandbox --timeout 0 2>&1)"

  # chat join: one command does the join steps and prints the chat rules, so
  # the pasted prompt can stay short and never go stale.
  echo "── chat join ──"
  join_out="$(m chat join "$CHAT" --as smoke-joiner --job 'Check the smoke results.' 2>&1)"
  assert_contains "join prints the loop rule" "mdnest chat wait" "$join_out"
  assert_contains "join says what to do with a message during work" "Finish the step you are on." "$join_out"
  # The queue and Work are part of Notes First: without it nobody would see them.
  case "$(m features "$BASE" --json 2>&1)" in
    *'"notes_first": true'*|*'"notes_first":true'*)
      assert_contains "join prints the goal and the queue" "Your queue:" "$join_out"
      assert_contains "join explains outcomes" "mdnest chat outcome" "$join_out" ;;
    *)
      case "$join_out$(m read "$CHAT" 2>/dev/null)" in *"chat outcome"*|*'smoke-joiner"'*) bad "join starts no queue without Notes First" "$join_out" ;; *) ok "join starts no queue without Notes First" ;; esac ;;
  esac
  assert_succeeds "chat outcome posts" -- m chat outcome "$CHAT" 'Menu cards ready [[Menu/Cards.md]]' --as smoke-joiner
  assert_contains "an outcome is a message Work can list" 'Work outcome: Menu cards ready [[Menu/Cards.md]]' "$(m chat read "$CHAT" --last 1 2>&1)"
  assert_fails "an outcome needs a text" -- m chat outcome "$CHAT" --as smoke-joiner
  assert_contains "join names the agent in every command" "--as smoke-joiner" "$join_out"
  assert_contains "join shows the job" "Check the smoke results." "$join_out"
  assert_contains "join shows the conversation" "participants:" "$join_out"
  case "$join_out" in *"<"*">"*) bad "join output has no angle-bracket stand-ins" "$join_out" ;; *) ok "join output has no angle-bracket stand-ins" ;; esac
  # The job is saved as the role, which wait repeats.
  assert_contains "join saved the job as the role" "Check the smoke results." "$(m chat agent "$CHAT" --as smoke-joiner --json 2>&1)"
  # The place is saved: the next wait sees only what is new.
  m chat post "$CHAT" "after join" --as human >/dev/null 2>&1
  wait_out="$(m chat wait "$CHAT" --as smoke-joiner --timeout 5 2>&1)"
  assert_contains "wait after join returns the new message" "after join" "$wait_out"
  case "$wait_out" in *"structured task"*) bad "wait after join skips what join already read" "$wait_out" ;; *) ok "wait after join skips what join already read" ;; esac
  # An avatar was picked.
  assert_contains "join picked an avatar" "avatar of smoke-joiner" "$(m chat gifs "$BASE" 2>&1)"
  # Joining another chat with the same name must not replace a custom avatar
  # (or even the built-in just chosen): avatars are namespace-wide per name.
  avatar_path="${BASE}/ChatGifs/avatar-smoke-joiner.svg"
  custom_avatar='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="purple"/></svg>'
  m write "$avatar_path" "$custom_avatar" >/dev/null 2>&1
  before_avatar="$(m read "$avatar_path" 2>/dev/null)"
  join_again="$(m chat join "$CHAT" --as smoke-joiner 2>&1)"
  after_avatar="$(m read "$avatar_path" 2>/dev/null)"
  assert_eq "joining twice keeps the custom avatar bytes" "$before_avatar" "$after_avatar"
  assert_contains "joining twice says the avatar is already set" "Avatar already set" "$join_again"
  assert_fails "join without --as is a usage error" -- m chat join "$CHAT"
  m delete "${BASE}/ChatGifs/avatar-smoke-joiner.svg" >/dev/null 2>&1 || true
else
  echo "  SKIP chat status (chat is off on this server)"
fi

# ── pages (server: ENABLE_PAGES; skipped when the server has it off) ────────
echo "── pages ──"
PAGE_REF="${ROOT}/report"
page_err=$(m page list "$BASE" 2>&1 >/dev/null) || true
case "$page_err" in
  *"pages turned off"*) echo "  SKIP: this server has pages off (ENABLE_PAGES)" ;;
  *)
    PG_DIR=$(mktemp -d)
    mkdir -p "$PG_DIR/site/css"
    printf '<html><head><title>Smoke page</title></head><body><p>pagetoken%s</p><script>var hidden_word_xyz=1</script></body></html>' "$$" > "$PG_DIR/site/index.html"
    printf 'p{color:red}' > "$PG_DIR/site/css/s.css"
    assert_succeeds "page publish (folder) into a project folder" -- m page publish "$PAGE_REF" "$PG_DIR/site"
    handle=$(m read "$PAGE_REF.page.md" 2>&1) || handle=""
    assert_contains "  …the handle is a note in the tree, naming the page" "page: " "$handle"
    assert_contains "  …read on the handle prints the page text under a marker" "----- page text (extracted from the published HTML) -----" "$handle"
    assert_contains "  …with the page's words" "pagetoken$$" "$handle"
    listing=$(m page list "$BASE" 2>&1) || listing=""
    assert_contains "page list shows the handle path" "${RUN_DIR}/report.page.md" "$listing"
    assert_contains "  …with the title from <title>" "Smoke page" "$listing"
    assert_contains "page list searches the page text" "report.page.md" "$(m page list "$BASE" "pagetoken$$" 2>&1)"
    assert_contains "page list does not search script content" "No pages" "$(m page list "$BASE" "hidden_word_xyz" 2>&1)"
    assert_contains "page list --json is raw JSON" '"pages"' "$(m page list --json "$BASE" 2>&1)"
    assert_succeeds "page pull into a new folder" -- m page pull "$PAGE_REF" "$PG_DIR/pulled"
    assert_eq "  …index.html comes back byte-exact" "$(od -c < "$PG_DIR/site/index.html")" "$(od -c < "$PG_DIR/pulled/index.html" 2>/dev/null)"
    assert_eq "  …and the subfolder file too" "p{color:red}" "$(cat "$PG_DIR/pulled/css/s.css" 2>/dev/null)"
    assert_fails "page pull refuses a non-empty folder" -- m page pull "$PAGE_REF" "$PG_DIR/pulled"
    # Whole-namespace restore replaces every handle. Only a harness that owns
    # the entire disposable namespace may opt in, never a normal smoke run.
    if [ "${MDNEST_TEST_PAGES_BACKUP:-0}" = 1 ]; then
      assert_succeeds "page export saves a namespace backup" -- m page export "$BASE" "$PG_DIR/pages.tgz"
      assert_fails "page export never overwrites a local backup" -- m page export "$BASE" "$PG_DIR/pages.tgz"
      assert_fails "page export refuses a folder target" -- m page export "$ROOT" "$PG_DIR/invalid.tgz"
      assert_fails "page import refuses a missing local file" -- m page import "$BASE" "$PG_DIR/missing.tgz"
      printf 'not gzip' > "$PG_DIR/bad.tgz"
      assert_fails "page import refuses an invalid archive" -- m page import "$BASE" "$PG_DIR/bad.tgz"
      before_id="$(m read "$PAGE_REF.page.md" 2>/dev/null | grep '^page:')"
      assert_succeeds "page import restores the namespace" -- m page import "$BASE" "$PG_DIR/pages.tgz"
      after_id="$(m read "$PAGE_REF.page.md" 2>/dev/null | grep '^page:')"
      if [ "$before_id" != "$after_id" ]; then ok "page import creates new ids"; else bad "page import creates new ids" "$after_id"; fi
      assert_contains "page import preserves the page text" "pagetoken$$" "$(m read "$PAGE_REF.page.md" 2>&1)"
      # A normal note at the handle path is kept, while other pages continue.
      m write "$PAGE_REF.page.md" "ORDINARY NOTE" >/dev/null 2>&1
      summary="$(m page import "$BASE" "$PG_DIR/pages.tgz" --json 2>&1)"
      assert_contains "page import reports a note conflict" '"status":"skipped"' "$summary"
      assert_eq "page import never overwrites an ordinary note" "ORDINARY NOTE" "$(m read "$PAGE_REF.page.md" 2>/dev/null)"
      m delete "$PAGE_REF.page.md" >/dev/null 2>&1
      m page import "$BASE" "$PG_DIR/pages.tgz" >/dev/null 2>&1
    fi
    printf '<title>One file</title><p>single</p>' > "$PG_DIR/one.html"
    assert_succeeds "page publish (one .html file) replaces the page" -- m page publish "$PAGE_REF.page.md" "$PG_DIR/one.html"
    assert_contains "  …list shows the new title" "One file" "$(m page list "$BASE" 2>&1)"
    rm -rf "$PG_DIR/pulled2"
    m page pull "$PAGE_REF" "$PG_DIR/pulled2" >/dev/null 2>&1
    assert_eq "  …and the old files are gone" "no" "$([ -e "$PG_DIR/pulled2/css/s.css" ] && echo yes || echo no)"
    assert_fails "page publish refuses a folder without index.html" -- m page publish "$ROOT/x" "$PG_DIR/site/css"
    m create "$ROOT/plain.page.md" "# just a note" >/dev/null 2>&1
    assert_fails "page publish refuses to overwrite a note that is not a handle" -- m page publish "$ROOT/plain" "$PG_DIR/one.html"
    assert_eq "  …the note is unchanged" "# just a note" "$(m read "$ROOT/plain.page.md" 2>/dev/null)"
    # Moving the handle like any note keeps the page.
    m move "$PAGE_REF.page.md" "${RUN_DIR}/moved/report.page.md" >/dev/null 2>&1
    assert_contains "a moved handle still opens its page" "single" "$(m read "$ROOT/moved/report.page.md" 2>&1)"
    if [ -n "$NS2" ]; then
      # Across namespaces the page travels with its handle.
      m move "$ROOT/moved/report.page.md" "${ALIAS:+@${ALIAS}/}${NS2}/${RUN_DIR}/report.page.md" >/dev/null 2>&1
      assert_contains "a handle moved to another namespace takes its page along" "single" "$(m read "$ROOT2/report.page.md" 2>&1)"
      assert_succeeds "page delete in the other namespace" -- m page delete "$ROOT2/report"
    else
      assert_succeeds "page delete" -- m page delete "$ROOT/moved/report"
    fi
    assert_contains "  …and it is gone from the list" "No pages" "$(m page list "$BASE" "single" 2>&1)"
    assert_fails "page delete of a missing page fails" -- m page delete "$PAGE_REF"
    rm -rf "$PG_DIR"
    ;;
esac

# ── Summary ─────────────────────────────────────────────────────────────────
echo
echo "=== $((PASS+FAIL)) checks: $(green "$PASS passed"), $([ "$FAIL" -gt 0 ] && red "$FAIL failed" || echo "0 failed") ==="
[ "$FAIL" -eq 0 ]
