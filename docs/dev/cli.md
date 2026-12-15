# Client CLI notes (full)

The long form of the CLI rules in the root `AGENTS.md`. Read it before changing `./mdnest` or `./mdnest-server`.

## Login runner modes

What the restricted Claude may do is in one place, `restrictedClaudeArgs`. A
changed flag there needs a matching entry in the help-text check, so a CLI
without it makes Login mode unavailable. After a change run
`tests/global-agent-runner.mjs` (fake CLI) and
`tests/agent-quality/lockdown.mjs` (real CLI, needs a sign-in). Constants of the
agent runner must sit above the line that starts it, or they are not set yet
when it runs. `--tools` takes a list, so the prompt goes in on stdin.

The default named-agent runner uses the existing restricted Claude path. It
keeps an empty temporary HOME, read-only file tools, no user configuration, the explicit
optional auth-variable allowlist, and bounded process output. Sign-in is a token
from the environment, never the operator's Claude folder: on macOS the Keychain
is found through HOME, so with a temporary HOME the CLI falls back to whatever
`.credentials.json` it sees, which can be an old revoked login, and refreshing a
copy can change the operator's own sign-in. `claude auth status` says logged in
for any token, so only a real call proves it. A sign-in problem must never exit
the runner, or the service manager restarts it in a loop. Never turn this
into the trusted path because a server job asks for it. The local operator must
select `--trusted` or set `MDNEST_AGENT_TRUSTED=true` in the service configuration.

Trusted mode uses real HOME and normal user configuration/environment. Strip
internal `MDNEST_RUNNER_*` transport variables, but do not claim this confines
host credentials: the native tools can read the operator's normal files. Both
CLIs retain their default sandbox/approval policy, without a dangerous bypass.
The startup warning, catalogue badge and user/security docs must say:

Trusted runner: runs with this machine's full user access; only turn this on
where everyone who can use the agents is trusted.

Every call still owns a fresh temporary work directory and process group, with
a five-minute ceiling. Delete only that temporary directory, never the real
HOME. Claude uses `--no-session-persistence`; Codex uses `--ephemeral` and
`--no-daemon` so temporary calls do not leave transcripts or depend on a shared
background process. Native progress output is drained without logging it;
Codex's bounded final reply comes from `--output-last-message`. Keep capability
probe output separate from discarded model progress.

The earlier container experiment was dropped on 2026-11-29. The default Docker
policy stopped bubblewrap at namespace creation. Later no-network commands
with fake credentials stopped at CLI/config parsing before any canary ran.
No real credential was mounted and no Codex model call was made in a container.
The probe image and scratch files were removed. No container implementation,
namespace-isolation claim or provider-only network guarantee is shipped.

## Client CLI conventions

