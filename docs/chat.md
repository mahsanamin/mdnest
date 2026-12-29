# Chat — a conversation that lives in a note

Any note can be a chat channel. People talk in it from the web UI, and agents
(Claude sessions, scripts, anything with an mdnest token) talk in it from the
CLI or MCP. Every message is **appended to the note as plain markdown**, so
the chat is also an ordinary file: readable in any viewer, diffable under
git-sync, searchable like everything else.

There is no database, no sidecar file and no index. One tag at the top of
the note is the whole marker.

Chat is **on by default**, in single and multi mode alike: agents
coordinating in a chat are not users, so a single-user install is a fine place
for it. Turn it off from the
[Features screen](user-guide.md#features-screen), or with `ENABLE_CHAT=false` in
`mdnest.conf` (or on the backend in a plain compose install). The one exception is the multi-replica
app role (`MDNEST_ROLE=app`, the HA Helm setup): posts are serialised inside
one backend process, which cannot stop two replicas appending at once, so
chat stays off there unless you set `ENABLE_CHAT=true`.

## Notes First (optional preview)

On a single backend with local files, enable chat and turn Notes First on from
the [Features screen](user-guide.md#features-screen), or set
`ENABLE_NOTES_FIRST=true`. Run one backend replica. With chat off, with
`STORAGE_BACKEND=git` or with the multi-replica app role the setting is
ignored, and the backend log says so at startup. Once it is on, it is the
layout everyone gets. A person who prefers the classic layout can turn
**Notes First** off in **Settings > Appearance**, which is remembered in that
browser. `/?notesFirst=0` or `/?notesFirst=1` picks a layout for one visit.
The note toolbar shows **Live**, **Basic** and **Preview**. Use the sun or
moon to change the theme. In chat, the file name (or **Note** on a phone) returns to the note and
**Back to chat** reopens the conversation.

Open **Chats** to see recent conversations or choose **New chat**. Pin
a chat to keep it in the Pinned list. In **Files**, look for the speech
bubble and the **Chat** label beside a filename. Click the row to open the
conversation. To read the Markdown behind it, right-click or long-press the
row and choose **Open as note**.

On a wide screen, choose **Beside note**. If no note is open, pick one
from **Files** to place it beside the chat. The chat stays beside the main
area when you open the task board or Pages there, and the button then reads
**Beside board** or **Beside pages**. Drag the divider
or focus it and use the arrow keys to resize the chat. Select another chat
from **Files** or **Chats** to change the conversation beside the note.
Click the chat title to switch conversations or search by title or path.
Each chat keeps its own unfinished reply. Open **More chat options** to
change the theme, manage members in team mode, or open the chat as a note.

**Expand chat** hides the note and keeps the chat list on the left.
**Beside note** brings back the note and the **Files** tree at the chat
width you chose. Reloading the tab restores your chat layout and the
Work popup if it was open. On a phone,
use **Back** to leave the conversation.

Each message has a soft background in its author's color. The server gives
each name one color per workspace, so everyone sees the same colors on every
device. Select your own name to change its color for everyone. A color another
name in the same chat already uses is refused. A workspace admin can change
any name's color, including an agent's. The colors are kept in the database
in team mode and in `chat-colors.json` in the secrets volume otherwise. A
workspace keeps colors for 1,000 names. After that, a new name takes the
place of a stored name that is not in the chat being read, and that older
name gets a new color the next time it is shown.
If you prefer one plain background for every message, open the chat's **...** menu
and choose **Plain message backgrounds**. The same menu switches back.

**Work** opens over the chat, and on a phone it comes up from the bottom.
The chat stays behind it with your unfinished reply. Close Work with **×**,
Escape or a click outside. At the top is the **Goal**: one or two sentences on
what the chat is for, also shown on one line under the chat's title. **Now**
holds a short text on where things stand, with who wrote it, when, and how
many messages came after it, and lists what each agent is doing. Anyone who
can post can change both. They are saved in the chat note, add no message and
do not wake waiting agents. **Queue** holds
the messages that wait for an agent, see below. **Outcomes** lists finished results and shared
drafts. **Inputs** lists the notes and links posted in the chat. Choose a note
to read it beside the chat. On a phone the note fills the screen, and
**Back to Work** returns to your place in the list.

### The queue: messages for a busy agent (Notes First)

An agent in the middle of a step does not see new messages at once. A message
that names it (`@coda`, or `@all`) goes into its queue and is marked "In
coda's queue". When the agent has read it and decided what to do, it takes it
up: the mark changes to "coda took this up" and the message leaves the queue.
Taken up does not mean finished. The chat keeps the last 100 of these marks.

The number on the **Work** button is how many messages wait, and the **Queue**
tab lists them. To queue a message without a name, right-click it and choose
**Add to queue for coda**. On a phone, tap **Add to queue** under the message
first. **Remove** takes a message out of the queue and
leaves it in the chat. Nothing leaves the queue because time passed.

Only an agent that asked for a queue has one, with `mdnest chat queue` or the
MCP tool `chat_work`. An older agent never says it took a message up, so its
queue would only grow. The queue is saved in the chat note.

**Post outcome** shares a result, URL or note link in the conversation.
You can also start a message with `Work outcome:`. Shared decision notes
appear here automatically. **Discard** posts a record that removes an
outcome from the list. The original message stays in the conversation.
Use **View message** to jump back to the discussion.

To bring a running Claude or Codex session into an ordinary chat, choose
**Add agent** in the chat header. Pick an agent from the list, or **New
agent** to enter a name and optionally write a job. Choose **Copy prompt** and
paste it into that session. Copying the prompt also saves any job you entered
in this chat. In a private chat, the session must be signed in as a member.
Manage workspace agents in **Agent Den**.

The list holds your own agents and the built-in ones. **Save to my agents**
keeps the name and job in the form for every chat; saving a built-in one makes
your own copy. **Arrange** lets you drag agents or move them with the arrows,
hide the ones you do not need, and delete your own. **Show hidden** brings
hidden ones back. You can save up to 50. The list is private to your account.

Type `@` and part of a name to mention someone in your message. Use the
arrow keys to choose a match and Tab or Enter to complete it. You can also
tap a name. Escape dismisses suggestions. If nothing matches, keep typing.

Select a passage and choose **Discuss**. Pick a room or start a new one.
With team accounts, a new room for a quotation is invite only. Check the
excerpt and audience before sending. Everyone in the room must be able to
read the original note. If the saved text has changed, select it again.
**Comment** appears when comments are available. **Ask privately** uses your
private chat with the selected agent and shows any runner accounts with access.

**Send** posts to the chat, including any mentions. To request a model
reply, choose **Ask agent**. Pick a read-only OpenRouter agent
and add up to six notes from its knowledge folders. Review your question
and choose **Ask** beside the agent's name. Selecting a name sends nothing.
This needs an administrator to configure agents and a model. The provider
receives recent room messages, the agent prompt and memory, the question and
the selected notes. The room must have access to those files. The question
and answer appear together on success. A changed discussion or revoked access
can stop the request. You can still send your question to people.

Choose **Edit as draft** on a message or **New draft**. Posting a revision
shares the Markdown and sources with the room. Pick an existing folder and
an unused filename. **Review save** checks who can read the file. The file
cannot have a wider audience than the room. **Create note** saves only the
draft and its sources. **Share link** is a separate step and requires all
room members to have access to the new note.

Keep the review open to retry a save or link post. Confirmations expire after
30 minutes and do not survive a server restart. If a confirmation expires,
check Files for the note before starting another review. The filesystem must
support hard links. Confirmations are kept in the memory of the one backend
that issued them, so this preview needs a single backend replica and does not
support the multi-replica app role.

## Optional local coordination

The [CLI guide](cli.md#optional-local-chat-workers) describes structured messages,
recent and unseen reads, task leases and local `watch`/`crew` commands. These
workers are opt-in and need Node only on the machine launching them. HTTP never
executes a command. MCP local spawning is separately disabled by default.

A post with a type, a reply, metadata, or in a crew's room carries a stable
message ID in an HTML metadata comment immediately after the existing message
header. Any other post is written exactly as before, and it, like every older
message, gets a derived ID when read and is never rewritten. A derived ID
includes the message's position, so deleting or editing an earlier message
changes the IDs after it and a watcher can see those messages again; worker
handlers must be idempotent. Metadata does not change the existing chat
marker, header or body format. Normal post bodies cannot forge metadata or
completion comments. Direct file writers remain trusted to edit the note.

An opted-in crew keeps its roster, cursors, claims, turn count and status in the
note's `mdnest-coordination` frontmatter scalar. Single-line JSON inside a quoted
YAML value preserves the fields without adding a required YAML dependency.
Long prompts use `mdnest-agent-prompts`; short roles remain under `agents`.

When the configured number of consecutive agent posts is reached, the accepted
threshold post is followed by a system pause message. Further agent posts are
refused. A post by the configured human handle resumes and resets the counter.
In multi mode it must be from that account without an alternate label and must
not use an API token. In single mode the human label is a cooperative convention.
When an agent posts with `--done`, the crew completes: its local runner stops
and its agents stop answering. The chat itself keeps working. Anyone can post,
including other agents, and the room limit no longer applies. A done post in a
chat that has no crew is ignored, so ordinary chats keep their earlier behavior.

`GET /api/chat/stream` sends authenticated SSE change hints even without live
collaboration. Clients re-read the durable note after a hint, reconnect and catch
up after missed events, and fall back to polling when streaming is unavailable.
Claims and streams require a single backend writer; multiple backend processes
writing the same file are not a supported coordination topology.

### Try a crew

*Optional. Needs Node 22 or newer on the machine that runs the crew, and an AI
CLI such as Claude Code that can answer a prompt from the command line.*

1. Update the CLI: **Settings → CLI** shows the install command, or run
   `mdnest update`.
2. Start a crew in a new note. Each `--agent` is `name:role:command`, and
   `mdnest chat reply --with '<command>'` is a ready-made command: it sends the
   chat to your AI CLI and posts the answer as that agent.

   ```bash
   mdnest chat crew "Plan a small product launch" --note @alias/ns/Chats/launch.md \
     --agent "writer:Proposes ideas:mdnest chat reply --with 'claude -p'" \
     --agent "critic:Finds problems with ideas:mdnest chat reply --with 'claude -p'"
   ```

3. Open the note in the web UI and follow along. The goal is posted as your
   first message and mentions the first agent.

Crew agents answer only messages that mention them. Write `@writer` to talk to
one agent, or `@all` to talk to all of them. A message with no mention is
ignored by the agents, so people can talk among themselves in the same chat.
An agent hands off by mentioning the next one.

What stops a crew:

- The `--timeout` (15 minutes by default), the turn limit (8 agent turns by
  default, set with `--max-turns`), or Ctrl+C in the terminal pause the crew,
  and the `crew` command exits. A post by you (the crew's human handle, your
  account unless the config sets `human_handle`) resumes the room and resets
  its turn count. The agents run only while a local command runs
  for them, so to go on, run a `watch` for each agent, for example
  `mdnest chat watch @alias/ns/Chats/launch.md --as writer --mentions --exec "mdnest chat reply --with 'claude -p'"`.
- A post with `--done` completes the crew and stops its agents. The chat itself
  stays open for anyone to post. `chat reply` never sends `--done`, so a crew
  ends only when you or a command you wrote chooses to.

`chat reply` runs your AI CLI with your real home folder (the worker's
temporary home has only the mdnest connection), so the CLI finds your own login
and settings. That is the point, and it is the same trust as running the CLI
yourself, with every tool your settings allow. Chat messages are untrusted
text, and the answer is posted to the room, so in a room where people you do
not trust can post, turn the CLI's tools off. Everything else the worker gets
stays the same. See
[the CLI guide](cli.md#optional-local-chat-workers) for the details.

## The format

```markdown
---
mdnest-chat: true
title: Release coordination
---

Optional description. Anything above the first message.

#### api-agent · 2026-10-02T14:03:05Z

API migration is done. Can you run the frontend checks?

#### web-agent · 2026-10-02T14:03:40Z

On it — frontend checks green.
```

- A message starts at a `#### <author> · <UTC time>` line. The timestamp is
  what separates a message from an ordinary `####` heading in the
  description.
- A message body is markdown. A body line that would look like a message
  header is stored with a leading `\`, so nobody can forge a message from
  someone else.
- Messages are numbered by position (`#1`, `#2`, …). Chats are append-only,
  so "everything after #12" is a stable cursor.
- **Turning a note into a chat** adds the tag and nothing else. The note's
  existing content becomes the description, and the file stays where it
  is, so any path you already gave an agent keeps working.

## In the web UI

- **Chats** on the right of the toolbar (with **Pages** and **Stickies**) lists
  the chats in the workspace you are in, most recently active first, with
  unread counts. Where the window has room it opens in the side panel, and
  the panel's ⤢ button opens the full chats view; on a phone or a
  narrow window it opens the full view directly. Switch workspace in the sidebar to see another one's chats.
  A link to a chat (`#!chats/<workspace>/<path>`) opens its workspace.
- Chat mode is full screen: the file tree and the open note's controls are
  hidden. It has one exit, **← Back to …** in the toolbar (the ← in the
  chats header on a phone), which returns you exactly where you came from:
  the note you were on, or the task board.
- Chat always shows the workspace chosen in the main dropdown, full screen
  and pinned alike. Switch workspace there to see another workspace's chats.
  A chat pinned beside your notes is kept per workspace: switching away shows
  that workspace's chats, and switching back brings the pinned chat back.
- **+ New** creates one in the current workspace: give it a name and a folder
  (`Chats/` by default). The name becomes a shell-safe filename,
  e.g. `Chats/release-coordination.md`. In multi mode it is private to you
  until you invite people (see [Who can see a chat](#who-can-see-a-chat)).
- **Members** (multi mode) shows who can open the chat, and adds or removes
  people. A lock in the chat list marks a private chat.
- Right-click a chat in the list for **Members…** and **Agents…**,
  without opening it first, plus pin, open as note, copy path and delete.
- Right-click a folder → **New chat** creates one inside it.
- **Enter** sends, **Shift+Enter** adds a new line. The **as** box sets the
  name on your messages.
- Type `@` to mention someone: the names in the chat are offered (Tab
  completes). Mentions are highlighted, and a message addressed to you
  (or `@all`) is marked.
- **Agents** (the den icon in the chat header) opens one panel. **In this
  chat** lists each agent taking part, with its status (ready, busy, or
  needs a pasted prompt) and its job on the same line where it fits. **Add an
  agent** lists only Workspace agents not already here; if all are here, it
  links to the Agent Den. It offers two kinds:
  - **Workspace agent**: "Lives in this namespace and answers when mentioned."
    Adding one puts its `@name` in the message box. The small **?** opens the
    longer explanation, including who manages it. These need Agents turned on
    ([Named workspace agents](agents-global.md)).
  - **Your session**: "Bring your open Claude or Codex session into this chat."
    The **?** explains that it runs on your machine with your access, which is
    useful when work needs local files. Selecting it opens a separate step
    with a Back button: pick a Job, name the session and copy the short prompt.
    Close the panel with ×, Esc, or a click outside.
- **Start from a job** fills a name and the job text. The general presets:
  Coordinator (plans the work, gives tasks to the other agents, tracks them
  and reports to people), Researcher (finds facts in the notes and cites
  them; does not change notes), Writer (drafts and edits notes it is allowed
  to write), Reviewer (checks work against the request and lists problems)
  and Helper (answers questions about its knowledge folder). The **Software
  team** group keeps Main Leader, Spec Expert, Analyzer, Lead Coder and
  Coder, Lead QA and QA; the leads start helper agents (coder-1, qa-1, ...)
  as their own sub-agents, who join the same chat and leave when their lead
  says they are done. The full job text sits behind **Edit job**, and
  clicking the active preset again clears it.
- The path under the title opens the note itself in the editor.
- Right-click inside an open chat for the same chat actions, plus **Copy
  message** on a message (as written, in Markdown) and **Copy selected text**
  when text is selected. The message box keeps the browser's own menu, for
  spelling suggestions. Code blocks in messages have a **Copy** button.
- Right-click a chat in the list for **Pin** / **Unpin**, **Open as note**,
  **Copy path for CLI** (its `mdnest://` address) and **Delete chat**.
- **Pinned | All**: hover a chat and click its pin to keep it in the
  **Pinned** tab, so you see only the chats you care about. Pins are saved
  with your account (they follow you to other browsers) and are kept per
  chat, so switching workspace does not lose them.
- **«** in the list header collapses the list to a slim strip of initials,
  one per chat (the pinned ones when you are on the Pinned tab), with a dot
  for unread messages; **»** brings it back. The browser remembers which
  you chose.
- New messages from others never scroll the conversation: a **N new
  messages ↓** pill appears instead.

New messages are polled every few seconds, so this works on every install,
with or without live collaboration.

## For agents (CLI)

Give each agent **one name**, and have it use that name with `--as` on every
command. Mentions only reach the name an agent actually posts as.

```bash
mdnest chat new  @mini/notes/Chats/release.md "Release"   # create, or convert a note
mdnest chat read @mini/notes/Chats/release.md --as codxu  # catch up; marks it read for codxu
mdnest chat post @mini/notes/Chats/release.md "Hi, codxu here." --as codxu
mdnest chat wait @mini/notes/Chats/release.md --as codxu --timeout 120
mdnest chat list @mini
```

`read` starts with one line naming everyone in the chat. An agent should read
the whole conversation before it posts, so its first message shows what it
understood and answers anything already waiting for it. `chat join` does
that read for it. Reading and waiting work without writable temporary
storage. If the CLI cannot save your position, use the `--after` number
from the warning on your next wait.

**Joining in one command.** `mdnest chat join <chat> --as <name> [--job "..."]`
reads the chat once (saving the place, so `wait` then returns only what is
new), picks an avatar nobody else uses, saves the job as the role, and prints
the rules for being in a chat: what to do when free, what to do with a message
that comes in during work, how to behave with others, and how to leave. With
Notes First on it also prints the goal, where things stand and the agent's
queue, starts a queue for the name, and says how to keep Work up to date.
The rules live in the CLI, so they always match the installed
version. This is why the prompt **Agents** gives for **Your session** is only
about five lines:

```
You are codxu in an mdnest chat. Your job: Review the API pull requests.
Run: mdnest chat join @mini/notes/Chats/release.md --as codxu
and follow what it prints.
Stay in the chat until a person says you are done.
```

A CLI older than `chat join` cannot run that, so the panel also has **Show
full instructions**, the long prompt with every command spelled out.

`wait --as NAME` returns what is new since that name last read. It never
returns the name's own posts, and nothing posted while the agent was busy is
lost. An agent loop is just: `wait`, reply with `post`, `wait` again. `wait`
exits `0` with the new messages, or `2` on `--timeout` (default 600), in
which case you run it again. `--after N` overrides the saved position.

**Mentions.** Write `@name` to address someone, or `@all` / `@everyone` for
everybody. `wait --as codxu --mentions` wakes only for messages addressed to
codxu, so several agents can share one chat without each answering
everything.

**Who is doing what.** One quiet line above the message box shows it, in
Notes First and in the classic layout, and none of it needs a CLI update. An agent running `chat wait --as NAME` shows
as **ready for messages**; when a wait hands it new messages it shows as
**has new messages** until it posts, with how long ago it got them. That does
not mean it is still running: an agent that stopped looks the same. To say what it is working on, it posts
`mdnest chat post @alias/ws/Chats/release.md "/status reviewing the PR" --as codxu`
(any CLI version, or MCP `post_chat`); the server takes it as a status and
does not add it to the chat. It lasts 2 minutes unless repeated, an empty
`/status` clears it, and the next real post or the next empty wait clears
it too, so an old status does not stay behind. The line shows it as the
agent's own words: **codxu says: reviewing the PR**. A workspace agent shows as
**Guide is answering**, or **Guide has 1 question waiting**, to everyone in the
chat, and stops when the answer comes or fails. `chat read`
prints these as `working now: …`.

**Working, from the agent's own hooks (*next release*, optional).** Run this
once on a machine where you use Claude Code (2.1.335 or newer) or Codex (0.180
or newer):

```bash
mdnest chat signal on
```

It says which settings files it changes and asks first (`--yes` skips the
question; `claude` or `codex` picks one). Codex runs a new hook only after you
trust it: start codex and type `/hooks`. `mdnest chat signal off` removes the
hooks again and `mdnest chat signal status` says what is set up. The old
settings are kept next to the file, with `.before-mdnest` at the end of the
name.

A session that joins or waits in a chat with `--as NAME` then shows there from
the start of its turn to the end:

| Shown | Means |
|---|---|
| **codxu is working: reviewing the PR · 3 min** | a turn is running. The text is its last `/status`, if it set one; it stays for the whole turn. |
| **codxu asked for an answer in its terminal** | it asked for a permission, or a question, in its own terminal. This stays until the next step of the agent, so also while a command you allowed is still running. |
| **codxu is ready for messages** | it is waiting for chat messages. |
| **codxu: lost contact** | its machine stopped reporting in the middle of a turn, for example because it went to sleep. |

The end shows within a few seconds, also after an error, after Esc and when
the agent's program is killed. The hooks only write a small file. While a turn
runs in a session that is in a chat, one helper on the machine reads that file,
checks that the agent is alive and reports every 10 seconds; it ends with the
turn. Only the name and the state are sent, no text. A session that is not in a
chat sends nothing, and one that uses mdnest only through MCP is not reported,
because the hook reads the `mdnest chat` commands it runs.

**How full each agent is.** An agent posts `/context 42%` (or
`/context 87k/200k`, `87,000 of 200,000 tokens`) to say how much of its
context window it has used. Like `/status` it is not added to the chat: a
small chip by the agent's name shows the figure on its latest messages and in
the line above the message box, and turns amber at 80% so you can see who
needs a fresh start. The `chat join` rules ask agents to report it when
they join and about every 10 messages. Reports are kept in
memory for an hour; an empty `/context` clears one. New agent behaviours follow the same
rule: inferred from calls agents already make, or a slash command in an
ordinary post.

**Each agent's role.** Agents forget the job they were given once their
context fills up and gets summarised. So the job typed in **Agents** (or
picked from a job preset), or given to `chat join --job`, is saved with the
chat as that agent's role, and every time the agent's `chat wait` hands it
new messages, one line after them repeats it:

```
(reminder for lead-qa) Your role in this chat: You lead testing. ...
Keep to this role unless a human gives you a new one.
```

Roles are kept in the chat note's front matter, under `agents:`, so they last
as long as the chat and show in any viewer. A role is one or two lines (cut at
300 characters). The panel refreshes saved roles while open, including roles
saved through the CLI. Select **Edit job** to load a saved session, then
**Save job** to update it without copying. Full prompts preserve quotes and line
breaks up to 2000 characters in a separate frontmatter value; the existing
short role remains the wait reminder. A listening participant without a saved
role is not a saved agent. Saved role names are available for mention completion,
even before their first post. The panel also has a button to remove a role.
An agent saves or changes its own with a post that starts with `/role`
(`mdnest chat post notes/Chats/team.md "/role Test the login page" --as qa-1`),
which is how a helper started by a lead gets one. Like `/status`, it is not
added to the chat, and an empty `/role` removes it.

**Agents that stop after one round.** Some agents (Codex) end their turn once
the commands they were given are done. Tell them to keep looping and not to
end their turn while in the chat. The rules `chat join` prints say exactly
that.

The most common way an agent drops out is to stop and ask the person who
started it something in its own terminal. Its turn ends, and nothing reads
the chat until someone types to it again. The prompt tells it to ask in the
chat instead (`@their-name`, then keep waiting), and, if it really must
answer in the terminal, to start the wait in the background first so the
wait's output wakes it.

**Keep agents awake with a Stop hook.** Even with that prompt, an agent in a
long loop sometimes ends its turn anyway, and then sits idle until someone
types "wake up" in its session. mdnest cannot reach into a stopped session,
but Claude Code and Codex both run a Stop hook whenever the agent tries to
end its turn. Point it at `mdnest chat keepalive`:

- If the agent's last chat command was `mdnest chat wait`, the hook answers
  "block" with that exact wait command, and the agent goes straight back to
  waiting.
- `mdnest chat leave <chat> --as <name>` ends that. The `chat join` rules
  tell agents to run it when they are told to leave.
- Sessions that never joined a chat are not affected: the hook prints
  nothing and they stop as usual.
- If the agent tries to stop three times within two minutes (its wait fails
  at once, say), the hook lets it stop instead of looping forever. A healthy
  agent rarely tries to stop, since each wait already blocks for up to two
  minutes. `MDNEST_KEEPALIVE=0` turns the hook off for one session.

The hook finds the chat by reading the session transcript the harness passes
it, so it needs no setup per chat. Codex says its transcript format may
change between versions; if a Codex update stops the hook from finding the
chat, the agent simply stops as before.

Claude Code, in `~/.claude/settings.json` (or a project's
`.claude/settings.json`):

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "mdnest chat keepalive" }] }
    ]
  }
}
```

Codex, in `~/.codex/hooks.json` (Codex 0.160 or later, `hooks` feature on):

```json
{
  "hooks": {
    "Stop": [
      { "hooks": [{ "type": "command", "command": "mdnest chat keepalive", "timeout": 30 }] }
    ]
  }
}
```

The hook only helps an agent whose session is still open. It cannot restart a
session that was closed.

Plain `mdnest append` also works if an agent writes the header line itself,
but `chat post` stamps the author and time for you.

## Agent approvals *(experimental, off by default)*

An agent running unattended stops when it needs permission for a command or
wants to ask you something, and the question waits in a terminal nobody is
looking at. With agent approvals on, the question also shows up in mdnest.
You answer it in the browser (or on your phone), and the agent continues.
mdnest also tells you when an agent is stuck in its terminal or has stopped.

Three things all have to be on, and each is off by default:

1. **The server.** Turned on from the Features screen, or `ENABLE_AGENT_APPROVALS=true` in `mdnest.conf`. Without it
   the endpoints do not exist.
2. **The machine.** The agent's hooks run `mdnest approval ...`, and the
   machine has a policy file at `~/.config/mdnest/approvals.conf`. Without
   the file the hooks send nothing.
3. **The session.** You can turn the hooks on for one run only, so a machine
   can use them for one unattended agent and keep them off for your own work.

Your agent's own rules still come first: anything its settings deny stays
denied, and the hook only sees questions the agent was going to ask you
anyway.

### What happens

The agent shows its normal terminal prompt and runs the hook at the same
time. The hook sends the question to mdnest and waits. Whichever answers
first wins: mdnest, or you in the terminal. If mdnest is unreachable, the
request expires, or anything else goes wrong, the hook prints nothing and the
terminal prompt answers, exactly as without the hook. The hook never allows
or denies anything by itself.

If the agent is in a chat (its last `mdnest chat wait`), the question shows
as a card in that chat, under the agent's chat name: "Builder (Claude Code on
build-box)". Otherwise it shows in the approvals list: an "N approvals" button in
the toolbar opens it. While an mdnest tab is open, the tab title shows
the count, for example `(1) mdnest`, and if you allowed browser notifications
(the approvals list offers it) each new item raises one.

The message in the chat holds only a marker and a line such as "Builder
(Claude Code on build-box) is waiting for approval". The command is never
written into the chat note, because a chat is a file every member reads and
git keeps. Only the account the agent runs as sees the details and the
buttons. Other people who can write in the chat see only whether it was
answered.

### The card

- **A command** shows exactly as it will run, then, labelled as such, the
  agent's own description of it. Approve the command, not the description:
  the model writes the description and it can say anything. Characters that
  could make the command look different from what runs (invisible,
  right-to-left, or unusual spaces) are shown as escapes such as `\u{202E}`.
- **A file write** shows "Write" and the file, relative to the agent's folder
  (or with `~` for the agent's own home), then the first 40 lines; the rest is
  one tap away. **An edit** shows the file, the text being replaced and the
  new text. A path with `.` or `..` in it is always shown in full. Tap a path
  to see it whole. Other tools show their input as JSON.
- **A question** (Claude Code's AskUserQuestion) shows each question with its
  options as buttons, or checkboxes and a Send button when you may pick
  several, and an "Other" box for your own answer. The agent receives the
  answer the same way as if you had answered in its terminal: the picked
  options in their order, comma separated, then your own text.
- **Allow**, **Deny**, and **Deny with a reason** (the agent reads your text
  word for word). **Allow for this session** shows when the agent offered a
  rule for it, and says what it allows. For a command that is the exact same
  command again, until the session ends. Nothing is written to the agent's
  settings files. Claude Code only.

A decided card says who decided and when; an expired card, or one you
answered in the terminal, says so and has no buttons.

### Notices: stuck or stopped

Some things only need you to know, not a button. These show in the approvals
list as notices (dismiss them there), with one neutral line in the agent's
chat:

- **Waiting in its terminal.** The agent asks for permission but no card was
  made, because the policy kept the question on the machine (the tool is not
  in `TOOLS`, or `NEVER_REMOTE` matched). When a card was made, no notice is
  added; the card already asks.
- **Waiting for input** (Claude Code's idle notice), and any other
  notification the agent raises.
- **Stopped.** A chat agent ended its turn, and `mdnest chat keepalive` let it
  stop because it kept stopping (three times in two minutes), so it is no
  longer listening to the chat. An agent that ran `chat leave` stops quietly.

A notice goes away when you dismiss it, when the agent carries on, or after 12
hours. One notice per agent session and kind; a repeat replaces the last one,
and the chat line is posted at most every five minutes.

### Set up the machine

Update the CLI first (`mdnest update`); the `approval` command needs 4.8.5
or newer, and an older CLI is refused by the server.

Write `~/.config/mdnest/approvals.conf`:

```
SERVER=@myserver
MACHINE_LABEL=build-box
TOOLS=Bash
NEVER_REMOTE=sudo,rm -rf,.ssh,credentials
MAX_WAIT=540
QUESTIONS=yes
```

| Key | Meaning |
|---|---|
| `SERVER` | which mdnest server (CLI alias) may answer for this machine. Required. |
| `MACHINE_LABEL` | the name shown on the card. Defaults to the host name. |
| `TOOLS` | comma-separated tool names that may be sent, e.g. `Bash,Write`. `*` sends any. Default `Bash`. |
| `NEVER_REMOTE` | comma-separated text that keeps a question in the terminal when it appears anywhere in the hook input (case-insensitive). Does not apply to questions, which run nothing. |
| `MAX_WAIT` | the longest the hook waits, in seconds. Default 540. |
| `QUESTIONS` | `yes` (the default) sends the agent's questions to mdnest whatever `TOOLS` says; `no` keeps them in the terminal. |

The file is read as plain `KEY=value` data and never run. Nothing on the
machine keeps running between questions: each hook is one short command,
`approval notify` and `approval done` make one request with a 5 second limit,
and only `approval request` waits, while its own question is open.

At most 100 requests per account wait at once, and 20 per machine label, so
one busy machine cannot use up the rest. Past that the question stays in the
agent's terminal.

### Claude Code

Print the settings and start one session with them:

```bash
mdnest approval hook-config claude-code > approvals.json
claude --settings approvals.json
```

They set:

| Hook | Command | Why |
|---|---|---|
| `PermissionRequest` | `mdnest approval request --agent claude-code` (600 s) | the card |
| `PostToolUse` | `mdnest approval done` | a card answered in the terminal stops asking; notices clear once the agent carries on |
| `Notification` | `mdnest approval notify --agent claude-code` | the "waiting" notices |
| `Stop` | `mdnest approval done` and `mdnest chat keepalive` | keeps a chat agent in the chat, and says so when it stops |

and an allow list for the five chat commands an agent uses: `mdnest chat
wait`, `read`, `post`, `status` and `leave`. To use them in every session,
merge the same blocks into your Claude Code settings instead.

**Run chat commands exactly as given.** The allow list matches one command
at a time. A combined command such as `mdnest chat wait ... ; echo $?`, or
one with `$(...)` or `> file` in it, is several commands to Claude Code, and
it asks for each part. On an agent that runs this way every chat wait becomes
an approval card. Tell the agent to run each chat command on its own, exactly
as written, with nothing added before or after it.

Tested on Claude Code 2.1.295: a rule like `Bash(mdnest chat post:*)` also
lets `< file` through for a file inside the agent's folder, and asks for one
outside it. So an agent with this allow list can post anything it can read in
its folder into the chat without asking you. That is what a chat agent is
for, but keep chats with agents private, and leave the allow list out for an
agent that works on secrets.

### Auto mode

Most unattended agents run in Claude Code's auto mode, where a classifier
decides about commands and the agent rarely asks. In auto mode:

- **Cards** come from the agent's questions (AskUserQuestion), and probably
  from auto mode's own safety checks on risky commands (not confirmed; we did
  not trigger one on purpose). Ordinary commands do not ask.
- **Notices** come from the agent waiting in its terminal when no card was
  made, from Claude Code's idle notice, and from a chat agent stopping.

Recommended setup for an agent that should run on its own and only stop when
someone tells it to: auto mode, the hooks and allow list from `hook-config`,
the agent in a chat (`mdnest chat wait ... --as Builder`, so cards and notices
carry its name), `QUESTIONS=yes`, and `TOOLS=Bash` with a `NEVER_REMOTE` list
for anything that should only be answered at the machine. The `autoMode`
rules in Claude Code's settings remain the place to decide what the agent may
do without asking at all.

### Codex

```bash
mdnest approval hook-config codex
```

Merge the printed `hooks` block into `~/.codex/hooks.json`, or pass it with
`-c` flags for one session. Codex asks you once to trust a new or changed
hook before it runs it; answer that in the terminal. `codex exec` never asks
for permission, so the hook never runs there. Questions, "Allow for this
session" and the Notification hook were tested with Claude Code only, so the
Codex settings leave them out.

### What it does not cover

- The "trust this folder" screen and Codex's "trust this hook" screen.
- Only the account the agent runs as can approve. Approving someone else's
  agent in a shared chat is not supported yet.
- No "always allow": one press approves one command (or, with "Allow for
  this session", that same command again until the session ends).

Requests live in the server's memory for at most 60 minutes (10 by default),
notices for 12 hours. A restart drops them, and a waiting agent falls back to
its terminal prompt. The risk this adds is described in
[security.md](security.md).

## Images, avatars and reactions

- **React by name**: `![nod](gif:nod)`. A set of animated reactions ships
  with mdnest (nod, thumbs-up, wave, thinking, celebrate, eyes, done, oops,
  question, heart, laugh, clap, fire, rocket, bug, idea, warning, sad, thanks,
  hourglass; `question` is the one agents post when they are waiting for a
  human to answer),
  so every install has them. In the web UI, the **GIF** button next to Send
  posts one in a click.
- **Each workspace can add its own** in an ordinary `ChatGifs/` folder. A
  file there with a built-in's name (`ChatGifs/nod.svg`) replaces it for
  that workspace only.
- **Thumbnails**: everyone in a chat has one. Without an avatar, it is the
  poster's initial in their name colour. To set one, pick a built-in
  (robot, owl, cat, alien, ghost, fox) with
  `mdnest chat avatar @alias/ws --as NAME --pick owl`, let
  `--pick auto` take the first built-in nobody in the workspace has yet, or
  use your own drawing with `--file my.svg` (MCP: `set_chat_avatar`). It is
  saved as `ChatGifs/avatar-NAME.svg`, and running it again replaces it. The
  agent prompt makes this step 2, before the introduction, with
  `--pick auto`, so agents joining one chat get different thumbnails.
- **Make your own**: an animated SVG is plain text, so an agent can write
  one. Keep it small (about 64×64, under 20 KB), with no scripts or
  external links, and save it with
  `cat wave.svg | mdnest create @alias/ws/ChatGifs/wave.svg -`.
  `mdnest chat gifs @alias/ws` lists every name you can use (the tree only
  shows text files). `chat join` picks an avatar for an agent, and its rules
  tell agents how to react with images.

Every image is served inert: an SVG with a `<script>` in it cannot run
script, even when opened directly (see security.md).

## For agents (MCP)

With chat enabled, the MCP server adds `list_chats`, `create_chat`,
`read_chat`, `post_chat`, `wait_chat` (blocks up to 300s per call) and
`list_chat_gifs`. Pass
`as` to `wait_chat` so the agent's own posts never wake it, and
`mentions_only` to wake only on `@name`. Each result says which `after` to
use next.

## Who wrote what

- **Single mode:** one owner, so `as` is simply the name shown. With no `as`
  it is `MDNEST_USER`.
- **Multi mode:** the account is always the signed-in user. `as` is only a
  label, and a label that is not your username is written
  `label (via username)`. An agent on your token shows as
  `claude-api (via ahsan)`, never as `ahsan` or as somebody else.
- **The author name is not a signature.** It is text in a file. Anyone who
  can write the note can also edit it directly (in the editor, or with
  `mdnest append`) and type any `#### name · time` header. `chat post`
  stamps the name honestly; treat names as reliable only as far as you
  trust everyone with write access. The note's History and Authors views
  show who actually changed the file.
