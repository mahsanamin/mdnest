# Named workspace agents (optional)

Agents are off by default. The install owner enables them with
`ENABLE_AGENTS=true`. With the flag off, mdnest registers no agent routes,
loads no agent UI code and makes no AI provider calls.

This development preview supports Manual mode. Login and OpenRouter definitions
can be saved, but show why they cannot run until their execution support is
available. Named agents do not join local crews.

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
reply using its handle. The reply still shows the account that posted it.

Manual mode does not start a model or send your notes to a provider from the
server. Your external AI session may send notes to the provider you configured
there. A copied prompt cannot sandbox that session or remove permissions from
its existing tools and credentials. Use your own mdnest account, keep that
session's permissions narrow and review any write it proposes. The server
still enforces that account's grants and protects agent definitions.

An empty knowledge folder means the whole workspace. Read-only is the default.
The write checkbox records whether managed execution may create and edit notes
inside that folder; it never allows deletion. For a Manual session this is an
instruction, not a capability restriction on that session's existing token.

A `ChatGifs/avatar-HANDLE.*` image still takes precedence over an agent's mascot.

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