- Runs under `set -e` — a helper used as a bare statement must `return 0` on its success path or it aborts the script. (This also leaks into anything that *sources* the CLI: `tests/cli-unit.sh` does `set +e` right after the `MDNEST_LIB=1 source` for exactly this reason.)
- **Under `set -e`, a PLAIN assignment from a command substitution is a silent script-killer** (v4.3.2+). `x=$(cmd)` takes the substitution's exit status, so the script dies on that line and everything below it — *including the error handling written for exactly that failure* — never runs. This is not a hypothetical: it shipped in `api()` in v1.0 and survived 47 releases. `mdnest servers` printed the table header, exited with curl's `28`, and never reached the `unreachable (DNS|refused|timeout|TLS)` labels or the "works in your browser?" hint; because the server list is globbed alphabetically, one dead server also hid every healthy server sorting after it. Write `x=$(cmd) || x=""` — always — and do **not** follow it with `rc=$?`, which overwrites the real status with the now-successful assignment's `0` and reports `unreachable (curl 0)`. `run_errexit_lint` in `tests/cli-unit.sh` fails the build on a new unguarded site; it proves itself against a probe file, because a lint that cannot fail is worse than none. Two exemptions, both verified rather than assumed: `local x=$(...)` is safe (`local` is a builtin, so the status is the builtin's own — which is why the CLI is full of them), and a substitution ending `|| true)` is already guarded from the inside.
- **The same class also hides in a trailing `&&` list, and the lint cannot see it.** `[ -n "$x" ] && do_thing` as the *last statement of a function* makes a false test the function's return value, which `set -e` then treats as a failure. This was reintroduced *inside* the fix for it, and the behavioural test (`run_unreachable_suite`, "servers: unreachable server still exits 0") caught it, not the lint. Conditions inside an `if` are exempt from errexit; a trailing `&&` list is not. Prefer `if`.
- **The CLI is pull-only, so a fix does not reach anyone until they run `mdnest update`** (v4.3.2+). Nothing pushes, and the in-app banner tracks the *server*, not the CLI. Before v4.3.2 the only version check was a MAJOR mismatch at login, which is how a bug present since v1.0 stayed invisible to every client running it. `version_gt()` + `cli_update_notice()` now print one line — naming both versions and the exact command — in `mdnest servers`, `mdnest whoami`, and `mdnest login`. Deliberately **not** on every command (there is no update cache, and a per-read check would be its own bug), and deliberately compared against the **server's** version rather than GitHub's latest: no extra network call, no new failure mode, and CLI + server ship from the same repo at the same number. Known limitation, stated rather than hidden: a client whose server is *also* stale hears nothing. `version_gt` is pure bash — no python3, no jq, and no `sort -V` (busybox sort has none) — and is pre-release aware the same way `isVersionNewer` in `App.jsx` is, so a `-dev` build never nags about the release it is a candidate for.
- **A read-modify-write must carry the version it read.** `mdnest edit`
  (v4.4.0+) exists because the only way to change one line used to be `read` +
  rebuild + `write`, and a plain `PUT` overwrites whatever the web UI,
  git-sync, or another agent saved in between while printing
  `{"status":"ok"}`. The PUT sends `If-Match` with the ETag from its own read,
  so the backend answers 409 instead. Two things this needed and a naive
  version would miss: `api()` had to grow an optional response-header dump
  (`-D`) because the ETag is only in the headers — do **not** recompute it
  client-side from the content, that duplicates `canonicalForETag` in a second
  language and silently rots; and the splice is **pure bash parameter
  expansion**, not sed/awk, because a note is arbitrary markdown — a regex tool
  reads `.`/`*`/`[` in the needle and expands `&`/`\1` in the replacement,
  corrupting exactly the code fences people keep in notes. Quoting the pattern
  inside `${...}` forces literal matching and needs no python3/jq/awk tier at
  all.
- **`$( )` strips trailing newlines, so every capture of note content needs a
  sentinel.** `x=$(cmd)` silently deletes the note's final newline, which turns
  "leave the rest of the file alone" into a lie. `cmd_edit` captures as
  `$(... ; printf 'X')` and strips the `X`. This bit twice in one change — once
  on the read and again on the splice result — and the second one survived the
  first fix. Note the read uses `&&` before the `printf`, not `;`: with `;` the
  status is printf's `0` and a failed `api()` sails straight past its error
  handling.
- **Body content goes to curl as `--data-raw`, never `-d`.** `-d @foo` makes
  curl read a *file* called `foo`, so a note whose content merely STARTS with
  `@` (`@mention …`) could not be created, written, appended or prepended —
  it failed with curl's exit 26, surfaced as "couldn't reach the server".
  Shipped in v1.0, fixed in v4.4.0. `--data-raw` is `-d` without that case.
