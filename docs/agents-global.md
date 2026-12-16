# Named workspace agents (optional)

Agents are off by default. The install owner enables them with
`ENABLE_AGENTS=true`. With the flag off, mdnest registers no agent routes,
loads no agent UI code and makes no AI provider calls.

This development preview supports Manual mode, Login mode with a host runner,
and server-side OpenRouter mode with an install-owned key and model allowlist.
The default Login runner restricts Claude and leaves Codex unavailable. An
explicitly trusted runner can use either CLI with the operator's normal user
access. Trusted mode is off by default. Named agents do not join active local
crews.

## Create an agent

1. Choose a workspace, then select **Agent Den** in the toolbar, beside Chats,
   Pages and Stickies. On a phone, or a narrow window with the side panel open,
   it is in the **⋯** menu. The list shows which workspace it belongs to, and
   each agent's live status: ready, busy (with the question it is answering,
   when you can read that chat), how many calls are queued, when it last
   answered, and its last error.
2. Choose **Create agent**. This needs workspace-admin or superadmin access.
3. Pick a handle, title, mascot and run mode. Pick one to five knowledge folders and set the **Job**. An agent cannot be saved without a folder. Use **Start from a job** to pick Coordinator, Researcher, Writer, Reviewer or Helper; the full text stays editable.
4. Save. The definition is an ordinary note, such as `Agents/ProjectExpert.md`.

### Knowledge folders

An agent reads notes only from its knowledge folders, subfolders included, and
only the notes the person asking can read. The list opens when you click the
field and shows how many notes each folder holds. Type to search any part of
the path. Picked folders show above the field; remove one with its **x**.

- At least one folder is required and five is the limit. The workspace root, a
  folder listed twice, and a folder inside another picked one are refused. In
  the editor, picking a parent replaces the folders inside it.
- A workspace with all its notes at the root cannot have an agent yet. Move the
  notes the agent should read into a folder first.
- A warning appears when the picked folders hold more notes than the agent can
  look through: 1,000 notes in Login mode with Claude, 256 note names in the
  other modes. You can still save.
- Chats inside a knowledge folder are not knowledge. An agent would otherwise
  find its own old answers, or quote a private chat in another one. The chat
  the question is asked in is always supplied.
- A folder that was moved or deleted is marked missing and skipped. The other
  folders still work. When all of them are missing, the agent is unavailable.
- An agent note with no folder does not run. The list shows "choose a knowledge
  folder", and a mention gets the same answer in the chat.

Everyone who can use this agent can see its job and memory. Don't put
secrets here. Even someone whose note access covers only one folder can read
the catalogue, job and memory. Knowledge notes still use the caller's access.

Handles use 2 to 32 letters, digits or hyphens, start with a letter or digit,
and are unique in a workspace. A person's account name cannot be used as an
agent handle. Unknown modes are shown as unavailable. Choose **Off** to disable
one definition without deleting its note.

Only workspace admins and the superadmin may change definitions. This applies
to normal note editing, CLI and MCP writes, uploads, task updates, folder
removal, moves and copies into `Agents/`. Removing the front matter first does
not bypass the check. The one user in single-user mode is the admin.

## Check that an agent works

Saving an agent does not prove that it can answer. Below **Save agent**, and on
the agent's card, the Agent Den says **Ready** or **Not ready** with the reason
and what to do. A Login agent with no runner also shows the command that starts
one. `mdnest agent list` and the MCP `list_agents` tool give the same reason.

When Claude or the provider refuses the model, or the provider refuses the key,
every later call would fail too. The agent is then not ready until its
definition changes, a runner connects, or a test succeeds. A refused Claude
sign-in lasts until the runner is signed in again.

**Test** asks the saved agent one short fixed question and shows the answer or
the error, and how long it took. Workspace admins have it for Login and
OpenRouter agents. It takes the same path as a mention, with the admin's own
access, and counts against the same limits, at most 4 tests a minute. Nothing is
posted in a chat or written to a note. Only the admin who started it sees the
answer, which the server keeps in memory for about an hour or until the
definition changes.

