# Named workspace agents (optional)

Agents are off by default. The install owner enables them with
`ENABLE_AGENTS=true`. With the flag off, mdnest registers no agent routes,
loads no agent UI code and makes no AI provider calls.

This development preview supports Manual mode, Login mode with a restricted
Claude host runner, and server-side OpenRouter mode with an install-owned key
and model allowlist. Codex definitions stay unavailable because
full tool isolation has not been verified. Named agents do not join active
local crews.

## Create an agent

1. Choose a workspace, then open **Agents** below its name in the sidebar.
2. Choose **Create agent**. This needs workspace-admin or superadmin access.
3. Pick a handle, title, mascot and run mode. Set the knowledge folder and prompt.
4. Save. The definition is an ordinary note, such as `Agents/ProjectExpert.md`.

Everyone who can use this agent can see its prompt and memory. Don't put
secrets here. Even someone whose note access covers only one folder can read
the catalogue, prompt and memory. Knowledge notes still use the caller's access.

Handles use 2 to 32 letters, digits or hyphens, start with a letter or digit,
and are unique in a workspace. A person's account name cannot be used as an
agent handle. Unknown modes are shown as unavailable. Choose **Off** to disable
one definition without deleting its note.

Only workspace admins and the superadmin may change definitions. This applies
to normal note editing, CLI and MCP writes, uploads, task updates, folder
removal, moves and copies into `Agents/`. Removing the front matter first does
not bypass the check. The one user in single-user mode is the admin.

## Call an agent in a chat

Type `@` in a chat, then choose an agent from the same list as the people.
Agents have a mascot and an **agent** label. Send your question with its handle,
for example `@ProjectExpert explain the release process`.

For a Manual agent, choose **Copy prompt** on the card below your message.
Paste the prompt into your own running AI session. It gives that session the
agent's prompt, memory, knowledge folder, chat path and one command to post a
reply using its handle. New calls include `--agent-call` with a one-use call id.
Only the account that asked can use it, in that original chat. This lets a
reader post the requested reply without receiving general chat or note write
access. The reply still shows the account that posted it. A restart or 30 minutes
without a reply expires the call; mention the agent again. The CLI sends the id
in a dedicated header, never a URL, and does not print it in its result. The id
is not written into chat metadata or exposed to other readers.

Manual mode does not start a model or send your notes to a provider from the
server. Your external AI session may send notes to the provider you configured
there. A copied prompt cannot sandbox that session or remove permissions from
its existing tools and credentials. Use your own mdnest account, keep that
session's permissions narrow and review any write it proposes. The server
still enforces that account's grants and protects agent definitions.

An empty knowledge folder means the whole workspace. Read-only is the default.
The write checkbox records the definition's policy for creating and editing
notes inside that folder; it never permits deletion. It changes the permission
instruction in a Manual prompt, not the external session's existing token
rights. Login calls remain answer-only in this development preview.

A `ChatGifs/avatar-HANDLE.*` image still takes precedence over an agent's mascot.

## Login mode (optional host runner)

The backend cannot use your host's signed-in CLI from inside Docker. Run this
on the host with Node 22 or newer, using an mdnest namespace-admin or superadmin
account:

```bash
mdnest agent serve @work/engineering
```

You can name several `@alias/namespace` targets. With none, it serves accessible
namespaces on your default server. The runner needs its own read access to the
chat and knowledge notes, as well as management scope. Invite its account to
private chats. Every supplied note must be readable by both the caller and the
runner; admin status alone does not grant content access.

The runner sends a heartbeat every 30 seconds. After 90 seconds without one,
Login agents show that no supported signed-in runner is connected. Settings >
Agents shows the current workspace's status and the commands to run.

Each call starts Claude with no shell, file, MCP, skill or custom tools, in an
empty working folder with a temporary `HOME`. User settings, hooks, plugins and
instructions are not copied. Managed policy settings still apply. On macOS the
CLI can use its Keychain sign-in. On Linux the runner copies only `~/.claude/.credentials.json` (or that file under
`CLAUDE_CONFIG_DIR`) into the temporary home. Sign into Claude on the host
first. The real Linux sign-in and credential-refresh flow is not confirmed;
the isolated credential-file path is covered by fake-CLI tests. A missing
sign-in leaves the agent unavailable rather than restoring the host's HOME.

