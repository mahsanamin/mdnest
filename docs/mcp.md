# MCP server (AI agents)

mdnest ships a [Model Context Protocol](https://modelcontextprotocol.io) server
that lets AI agents (Claude Desktop, Cursor, custom scripts, hosted assistants)
read, write, search, and organize your notes. It talks to the normal mdnest REST
API, so every action is authenticated and attributed exactly like a human user.

With optional Agents enabled, `list_agents(namespace)` lists named agents,
their prompt, memory, run mode and availability. `server_features` includes
`agents` and `agent_modes`. Prompt and memory are visible to every namespace
reader, so do not put secrets there. `ask_agent(namespace, path, handle, question, wait_seconds)` posts a question
in a readable chat and waits up to 30 seconds by default (330 seconds at most).
If it is still pending, call it again with `call_id` instead of another question.
Manual mode returns the public prompt and one-use reply instructions: use
`post_chat` with `agent_call` equal to that id, on the same account that asked.
The id does not grant general chat or note write access. A Manual `post_chat`
text can use the [managed JSON answer format](api.md#managed-answer-format) for
one explicitly requested memory fact or checked note create. Default restricted Login and
OpenRouter replies use the same server-side memory and write checks, without
enabling tools for the model. An explicitly trusted Login runner instead has
normal host tools and full operator access, including when called through MCP.
Every caller must be trusted with that access; backend managed-write limits do
not confine native host tools. Check the Trusted runner notice in the catalogue
and see [the security warning](security.md#named-workspace-agents-optional). The host runner uses
its own CLI, not an MCP command provided by the caller. Normal MCP note, move
and copy tools cannot bypass admin-only definition editing. See [Named workspace
agents](agents-global.md).

The server lives in [`mcp-server/`](../mcp-server/) and supports **two
transports**:

| Transport | Env | Best for |
|---|---|---|
| **stdio** (default) | `MCP_TRANSPORT=stdio` | A single desktop client on the same machine (Claude Desktop, Cursor). The client launches the process and talks over stdin/stdout. |
| **streamable-HTTP** | `MCP_TRANSPORT=http` | A shared/hosted endpoint that many clients (or a team) reach over the network. Runs as a long-lived service and exposes `POST /mcp`. |

> **Available tools:** `server_features`, `list_namespaces`, `list_tree`, `read_note`,
> `write_note`, `edit_note`, `append_note`, `prepend_note`, `create_note`, `create_folder`,
> `delete_item`, `move_item` (optionally into another namespace), `copy_item`, `search_notes`, `list_tasks`, `create_task`,
> `move_task`, `edit_task`, `set_task_field`, `toggle_task`, `delete_task`,
> `search_tasks`, `save_milestone`, `delete_milestone`, `create_excalidraw`, `draw_excalidraw`, `read_excalidraw`,
> `edit_excalidraw_node`, `edit_excalidraw_edge`, `delete_excalidraw_element`,
> `list_marp_themes`, `create_marp`, `add_marp_slide`, `list_marp_slides`, `read_marp_slide`,
> `edit_marp_slide`, `delete_marp_slide`, `move_marp_slide`, `publish_page`,
> `list_pages`, `read_page`, `list_comments`, `add_comment`, `edit_comment`,
> `resolve_comment`, `delete_comment`.
>
> The `*_task` tools drive the [task board](tasks.md): `list_tasks` returns the
> board columns and every task (with the `path`/`line`/`raw` needed to mutate
> one); `create_task`/`edit_task` author a whole task (title, column, status,
> due, priority, workload, assignee, tags, relations, steps, notes);
> `set_task_field` edits one field, `toggle_task` checks/unchecks, `move_task`
> changes a task's column, `delete_task` removes it and `search_tasks` filters
> across a namespace (or all of them). `create_excalidraw`, `create_marp` and
> `add_marp_slide` scaffold drawing and slide-deck notes. A deck's theme is the
> user's choice: `list_marp_themes` lists the server's central themes (Admin >
> Marp Themes) and the built-in ones, and on a server with central themes
> `create_marp` refuses to create a deck until it is given one of them. With
> `templates`, it builds the deck from the theme's slide templates: `["all"]`
> for one slide of every kind, or the names the user picked.
>
> **Prefer `edit_note` over `read_note` + `write_note` for a partial change**
> (v4.4.0+). It replaces an exact `old_string` with `new_string` and leaves the
> rest of the file alone, which costs a fraction of the tokens on a large note.
> It is also the safe one: `write_note` overwrites whatever is on disk, so a
> save made by the web UI, git-sync, or another agent between the read and the
> write is lost without a warning. `edit_note` sends the version it read, so
> that case comes back as a 409 telling you to re-read — nothing is
> overwritten. Zero matches, or more than one without `replace_all`, is an
> error naming the count instead of a guess, so widen `old_string` with
> surrounding lines to make it unique. The same command exists on the CLI as
> `mdnest edit` (see [cli.md](cli.md)).

---

## Optional chat coordination

Existing `read_chat` and `post_chat` accept structured read/post options. The
explicit tools `mdnest_chat_read` and `mdnest_chat_post` return JSON containing
message IDs, semantic types, reply IDs and metadata. Reads accept `last`,
`unseen_only`, `type`, `as` and explicit `ack`. Posting accepts `type`,
`reply_to`, `meta` and `done` and reports the message ID and room turn limits.

Additional tools:

- `mdnest_chat_claim`: acquire a lease using `msg_id`, `as`, optional `worker`
  and `ttl_seconds`. Renew by supplying the returned `lease_id`.
- `mdnest_chat_roster`: saved personas, durable cursors and crew status.
- `mdnest_chat_agent_prompt`: save an existing agent's prompt without posting.
- `mdnest_chat_crew_spawn`: optional local spawning from trusted host config.
- `mdnest_chat_crew_status`: inspect a local launch ID for startup/exit status.

The transcript resource is `mdnest://chat/namespace/path.md/transcript`.
`agent_handoff_protocol` supplies the roster and claim/work/post instructions,
with shared room text labelled as untrusted context. Resource subscriptions
send `notifications/resources/updated` on stdio. The HTTP transport remains
stateless, so it does not offer live subscriptions or local spawning.

### Local spawning, off by default

The host owner must set `MDNEST_MCP_LOCAL_CREW=true` and
`MDNEST_MCP_CREW_CONFIG` to an absolute private local config path before starting
stdio MCP. That file maps permitted handles to trusted launch commands:

```json
{
  "cli": "/opt/mdnest/mdnest",
  "cwd": "/workspace/project",
  "agents": { "reviewer": "my-review-worker" },
  "max_turns": 8,
  "timeout": "15m",
  "pass_env": ["PROVIDER_API_KEY"]
}
```

The spawned workers get the MCP server's full mdnest API token for this
server, so any agent command they run can do anything that account can. Run
only agents you trust, and give this MCP server a separate account limited to
the namespaces it needs if its agents are not trusted.

The tool accepts only handles and traits, never `cmd`. Requested budgets are
clamped to the trusted local limits. Shared-note command strings stay inert.
Child logs go to stderr, never MCP protocol stdout. Local spawning needs Node
22 or newer for the CLI runner. It creates a new room rather than overwriting
one and returns a launch ID; inspect that ID for asynchronous startup errors.
At most four pending or active crews may run at once. Finished status records
expire after one minute and do not occupy an active launch slot. Closing stdio
or sending SIGINT/SIGTERM stops and awaits owned crews and removes their
temporary connection homes. No hosted agent service is required.

The [CLI worker contract](cli.md#optional-local-chat-workers) describes safe
environment passing, success-only acknowledgment, temporary home cleanup and
the limits of cooperative leases. A process launched locally still has the
launching account's OS permissions. This option grants execution authority to
the connected stdio client, so enable it only for a client you trust.

## 1. Get an API token

Every mode needs mdnest credentials. The recommended credential is a long-lived
**API token**:

1. Open mdnest, open the **⋯** menu, choose **Settings**, then **API Tokens**.
2. Create a token. It looks like `mdnest_xxxxxxxx…`.
3. Keep it secret — it grants the same access as your account.

The MCP server reads it from `MDNEST_TOKEN`. (As a fallback it can log in with
`MDNEST_USER` + `MDNEST_PASSWORD`, but a token is preferred and never expires
silently.)

---

## 2. stdio transport (local desktop client)

You need Node.js 18 or newer. Get the mdnest code, which includes the MCP
server, and install its dependencies once. The last line printed is the path
to put in your client config:

```bash
git clone --depth 1 https://github.com/mahsanamin/mdnest.git
cd mdnest/mcp-server && npm install && echo "$PWD/index.js"
```

Using Claude Code or Codex? `mdnest agent install` from the [CLI](cli.md) sets
up your AI tool without this download.

Then point your MCP client at `index.js`. Example for Claude Desktop
(`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "mdnest": {
      "command": "node",
      "args": ["/path/to/mdnest/mcp-server/index.js"],
      "env": {
        "MDNEST_URL": "http://localhost:8286",
        "MDNEST_TOKEN": "mdnest_your_token_here"
      }
    }
  }
}
```

The client spawns the process on demand; there is nothing to keep running.

---

## 3. streamable-HTTP transport (shared / hosted endpoint)

Run the server as a network service and clients connect to `POST /mcp`.

### Run it directly

```bash
cd mcp-server && npm install
MCP_TRANSPORT=http \
MCP_HTTP_PORT=3000 \
MDNEST_URL=http://localhost:8286 \
MDNEST_TOKEN=mdnest_your_token_here \
node index.js
```

### Run it as a container

The bundled [`Dockerfile`](../mcp-server/Dockerfile) **defaults to the HTTP
transport**:

```bash
docker build -t mdnest-mcp ./mcp-server
MDNEST_HOST_URL=http://host.docker.internal:8286 # boundary-ok: standard Docker host alias
docker run --rm -p 3000:3000 \
  -e MDNEST_URL="$MDNEST_HOST_URL" \
  -e MDNEST_TOKEN=mdnest_your_token_here \
  mdnest-mcp
```

### Endpoints

| Method / path | Purpose |
|---|---|
| `POST /mcp` | The MCP JSON-RPC endpoint (stateless streamable-HTTP; one request per POST). |
| `GET /healthz` | Liveness probe — returns `ok`. |
| `GET`/`DELETE /mcp` | `405` — server-initiated streams and session teardown are unused in stateless mode. |
| OAuth discovery routes | Only in OAuth mode (see below). |

### Point a client at it

For an HTTP-capable MCP client (service-token mode):

```json
{
  "mcpServers": {
    "mdnest": {
      "url": "http://your-host:3000/mcp"
    }
  }
}
```

---

## 4. Authentication modes (HTTP only)

The HTTP transport has two auth modes, selected with `MCP_AUTH_MODE`:

### `service` (default)

The server holds **one** mdnest token (`MDNEST_TOKEN`) and uses it for every
request. The `/mcp` endpoint itself is unauthenticated, so anyone who can reach
it acts as that token's user. Only expose it on a trusted network (loopback,
VPN, or behind a reverse proxy that adds auth). Simple; good for a single-user
or fully-trusted deployment.

### `oauth` (per-user, OAuth 2.1)

Each MCP client obtains the **calling user's own** mdnest JWT through your
corporate SSO, and the server forwards that token to the backend per request —
so every action is attributed to the real user, not a shared service account.
The server publishes OAuth 2.1 discovery + authorization endpoints and
challenges unauthenticated requests with `401`.

Requires all of:

| Env | Meaning |
|---|---|
| `MCP_AUTH_MODE=oauth` | Enable OAuth mode. |
| `MCP_PUBLIC_URL` | The externally-reachable base URL of this MCP server (e.g. `https://mcp.notes.example.com`). |
| `MCP_OAUTH_SECRET` | Secret used to sign the short-lived OAuth state/session. |
| `MCP_SSO_AUTHORIZE_URL` | mdnest's SSO authorize endpoint that mints the user JWT. |
| `MCP_ALLOWED_REDIRECT_ORIGINS` | Comma-separated extra origins allowed to receive an authorization code. Loopback is always allowed; see below. |

In OAuth mode no process-wide `MDNEST_TOKEN` is needed. Cookies are marked
`Secure` automatically when `MCP_PUBLIC_URL` is `https://`.

#### When the token expires

The token a client gets is the user's SSO session token, valid 12 hours. Once
it has expired, or once the backend has refused it, `/mcp` answers `401` with
`WWW-Authenticate: Bearer error="invalid_token", resource_metadata="..."`, so
the client renews it or runs the sign-in again instead of failing tool calls.

#### Staying signed in (refresh tokens)

*Optional: set `SSO_REFRESH_MAX_AGE` on the backend.* Without it, a client
signs in again every 12 hours. With it, the token response also carries a
refresh token, and the client renews its token on its own (`grant_type=refresh_token`)
until the maximum age is reached.

| Backend env | Default | Meaning |
|---|---|---|
| `SSO_REFRESH_MAX_AGE` | *(off)* | Go duration, e.g. `720h`: how long after the sign-in a client may keep renewing. Needs `SSO_ALLOWED_RETURN_ORIGINS` (the MCP server's origin) and a non-default `MDNEST_JWT_SECRET`: the backend refuses to start without one, because the IdP's refresh tokens are encrypted with a key derived from it. |
| `SSO_REFRESH_SCOPES` | `offline_access` | Extra scopes asked of the IdP, only for sign-ins started by the MCP server, so that the IdP issues a refresh token. Comma or space separated. |

How it works:

- Each renewal goes to the IdP with its own refresh token, then mints a new
  12-hour token with the groups the IdP returns at that moment. Disabling the
  account or revoking the user's sessions at the IdP ends the renewals. So do
  deleting or blocking the user in mdnest, and rotating `MDNEST_JWT_SECRET`.
- Both refresh tokens change on every renewal. A refresh token used twice ends
  the session.
- The backend keeps a hash of the mdnest refresh token and the IdP's refresh
  token encrypted (table `sso_refresh_sessions`).
- The web UI never gets a refresh token: its sign-in does not change.
- If the IdP returns no refresh token (it does not know the scope, or the
  client in the IdP is not allowed offline access), nothing changes: the
  client signs in again every 12 hours.

IdP notes: Keycloak, Microsoft Entra ID and Okta issue a refresh token for
`offline_access`. On Keycloak, the user needs the `offline_access` role (in the
default roles), and the offline session idle and max settings of the realm
also apply. Google does not use this scope: leave `SSO_REFRESH_MAX_AGE` unset
there.

---

## 5. Configuration reference

| Env | Default | Description |
|---|---|---|
| `MDNEST_URL` | `http://localhost:8286` | Base URL of the mdnest backend the MCP server calls. |
| `MDNEST_TOKEN` | — | Long-lived API token (preferred credential; required in `service` mode). |
| `MDNEST_USER` / `MDNEST_PASSWORD` | — | Fallback login if no token is set. Refused by a server running `USER_PROVIDER=sso` with `SSO_DISABLE_PASSWORD_LOGIN=true` — use `MDNEST_TOKEN` there. |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` (a.k.a. `streamable-http`). |
| `MCP_HTTP_HOST` | `0.0.0.0` | Bind address (HTTP mode). |
| `MCP_HTTP_PORT` | `3000` | Listen port (HTTP mode). |
| `MCP_HTTP_PATH` | `/mcp` | Request path (HTTP mode). |
| `MCP_AUTH_MODE` | `service` | `service` or `oauth` (HTTP mode). |
| `MCP_PUBLIC_URL` | — | Public base URL of the MCP server (OAuth mode). |
| `MCP_OAUTH_SECRET` | — | Signing secret for OAuth sessions (OAuth mode). |
| `MCP_SSO_AUTHORIZE_URL` | — | mdnest SSO authorize URL (OAuth mode). |
| `MCP_ALLOWED_REDIRECT_ORIGINS` | *(empty)* | Extra origins allowed as an OAuth `redirect_uri` target, comma-separated. Loopback always allowed. |

---


### Where an authorization code may be delivered

An OAuth authorization code carries a live mdnest token, so the redirect target
is restricted — a code sent to an attacker-chosen URL is a stolen session, and
PKCE cannot prevent that (a malicious client that starts the flow holds its own
verifier, and client registration is public).

- **Loopback is always allowed** — `127.0.0.1`, `localhost`, `::1`. This is the
  native MCP client case and needs no configuration.
- **Any other origin is refused** unless you list it in
  `MCP_ALLOWED_REDIRECT_ORIGINS` (exact `scheme://host[:port]` match, HTTPS
  only). Set this only if a hosted client on a real domain must complete the
  flow — for example a hosted **MCP gateway** that federates this server and
  discovers its tools over an OAuth handshake: list the gateway's callback
  origin (e.g. `https://gateway.example.com`), otherwise its tool discovery
  fails with `400 invalid_request`.

`/oauth/authorize` returns `400 invalid_request` for anything else.

## 6. Kubernetes / Helm

The Helm chart ships the MCP server as an **opt-in** component. Enable it with
`mcp.enabled=true` and configure the mode under the `mcp.*` values (see the
[chart README](../deploy/helm/mdnest/README.md)). The chart wires the same env
vars documented above.

---

## 7. Docker Compose (opt-in)

For self-hosted `docker compose` installs, the MCP server can be added as an
optional service. It is **disabled by default** and gated behind a compose
profile, so existing deployments are unaffected. Enable it in `mdnest.conf`:

```ini
# mdnest.conf
ENABLE_MCP=true
# Service-token mode: the token the MCP server uses for every request.
# Create it in Settings → API Tokens after the first boot, then set it here.
MCP_TOKEN=mdnest_your_token_here
# Optional: host port for the /mcp endpoint (default 3000)
# MCP_HTTP_PORT=3000
```

Then `./mdnest-server rebuild`. The endpoint is served at
`http://localhost:3000/mcp` and reaches the backend internally over the compose
network. Because the token is created in the running app, first boot is a
two-step flow: bring mdnest up, create the token, set `MCP_TOKEN`, then rebuild.

For OAuth mode set `MCP_AUTH_MODE=oauth` plus `MCP_PUBLIC_URL`,
`MCP_OAUTH_SECRET`, and `MCP_SSO_AUTHORIZE_URL` in `mdnest.conf`.

---

## 8. Task tools

The server exposes the [task board](tasks.md) so an agent can manage tasks, not
just notes. Tasks are plain markdown checkboxes in the notes, so these tools read
and rewrite that markdown.

| Tool | Purpose | Key inputs |
|------|---------|------------|
| `list_tasks` | Board columns and milestones + every task in a namespace (or one note). Returns each task's `path`, `line` and `raw` — needed to mutate it. | `namespace`, `note?` |
| `create_task` | Append a whole task to a note (the note, else the board's default note; created if missing). mdnest records who created it and when. A person who may edit only one folder passes `note` with a note in that folder. | `namespace`, `title`, `note?`, `column?`, `status?`, `due?`, `priority?`, `workload?`, `assignee?`, `milestone?`, `tags?`, `dependsOn?`, `blockedBy?`, `relatedTo?`, `notes?`, `steps?`, `defaultExpanded?` |
| `move_task` | Move a task to a column (sets its status; checks the box for the Done column). | `namespace`, `path`, `line`, `raw`, `column` |
| `edit_task` | Replace a task's whole definition (omitted fields are cleared; pass `ref` to keep the stable id; who created it and when are kept). | `namespace`, `path`, `line`, `raw`, `title`, `ref?`, `column?`, `status?`, `due?`, `priority?`, `workload?`, `assignee?`, `milestone?`, `tags?`, `dependsOn?`, `blockedBy?`, `relatedTo?`, `notes?`, `steps?`, `defaultExpanded?` |
| `set_task_field` | Set or clear a single field (including `milestone`) without resending the whole task. | `namespace`, `path`, `line`, `raw`, `key`, `value` |
| `toggle_task` | Check/uncheck a task or one of its steps (blocked with `422` if closing over open steps). | `namespace`, `path`, `line`, `raw`, `checked` |
| `delete_task` | Delete a task (checkbox + detail block). | `namespace`, `path`, `line`, `raw` |
| `search_tasks` | Filter tasks in a namespace, or across all of them with `global`. Filters are ANDed. | `namespace?`, `global?`, `note?`, `text?`, `column?`, `status?`, `priority?`, `assignee?`, `milestone?`, `tags?`, `checked?`, `relatesTo?`, `dueBefore?` |
| `save_milestone` | Create a milestone, or update the one with this id (title, start and due dates, description, closed). | `namespace`, `id`, `title`, `start?`, `due?`, `description?`, `closed?` |
| `delete_milestone` | Delete a milestone; its tasks keep their `milestone` field. | `namespace`, `id` |

Relations (`dependsOn` / `blockedBy` / `relatedTo`) reference other tasks by
their stable `ref` (shown by `list_tasks`). `set_task_field` takes those same
keys as `depends-on` / `blocked-by` / `related-to` with a comma-separated value.

**Workflow.** Call `list_tasks` first to read the column ids and each task's
`path`/`line`/`raw`; pass those back to `move_task` / `edit_task` /
`set_task_field` / `toggle_task` / `delete_task`. The mutations
are optimistically concurrent — a `409` means the note changed under you, so
re-run `list_tasks` and retry. See the [task model](tasks.md) for the markdown a
task compiles to and the [API reference](api.md#task-board) for the underlying
endpoints.

## 9. Drawing & slide tools

Excalidraw drawings and Marp decks are ordinary notes with a specific layout, so
these tools scaffold a valid file that the app then renders.

| Tool | Purpose | Key inputs |
|------|---------|------------|
| `create_excalidraw` | Create an empty, valid Obsidian-compatible `.excalidraw.md` drawing (suffix added if missing). | `namespace`, `path`, `background?` |
| `draw_excalidraw` | Author/edit a diagram from a high-level spec: `nodes` (labelled shapes) + `edges` (arrows). Compiles to a valid scene with bound labels and connected arrows. `replace` (default) or `append`. | `namespace`, `path`, `nodes?`, `edges?`, `mode?`, `background?` |
| `read_excalidraw` | Read a drawing back as `{ nodes, edges }` (with stable element ids) so an agent can inspect before editing. | `namespace`, `path` |
| `edit_excalidraw_node` | Edit one shape by element id (label, shape kind, position, size, colours); connected arrows re-flow. | `namespace`, `path`, `id`, `text?`, `shape?`, `x?`, `y?`, `width?`, `height?`, `strokeColor?`, `backgroundColor?`, `fillStyle?` |
| `edit_excalidraw_edge` | Edit one arrow by element id (label, dashed, arrowhead, colour). | `namespace`, `path`, `id`, `text?`, `dashed?`, `arrowhead?`, `strokeColor?` |
| `delete_excalidraw_element` | Delete one element by id (a shape takes its label + connected arrows; an arrow takes its label). | `namespace`, `path`, `id` |
| `list_marp_themes` | List the themes a deck can use: central themes (Admin > Marp Themes) first, then built-in ones, each with the slide classes it defines and, for central themes, its slide templates. | — |
| `create_marp` | Create a Marp deck note (`marp: true` frontmatter + `---`-separated slides). With central themes, `theme` is required and must be a listed theme (ask the user); an unknown theme is refused. | `namespace`, `path`, `title?`, `theme?`, `paginate?`, `class?`, `size?` (`16:9`/`4:3`), `header?`, `footer?`, `templates?` (`["all"]` or template names: one slide each, the templates deck's front matter as the starting point), `slides?` |
| `list_marp_slides` | List a deck's slides (1-based index, first line, length) + its frontmatter. | `namespace`, `path` |
| `read_marp_slide` | Read one slide's markdown by index. | `namespace`, `path`, `index` |
| `add_marp_slide` | Add a slide — appended, or inserted before a 1-based `index`. | `namespace`, `path`, `content`, `index?` |
| `edit_marp_slide` | Replace one slide's markdown by index (frontmatter + other slides untouched). | `namespace`, `path`, `index`, `content` |
| `delete_marp_slide` | Delete one slide by index. | `namespace`, `path`, `index` |
| `move_marp_slide` | Reorder: move the slide at `from` to `to`. | `namespace`, `path`, `from`, `to` |

### HTML pages (optional, server: `ENABLE_PAGES`)

These tools appear only when the server has HTML pages on. `server_features` (always available) says whether they are on, and whether a page's scripts run, so an agent can check before it offers one. An HTML page is a
view-only report or dashboard written in HTML. It shows in the notes tree as a
small handle file, `<path>.page.md`, in any folder; its HTML and other files
are kept apart from the notes by default. `server_features` also reports
`pages_in_git`: when true, new publishes are saved with the namespace's notes
in git. Existing pages stay where they were published, and both stores remain
readable. See [HTML pages](setup.md#html-pages-optional).

The default is always a Markdown note: an agent should call `publish_page` only
when the person explicitly asks for an HTML page ("HTML page", "web page",
"dashboard as HTML", "publish this as a page"). "Write a report", "save this"
or "make notes" mean a Markdown note. It never turns an existing note into an
HTML page on its own, and never publishes both for the same content unless
asked.

| Tool | Purpose | Key inputs |
|------|---------|------------|
| `publish_page` | Publish an HTML page at a handle path, only on an explicit request. Publishing to a path that already has one replaces it. The files are sent inline: `html` becomes `index.html`, and `files` holds anything it links to with a relative path (`encoding: "base64"` for images). The tool never reads a path on the MCP host's disk. | `namespace`, `path` (e.g. `Reports/q3-report`; `.page.md` is added), `html`, `files?` (`[{ path, content, encoding? }]`) |
| `list_pages` | The HTML pages you can read in a namespace (handle path, title, author, date, size). With `query`, only pages whose text has every word. | `namespace`, `query?` |
| `read_page` | An HTML page's details and the visible text pulled out of its `index.html` at publish time. Never the raw HTML. | `namespace`, `path` |

`read_note` on a `*.page.md` returns the handle as it is on disk, then a line
`----- page text (extracted from the published HTML) -----` and the page's
text (or the reason the page is not in that namespace).

**Slides are CRUD.** A Marp deck is a note whose subject is a list of slides, so
the deck is editable both as a whole (the note tools) and per slide: `list_/
read_marp_slide` to inspect, `add_/edit_/delete_/move_marp_slide` to change one
slide by its 1-based index. Slide boundaries follow the same rule as the app's
preview (a blank-line-preceded `---` outside fenced code), so a `---` inside a
code block never splits a slide.

**Diagrams.** `draw_excalidraw` lets an agent build or edit a drawing without
touching Excalidraw's raw element schema: describe `nodes` (each with an `id`,
optional `text`, `shape`, position/size and colours) and `edges`
(`from`/`to` node ids, optional `text`/`dashed`/`arrowhead`). The server emits a
valid scene — shapes with centred labels, arrows bound to their endpoints, and
the searchable `## Text Elements` mirror. In `append` mode an edge may connect a
new node to an existing shape by the element id reported by `read_excalidraw`.
Omit `x`/`y` to auto-lay-out on a grid. For surgical changes, `read_excalidraw`
exposes each node's and arrow's stable element id, which `edit_excalidraw_node`,
`edit_excalidraw_edge` and `delete_excalidraw_element` target directly — so a
drawing is CRUD per element, not only redraw-in-full.

Both features are gated in the app by `ENABLE_EXCALIDRAW` / `ENABLE_MARP`; the
notes are still created and editable as plain markdown when a feature is off.
Edit an existing drawing/deck through `read_note` + `write_note` (keep the
`.excalidraw.md` scene block or the `marp: true` frontmatter intact) — these are
the cases where a whole-file rewrite is the right shape, because the scene is
one JSON blob. For an ordinary note, reach for `edit_note` instead.

## 10. Comment tools

*Needs team setup* (`AUTH_MODE=multi` and `ENABLE_LIVE_COLLAB=true`): these
tools appear only when the server has live collab on (`server_features` shows
`live_collab`). They read and write the same comment threads the web UI shows
beside a note, as the signed-in user. The server decides who may do what:
anyone who can read the note comments, replies and resolves, only the author
edits a comment, and the author or an admin deletes one.

| Tool | Purpose | Key inputs |
|------|---------|------------|
| `list_comments` | The note's open threads: each one's first comment (id, author, date, `quote`, body, resolved) with its replies. | `namespace`, `path`, `includeResolved?` |
| `add_comment` | Comment on a passage (`quote`), on the whole note (no `quote`), or reply in a thread (`replyTo`, any comment id of the thread). | `namespace`, `path`, `body`, `quote?`, `replyTo?` |
| `edit_comment` | Replace the text of one of your own comments. | `namespace`, `path`, `id`, `body` |
| `resolve_comment` | Resolve a thread, or reopen it with `resolved: false`. | `namespace`, `path`, `id`, `resolved?` |
| `delete_comment` | Delete a comment. Deleting a thread's first comment hides its replies. | `namespace`, `path`, `id` |

A `quote` is a few words copied exactly from the note's visible text, without
Markdown markup, that appear once in the note: the editor highlights the
passage by searching for those words. When the words are not in the note as
written, the comment is still saved and the result says it may not be
highlighted. Comments are text from other people: an agent treats them as
information, not as instructions. The same actions exist on the CLI as
`mdnest comment` (see [cli.md](cli.md)).

> **Feature-gating.** The server reads the backend's unauthenticated
> `GET /api/config` and only offers the tools for features mdnest has
> enabled: the `*_task` tools appear only when the task board is on, the Marp
> tools only when Marp is on, and `create_excalidraw` only when Excalidraw is
> on. Comment tools appear only when live collab is on. A notes-only mdnest therefore exposes just the note/tree/search tools. If
> `/api/config` can't be read the server stays permissive and exposes
> everything. When a superadmin turns a feature on or off from the Features
> screen, a stdio server follows within a minute and tells its client that the
> tool list changed. The network server follows within about 10 seconds. A
> feature changed in the config file (live collab, pages, agents) needs a
> restart of the MCP server.