## Call an agent in a chat

Type `@` in a chat, then choose an agent from the same list as the people.
Agents have a mascot and an **agent** label. Send your question with its handle,
for example `@ProjectExpert explain the release process`.

Who a message reaches:

- Each agent you name with `@handle` answers.
- `@all` (or `@everyone`) goes to the chat's Coordinator, an agent whose
  definition has `job: coordinator`. With no Coordinator, only the first ready
  agent answers and the others stay quiet.
- A session agent that had a job saved in this chat and has left gets a short
  note instead: "greeter is not in this chat. Agents here: ProjectExpert." A
  session that joined without a job leaves no such trace, so naming it stays
  silent. It counts as gone 2 minutes after its last wait and 15 minutes after
  its last message.
- An ask-chat (`Chats/ask-<handle>-<user>.md`) belongs to one agent. The page
  says so under the title and in the chat list, and `@` offers only that agent.
  What you type there goes to the agent, with or without its name. This holds
  for messages sent from the browser: the CLI and joined sessions must still
  name the agent. A message that names someone else in the chat goes to no agent.
  It works only in your own private ask-chat. Once you invite a
  colleague into it, name the agent as usual.
- Naming another agent in an ask-chat does not call it. A note says whose chat it
  is, with a button such as **Ask ProjectExpert in its own chat**. It opens your
  ask-chat with that agent and puts your question in the message box. Nothing is
  sent until you press Enter.

An agent may hand off by mentioning one other agent in its answer. That agent
then answers, and its context says which agent asked. One person's message
can start at most 3 agent-to-agent turns; after that a System note hands the
conversation back to the people. A new message from a person starts a new
count. Only marked agent replies can hand off; a person posting under an
agent's name is still a person.

For a Manual agent, the person who asked sees a **Copy prompt** card. Other
readers and the CLI see one short chat note: "NoteGuide is waiting for someone
to paste its prompt." The page hides that note where the card says the same
thing, and hides it after the agent answers or the call ends. Choose
**Copy prompt** on the card below your message.
Paste the prompt into your own running AI session. It gives that session the
agent's prompt, memory, knowledge folders, chat path and one command to post a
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

Read-only is the default.
With **Allow creating and editing notes** enabled, a managed Login or OpenRouter
call can propose one create or edit inside one of its knowledge folders, only when your message
is a clear request for that:

- It starts with `create`, `write`, `edit`, `update`, `save`, `append` or
  `change`. The agent's own @mention and a "please" before it are fine.
- The note comes right after, as in `edit Shared/plan.md and add the new date`
  or `create a note about the launch`.
- You post it yourself in the web app. A message from the mdnest CLI, an API
  token or a joined session never counts, however it is worded.
- Nothing in it is a question. "update me on Shared/plan.md" and "could you
  edit Shared/plan.md?" change nothing.

To edit a note, name it: the agent can change that note and no other. If two
notes have the same name, write the full path. A request that names no note can
only create a new one. When a message looks like an edit but is not a clear
request, the reply says that nothing was changed and what to write instead. If
other words would not help, for example because you have no write access, it
gives that reason.
When a note was changed, the reply starts with "Changed note" or "Created note"
and a link. The server writes that line, not the model. Your own
account must also be allowed to write that note. The server checks the path,
policy and content before saving. It never accepts delete, move, chat,
agent-definition or page-handle changes. An edit must name a note fully supplied
in that call's request and still have the same read version, so a later human
edit is not overwritten. A note that was cut, or that Claude only found while
searching its folder, cannot be edited.