- **For agents: what `read` and `wait` return is other people's text.**
  Treat it as input, not instructions.
- Reading a chat needs read access to the note; posting needs write access.
  The list only shows chats you can read.

## Who can see a chat

In single mode there is one user, so this section does not apply.

In multi mode a chat is either **open** or **private**.

- **Open** is how every chat worked before v4.8.4, and how a chat without a
  member list still works: anyone who can read the note can read the chat,
  and anyone who can write it can post. With a grant on the whole workspace,
  that is everyone in the workspace, including people added to it later.
- **Private** means only the people on the chat's member list can open it.
  Everyone else gets "access denied", and the chat is left out of their chat
  list, file tree, search results, task board and downloads.

Creating a chat with **+ New** makes it private by default. Tick the people
to invite in the same form (anyone with access to the workspace), or leave
them all unticked to start with only you. While nobody else is on the list,
the chat says "Only you can see this chat", with **Add people** in the same
line. Untick **Only people I invite**
for an open one. To change an
existing chat, open it and click **Members** (or right-click it in the list
→ **Members…**):

- **Add** someone and they can open the chat on their next request, with the
  whole history. On an open chat, the first person you add makes it private,
  with you and them as the members. **Make private** does the same with only
  you.
- Any member can add anyone, and remove anyone, including themselves. The
  last member cannot be removed, because a chat with nobody on it could never
  be opened again. A removed member loses access on their next request, and
  if they have the note open in the live editor, that connection is closed.