The server rechecks the caller's token and current access before providing
context and before posting the reply. It supplies the last 20 chat messages,
a bounded list of knowledge paths and up to eight relevant notes, at most
48 KB of note text. No mdnest token is given to the AI child. The child has
five minutes to answer; process-group cleanup also stops its descendants.
One call runs per agent, up to ten more wait, and the host starts at most two
AI children. Errors and queue limits produce a short system message.

Calls and leases are kept in memory, so a server restart cancels pending work.
Mention the agent again after a restart. Login calls in this preview only
answer in the chat; they do not create, edit, move or delete knowledge notes,
even when `can-write` is true. Codex remains unavailable because its CLI's
full tool-disable controls have not been verified. Read-only sandboxing is
not used as a substitute.

### Run the host runner as a user service

```bash
mdnest agent install-service @work/engineering --print
mdnest agent install-service @work/engineering
```

The first command prints the service file without installing it. The second
creates a macOS launchd or Linux systemd user service. The file contains the
CLI path, targets and environment paths, never tokens. It reads your normal
mdnest connections on startup. A different existing service file is refused,
not overwritten. Keep the CLI installed at a stable path.

On macOS the service is `dev.mdnest.agents`, with its log at
`~/.config/mdnest/agent-runner.log`. On Linux it is `mdnest-agents.service`;
read its log with `journalctl --user -u mdnest-agents`. User services start with
the user's session. A Linux host that must run it before login also needs a
system administrator to enable lingering for that account. To stop it:

```bash
launchctl bootout gui/$(id -u) "$HOME/Library/LaunchAgents/dev.mdnest.agents.plist"
```

```bash
systemctl --user disable --now mdnest-agents.service
```

## OpenRouter mode (optional server-side calls)

The install owner configures one key with `AGENTS_OPENROUTER_KEY_FILE` or
`AGENTS_OPENROUTER_KEY`, plus an exact model allowlist in
`AGENTS_OPENROUTER_MODELS`. The editor never accepts or stores keys. Choose a
model from that allowlist in the definition.

The default base URL is `https://openrouter.ai/api/v1`. An install owner can
set `AGENTS_OPENROUTER_BASE_URL` to an OpenAI-compatible gateway. Note text,
the prompt, memory and the recent chat context leave the server for that
configured host when someone calls the agent. Use HTTPS outside loopback and
check that provider's retention and privacy terms. The server refuses redirects
so credentials do not follow a response to another host.

The server reuses the caller-scoped context builder: up to eight relevant
knowledge notes, at most 48 KB, and the last 20 chat messages. No tools are
sent to the provider, and a tool-call response is refused. Automatic calls only
answer in the original chat, never create, edit, move or delete knowledge notes.

Defaults are a 60-second request timeout, 2,000 output tokens and 200 requests
per namespace per UTC day. Each has an env override, listed in
[setup.md](setup.md). Failed attempts consume the daily limit. Counts persist
in the existing secrets volume as `agents-usage.json`, containing only dates,
namespace names and counters, never prompts or keys. A limit, timeout or
provider error posts a short system message without the raw provider error.
A missing key or a model outside the allowlist makes the agent unavailable.

## The definition note

```markdown
---
mdnest-agent: true
handle: ProjectExpert
title: Project Expert
mascot: owl
mode: manual
cli: claude
model:
knowledge: Projects
can-write: false
---

## Prompt

Explain the project and cite the notes you used.

## Memory

```

These are flat front matter fields, so no YAML package is needed. The editor
quotes scalar values and escapes `## Prompt` or `## Memory` when those reserved
headings appear inside the text of a field. Other Markdown headings are kept.
Unknown mascots use the default mascot. The editor saves through an ETag check, so
another edit is refused rather than overwritten.

## CLI and MCP

```bash
mdnest features @work
mdnest agent list @work/engineering
mdnest agent show @work/engineering ProjectExpert
mdnest agent list @work/engineering --json
```

The older `mdnest agent install`, `status` and `remove` commands still manage
the small mdnest skill installed in your AI tools. They do not create named
workspace agents.

MCP exposes `list_agents` only when the connected server has Agents on.
`server_features` reports `agents` and `agent_modes`.