- **Every python3 call goes through `py()`** (v4.1.2+), never `python3` directly. It passes `-S` (skip site initialisation, so a user's broken site-packages/`.pth` can't print a traceback into our output — issue #87) and `-E` (ignore `PYTHON*` env), drops python's stderr, and returns its exit status. **Gate on the result, not on presence:** `have python3` passing does not mean python3 *works*, so every call site must fall through to its pure-bash/awk tier when `py` fails. A present-but-broken interpreter is the failure mode that bit us, not a missing one.
- Dependency tiers, in order: python3 (`py`) → jq → pure bash/awk. The awk tier is not a token gesture; it is the tier that runs on a fresh machine, and `tests/e2e-docker.sh` proves it in a bare alpine container with neither python3 nor jq.
- **Human-facing output is rendered in awk only** — `format_tree` / `format_namespaces` for `mdnest list` have deliberately no python3/jq tier, so a listing is byte-identical on every machine and a broken python can't garble it. Verified on gawk, mawk and busybox awk. Raw API JSON stays available behind `--json` / `MDNEST_JSON=1` for scripts; don't make raw JSON the default output of a command again.
- Adding a command means three edits: the `case` dispatch, the help **Commands** list, and the help **Examples** block (`grep -c '<cmd>' mdnest` ≥ 3).
- **A download never trusts the server with where it lands** (issue #114). `mdnest download` writes to a temp file in the target folder and renames it only after a non-error status, so a refusal (413/403) leaves nothing behind; it never overwrites an existing local file; and `disposition_filename` reduces the server-chosen name to a bare file name (no folder part, decoded `%2F` included, no leading dots). The move/copy request body is built with `json_str`, pure bash, so a quote or backslash in a path cannot break the JSON on the no-python3 tier.
- **The frontend image serves the repo-root CLI at `/cli/mdnest`** (v4.8.5+), with `frontend/public/cli/install.sh` beside it. The script is outside the `frontend/` build context, so it comes in as a named build context `cli` (repo root): `additional_contexts` in the compose file `setup.sh` writes (needs Compose 2.17+, which `setup.sh` checks and names), `build-contexts: cli=.` in `release.yml` and `ci.yml`, and `--build-context cli=.` for a hand `docker build`. Without it `COPY --from=cli` fails the build on purpose. Never commit a second copy of the script. `tests/setup-cli-context.sh --build` does a real compose build from the generated file; `tests/e2e-browser.sh` checks `/cli/mdnest` is byte-identical and runs the tab's Install command, then its Connect command on a pty. The installer only installs: installing and connecting are separate steps in the tab on purpose. nginx's `/cli/` location 404s on a miss, never the SPA's index.html.
- **`mdnest login <url>` with no token prompts on `/dev/tty`, never stdin** (v4.8.5+): under `curl ... | bash` stdin is the pipe. No terminal means exactly the old usage + exit 1, so scripts are unchanged. A pty test must wait for the terminal's ECHO flag to go off before typing the token (`tests/pty-drive.py`), or the kernel echoes it and the "not echoed" check is a race. `MDNEST_TTY` is the test hook for "no terminal".
- `mdnest update --server @alias` (v4.8.5+) fetches only that server's `/cli/mdnest`, never GitHub, since the point is to match the server.
- `mdnest update` self-updates from `raw.githubusercontent.com/.../main` — so a CLI fix reaches users when it lands on `main`, independent of the tag/Release (those drive the in-app *server* update banner). Corollary: the CLI installed on this machine lags `develop`, so test with `./mdnest`, not `mdnest`.
- **Never print `<angle brackets>` inside a command you tell the user to RUN** (v4.1.3+). `<name>` is a shell redirection, so a hint like `mdnest login @<name> ...` errors in zsh and bash the moment it's pasted — the recovery instruction became a second error. Use literal placeholder words (`@myserver`, `mdnest_yourtoken`) whenever real values are being substituted in. Bracket notation is still fine in `Usage:`/`--help` *synopses*, which nobody pastes. `tests/cli-unit.sh` asserts no suggested command contains a bracket.
- **Validate before you conclude, and before you persist.** Two failures of the same shape shipped together in `login`: reporting "this server has no SERVER_ALIAS configured" for a host we never reached (the curl exit code was thrown away, so "couldn't connect" and "connected, no alias" were one empty string), and saving a non-URL to disk — where it became the *default* server. Keep curl's exit status when the reason matters (`fetch_server_config` + `curl_reason`), and never write config you haven't validated.