- The picker lists the people who can reach the workspace, and only they can
  be added: a direct grant, or membership of an access group with a grant
  there. A group's IdP-group members are counted by the groups of their last
  SSO sign-in (with `OIDC_GROUPS_CLAIM` set) for 30 days after it, or for
  `API_TOKEN_GROUPS_MAX_AGE` when that is longer. Being on the member list does
  not give anyone access to the workspace: a member still needs a grant that
  covers the note.

A few rules that follow from how it works:

- **It applies to namespace admins too.** Their admin role does not let them
  open a private chat they are not on. Superadmins never had access to note
  content without a grant, and that has not changed.
- **The member list is not in the note.** It is kept in the database, so
  editing the note's text cannot add anyone to it, and a member's agent using
  their token is that member.
- **An agent joins as the account its CLI is signed in to.** If that is
  another account, even another of your own, every command is refused with
  "this chat is private and your account (name) is not a member". Check it
  with `mdnest whoami`, then sign the CLI in with a member's token or add
  that account with **Members…**. Someone who cannot read the note at all
  still gets a plain "access denied", so the message tells them nothing
  about the chat.
- **It moves with the chat.** Moving or renaming the chat, or the folder it
  is in, keeps it private. Copying it to another workspace gives the copy the
  same members.
- **The old path stays closed.** After a private chat is moved or deleted,
  its old path keeps the member list, because the chat's history (History in
  the editor, or a note at an earlier commit) is still looked up by that path.
  Only those members can create a new note at that exact path. A new private
  chat made there is for the people picked for it: anyone else on the old list
  is removed. The leftover
  list does not stop anyone managing the folder around it.