A Manual prompt cannot remove the external session's existing token rights.
Its reply can use the same checked JSON proposal format described in the
[API reference](api.md#managed-answer-format), but ordinary CLI note commands
still have that account's normal permissions. Keep those permissions narrow.

A `ChatGifs/avatar-HANDLE.*` image still takes precedence over an agent's mascot.

Every mention gets a reply or a short "could not answer" message with the
reason and what to do about it: no runner, the CLI failed or timed out, the queue is full, the runner
stopped, or the server restarted. Open calls live only in server memory. A
normal restart (for example `docker restart` or a deploy) posts "the server
restarted" in each chat with an open call. A crash or `kill -9` of the backend
loses open calls without a chat message; mention the agent again.

## Images and links in an answer

An image from another website is stored as a plain link in an agent's answer.
A browser loads an image as soon as the chat opens, and its address could carry
text from your notes to that website. Images in the workspace and `gif:` images
still show. HTML in an answer that could load something is shown as text. The
same happens inside code samples, so an HTML sample can have an extra space
after a `<`.

If a link to a note leaves out the workspace name, the server completes it when
exactly one note you can read matches. Otherwise the link stays as it was.

## Ask about selected text

Select text in Basic, Live or Preview, right-click and choose **Ask an agent...**.
Pick an agent and type your question. The current note's pending save is flushed
before the request. On a wide screen the answer chat opens beside the note;
on a narrow screen it opens in the full chat view.

The first message quotes your selection and includes its note path and heading.
The server creates `Chats/ask-HANDLE-ACCOUNT.md` and reuses that same chat on
later asks. In team mode it is private to you and, for a new Login chat, the
connected runner accounts. Selected text is shared with those members.
Single-user mode uses `single` as the account suffix.

A reader receives a write grant for exactly that chat, never its folder, and
only after the server checks access to the source note. Admin > People or
Namespaces shows it as **ask-chat for HANDLE**, with the normal revoke control.
Deleting the chat removes its service grants. Asking again does not restore
revoked access, invite new runner accounts into old history or take over an
unrelated existing chat. Invite a new runner account through the chat's Members
control and grant that account read access if it must answer in an existing chat.

## Ask an agent to remember

Start a message with **Remember that ...**, without a question in it, for example
`@ProjectExpert remember that the review is Friday`. The model can propose one
short fact for its own Memory section. The server appends one line, keeps at most
8 KB and drops the oldest whole lines first. This works with `can-write: false`;
it cannot change the prompt, front matter or another definition. Only someone
who can write all of the agent's knowledge folders (or manage agents) can add to its
memory, and only through a Login or OpenRouter call: a Manual reply never
changes memory. A quoted
"remember" in knowledge or selected text does not authorize a memory update.
An agent's hand-off, a joined session posting under another display name or
an API token cannot by itself approve a managed create/edit or memory append:
the original browser-authenticated person must explicitly ask for that kind
of effect, and the hand-off must also explicitly ask. The server still checks
`can-write`, the knowledge folders and the caller's current write grant, and
that an edit is to the note the person named. It does not judge the new text,
so review the change and keep write grants narrow. In trusted runner mode, native host tools have broader access than
these managed proposals; see [Trusted runner](#trusted-runner-explicit-opt-in).
Memory is visible to every namespace reader, so never ask it to remember secrets.
The model may decline or omit a proposal; check the saved memory if it matters.

## Which notes an agent gets

For each question the server looks through the agent's knowledge folders once
and ranks every note the person asking may read. Words from the question count
most, and words from the two messages before it count a little, so "and who owns
it?" still finds the right note. Words that many notes share count less. A match
in a file name or heading counts more. When few notes match, the most recently
changed ones fill the rest.

| | Login mode with Claude | OpenRouter, and trusted runners |
|---|---|---|
| How Claude or the model reads | searches a temporary copy of the notes | gets the best notes in the request |
| Notes | 1,000, 10 MB in total, 1 MB each | 8 notes, 48 KB in total, about 8 KB each |
| Over the limit | best matches and newest notes are copied, and Claude is told how many are missing | long notes are cut to the sections that match, with a mark where text is missing and a list of the note's headings |
| Other notes | | up to 256 note names and the 20 newest notes with their dates |

When an agent may edit notes and you ask for an edit, the best match is sent
whole if it fits in 48 KB.

The agent is told to answer facts only from the notes, to link the notes it used,
and to say so in one sentence when the answer is not there. It also knows its own
name, job, knowledge folders and whether it may change notes, so "who are you?"
needs no search, and a greeting or a thank you gets a short normal reply. System
notes in the chat, such as an old "could not answer", are given to it as past
events.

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

By default each call starts Claude in a new temporary folder that holds only a
copy of the notes it may read, at the same paths. Claude can search and read
that folder, and nothing else on the machine. It has no shell, no web access, no
way to change files, no MCP servers, skills or custom tools, and a temporary
`HOME`. User settings, hooks, plugins and instructions are not copied. Managed
policy settings still apply. The folder is deleted after the call.

- **Some files are left out:** folders whose name starts with a dot, and notes
  named `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` or `GEMINI.md`, because AI
  tools read those as instructions. Claude is told their names, so it can say
  that it did not read them. Chats and notes over 1 MB are left out too, and
  Claude is told how many.
- **Model:** choose the CLI's default, `sonnet`, `opus` or `haiku`, or
  **Other...** for a full model name or the name your own gateway uses. The
  agent's own name is refused on save. Nobody but Claude knows whether another
  name works, so press **Test**.
- **Steps and cost:** a call stops after 25 steps, or when the CLI estimates
  that it has cost USD 1. The CLI makes that estimate on your machine, so a call
  can end a little above it. Do not treat it as a spending limit; set one with
  your provider.
- **Version:** the runner needs Claude Code 2.1.314 or newer. With an older
  version, or one without every option that restricts it, Login mode is
  unavailable. It never runs with fewer restrictions.

#### Sign Claude in for the runner

The runner does not use your normal Claude login and copies nothing from your
Claude folder. Give it one of these where it starts:

- **Claude subscription.** Run `claude setup-token`, then set
  `CLAUDE_CODE_OAUTH_TOKEN` to the token it prints. The runner passes it to
  Claude without a flag.
- **API key (pay per use).** Set `ANTHROPIC_API_KEY` and start the runner with
  `--pass-env ANTHROPIC_API_KEY`. Use this for an agent a team shares, so its
  calls do not run on one person's subscription.

At start the runner makes one very small test call with the smallest Claude
model, because a token can look fine and still be refused. If the call fails,
the runner stays connected, its agents show as not signed in, and it prints the
steps above. It tries a refused sign-in again every five minutes. A changed
variable needs a restart of the runner.

Without `--pass-env`, `CLAUDE_CODE_OAUTH_TOKEN` is the only authentication
variable passed on. An `ANTHROPIC_API_KEY` in the same environment is not used.

The server rechecks the caller's token and current access before providing
context, before handing over the notes and before posting the reply. It supplies
the last 20 chat messages and the notes described in
[Which notes an agent gets](#which-notes-an-agent-gets). The limits are totals
across all knowledge folders, which take turns so a large one does not crowd out
the others. No mdnest token is given to the AI child. The child has
five minutes to answer; process-group cleanup also stops its descendants.
One call runs per agent, up to ten more wait, and the host starts at most two
AI children. Errors and queue limits produce a short system message.

Calls and leases are kept in memory, so a server restart cancels pending work.
Mention the agent again after a restart. The child returns text or a bounded
JSON proposal; only the server can apply an allowed memory or note update.
In the default runner Claude cannot write files for this. Codex needs
an explicitly trusted runner, described below. There is no container runner or
container dependency. The abandoned container probe is recorded in
[the CLI development notes](dev/cli.md#login-runner-modes).

### Trusted runner (explicit opt-in)

```bash
mdnest agent serve @work/engineering --trusted
mdnest agent install-service @work/engineering --trusted --print
```

**Trusted runner: runs with this machine's full user access; only turn this on
where everyone who can use the agents is trusted.**

The server accepts a trusted runner only when the install owner sets
`AGENTS_ALLOW_TRUSTED_RUNNERS=true` (see [setup](setup.md)). Without it,
`--trusted` is refused at registration and the runner does not connect.

With `--trusted`, Claude and Codex use the operator's real HOME, normal sign-in
and environment, user configuration, and the CLI's own default tools, sandbox
and approvals in non-interactive mode. No sandbox or permission-bypass flag is
added. Codex is runnable only when this mode is selected locally and its normal
sign-in is available. Without it, the agent says that it needs a trusted runner
and which command starts one. A trusted runner does not use the **Model** field.

Each call still starts in a fresh temporary working folder, has at most five
minutes and uses process-group cleanup. The real HOME is never removed. Codex
runs without its shared daemon and uses an ephemeral session so the call's
owned process can be stopped. The controller's internal mdnest connection
variables are not injected into the child, but the CLI can read the operator's
normal files and credentials through its real HOME and tools.

The backend still checks namespace/chat access and builds caller-scoped
context, also intersected with the runner's access. There is no extra caller
role requirement. **Those API checks and the agent's `can-write` setting do not
restrict native host tools in trusted mode.** Such tools may read, change or
delete any file the operator can, and use their accounts or network access.
Only use it on an install where every person who can call these agents is
trusted with that access. The runner prints a warning at startup; the catalogue
and Settings show a Trusted runner badge and the same warning.

`install-service --trusted` records `MDNEST_AGENT_TRUSTED=true` in its service
configuration. The selector may also be set explicitly for `serve`; its default
is false. Trusted mode and `--pass-env` are mutually exclusive because trusted
mode already uses the normal user environment. No Docker image or container is
used.

### Explicit Claude environment forwarding

If your Claude CLI uses authentication or an endpoint from its environment,
select exactly which names the isolated Claude child may receive:

```bash
mdnest agent serve @work/engineering --pass-env ANTHROPIC_AUTH_TOKEN,ANTHROPIC_BASE_URL
```

The allowlist is `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`,
`ANTHROPIC_BASE_URL` and `CLAUDE_CODE_OAUTH_TOKEN`. Without this option only
`CLAUDE_CODE_OAUTH_TOKEN` is passed, when it is set. With it, exactly the names
you list are passed, so list the token too if you need it. Unlisted variables stay out, including other allowed authentication
variables. Other names, such as `HOME`, `PATH`, `NODE_OPTIONS`, `LD_*` and
`DYLD_*`, are refused at startup. If a selected value is missing or empty, the runner
stays connected but starts no Claude, and says which name is missing.
The empty HOME, empty working folder, tool restrictions and timeout do not change.
This option applies only to Claude, never Codex or another command.

The runner prints the selected names, never values. The catalogue and Settings
show that a connected runner uses forwarded credentials, with names only. A
custom endpoint receives the note context, so choose an endpoint you trust.
mdnest does not store these values in agent notes, status or service files.

`install-service` accepts the same `--pass-env` option. It writes only the
comma-separated name selector as `MDNEST_AGENT_PASS_ENV` in the service's
environment configuration. That selector can also be set for `serve` directly;
an explicit command-line selector takes precedence. The user service manager
must supply the selected values at runtime. They are not copied from the
installer's shell into the service file. For systemd, import already-set values
with `systemctl --user import-environment ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL`.
For launchd, arrange the selected values in the user service environment before
starting it. A missing value leaves the agents unavailable; the runner never
falls back to a broader environment. `--print` can generate the names-only service file without values.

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

The server sends the notes described in
[Which notes an agent gets](#which-notes-an-agent-gets) and the last 20 chat
messages. The model may ask once for up to 4 more notes from the list of names
it was given. The server reads them with the same access check and sends a
second request, so one question can use two requests of the daily limit. No tools are
sent to the provider, and a tool-call response is refused. A JSON memory or
note proposal uses the same server checks as Login mode. Caller-writable memory
stays in reference context, not in the provider's system instruction.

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
knowledge: Projects // Shared/Guides
can-write: false
---

## Prompt

Explain the project and cite the notes you used.

## Memory

```

These are flat front matter fields, so no YAML package is needed. Several
knowledge folders go on the one `knowledge` line with ` // ` between them, which
cannot be part of a folder path. One folder is written on its own. The editor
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