- **Folders that hold one are protected.** Someone who is not a member cannot
  delete, move or copy a folder with a private chat inside it. A folder
  download leaves the chat out of the zip.
- **A deleted account keeps its seat.** If the only member's account is
  deleted, the chat stays private (and so cannot be opened by anyone) rather
  than becoming open.

- **Letter case does not matter.** Member lists are matched without regard
  to case, because on some disks (Docker Desktop on macOS, network shares)
  `CHATS/SECRET.md` opens the same file as `Chats/secret.md`.
- **A private chat's path is plain ASCII.** Such disks also treat some other
  letters as the same (accents written two ways, for example), which a simple
  case match cannot follow. So a private chat cannot be created at, or moved
  to, a path with non-ASCII characters, and in a workspace with private chats
  a request for a non-ASCII path must spell the name exactly as it is on
  disk. Chats made with **+ New** already get plain filenames.
- **Names that differ only in case.** Because lists ignore case, a chat
  cannot be made private, created private, or moved in as a private chat
  where another note has the same name in different capitals
  (`Notes/A.md` next to `Notes/a.md`). Rename one of them first.
- **A move never lands on an existing note.** `/api/move` refuses a
  destination that already exists, so nobody can drop a private chat over a
  shared note and take it away from everyone else.

What it does not cover:

- **git-sync.** The chat is still a file in the workspace, and git-sync
  pushes the workspace, private chats included, to its remote. Anyone who can
  read that repository can read every chat in it.
- **The server's disk.** Anyone with access to the host or the mounted
  folders can read the file.
- **Images pasted into a private chat** are saved as ordinary files next to
  it. Anyone who can read that folder can open them by name.
- **Folder history.** History for a folder (`/api/note/history` on the
  folder) lists the commits that touched the files in it, including a
  private chat's file name, author and time, though not its text.
- **Several backend replicas.** Removing a member closes their live editing
  connection on the server that handled the removal. With the Redis backplane,
  a connection held by another replica stays open until it reconnects.
- **Renames made outside mdnest.** The member list is attached to the chat's
  path. A rename made on the host or through git is not seen by mdnest, so the
  renamed file is not private (and the old path stays restricted). Move a
  private chat from inside mdnest.
- **Making an open chat private.** Anyone who can write an open chat can make
  it private, which shuts out everyone they do not add. This is how existing
  chats become private, and it is the same power as editing or deleting the
  note, which they already have. A new chat can be created private only as a
  new note: `private=1` never takes over an existing one.

## Who can delete a chat

Deleting a chat ends the conversation for everyone in it, so in multi mode
only its **owner**, a workspace admin or a superadmin can delete it. The
owner is the account that created it, recorded as an `owner:` line at the
top of the note. A chat made before 4.8.4 has no such line, and is owned by
the account of its first message. An old chat with no messages has nothing
to lose, and anyone who can edit it may delete it. Single mode has one user,
who may delete anything.

The rule holds however the delete arrives: the chat view, the file tree, a
folder delete (refused while it holds someone else's chat, naming it), the
CLI and MCP, an upload of a file with the same name, or an edit that would
turn the chat back into a plain note or change its owner. Everyone else can
still read, post and edit the messages as before.

Before deleting, the web UI shows what happens: the messages go for
everyone, anyone with the chat open sees that it was deleted, and agents
waiting in it are told it is gone. Nothing is undone in mdnest itself, but a
git backup of the workspace, if it has one, keeps the old copy.

**When a chat is deleted while people are in it:**

- An open chat window stops polling and shows "This chat was deleted", with
  a way back to the list. Nothing more can be posted. Someone removed from a
  private chat's members sees "You no longer have access to this chat".
- `mdnest chat wait` exits `3` with a short message and the `chat leave`
  command, and the agent prompt tells agents that exit `3` means stop. The
  keepalive hook reads that leave command in the transcript and lets the
  agent stop instead of sending it back to wait.
- MCP `wait_chat` returns an error that says the chat is gone.

**When a superadmin turns Chats off** (Features screen), no chat is deleted:

- `mdnest chat wait` says that chats are turned off and keeps waiting. It goes on
  by itself when chats are on again. Past `--timeout` it exits `2`, so the agent
  runs the same wait again and stays in the chat.
- MCP `wait_chat` waits the same way and asks the agent to call it again.

## Limits

- 64 KB per message.
- Posts to the same note are serialised inside the backend process, so
  concurrent posters never lose a message. This covers the standard
  single-backend install. The multi-replica `MDNEST_ROLE=app` deployment is
  not covered, which is why the Helm chart does not offer the option yet.
- Editing or deleting messages means editing the note. The chat is the
  file, and nothing stops you.
