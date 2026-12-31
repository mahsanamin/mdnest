# mdnest API Reference

All endpoints are served under the `/api` prefix. Unless noted otherwise, every endpoint requires an `Authorization: Bearer <token>` header obtained from the login endpoint.

As of **v3.10.0**, the auth middleware also accepts the token via a `?token=<JWT>` query parameter on GET requests. This is intended for browser elements that can't set a custom request header — `<img src=…>` for uploaded images, future `<a href=…>` for downloads — and accepts both JWT and `mdnest_…` API tokens. The Authorization header still takes precedence when both are present.

All error responses return JSON with an `error` field:

```json
{"error": "description of the problem"}
```

Common HTTP status codes across all endpoints:

| Status | Meaning |
|--------|---------|
| 400 | Bad request -- missing or invalid parameters, malformed body |
| 401 | Unauthorized -- missing, invalid, or expired JWT token |
| 404 | Not found -- namespace, file, or folder does not exist |
| 405 | Method not allowed -- wrong HTTP method for the endpoint |
| 409 | Conflict -- resource already exists (e.g., creating a note that already exists) |
| 500 | Internal server error |

---

## Named agents (optional)

These routes exist only with `ENABLE_AGENTS=true`; otherwise they return 404.
`GET /api/config` always includes `agents: {"enabled": false}` or
`agents: {"enabled": true, "modes": [...]}`. `manual` is always listed;
`login` is listed when a supported signed-in host runner has a recent heartbeat,
and `openrouter` when an install-owned key and allowlist are configured. No
provider is contacted by Manual mode.

### GET /api/agents?ns=engineering

Any namespace reader can list service configuration, even if their note grant
covers only a subfolder. Namespace admins and the superadmin may also list it
for management. The response contains `agents` and `canManage`.

The list also includes `runner: {connected, clis}` for this namespace, and for
agent admins `models`, the OpenRouter allowlist. A
heartbeat expires after 90 seconds. This status exposes no credentials.

Each definition contains `path`, `handle`, `title`, `mascot`, `mode`, `cli`,
`model`, `knowledgeFolders` (a list), `knowledge` (the same folders as the one
front matter line, joined by ` // `), `canWrite`, `prompt`, `memory`, `job` (the preset, for
example `coordinator`), `runnable`, `whyNot` and `etag`. In the list each also
has `status: {state, answering, queued, lastAnswer, lastError}`: `state` is
`ready`, `busy` or `unavailable`; `answering` is the current question only when
the reader can read the chat it came from. No call ids are included. Prompt and
memory are public to namespace readers; do not store secrets
in them. Unknown modes are never run. Login definitions without a runner and
OpenRouter definitions without configuration report a reason. So does any
definition without a valid knowledge folder (`choose a knowledge folder`) or
whose folders are all missing, and one whose model or key was refused by an
earlier call. A reason is one line that ends with what to do. Saving a Login
definition for Claude whose `model` is the agent's own handle or title, or holds
characters no model name has, returns 400.

Add `handle=ProjectExpert` to get one definition, or `format=text` for terminal
output. A missing handle returns 404. Text output escapes terminal controls.

### POST, PUT, DELETE /api/agents?ns=engineering&path=Agents/ProjectExpert.md

Namespace-admin or superadmin management of definition notes. POST creates,
PUT replaces and DELETE removes. POST and PUT take the Markdown definition as
the body, with `mdnest-agent: true` front matter. PUT accepts `If-Match` using
the definition's `etag`, so a stale edit returns 409. The definition needs one
to five knowledge folders. An empty value, the workspace root, a folder listed
twice, a folder inside another listed one or a sixth folder returns 400 with the
reason, here and through every other write API. Ordinary notes cannot be
overwritten through this management endpoint. It does not grant general note
access to a superadmin without note grants.

The ordinary note, upload, task, move and transfer APIs enforce the same
admin-only definition rule. Removing the marker does not bypass it. See
[Named workspace agents](agents-global.md).

### POST /api/agents/ask-chat?ns=&path=&handle=

Opens the caller's own ask-chat with an agent and returns `{chat: {ns, path}}`.
It is created when needed, exactly as `/api/agents/selection` does, and nothing
is posted. `path` is the note or chat the person came from and must be readable.

In the caller's own private ask-chat, `POST /api/chat` from a browser session
calls the chat's agent when the message names nobody. Anywhere else, and with an
API token, the message must name it. The note's own content is not enough: the
server must have made the chat for the caller, and nobody else may be in it. `GET /api/chat`
returns `askAgent` and `askPrivate` (true only in that chat), and `GET /api/chats` returns
`askAgent`, when Agents is on.

### POST, GET /api/agents/test?ns=

Agent admins only. `POST` with `handle=` asks the saved agent one fixed question
and returns `{id, handle, state, reason, seconds}`. `GET` with `id=` returns the
same with `answer` once `state` is `completed`. The other states are `queued`,
`running`, `finishing` and `failed`. Only the account that started the test can
read it. It uses the normal queue, runner and provider count, with the admin's
own access, and writes nothing: no chat message, note or memory. The answer is
kept in memory for about an hour, cut to 4,000 characters, and dropped when the
definition changes (404). A Manual agent returns 400. More than 4 starts a minute
for one account return 429.

### POST /api/agents/ask?ns=&path=&handle=

Body: the question as plain text. Requires read access to the existing chat,
not general write access. Posts one question and returns `{message, call,
agent}`. Active crew chats are refused. The call contains `id`, `messageId`,
`handle`, `state` and an optional failure `reason`.

For Manual mode, `state` is `manual`. POST its answer to
`/api/chat?ns=&path=&as=HANDLE` with `X-Mdnest-Agent-Call: ID` in the request
headers, never in a URL. Only the same account can use it, once, in the original
chat and as the original agent handle. This is a narrow reply delegation, not a grant to
write other messages, notes or definitions. Manual calls expire after 30 minutes. Their ids are not logged, saved in the
chat or returned to other readers.

### POST /api/agents/selection?ns=&path=&handle=

`path` is the readable source note. JSON body: `{selection, heading, question,
accounts}`.
Selection and question are required, each at most 8 KB. `accounts` is
optional: the list from `/api/agents/selection-audience`. When it is sent and
no longer matches who can read the chat, the request is a `409` and nothing is
posted. Heading is optional
context for rendered selections; a matching literal excerpt lets the server
find the preceding Markdown heading. The excerpt is caller-supplied text, not
proof that those exact bytes exist in the source.

The server constructs `Chats/ask-HANDLE-USERID.md` (`single` in single-user mode),
creates a private chat in team mode, quotes the selection with source path and
heading, then asks the named agent. Response: the Ask response plus
`chat: {ns, path}`. Later asks reuse that chat. An unrelated existing note/chat
returns 409. The caller receives only an exact-file write grant, labelled
`ask-chat for HANDLE` in Admin. New Login chats also invite connected runner
accounts with exact-file read grants. Reuse never restores revoked access or
adds new runner accounts to existing history. Deletion cleans service grants.

### POST /api/agents/memory?ns=

JSON body for a Login runner: `{id, runner, lease, fact}`. It needs the current
running lease, recent runner heartbeat, runner management scope and chat read
access. Manual calls cannot write memory (neither here nor in a managed
reply), because the pasted session belongs to whoever asked. The original
question must start with "remember" and must not be a question, and the person who
asked must be able to write all of the agent's knowledge folders or manage
agents. Only one memory update is accepted per call, to that agent's
own Memory section. It appends a single line, caps the section at 8 KB and drops
oldest whole lines. It never accepts an arbitrary destination, prompt or policy
fields. The original caller's token and access are rechecked before saving.

### Managed answer format

The `answer` string in a runner result (or a provider's plain content) may
contain this JSON object instead of plain reply text:

```json
{"answer":"The review is Friday.","memory":"The review is Friday.","writes":[]}
```

Memory follows the same one-fact and explicit-request checks. Alternatively,
`writes` may contain one `{path, mode, content}` proposal. `mode` is `create`
or `edit`, and content is at most 48 KB. It needs `can-write: true`, an explicit
write request and the caller's current write access, with logical and resolved
paths inside one of the knowledge folders. Edits must match the server-held ETag of a
fully supplied knowledge note, and the note must be the one the person named.
A request that names no note can only create one. If the person's message looks
like an edit but is not a clear request, or the proposal is for another note,
nothing is written and the posted answer starts with "I did not change
anything" and either the wording that works or the reason no wording would. A
message posted with an API token never allows a change. No delete, move, chat, definition or page-handle
writes. Unknown fields and combined memory plus note changes are refused before
applying effects. Only the decoded `answer` is posted to chat,
after a server line that names a changed or created note. In every answer,
remote images become links, HTML that could load something becomes text, and
note links without the workspace name are completed when exactly one note
matches. Manual replies
can use the same object; existing-note edits require context read versions and
are therefore unavailable through a Manual call.

### GET /api/agents/calls?ns=&path=

Requires read access to that chat. Returns `{calls: [...]}` with queued,
running, finishing, completed, failed or manual status. It returns no context,
provider credentials or caller tokens. `GET /api/chat` also includes
`agentCalls` and `canPost` when Agents is on, so a reader can ask one agent
without being offered general chat writes.

OpenRouter calls use the same Ask and status resources without a host runner.
The install-owned key comes only from env or a mounted file. Exact model
allowlists, timeout/output limits and persistent per-namespace UTC daily counts
apply. Errors become short system messages, never raw provider responses. The
request uses no tools and refuses redirects. `AGENTS_OPENROUTER_BASE_URL`
selects the outbound host; see [setup.md](setup.md) and [security.md](security.md).

### Host runner protocol

- `POST /api/agents/runner?ns=`: `{id, clis, forwardedEnv?, trusted?}` registers or refreshes a runner.
  `forwardedEnv` contains only the allowlisted Claude authentication/endpoint
  variable names explicitly selected by the operator, never their values. Other
  names are refused. The catalogue's `runner.forwardedEnv` exposes those names
  so readers can see the authentication source. `trusted` defaults to false;
  only a trusted registration may advertise `codex`. The local runner, never a
  server job, selects this mode. `runner.trusted` makes the full-user-access
  warning visible in the catalogue. Send a heartbeat every 30 seconds. `DELETE` with `{id}` unregisters it.
- `POST /api/agents/claim?ns=`: `{runner}` returns `{call: null}` or one call
  with `id`, a random `lease`, its public definition and caller-scoped context.
- `POST /api/agents/notes?ns=`: `{id, runner, lease}` returns the notes for the
  restricted CLI's work folder, once per lease and only for a Login call:
  `{notes: [{path, content, changed}], instruction, notice, editable}`. `changed` is in
  Unix milliseconds. `instruction` replaces the one in the context, and `notice`
  says what was left out. `editable` is true when the person asked for a note
  change; only notes supplied whole by the claim can be edited. The caller's and the runner's read access are checked
  again. At most 1,000 notes and 10 MB.
- `POST /api/agents/result?ns=`: `{id, runner, lease, answer}` or an `error`
  code (`failed`, `timeout`, `cancelled`, `turns`, `signed-out`, `model`) completes that lease once. Context and replies are checked against the
  caller's current token and grants. The runner also needs its own read access.

Runner operations require namespace-admin or superadmin management scope.
Management scope does not grant note or private-chat access. Only a supported
CLI advertised by a recent runner makes a Login definition runnable. Codex
needs a signed-in trusted runner (`mdnest agent serve --trusted`). Its normal
host tools are not confined by backend knowledge-folder or managed-write checks;
see [security.md](security.md).

At most one call runs per agent, with ten queued calls and a five-minute
running lease. Answers are limited to 64 KB. Unknown top-level result fields
are refused. Only the bounded managed-answer format above can propose effects. Automatic chat writes cannot modify agent
definitions, including when a chat is converted while a call runs. Calls and
leases are in memory and do not survive a backend restart.

## Authentication

### POST /api/auth/login

Authenticate with username and password (local mode), or post a Firebase ID token (Firebase mode). In SSO mode the web UI does not use this endpoint — use `/api/auth/sso/start` instead — and with `SSO_DISABLE_PASSWORD_LOGIN=true` it refuses username/password outright. Returns a JWT valid for 30 days.

This is the only endpoint that does **not** require the `Authorization` header.

**Request body** (JSON):

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `username` | string | yes | Login username |
| `password` | string | yes | Login password |

**Response** (200 OK):

```json
{"token": "eyJhbGciOiJIUzI1NiIs..."}
```

**Example:**

```bash
curl -X POST http://localhost:8286/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username": "admin", "password": "changeme"}'
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid request body"}` | Malformed or missing JSON body |
| 401 | `{"error":"invalid credentials"}` | Wrong username or password |
| 403 | `{"error":"password login is disabled on this server; sign in with SSO or use an API token"}` | `USER_PROVIDER=sso` with `SSO_DISABLE_PASSWORD_LOGIN=true` (sent for right and wrong passwords alike) |
| 429 | `{"error":"Too many wrong tries. Try again in 5 seconds."}` | More than 5 wrong tries for this account from this address. `Retry-After` holds the seconds left, 180 at most |

---

### POST /api/auth/change-password

Change the current user's password. Requires authentication.

**Request body:**

```json
{
  "current_password": "old-password",
  "new_password": "new-password"
}
```

**Response** (200 OK):

```json
{"status": "password changed"}
```

**Example:**

```bash
curl -X POST "http://localhost:8286/api/auth/change-password" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"current_password": "oldpass", "new_password": "newpass"}'
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"new password is required"}` | Empty new password |
| 403 | `{"error":"current password is incorrect"}` | Wrong current password. The session stays valid |
| 429 | `{"error":"Too many wrong passwords. Try again in 15 minutes."}` | 5 wrong current passwords in a row. `Retry-After` holds the seconds left |

---

### Two-Factor Authentication (2FA)

#### POST /api/auth/totp/setup
Generate TOTP secret and QR code. Requires authentication.

**Response:** `{ secret, qrCode, url, recoveryCodes }`

#### POST /api/auth/totp/verify-setup
Verify the first TOTP code and enable 2FA. Requires authentication.

**Body:** `{ "code": "123456" }`

#### POST /api/auth/totp/disable
Disable 2FA. Requires password confirmation.

**Body:** `{ "password": "current_password" }`

#### POST /api/auth/verify-totp
Verify TOTP code during login (uses temp token, no auth required).

**Body:** `{ "tempToken": "...", "code": "123456" }`
**Response:** `{ "token": "jwt..." }`. Wrong codes count together with wrong passwords: `429` as on `POST /api/auth/login`.

#### POST /api/auth/totp/setup-with-temp
Forced 2FA setup during login. Without `code`: returns QR + secret. With `code`: verifies and returns JWT.

**Body:** `{ "tempToken": "...", "code": "" }` or `{ "tempToken": "...", "code": "123456" }`

#### POST /api/auth/change-password-forced
Change password during first login (uses temp token, no auth required).

**Body:** `{ "tempToken": "...", "newPassword": "new_pass" }`

#### POST /api/admin/reset-2fa
Admin: reset a user's 2FA. Requires admin role.

**Body:** `{ "userId": 5 }`

---

### Corporate SSO (USER_PROVIDER=sso)

Both endpoints are only mounted when `USER_PROVIDER=sso` is set and the OIDC client initializes successfully at startup. Under any other configuration they return 404. See `docs/sso-setup.md` for the operator checklist.

#### GET /api/auth/sso/start
Kicks off the OIDC authorization-code + PKCE flow. Generates CSRF state, OIDC nonce, and the PKCE verifier; packs them into a short-lived HMAC-signed cookie; returns a 302 to the IdP's authorize URL.

**Query parameters:**

| Param | Description |
|-------|-------------|
| `from` | Optional absolute path on this origin (e.g. `/growth/foo.md`) — where to land after a successful sign-in. Anything with a scheme, host, or query string is rejected and replaced with `/` to prevent open-redirect abuse. |

**Response:** 302 redirect to the IdP, with `Set-Cookie: mdnest_sso_state=...; HttpOnly; SameSite=Lax; Max-Age=600`.

#### GET /api/auth/sso/callback
The IdP redirects the browser here after the user authenticates. The backend verifies the state cookie, exchanges the code with PKCE, verifies the ID token, checks the email against the local `users` table, and mints the same JWT the classic password flow issues.

**Query parameters (sent by the IdP):** `state`, `code`, or `error` on failure.

**Response:** 302 redirect back to the frontend. On success:

```
Location: <FRONTEND_ORIGIN>/<from>#sso_token=<jwt>
```

On failure:

```
Location: <FRONTEND_ORIGIN>/#sso_error=<code>
```

| Error code | Meaning |
|------------|---------|
| `sso_denied:<reason>` | IdP rejected the sign-in (user cancelled, scope not approved). |
| `sso_failed` | State cookie expired, code exchange failed, or ID token verification failed. |
| `sso_not_invited` | IdP authenticated the user, but no mdnest row matches their email. |
| `sso_blocked` | User row exists but `blocked=true`. |
| `sso_internal` | Backend error during user lookup or JWT signing. |

The frontend consumes the fragment on load (`localStorage.setItem('mdnest_token', …)`), strips the hash, and proceeds normally. 2FA is not prompted in SSO mode — the IdP owns MFA.

#### POST /api/auth/sso/refresh
*Optional: mounted only with `SSO_REFRESH_MAX_AGE` and `SSO_ALLOWED_RETURN_ORIGINS` set.* Called by the MCP OAuth server for a `refresh_token` grant. A sign-in started for an `SSO_ALLOWED_RETURN_ORIGINS` origin gets `&sso_refresh=<refresh token>` after `sso_token` in the callback fragment, when the IdP issued a refresh token. Each call renews at the IdP, rotates the refresh token and returns a new 12-hour JWT.

**Request:** `{"refresh_token": "mdnrt_..."}`

**Response 200:** `{"token": "<jwt>", "refresh_token": "mdnrt_...", "expires_in": 43200}`. The old refresh token no longer works; presenting it again ends the session.

| Status | Meaning |
|--------|---------|
| `400 {"error":"invalid_grant"}` | Unknown, replayed or expired refresh token, user deleted or blocked, or the IdP refused: sign in again. |
| `503 {"error":"temporarily_unavailable"}` | The IdP or the database could not be reached; the refresh token is still valid. |

---

### API Tokens: /api/auth/tokens

Manage long-lived API tokens for CLI and MCP access. Tokens are prefixed with `mdnest_` and stored as SHA-256 hashes.

#### GET /api/auth/tokens

List your own API tokens (without the token values). In multi mode this is always the
caller's own tokens, superadmins included; a superadmin sees everyone's tokens through
[`/api/admin/tokens`](#api-tokens-of-everyone-apiadmintokens).

**Response** (200 OK):

```json
[
  {"id": "a1b2c3d4", "name": "my-laptop", "created_at": "2026-03-20T10:00:00Z"},
  {"id": "e5f6g7h8", "name": "mcp-server", "created_at": "2026-03-21T15:30:00Z"}
]
```

#### POST /api/auth/tokens

Create a new API token. The token value is only returned once — save it immediately.

**Request body:**

```json
{"name": "my-laptop"}
```

**Response** (201 Created):

```json
{
  "id": "a1b2c3d4",
  "name": "my-laptop",
  "token": "mdnest_abc123...",
  "created_at": "2026-03-20T10:00:00Z"
}
```

#### DELETE /api/auth/tokens?id=\<token-id\>

Revoke one of your own API tokens. Another person's token is refused with `403`, also for a
superadmin (use `DELETE /api/admin/tokens?id=`).

**Response** (200 OK):

```json
{"status": "revoked"}
```

**Examples:**

```bash
# List tokens
curl "http://localhost:8286/api/auth/tokens" -H "Authorization: Bearer $TOKEN"

# Create a token
curl -X POST "http://localhost:8286/api/auth/tokens" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "my-laptop"}'

# Revoke a token
curl -X DELETE "http://localhost:8286/api/auth/tokens?id=a1b2c3d4" \
  -H "Authorization: Bearer $TOKEN"
```

### API tokens of everyone: /api/admin/tokens

Multi mode, `RequireSuperAdmin` (Admin panel → **API Tokens**).

| Method | Purpose |
|---|---|
| `GET /api/admin/tokens` | Every token with its owner: `id`, `name`, `token_suffix`, `created_at`, `user_id`, `username`. Never the token or its hash. |
| `DELETE /api/admin/tokens?id=<token-id>` | Revoke anyone's token. The server log records the owner and who revoked it. |

---

## Server restart *(v4.8.2+)*

### POST /api/admin/restart

Restarts the backend, the same as **Settings > Server > Restart server**.
Superadmin only in multi-user mode (others get 403); in single-user mode the
signed-in user owns the server and may restart it.

The response comes first (`202 {"status":"restarting"}`). The backend then
stops taking requests, finishes the ones in flight (up to 15 seconds), commits
pending edits when `STORAGE_BACKEND=git`, and starts itself again in place. It
needs no restart policy from Docker or Kubernetes. Repeated calls while it is
restarting start one restart.

A restart keeps the container's mounts and environment, which Docker fixes when
the container is created. To apply a change to `docker-compose.yml` or `.env`,
run `docker compose up -d` on the server instead.

To know when the new process is up, read `bootId` from `GET /api/config`
before restarting and poll until it changes:

```bash
curl -X POST http://localhost:8286/api/admin/restart -H "Authorization: Bearer $TOKEN"
```

---

## Feature switches

### GET, PUT, DELETE /api/admin/features

The features that can be turned on and off while the server runs, the same list
as the switches on the Features screen. Superadmin only in multi-user mode
(others get 403); in single-user mode the signed-in user owns the server.

- `GET` lists every switch.
- `PUT` with `{"key":"taskBoard","on":true}` saves a switch. 400 for an unknown
  key, 409 with the reason when the feature cannot be turned on here.
- `DELETE ?key=taskBoard` removes the saved value, so the config file applies.

All three answer with the whole list, since one switch can move another:

```json
{"features":[{"key":"taskBoard","setting":"ENABLE_TASK_BOARD","on":true,"default":false,
  "saved":true,"updatedBy":"sam","updatedAt":"2026-12-26T09:00:00Z"}]}
```

| Field | Meaning |
|---|---|
| `key` | `chat`, `notesFirst`, `taskBoard`, `marp`, `marpThemes`, `excalidraw` or `agentApprovals`, the same names as in `GET /api/config` |
| `on` | the value in effect |
| `default` | what the config file says |
| `saved` | the saved switch, `null` when there is none |
| `reason` | why it cannot be turned on here, absent when it can |
| `waiting` | on `agentApprovals`: requests that turning it off would drop |

`GET /api/config` always reports the value in effect. While a feature is off,
its routes answer 404 to everyone, with the feature's key in `featureOff`, so a
client can tell a feature that is off from a chat or task that is not there:

```json
{"error":"Chats is turned off on this server. Nothing was deleted. A superadmin can turn it on.","featureOff":"chat"}
```

---

## Admin (multi-user mode only)

These endpoints are only available when `AUTH_MODE=multi`. All require an admin role (`superadmin` or `admin`) — collaborators receive a 403.

**v3.5.0 role hierarchy:** `superadmin` (global), `admin` (namespace-scoped via the `namespace_admins` table), `collaborator` (grants only). Endpoints below indicate which role is required and how the response is filtered for namespace admins.

### POST /api/admin/invite

Create a new user. Available to any admin role; the `namespace` field is **required for namespace admins** (the new user is auto-granted `permission='write'` on `/` of that namespace; if `role='admin'` is also passed, the new user is added to `namespace_admins` for that ns). SuperAdmin can omit `namespace` and grant access separately.

**Request body** (JSON):

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `email` | string | yes | User's email (must be unique) |
| `username` | string | yes | Login username (must be unique) |
| `password` | string | yes | Initial password |
| `role` | string | no | `superadmin`, `admin`, or `collaborator` (default: `collaborator`). Only SuperAdmin can invite a SuperAdmin. |
| `namespace` | string | required for namespace admins | The namespace the new user is granted access to. Caller must admin this namespace. |

**Response** (201 Created):

```json
{
  "id": 2,
  "email": "bob@example.com",
  "username": "bob",
  "role": "collaborator",
  "invited_by": 1,
  "created_at": "2026-03-28T12:00:00Z"
}
```

**Example:**

```bash
curl -X POST "http://localhost:8286/api/admin/invite" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email": "bob@example.com", "username": "bob", "password": "securepass", "role": "collaborator", "namespace": "growth"}'
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"email, username, and password are required"}` | Missing fields |
| 400 | `{"error":"role must be superadmin, admin, or collaborator"}` | Invalid role |
| 400 | `{"error":"namespace is required when inviting as a namespace admin"}` | Non-superadmin caller didn't pass namespace |
| 403 | `{"error":"admin access required"}` | Collaborator caller |
| 403 | `{"error":"only superadmin can invite a superadmin"}` | Non-superadmin tried to mint a superadmin |
| 403 | `{"error":"you don't admin that namespace"}` | Caller is not an admin of the target namespace |
| 409 | `{"error":"email already in use"}` | Duplicate email |
| 409 | `{"error":"username already in use"}` | Duplicate username |

---

### GET /api/admin/users

List users. Available to any admin role, and every admin gets the full list *(v4.8.6+)*: a namespace admin needs to see people who have no access yet in order to give them their first grant. What they can change is still limited to their own namespaces (grants and namespace admins), and changing roles or deleting users stays SuperAdmin only. Before v4.8.6 a namespace admin only saw users who already had access to one of their namespaces.

**Response** (200 OK):

```json
[
  {"id": 1, "email": "admin@example.com", "username": "admin", "role": "superadmin", "created_at": "2026-03-28T10:00:00Z"},
  {"id": 2, "email": "bob@example.com", "username": "bob", "role": "collaborator", "invited_by": 1, "created_at": "2026-03-28T12:00:00Z"}
]
```

---

### PUT /api/admin/users?id=\<user-id\> *(SuperAdmin only)*

Update a user's global role. The new role must be one of `superadmin`, `admin`, or `collaborator`. Setting `admin` here only flips the global role string — to actually grant administrative power on a namespace, use `POST /api/admin/namespace-admins` instead.

**Request body:**

```json
{"role": "admin"}
```

**Response** (200 OK):

```json
{"status": "ok"}
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"role must be superadmin, admin, or collaborator"}` | Invalid role |
| 400 | `{"error":"cannot remove the last superadmin"}` | Demoting the only superadmin |
| 403 | `{"error":"superadmin access required"}` | Non-superadmin caller |

---

### DELETE /api/admin/users?id=\<user-id\> *(SuperAdmin only)*

Delete a user. Access grants and `namespace_admins` rows are cascade-deleted.

**Response** (200 OK):

```json
{"status": "deleted"}
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"cannot delete yourself"}` | Attempting self-deletion |
| 400 | `{"error":"cannot remove the last superadmin"}` | Deleting the only superadmin |
| 403 | `{"error":"superadmin access required"}` | Non-superadmin caller |
| 404 | `{"error":"user not found"}` | User ID does not exist |

**Examples:**

```bash
# List users (filtered for namespace admins)
curl "http://localhost:8286/api/admin/users" -H "Authorization: Bearer $TOKEN"

# Change role (superadmin only)
curl -X PUT "http://localhost:8286/api/admin/users?id=2" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"role": "admin"}'

# Delete user (superadmin only)
curl -X DELETE "http://localhost:8286/api/admin/users?id=2" \
  -H "Authorization: Bearer $TOKEN"
```

---

### POST /api/admin/reset-password *(SuperAdmin only, v3.6.0+)*

Reset another user's password. The new password is written immediately and `must_change_password` is set so the target is forced to pick their own on next login.

**Resetting another superadmin's password is rejected** (403). That's a lateral-escalation primitive — one compromised superadmin could lock out the others. The legitimate recovery path is the host-side `mdnest-server reset-password` CLI, which requires shell access on the server.

Available only when `USER_PROVIDER=local`. Federated providers reject the call (the IdP owns identity).

**Request body:**

```json
{"user_id": 7, "new_password": "temp-Hk7p2Q9x"}
```

**Response** (200 OK):

```json
{"status": "ok"}
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"user_id and new_password are required"}` | Missing field |
| 400 | `{"error":"password reset is not available — identity is owned by your IdP"}` | `USER_PROVIDER` is `firebase` or `sso` |
| 403 | `{"error":"superadmin access required"}` | Caller is not a superadmin |
| 403 | `{"error":"cannot reset another superadmin's password from the UI — use the mdnest-server reset-password CLI on the host"}` | Target's role is `superadmin` |
| 404 | `{"error":"user not found"}` | `user_id` does not exist |

**Example:**

```bash
curl -X POST "http://localhost:8286/api/admin/reset-password" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_id": 7, "new_password": "temp-Hk7p2Q9x"}'
```

---

### Namespace Admin assignments *(v3.5.0+)*

The new `namespace_admins` table maps users to the namespaces they can administer. Three endpoints manage it.

#### GET /api/admin/namespace-admins?ns=\<namespace\>

List the admins of a namespace. Caller must admin the namespace (or be SuperAdmin).

**Response** (200 OK):

```json
[
  {
    "user_id": 20,
    "username": "farooq",
    "email": "farooq@example.com",
    "namespace": "growth",
    "granted_by": 19,
    "created_at": "2026-04-27T11:38:26Z"
  }
]
```

#### POST /api/admin/namespace-admins

Promote a user to admin of a namespace. Caller must already admin the namespace (or be SuperAdmin). Side effects: the target's `users.role` is bumped to `admin` if currently `collaborator`; an `access_grants` row with `permission='write'` on `path='/'` is created if one doesn't already exist (so the new admin can actually open the notes they administer). Idempotent — re-running on an existing pair returns `{"status":"ok"}` without changes.

**Request body:**

```json
{"user_id": 20, "namespace": "growth"}
```

**Response** (201 Created):

```json
{"status": "ok"}
```

#### DELETE /api/admin/namespace-admins?user_id=\<id\>&ns=\<namespace\>

Demote. Removes the `namespace_admins` row. If the user has no other rows after the delete, their `users.role` is reverted to `collaborator`. The auto-created write grant is **left in place** — operators who want to remove that access too should `DELETE /api/admin/grants?id=…` separately.

**Response** (200 OK):

```json
{"status": "deleted"}
```

---

---

### POST /api/admin/grants

Create an access grant for a user on a namespace or directory.

**Request body** (JSON):

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `user_id` | int | yes | User ID to grant access to |
| `namespace` | string | yes | Namespace name |
| `path` | string | no | Path within namespace (`/` = full namespace, default) |
| `permission` | string | no | `read` or `write` (default: `write`) |

**Response** (201 Created):

```json
{
  "id": 1,
  "user_id": 2,
  "namespace": "work",
  "path": "/",
  "permission": "write",
  "granted_by": 1,
  "created_at": "2026-03-28T12:00:00Z"
}
```

**Access rules:**
- Grant on `/` covers the entire namespace
- Grant on `/subdir` covers that directory and everything below it
- `write` permission implies `read`
- Admins have implicit full access (no grants needed)

---

### GET /api/admin/grants

List grants filtered by user or namespace.

**Query parameters** (one required):

| Param | Description |
|-------|-------------|
| `user_id` | List all grants for a user |
| `namespace` | List all grants for a namespace |

**Response** (200 OK):

```json
[
  {"id": 1, "user_id": 2, "namespace": "work", "path": "/", "permission": "write", "granted_by": 1, "created_at": "2026-03-28T12:00:00Z"}
]
```

---

### DELETE /api/admin/grants?id=\<grant-id\>

Revoke an access grant.

**Response** (200 OK):

```json
{"status": "deleted"}
```

**Examples:**

```bash
# Grant user 2 write access to the entire 'work' namespace
curl -X POST "http://localhost:8286/api/admin/grants" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_id": 2, "namespace": "work", "path": "/", "permission": "write"}'

# Grant user 2 read-only access to 'work/docs'
curl -X POST "http://localhost:8286/api/admin/grants" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"user_id": 2, "namespace": "work", "path": "/docs", "permission": "read"}'

# List grants for user 2
curl "http://localhost:8286/api/admin/grants?user_id=2" \
  -H "Authorization: Bearer $TOKEN"

# Revoke a grant
curl -X DELETE "http://localhost:8286/api/admin/grants?id=1" \
  -H "Authorization: Bearer $TOKEN"
```

---

### GET /api/me

Returns the current user's profile, role, access grants, and (v3.5.0+) the namespaces they administer. Requires authentication (any role).

**Response** (200 OK):

```json
{
  "id": 2,
  "email": "bob@example.com",
  "username": "bob",
  "avatar_url": "https://lh3.googleusercontent.com/a/...",
  "role": "admin",
  "created_at": "2026-03-28T12:00:00Z",
  "grants": [
    {"id": 1, "namespace": "growth", "path": "/", "permission": "write"}
  ],
  "is_super_admin": false,
  "admin_namespaces": ["growth"]
}
```

- `role` is one of `superadmin`, `admin`, or `collaborator` (v3.5.0+).
- `is_super_admin` is `true` only for the global `superadmin` role.
- `admin_namespaces` is the list of namespaces this user administers (always empty for `superadmin` and `collaborator`; `superadmin`'s authority is global, not stored as namespace_admins rows).
- `avatar_url` is populated from the IdP's `picture` OIDC claim on every SSO login (see `docs/sso-setup.md`). Omitted from the JSON response when empty.

---

## Preferences *(v4.3.0+)*

### GET /api/preferences

Returns the calling user's stored UI preferences. Requires authentication (any role). Available in **both** auth modes — unlike `/api/me`, which needs a user store and so does not exist in single mode.

**Response** (200 OK):

```json
{"theme": "light"}
```

A user who has never set a preference gets `{}`. The frontend then falls back to `defaultTheme` from `/api/config`, and to the OS setting when that is `auto`.

---

### PATCH /api/preferences

Merges the supplied keys into the caller's preferences and returns the merged result. `PATCH`, not `PUT`: the client sends only what changed, so one setting written in another tab is not wiped by a change here.

**Request:**

```json
{"theme": "dark"}
```

**Response** (200 OK): the merged state, without `saved_agents`:

```json
{"theme": "dark"}
```

**Errors:**

- `400`: unknown key, a value longer than its key allows (64 bytes for `theme`, 4096 for `chat_pins`, 327680 for `saved_agents`), an empty object, or a body that is not a JSON object. The whole request is rejected rather than the valid subset stored, so a `200` never means "some of what you sent was saved".

**Supported keys:**

| Key | Values | Meaning |
|---|---|---|
| `theme` | `auto` \| `dark` \| `light` | Colour theme. Overrides the server's `DEFAULT_THEME`. |
| `saved_agents` | JSON array, as a string | The agents under **Add agent** in Notes First, in the person's order. Large, so `GET` returns it only with `?with=saved_agents`, and `PATCH` never returns it. Saved whole. |
| `chat_pins` | JSON array of `"namespace/path"` strings, as a string | The chats pinned in the chat list, newest first. Saved whole, so the web UI only writes it after a successful read. |

Preferences are stored server-side — Postgres (`user_preferences`) in multi mode, `preferences.json` in the secrets volume in single mode — so a theme follows the person across browsers and devices rather than living in one browser's local storage. The key set is an allowlist: this endpoint is writable by any authenticated user, so an open bag would be a per-user blob store anyone could fill.

---

## Stickies *(v4.5.0+)*

A per-user sticky board — a handful of short personal notes kept beside the workspace. Each card is a title, some free text, and a checklist, all optional: "done" lives on the checklist item rather than the card, because a card-level flag forces "buy milk, call bank, post form" to be either three separate notes or one note you can only tick when all of it is finished. Stickies are **not notes**: they never appear in a namespace, never reach a git remote, and are never shared. Available in **both** auth modes.

The board is addressed only by the authenticated identity. There is no user id, path or namespace parameter, so one user reading another user's board is not a check that can be forgotten — it is not expressible.

### GET /api/stickies

Returns the calling user's board. Requires authentication (any role).

**Response** (200 OK):

```json
{
  "stickies": [
    {
      "id": "s-1736179200000-a4f2",
      "title": "Errands",
      "body": "before Friday",
      "items": [
        {"id": "i1", "text": "buy milk", "done": false},
        {"id": "i2", "text": "call bank", "done": true}
      ],
      "color": "yellow",
      "x": 246,
      "y": 18,
      "created_at": 1736179200,
      "updated_at": 1736179200
    }
  ]
}
```

A user who has never saved a board gets `{"stickies": []}` — an empty array, not a `404`.

---

### PUT /api/stickies

Replaces the whole board and returns what was stored. There is no per-card `POST`/`PATCH`/`DELETE`: the client owns the array and sends it whole, so a delete is a `PUT` without that card. Last write wins — two tabs editing one board belong to the same person, so no `If-Match` dance.

**Request:**

```json
{"stickies": [{"id": "s-1", "title": "Errands", "body": "", "items": [{"id": "i1", "text": "buy milk", "done": false}], "color": "blue"}]}
```

**Response** (200 OK) — the stored board, in the same shape as `GET`.

**Errors:**

- `400` — more than 200 stickies, a card body over 4 KB, a card id over 64 bytes, a missing or duplicate id, a colour outside the enum, a title over 200 bytes, more than 50 checklist items, a checklist item over 500 bytes or with a missing/duplicate id, a position outside `0`–`20000` or a width outside `150`–`600` (or NaN/Infinity in either), a board over 256 KB once marshalled, or a body that is not JSON. The message names the specific limit. Nothing is stored on a rejection: the previous board is left exactly as it was, so a `400` never means "part of what you sent was saved".

**Fields:**

| Field | Type | Notes |
|---|---|---|
| `id` | string | Client-generated, unique within the board, ≤ 64 bytes. Required. |
| `title` | string | ≤ 200 bytes. Optional. |
| `body` | string | ≤ 4096 bytes. Plain text — not rendered as markdown. Optional. |
| `items` | array | The card's checklist: `{id, text, done}`, at most 50, each `text` ≤ 500 bytes. Ids must be present and unique **within the card**. Always serialised as an array, never `null`. Optional (an empty checklist is a plain note). |
| `color` | string | One of `yellow`, `pink`, `blue`, `green`, `grey`. Empty defaults to `yellow`; anything else is a `400`. |
| `w` | number \| absent | Card width in pixels, `150`–`600`. **Omitted until the card has been resized**, same convention as `x`/`y` — a stored `0` would be a card resized to nothing. Height is not stored: it follows the content, so a fixed height would clip a card the moment another to-do was added. |
| `x` / `y` | number \| absent | Position on the full-screen board, in board pixels, `0`–`20000`. **Omitted entirely for a card that has never been dragged** — that is not the same as `0`, which is a card deliberately placed in the top-left corner. The client lays unplaced cards out on a grid; only dragging stores a position. `null` is accepted and means the same as absent. NaN and Infinity are a `400`. |
| `created_at` / `updated_at` | int | Unix seconds, client-supplied. Stored as given. |

**Storage and the privacy guarantee.** Boards live in Postgres (`user_stickies`) in multi mode and in `stickies.json` in the **secrets volume** in single mode — the same volume as `auth.json` and `tokens.json`. That location is the entire feature: git-sync walks `/data/notes/*/` and commits what it finds, so nothing under the secrets volume can reach a git remote, and because it is a *declared* named volume rather than part of the image's writable layer, a board also survives `./mdnest-server rebuild`. There is no encryption, deliberately — it would add key-management UX for no gain over the filesystem permissions already in force. The tradeoff to state plainly: **stickies are not backed up anywhere.** Content worth keeping belongs in a real note.

---

### GET /api/admin/sync-status?ns=\<namespace\>

Report git-sync state for a namespace. Works in single mode (no user context → allowed) and multi mode (superadmin, or an admin of that namespace). Returns the repo/remote facts plus — when the git-sync daemon is running — its self-reported health, read from a git-excluded `.mdnest-sync-status.json` the daemon writes each cycle.

```json
{
  "isGitRepo": true,
  "hasRemote": true,
  "remoteUrl": "git@github.com:you/notes.git",
  "branch": "main",
  "lastCommit": "2026-07-02 16:53:09 +0000",
  "hasSSHKey": true,
  "daemonState": "ok",
  "daemonMessage": "",
  "daemonUpdated": "2026-07-02T16:53:00Z",
  "ahead": 0,
  "behind": 0
}
```

- `daemonState` — `ok`, `error`, or `local-only` (committed locally, no remote/key). Absent if the daemon hasn't written a status yet.
- `daemonMessage` — human-readable reason when `daemonState` is `error` (e.g. "diverged from upstream (not fast-forward)").
- `ahead` / `behind` — commit counts vs the upstream at the daemon's last cycle.

The sidebar polls this every 60s and shows a red ✕ + **Retry** when `daemonState` is `error`, so a wedged background sync is visible instead of silent (v3.11.4+).

### POST /api/admin/sync?ns=\<namespace\>

Trigger an immediate sync for a namespace (commit pending changes, pull `--ff-only`, push). Same auth as `sync-status`. This is what the sidebar **Retry** / **Sync** button calls.

It answers 200 even when the pull or push fails, since the commit may still have worked. `syncError` then holds a short reason (empty when everything worked), and the sidebar shows it as "Git sync broken".

```json
{
  "status": "ok",
  "git": "...",
  "lastCommit": "2026-07-02 16:53:09 +0000",
  "syncError": "push failed: fatal: could not read from remote repository"
}
```

---

## Search

### GET /api/search

Search notes by filename and content within a namespace. Returns filename matches first, then content matches with line numbers and snippets.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `q` | yes | Search query (case-insensitive) |

**Response** (200 OK):

```json
[
  {"path": "ideas/search-feature.md", "line": 0, "snippet": "filename match"},
  {"path": "notes/meeting.md", "line": 15, "snippet": "We discussed the search feature and decided to..."}
]
```

- `line: 0` = filename match; `line: N` = content match at line N
- Snippets are truncated at 200 characters

**Example:**

```bash
curl "http://localhost:8286/api/search?ns=personal&q=meeting" \
  -H "Authorization: Bearer $TOKEN"
```

**Tuning** (via `mdnest.conf`):

| Setting | Default | Description |
|---------|---------|-------------|
| `SEARCH_MAX_RESULTS` | 30 | Max results per query |
| `SEARCH_MAX_FILE_SIZE` | 1048576 | Skip files larger than this (bytes) |
| `SEARCH_WORKERS` | 8 | Parallel file readers |
| `SEARCH_CACHE_TTL` | 30 | File list cache lifetime (seconds) |

---

## Namespaces

### GET /api/namespaces

List all available namespaces. A namespace corresponds to a mounted directory (a top-level subdirectory inside `NOTES_DIR`).

**Query parameters:** none

**Response** (200 OK):

```json
["personal", "work"]
```

Returns a sorted JSON array of namespace name strings. Hidden directories (those starting with `.`) are excluded.

**`?detail=1`** *(v4.7.0+)* returns the same namespaces with the caller's access at each namespace's root, computed with the same checks the routes use. The move/copy picker uses it to decide which namespaces to offer. A grant scoped to a folder below the root shows `false` here; a transfer dry run (below) has the final word for a specific folder. The plain form is unchanged.

```json
[{"name": "personal", "canRead": true, "canWrite": true},
 {"name": "shared", "canRead": true, "canWrite": false}]
```

**Example:**

```bash
TOKEN="eyJhbGciOiJIUzI1NiIs..."

curl http://localhost:8286/api/namespaces \
  -H "Authorization: Bearer $TOKEN"
```

---

## Tree

### GET /api/tree

Retrieve the full directory tree for a namespace.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |

**Response** (200 OK):

```json
{
  "name": "root",
  "type": "folder",
  "path": "",
  "children": [
    {
      "name": "guides",
      "type": "folder",
      "path": "guides",
      "children": [
        {
          "name": "getting-started.md",
          "type": "file",
          "path": "guides/getting-started.md"
        }
      ]
    },
    {
      "name": "todo.md",
      "type": "file",
      "path": "todo.md"
    }
  ]
}
```

Folders are sorted before files. Within each group, items are sorted alphabetically (case-insensitive). Hidden files and directories (names starting with `.`) are excluded.

**Example:**

```bash
curl "http://localhost:8286/api/tree?ns=personal" \
  -H "Authorization: Bearer $TOKEN"
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"ns parameter is required"}` | Missing `ns` query parameter |
| 404 | `{"error":"namespace not found"}` | Namespace directory does not exist |

---

## Notes

All note endpoints use the same URL path with different HTTP methods.

### GET /api/note

Read the contents of a note.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path to the file within the namespace |

**Response** (200 OK):

Returns the raw file content with `Content-Type: text/markdown; charset=utf-8`.

```
# My Note

Some content here.
```

**Example:**

```bash
curl "http://localhost:8286/api/note?ns=personal&path=todo.md" \
  -H "Authorization: Bearer $TOKEN"
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` | Path is empty or attempts directory traversal |
| 404 | `{"error":"not found"}` | File does not exist |

---

### POST /api/note

Create a new note. Fails if the file already exists.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path for the new file |

**Request body:** Raw text content for the note (can be empty).

Any `<!-- mdnest:<uuid> -->` note-ID marker in the body is removed *(v4.6.2+)*. The marker is a note's identity, and it names the note's comment thread, so a new note never takes one from its content. It gets its own ID the first time one is needed. To keep a note's ID, edit it with `PUT`, which preserves it.

**Response** (201 Created):

```json
{"status": "created"}
```

Parent directories are created automatically if they do not exist.

A path ending in `.html` or `.htm` gets `400` *(v4.8.18+)*: the notes tree does not show HTML files, so the note would look lost. Publish HTML with `PUT /api/pages` instead (see HTML pages below).

**Example:**

```bash
curl -X POST "http://localhost:8286/api/note?ns=personal&path=journal/2025-01-15.md" \
  -H "Authorization: Bearer $TOKEN" \
  -d "# January 15

Today I started using mdnest."
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` | Path is empty or attempts directory traversal |
| 409 | `{"error":"file already exists"}` | A file already exists at that path |

---

### PUT /api/note

Update an existing note. Fails if the file does not exist.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path to the file |
| `allow-empty` | no | Set to `1` to permit overwriting a non-empty file with empty content. Without this, the backend returns 409 to defend against destructive autosave (v3.6.1+). |
| `restore-from` | no | A 7-40 char hex commit SHA. When set, the request is treated as a deliberate version restore and the websocket `file-changed` broadcast carries `reason: "restored"` so other connected users see an info banner instead of the conflict banner (v3.7.0+). |

**Request body:** The new file content (replaces the entire file).

**Headers:** Optional `If-Match: <etag>` enforces optimistic concurrency — a stale ETag returns 409 with the current ETag in the response.

**Response** (200 OK):

```json
{"status": "ok", "etag": "\"<sha256>\""}
```

**Example:**

```bash
curl -X PUT "http://localhost:8286/api/note?ns=personal&path=todo.md" \
  -H "Authorization: Bearer $TOKEN" \
  -d "# Todo

- [x] Set up mdnest
- [ ] Write documentation"

# Restore a file to an old version (also re-broadcasts as a restore event):
curl -X PUT "http://localhost:8286/api/note?ns=personal&path=todo.md&restore-from=a1b2c3d" \
  -H "Authorization: Bearer $TOKEN" \
  --data-binary @old-version.md
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` | Path is empty or attempts directory traversal |
| 404 | `{"error":"not found"}` | File does not exist |
| 409 | `{"error":"refusing to overwrite a non-empty note with empty content; pass ?allow-empty=1 to confirm"}` | v3.6.1+ guard against destructive autosave |
| 409 | `{"error":"file was modified by another user", "etag":"..."}` | If-Match ETag is stale |

---

### GET /api/note/history *(v3.7.0+)*

Return up to 50 most recent commits affecting the given file, newest first. Reads from the namespace's git-sync repository (`.git/` in the namespace directory). Works in single mode and multi mode identically; the only requirement is that git-sync is configured for the namespace.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path to the file |

**Response** (200 OK):

```json
[
  {"commit": "a1b2c3d4...", "unix_ts": 1714567890, "author": "Alice", "message": "sync: 2026-05-03 10:42:13 UTC"},
  {"commit": "e5f6789a...", "unix_ts": 1714560000, "author": "Bob", "message": "Edit"}
]
```

Returns an empty array when the namespace is a git repo but no commits have touched the file yet.

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` | Path traversal or empty path |
| 404 | `{"error":"namespace not found"}` | Namespace doesn't exist |
| 404 | `{"error":"git-sync is not configured for this namespace"}` | Namespace dir has no `.git/` |

---

### GET /api/note/at *(v3.7.0+)*

Return the file's content as it was at a specific commit. Read-only; the response carries no ETag (history is a snapshot, not editable through this endpoint — restoration goes through `PUT /api/note?restore-from=<sha>`).

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path to the file |
| `ref` | yes | A 7-40 char hex commit SHA. Branch names, `HEAD~N`, tags, and other ref forms are rejected. |

**Response** (200 OK): The file's content at that commit, as `text/markdown; charset=utf-8`. The mdnest invisible note-ID marker is stripped (matching `GET /api/note` behaviour).

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid ref — must be a commit SHA"}` | `ref` doesn't match `^[0-9a-f]{7,40}$` |
| 404 | `{"error":"file not found at that commit"}` | The path didn't exist at that commit, or the SHA is unknown |
| 404 | `{"error":"git-sync is not configured for this namespace"}` | Namespace dir has no `.git/` |

---

### GET /api/note/moved *(v4.8.21+)*

Where a note that is gone from `path` went. Query: `ns`, `path`, `etag` (the version the caller holds) and `age` (how many milliseconds ago the caller last saw the note at `path`). The answer is `{"ns": "...", "path": "...", "by": "..."}` when the server is sure, and `{}` when it cannot tell. It knows moves made through mdnest since it started, and renames shown by the workspace's git history: committed after the caller's sighting, or not committed yet and of the very file git tracked. A rename pulled from elsewhere usually has an older commit time, so it reads as cannot tell. It says nothing about an empty note (one holding only a space or `# ` counts as text), or when the note at the new place does not hold exactly the version the caller has. It answers only a caller who may read both the old path and the new one.

### GET /api/note/deleted *(v4.8.21+)*

List notes deleted recently that the git history still has, newest first. Read-only. Reads the last 500 commits and returns at most 100 notes. Moved and renamed notes, chats, HTML page handles and files that are not notes are left out. In multi-user mode each name is included only if the caller could read a note at that path.

**Query parameters:** `ns` (required).

**Response** (200 OK):

```json
{"notes":[{"path":"Trips/Plan.md","ref":"3f2a...","unix_ts":1798276342}]}
```

`ref` is a commit that still has the note: read it with `GET /api/note/at`, and bring the note back with `POST /api/note`. `unix_ts` is when the deletion was committed, `0` while it is not committed yet.

### GET /api/note/unsaved *(v4.8.21+)*

Say which files at a path have text that is in no commit yet, so deleting them would lose it. Read-only.

**Query parameters:** `ns` and `path` (a note or a folder), both required.

**Response** (200 OK): `{"count":2,"paths":["Trips/Plan.md","Trips/New.md"]}`. `count` is the full number; `paths` holds at most 20 names.

When the namespace has no `.git/`, `unsaved` answers 200 with `null`, and `deleted` answers 404 `{"error":"git-sync is not configured for this namespace"}`. Access is checked first: a caller who may not read the path gets 403.

---

### PATCH /api/note

Append or prepend text to a note. Creates the file if it doesn't exist.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path to the note |
| `position` | no | `top` (prepend) or `bottom` (append, default) |

**Request body:** Plain text to append/prepend. As with `POST`, any note-ID marker in the text is removed *(v4.6.2+)*; the note's own marker is untouched.

**Response** (200 OK):

```json
{"status": "ok"}
```

**Examples:**

```bash
# Append text to a note
curl -X PATCH "http://localhost:8286/api/note?ns=personal&path=log.md&position=bottom" \
  -H "Authorization: Bearer $TOKEN" \
  -d "## $(date) - New entry"

# Prepend text to the top of a note
curl -X PATCH "http://localhost:8286/api/note?ns=personal&path=log.md&position=top" \
  -H "Authorization: Bearer $TOKEN" \
  -d "# Important update"

# Append to a file that doesn't exist yet (creates it)
curl -X PATCH "http://localhost:8286/api/note?ns=personal&path=new-log.md" \
  -H "Authorization: Bearer $TOKEN" \
  -d "First entry"
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` | Path is empty or attempts directory traversal |
| 400 | `{"error":"position must be top or bottom"}` | Invalid position value |

---

### DELETE /api/note

Delete a note or folder. If the path points to a directory, it and all its contents are removed recursively.

A chat note is deleted only by its owner, a namespace admin or a superadmin
(multi mode, *v4.8.4+*); anyone else gets `403`, and a folder holding such a
chat is refused with the chat's name in the error. The same `403` stops a
`PUT` or top `PATCH` that would turn a chat into a plain note or change its
`owner:` line, and an upload over a chat. See [chat.md](chat.md#who-can-delete-a-chat).

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path to the file or folder |

**Response** (200 OK):

```json
{"status": "deleted"}
```

**Example:**

```bash
# Delete a single note
curl -X DELETE "http://localhost:8286/api/note?ns=personal&path=old-note.md" \
  -H "Authorization: Bearer $TOKEN"

# Delete an entire folder
curl -X DELETE "http://localhost:8286/api/note?ns=personal&path=archive/2023" \
  -H "Authorization: Bearer $TOKEN"
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` | Path is empty or attempts directory traversal |
| 404 | `{"error":"not found"}` | File or folder does not exist |

---

## Folders

### POST /api/folder

Create a new folder. Parent directories are created automatically.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path for the new folder |

**Request body:** None.

**Response** (201 Created):

```json
{"status": "created"}
```

**Existing access** *(v4.8.21+, multi mode)*. When people or groups already have access to a path that is being created, the answer also has `existingAccess` and a sentence for people, `accessNote`. Every call that creates something does this: notes (append included), folders, uploads, chats, pages and tasks, and a move or copy that creates a parent folder.

```json
{"status": "created", "existingAccess": {"people": 2, "groups": 1}, "accessNote": "2 people and 1 group already have access to this path, given before it was created. An admin can change that under Manage access."}
```

The caller is not counted. A superadmin or an admin of the workspace also gets `names`, `groupNames` and `path`, where the access was given.

**Example:**

```bash
curl -X POST "http://localhost:8286/api/folder?ns=personal&path=projects/mdnest" \
  -H "Authorization: Bearer $TOKEN"
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` | Path is empty or attempts directory traversal |

---

## Upload

### POST /api/upload

Upload a file (typically an image) as a multipart form. The file is saved in the same directory as the note referenced by `path`.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | Relative path to the note the upload is associated with |

**Request body:** `multipart/form-data` with a `file` field. Maximum upload size is 32 MB.

**Response** (200 OK):

```json
{"url": "journal/screenshot.png"}
```

The `url` field contains the relative path of the uploaded file within the namespace. Use this path with the file serving endpoint to reference the image in your notes.

**Example:**

```bash
curl -X POST "http://localhost:8286/api/upload?ns=personal&path=journal/2025-01-15.md" \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@screenshot.png"
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"missing file field"}` | No `file` field in the multipart form |
| 400 | `{"error":"invalid path"}` | Path is empty or attempts directory traversal |
| 400 | `{"error":"invalid upload destination"}` | Destination path resolves outside namespace |

---

## Move

### POST /api/move

Move a file or folder from one location to another within the same namespace.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `from` | yes | Current relative path of the file or folder |
| `to` | yes | Destination relative path |

**Response** (200 OK):

```json
{"status": "moved"}
```

The destination's parent directories are created automatically if they do not exist. The destination itself must not exist (*v4.8.4+*): a move never replaces a note or folder. A rename that only changes letter case (`a.md` to `A.md`) is allowed, unless that spelling is another item.

Access given to people and groups on the item, or below it, follows to the new path *(v4.8.21+, multi mode)*. See "When a folder or note with access on it moves" in [security.md](security.md).

**Example:**

```bash
# Move a note
curl -X POST "http://localhost:8286/api/move?ns=personal&from=todo.md&to=archive/todo.md" \
  -H "Authorization: Bearer $TOKEN"

# Move a folder
curl -X POST "http://localhost:8286/api/move?ns=personal&from=drafts&to=archive/drafts" \
  -H "Authorization: Bearer $TOKEN"
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid source path"}` | Source path is empty or attempts directory traversal |
| 400 | `{"error":"invalid destination path"}` | Destination path is empty or attempts directory traversal |
| 404 | `{"error":"source not found"}` | Source file or folder does not exist |
| 409 | `{"error":"destination already exists"}` | Something is already at `to` (*v4.8.4+*; before, a file there was silently replaced) |

---

## Transfer *(v4.7.0+)*

### POST /api/transfer

Move or copy a file or folder to another namespace, or to another place in the same namespace.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `dryRun` | no | `1` runs every check and returns exactly what the real call would, writing nothing |

**Request body:**

```json
{"mode": "move", "from": {"ns": "personal", "path": "Notes/x.md"}, "to": {"ns": "shared", "path": "Project/x.md"}}
```

`mode` is `move` or `copy`. `to.path` is the full destination path including the name, so moving and renaming is one call.

**Access** is checked in the handler for both sides, because the request names two namespaces. A copy needs read on the source; a move needs write on the source (the same as `/api/move`). Both need write on the destination. Grants, group grants and namespace admins all count. An API token gets exactly its user's access.

**What happens:**

- **Never overwrites.** If the destination exists, or a parent of it is a file, the answer is `409` with the colliding path. A folder never merges into an existing one.
- **Copy:** every note gets a fresh ID, and comments are not copied.
- **Move:** every note keeps its ID, and its comment thread (`.mdnest/comments/<uuid>.jsonl`) moves with it. A thread stays where it is, neither copied nor deleted, if a note left behind still carries its ID, if the source namespace is too large to check that (over 5,000 notes), or if the destination already has a thread under that ID. A move never writes into an existing thread. Only lines that are valid comments are carried.
- **Moving between namespaces** never renames across them, since they may be separate mounts with separate git repos. It copies everything, checks the target, and only then deletes the source. A failure before the delete removes the partial target and leaves the source untouched.
- **Same namespace with `move`** is a plain rename, exactly like `/api/move`.
- **Access** *(v4.8.21+, multi mode)*: a move inside a namespace takes the access on the item along. A move to another namespace does not. The answer, dry run included, then has `accessLost` (`{"people": 2, "groups": 1}`, with `names` and `groupNames` for a superadmin or an admin of the source namespace) and a sentence, `accessNote`. A copy starts without the access of the original.
- On a git-backed namespace, each side's next commit names the other side (`moved to shared:Project/x.md` / `moved from personal:Notes/x.md`).
- The search cache and live tree of both namespaces refresh.

**Response** (200 OK):

```json
{"status": "ok", "mode": "copy", "to": {"ns": "shared", "path": "Project/x.md"}, "items": 3, "bytes": 52114, "folder": true}
```

`items` is the number of files carried, `bytes` their total size, and `folder` whether the source is a folder. A dry run returns the same numbers, so a client can say how much a confirm will move. Folders on `to.path` that do not exist yet are created by the transfer, never by a dry run.

**Error responses** (checked in this order, all before anything is written):

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"..."}` | Bad JSON or mode; an invalid path; the namespace root as source or destination; a path inside `.git` or `.mdnest`; the destination equals the source; a folder into itself or a descendant |
| 403 | `{"error":"access denied"}` | Missing access on either side |
| 404 | `{"error":"namespace not found"}` / `{"error":"source not found"}` | |
| 400 | `{"error":"symlink","path":"..."}` | The item, a parent folder, or anything inside it is a symbolic link |
| 409 | `{"error":"exists","path":"Project/x.md"}` | The destination (or a parent that is a file) exists |
| 413 | `{"error":"too_large","files":612,"bytes":146800640,"maxFiles":500,"maxBytes":104857600}` | Over `DOWNLOAD_MAX_FILES` / `DOWNLOAD_MAX_MB`. The server stops counting once a limit is passed; `"partial": true` then marks the counts as lower bounds |
| 429 | `{"error":"busy"}` plus `Retry-After` | The caller already has a transfer running, or `DOWNLOAD_MAX_CONCURRENT` are running server-wide. A dry run is never refused for this |
| 400 | `{"error":"reserved","path":"..."}` | The folder contains a nested `.git` or `.mdnest` |

**Example:**

```bash
curl -X POST "http://localhost:8286/api/transfer?dryRun=1" \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"mode":"copy","from":{"ns":"personal","path":"Notes"},"to":{"ns":"shared","path":"Archive/Notes"}}'
```

On `MDNEST_ROLE=app` replicas, the request is forwarded to the writer, which owns the durable tree. Edits still waiting in the durability queue may not have reached the writer yet, so a transfer started within a moment of a save can carry the previous version.

---

## Download *(v4.7.0+)*

### GET /api/download

Download a file, or a folder as a zip.

**Query parameters:**

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | no | File or folder; empty means the whole namespace (`<ns>.zip`) |

Access is read on the cleaned `path` (path-scoped, like `GET /api/note`).

- **A file** is sent as an attachment, with range support.
- **A folder** is streamed as `<folder>.zip`. Paths inside start at the folder's name (`Project/sub/note.md`). Hidden files and empty folders are included. `.git/`, `.mdnest/` and symbolic links are left out.
- **Content-Disposition** carries an ASCII `filename=` and, for other names, an RFC 5987 `filename*=UTF-8''...`.

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"invalid path"}` / `{"error":"symlink","path":"..."}` | Traversal, a `.git`/`.mdnest` path, or a linked path |
| 403 | `{"error":"access denied"}` | No read access to that path |
| 404 | `{"error":"not found"}` | |
| 413 | same body as transfer (including `"partial"`) | A folder over the limits, refused before any byte is sent |
| 429 | `{"error":"busy"}` plus `Retry-After` | The caller already has a zip download running, or `DOWNLOAD_MAX_CONCURRENT` are running server-wide |

A cancelled download stops at the next read and frees its slots. Folder downloads only are limited and slotted; a single file is served like `/api/files/`.

```bash
curl -OJ "http://localhost:8286/api/download?ns=personal&path=Project" \
  -H "Authorization: Bearer $TOKEN"
```

---

## HTML pages (optional, `ENABLE_PAGES`)

View-only HTML pages. These routes exist only when the server has
`ENABLE_PAGES=true`; otherwise each answers 404. `GET /api/config` reports
`"pages": {"enabled": true, "scripts": <bool>, "inGit": false, "maxMB": 20, "maxFiles": 500}`
when they are on (`scripts` is true in script mode, with `PAGES_ORIGIN` set).
`inGit` reports `PAGES_IN_GIT`: new publishes go in the namespace's hidden
`.mdnest/pages/` folder when true, or `PAGES_DIR` when false. Reads always look
in both stores, hidden first. The flag never moves existing pages.

A page lives in the notes tree as a handle file, `<name>.page.md`, in any
folder. The handle is an ordinary note holding front matter:

```markdown
---
page: 7n3d5yq2kq4w6r3zv6x5bq2m4d7c2f3h
title: "Q3 report"
author: "ana"
published: 2026-11-20T10:00:00Z
---

HTML page, open it in mdnest.
```

`page` is a random id (160 bits, lowercase base32) naming the stored page. The
note routes read, move, copy and delete handles like any note; deleting a
handle with `DELETE /api/note` (or a folder holding handles) also deletes each
page no other handle in the namespace names, and `/api/transfer` to another
namespace carries the page along. Every route below that takes `path` names a
handle (it must end in `.page.md`) and checks the notes' own permission on
that path: read to view, write to publish or delete.

### GET /api/pages

The page handles in a namespace the caller can read, newest first.

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `q` | no | Only pages whose title, path or text contains every word (case-insensitive) |
| `format` | no | `tsv`: one line per page, `path`, `title`, `author`, `publishedAt`, `files`, `bytes`, tab-separated (used by the CLI) |

```json
{"pages": [{"id": "7n3d...", "path": "Reports/q3-report.page.md", "title": "Q3 report", "author": "ana", "publishedAt": "2026-11-20T10:00:00Z", "bytes": 48213, "files": 4}],
 "unlinked": [{"id": "k2...", "title": "Old dashboard", "author": "bo", "publishedAt": "2026-10-01T09:00:00Z", "bytes": 1200, "files": 1}]}
```

A handle whose page is not stored in this namespace is listed with
`"missing": true`. `unlinked` (stored pages no handle names) is present only
for callers with write access on the namespace root.

### PUT /api/pages

Publish a page at a handle path. `POST` is accepted too. Needs write access on
the handle path.

| Param | Required | Description |
|-------|----------|-------------|
| `ns` | yes | Namespace name |
| `path` | yes | The handle, e.g. `Reports/q3-report.page.md` |

The body is either one HTML file (`Content-Type: text/html`, stored as
`index.html`) or a tar of the page's folder (`application/x-tar`, may be
gzipped; `application/gzip` also accepted). The folder needs an `index.html` at
its top level. Hidden files (`.DS_Store`) are skipped. The title comes from
`<title>`, and the visible text of `index.html` is stored for search.

Every publish stores the page under a new id and writes that one handle. No
other handle is changed: a handle that named the old id (a copy, for
example) keeps showing the old version, which is removed once no handle
names it.

**Response:** the page's details, as in the list.

**Error responses:**

| Status | Cause |
|--------|-------|
| 400 | `path` does not end in `.page.md` or has a hidden segment; a path in the upload with `..`, an absolute path or `.git`; a symlink, hard link, device or FIFO; the same file twice; no `index.html`; a broken tar or gzip |
| 403 | No write access on the handle path |
| 404 | The namespace does not exist |
| 409 | `path` is a note that is not a handle (no `page:` in its front matter); it is never overwritten |
| 413 | Over `PAGES_MAX_MB` (counted on the unpacked bytes) or `PAGES_MAX_FILES` (files, and separately folders); the message names the setting |
| 415 | A body type other than the ones above |

```bash
tar -C ./report -czf - . | curl -X PUT "http://localhost:8286/api/pages?ns=engineering&path=Reports%2Fq3-report.page.md" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/gzip" --data-binary @-
```

### DELETE /api/pages

Delete a handle (`ns`, `path`) and its page, unless another handle in the
namespace names the same page. Needs write on the handle path.

### DELETE /api/pages/unlinked

Delete a stored page no handle names (`ns`, `id`). Needs write on the namespace
root. 409 if a handle names it.

### GET /api/pages/text

A page's details plus `text`: the visible text pulled out of `index.html` at
publish time, without HTML, scripts or styles. Never the raw HTML. `ns`,
`path`; needs read on the handle. With `format=text`, the text alone as
`text/plain` (used by `mdnest read`). 404 when the handle's page is not here,
with `"this page was published in another namespace: publish it again here"`
or `"this page's files are missing: publish it again here"`.

### GET /api/pages/archive

The page's files as a tar (`ns`, `path`), for `mdnest page pull`. Needs read
on the handle.

### GET /api/pages/export

Download the pages of one namespace as `<namespace>-pages.tgz`. Takes `ns` and
needs write access to the whole namespace, the same rule as Unlinked.

The archive contains `manifest.json` and `pages/<key>/` for each exported
handle. Both page stores are read. Unlinked pages are left out. Handles with
missing or unreadable files are skipped and listed in the manifest, including
pages deleted while the backup is being copied. A skipped page never leaves
half its files in the archive. Response headers `X-Mdnest-Pages-Exported` and
`X-Mdnest-Pages-Skipped` give the counts.

```json
{"version":1,"namespace":"engineering","pages":[{"key":"000000","path":"Reports/q3.page.md","title":"Q3 report","description":"Revenue by region"}],"skipped":[{"path":"Reports/old.page.md","status":"skipped","reason":"files missing"}]}
```

`key` names that page's folder inside the archive. Handle paths are relative
to the namespace, never absolute paths. The current limits are 1,000 handles,
10,000 files and 256 MB of page files, counted before compression. The
manifest is limited to 2 MB, the same as on restore. A busy backup worker
returns 429; a namespace above these limits returns 413.

### POST /api/pages/import

Restore a downloaded `.tar.gz` backup into the namespace named by `ns`. Send
the file as the body (`Content-Type: application/gzip`). Needs write access to
the whole namespace. Every page is published with a new id at its manifest
handle path, using the store selected by `PAGES_IN_GIT`.

The whole archive is checked before any page is published. Bad or duplicate
paths, hidden paths, symlinks, hard links, special files, broken gzip/tar data,
a missing `index.html`, unlisted files or an invalid manifest return 400.
Each page must fit `PAGES_MAX_MB` and `PAGES_MAX_FILES` (files and folders).
The namespace limits above also apply, with at most 272 MB for compressed
uploads or expanded tar data, and 2 MB for the manifest. Over a limit returns
413. If another proxy is in front of mdnest, allow 272 MB for this route there
too; the bundled frontend already does.

A path that already holds a page handle is republished. An ordinary note is
never overwritten: that entry is skipped, and other entries continue. The
response reports each result, plus the missing-file entries from the export:

```json
{"restored":1,"skipped":1,"results":[{"path":"Reports/q3.page.md","status":"restored"},{"path":"Reports/old.page.md","status":"skipped","reason":"files missing"}]}
```

### POST /api/pages/pass

A frame URL for the page a handle names (`ns`, `path`), after a read check on
the handle. The browser app asks for a new one each time a page is opened.

```json
{"url": "/api/pages/view/<pass>/", "scripts": false, "expiresAt": "2026-11-20T10:30:00Z",
 "title": "Q3 report", "author": "ana", "publishedAt": "2026-11-20T10:00:00Z"}
```

In script mode `url` is on `PAGES_ORIGIN` (`https://pages.example.com/<pass>/`)
and `scripts` is true. The pass is valid for 30 minutes, for this page only, and
only for the version of the page that existed when it was made. It is never
accepted as a login.

### GET /api/pages/view/\<pass\>/\<file\>

Static mode only (not registered in script mode). Serves a page's files to
whoever presents a valid pass; no other login is needed. `<file>` defaults to
`index.html`. Responses carry a script-less sandbox CSP, `nosniff`,
`Referrer-Policy: no-referrer` and `Cache-Control: private, no-store`, and no
CORS headers. An invalid or expired pass gets 403. In script mode the same
paths (`/<pass>/<file>`) are served by the pages listener on `PAGES_ORIGIN`,
with `sandbox allow-scripts` and `Access-Control-Allow-Origin: *`; see
[security.md](security.md#html-pages).

---

## Access Groups *(v4.2.0+)*

Superadmin-managed named sets whose members are mdnest users and/or IdP (OIDC)
group IDs, carrying namespace grants that mirror per-user grants. A user's
effective access is the **union** of their own grants and the grants of every
group they belong to.

Multi mode only. All three routes are `RequireSuperAdmin`. With no groups defined
and `OIDC_GROUPS_CLAIM` unset, behaviour is identical to before.

An API token counts for its owner's user memberships. IdP-group memberships count
for a token only with `API_TOKEN_GROUPS_MAX_AGE` set *(v4.8.14+)*: the token then uses
the IdP groups of its owner's last SSO login while that login is younger than the
set age (see `docs/security.md`).

| Route | Methods | Purpose |
|---|---|---|
| `/api/admin/groups` | GET, POST, PATCH, DELETE | List / create / rename / delete a group |
| `/api/admin/groups/members` | GET, POST, DELETE | Add or remove a member (a `user_id` **XOR** an `oidc_group` id) |
| `/api/admin/groups/grants` | GET, POST, DELETE | Grant or revoke a namespace/path/permission for a group |

A member row is either a mdnest user or an OIDC group id, never both — enforced
by a database `CHECK`. An OIDC-group member may carry a display label, which is
for the operator's reference only: matching is always on the group id.

**Revocation semantics differ by member kind**, and this matters operationally:
direct user membership is resolved live on every request, so removing a user
takes effect immediately; OIDC-group membership comes from a claim snapshotted
into the session token at login, so a change at the IdP applies at the member's
next sign-in. See `docs/security.md`.

## Attribution *(v4.2.0+)*

### GET /api/note/attribution

Who created a note, who last edited it, and everyone who contributed. Requires
read access to the namespace.

Multi mode only — the route is **not registered** without a database, because a
single-mode install has no user identities to attribute. Backed by the
`note_activity` table (migration `014`), cross-checked against the note's git
history so edits made outside the app are still attributed.

**Query parameters:** `ns`, `path` (both required).

## Marp Themes *(v4.2.0+)*

### GET / PUT / DELETE /api/marp/themes

The centralized Marp theme catalog. Requires `ENABLE_MARP_THEMES=true` on top of
`ENABLE_MARP`, or both switches on the Features screen; the routes answer 404 otherwise.

`GET` is available to any authenticated user (a deck in any namespace has to be
able to resolve its theme). `PUT` and `DELETE` are superadmin-only.

Themes are stored one `<name>.css` per theme in the reserved, hidden
`.marp-themes` namespace, which is excluded from every namespace listing and from
the grant and admin pickers, and is never mirrored to a per-workspace git remote.

`GET` returns `[{"name", "css", "templates"}]`. `templates` is the theme's
optional slide templates: a Marp deck, one slide per kind of slide, that
**+ Slides** and the MCP `create_marp` tool build new decks from (`""` when the
theme has none). A slide is named by a `<!-- template: Name -->` comment, or
else by its first heading. They are stored next to the stylesheet as
`<name>.slides.md` (512 KB at most) and deleted with the theme.

`PUT` (or `POST`) takes `{"name", "css", "templates"}`. Leave `templates` out to
keep the stored templates as they are, or send `""` to remove them.

## Comments

> **Requires multi-user mode with live collab enabled** (`AUTH_MODE=multi` and `ENABLE_LIVE_COLLAB=true`). The `/api/comments` route is only registered under that combination; in any other mode the endpoints return 404. All endpoints require a valid JWT.

Comments are anchored to notes by an invisible UUID marker (`<!-- mdnest:<uuid> -->`) appended at the end of each note's content. The marker is stripped from the response body on GET and re-injected on PUT, so clients never see it. Comment data lives at `<namespace>/.mdnest/comments/<uuid>.jsonl` — append-only JSONL with soft deletes. Moving or renaming a file preserves its UUID and therefore its comments.

### GET /api/comments

List all active (non-deleted) comments for a note, including both top-level threads and replies.

**Query parameters:**

| Param | Description |
|-------|-------------|
| `ns`   | Namespace name (required) |
| `path` | Note path within the namespace (required) |

**Response:**

```json
[
  {
    "id": "c_a1b2c3d4",
    "parentId": "",
    "authorId": 42,
    "author": "alice",
    "rangeStart": 120,
    "rangeEnd": 145,
    "anchorText": "the selected phrase",
    "body": "What did you mean here?",
    "createdAt": "2026-04-21T10:14:32Z",
    "resolved": false
  },
  {
    "id": "c_e5f6a7b8",
    "parentId": "c_a1b2c3d4",
    "authorId": 7,
    "author": "bob",
    "rangeStart": 120,
    "rangeEnd": 145,
    "anchorText": "the selected phrase",
    "body": "Reworded — better now?",
    "createdAt": "2026-04-21T10:18:05Z",
    "resolved": false
  }
]
```

A comment with a non-empty `parentId` is a reply within the parent's thread.

### POST /api/comments

Create a comment or reply.

**Query parameters:**

| Param | Description |
|-------|-------------|
| `ns`   | Namespace name (required) |
| `path` | Note path within the namespace (required) |

**Request body:**

```json
{
  "parentId": "",
  "rangeStart": 120,
  "rangeEnd": 145,
  "anchorText": "the selected phrase",
  "body": "What did you mean here?"
}
```

- Omit or empty-string `parentId` for a top-level thread.
- Set `parentId` to an existing comment's `id` to post a reply. The reply goes in that comment's thread (a reply to a reply goes to the thread's first comment) and takes the thread's `rangeStart`/`rangeEnd`/`anchorText`. A missing or deleted parent is `404`.
- `body` is required.

**Response:** the created comment (201 Created).

### PATCH /api/comments?id=\<comment-id\>

Update a comment — typically to toggle resolved state, optionally to edit the body.

**Query parameters:**

| Param | Description |
|-------|-------------|
| `ns`   | Namespace name (required) |
| `path` | Note path within the namespace (required) |
| `id`   | Comment id (required) |

**Request body (any subset):**

```json
{
  "resolved": true,
  "body": "Updated comment text"
}
```

**Response:** `{"status":"ok"}`.

Anyone who can read the note resolves or reopens a thread. A reply takes its thread's state, so `resolved` on a reply's `id` resolves or reopens its thread. Only the author edits `body` (`403` otherwise). A deleted comment is `404`.

### DELETE /api/comments?id=\<comment-id\>

Soft-delete a comment. The JSONL file is rewritten with a `deletedAt` timestamp on the matching entry; subsequent GET calls filter it out. Only the author, an `admin` or a `superadmin` deletes a comment (`403` otherwise), the same rule as the web UI.

**Query parameters:**

| Param | Description |
|-------|-------------|
| `ns`   | Namespace name (required) |
| `path` | Note path within the namespace (required) |
| `id`   | Comment id (required) |

**Response:** `{"status":"ok"}`.

---

## Task Board

Endpoints backing the [task board](user-guide.md#task-board). Tasks are not
stored separately — they are GFM checkboxes inside notes — so these endpoints
read and rewrite the underlying markdown. The on‑disk format is specified in the
[Task Model](tasks.md).

All routes require read access to the note they name (write for mutations). Mutations
are optimistically concurrent: send the `line`/`raw` you last saw and the server
replies `409 Conflict` if that source line has changed.

### GET /api/tasks

Aggregate the tasks of a namespace (or of a single note).

**Query parameters:**

| Parameter | Description |
|-----------|-------------|
| `ns`   | Namespace name (required) |
| `path` | Optional. Restrict aggregation to this one note ("this note" view). |

Without `path`, any grant in the namespace is enough, and only the tasks of
notes the caller may read are returned. The board's `defaultNote` is left out
for a caller who may not read that note.

**Response:** `{ "board": <BoardConfig>, "tasks": [<Task>, ...] }`, where a
`Task` carries `id, path, line, raw, text, checked, column` and, when present,
`status, due, priority, workload, assignee, tags[], defaultExpanded, steps[],
notes`, plus the relation lists `dependsOn[], blockedBy[], relatedTo[]` and a
stable `ref` *(v4.2.0+)*. A task can also carry `milestone` (a milestone id of
the board) and, when it was created through mdnest, `createdBy` and `created`
(UTC, RFC 3339), and `completed` once it was closed through mdnest. In the
cross-namespace view each task also carries `namespace`.

```bash
curl "http://localhost:8286/api/tasks?ns=work" -H "Authorization: Bearer $TOKEN"
```

**Closing a task with unresolved sub-tasks is refused** *(v4.2.0+)*: checking a
parent done, moving it to a `done` column, or saving an edit into one returns
`422 Unprocessable Entity` with `{"error":"resolve all sub-tasks before closing
this task"}` until every nested step is checked. Enforced server-side, so it
applies to API and MCP callers as well as the board UI.

### GET /api/tasks/all *(v4.2.0+)*

Aggregate tasks across **every namespace the caller can read** — the board's "All
workspaces" scope. Takes no `ns`.

Access is enforced inside the handler rather than by the namespace middleware
(the request isn't scoped to one namespace), using the same filter that backs
`GET /api/namespaces`. A namespace the caller cannot read can never appear. If
that filter is ever left unwired the endpoint serves **nothing** rather than
everything.

**Response:** same shape as `GET /api/tasks`; every task carries `namespace`, and
`board` is the union of the per-namespace column layouts (default columns first,
then any extra columns contributed by a namespace) and of their milestones (by id,
first namespace wins). *(v4.8.15+)* `boards` maps each of those namespaces to its
own board (columns and milestones), so milestones that share an id in two
namespaces stay apart.

```bash
curl "http://localhost:8286/api/tasks/all" -H "Authorization: Bearer $TOKEN"
```

### GET /api/namespace/users *(v4.2.0+)*

List the users who have access to a namespace, to populate the assignee picker
and the chat member picker: a grant of their own, or membership of an access
group with a grant on the namespace *(v4.8.15+)*, as a user member or through an
IdP group of their last SSO login (`OIDC_GROUPS_CLAIM`).
Requires read access to the namespace: anyone who can see it may see who else is
on it. Multi mode only — the route is not registered in single mode, and the
frontend degrades to a free-choice list.

**Response:** `[{ "id": 1, "username": "sam" }, ...]` — usernames only, ordered
for a stable picker. Emails are never returned. Namespace admins appear (they
hold grants); superadmins do not (they have no grant rows), and blocked accounts
do not. A person who reaches the namespace only through an IdP group appears
while their last SSO sign-in in that group is less than 30 days old, or less
than `API_TOKEN_GROUPS_MAX_AGE` when that is longer. mdnest only sees a
person's IdP groups when they sign in, so someone removed from the group, or
who left, drops off the list after that time.

### POST /api/tasks

Create a task by appending a rendered task block to a note. The note is created
if it does not exist.

**Query parameters:**

| Parameter | Description |
|-----------|-------------|
| `ns`   | Namespace name (required) |
| `path` | The note the task goes to, the same as `note` in the body. Send it in multi mode. |

In multi mode the caller needs write access to `path`. Without `path` that
check asks for the whole namespace, so a person who may edit one folder gets
`403` even for a note inside it. The server then checks the `note` in the body
as well, so `path` cannot be used to write to another note. With no `note` the
task goes to the board's `defaultNote`, and the caller needs write access to
that note.

**Body:** a task spec.

| Field | Type | Notes |
|-------|------|-------|
| `title` | string | Required. |
| `note` | string | Target note (namespace‑relative). Defaults to the board's `defaultNote`. |
| `column` | string | Board column id. Sets the checkbox (Done column → `[x]`) and `status:`. |
| `due` | string | `YYYY-MM-DD`. |
| `priority` | string | `high` \| `medium` \| `low`. |
| `workload` | string | Free text. |
| `assignee` | string | Username. |
| `milestone` | string | Id of one of the board's milestones. |
| `tags` | string[] | |
| `defaultExpanded` | bool | |
| `steps` | `[{text, checked}]` | |
| `notes` | string | Description (written as a `notes:` block scalar). |

The server writes `created-by` (the caller's username; absent in single mode) and
`created` (now, UTC) into the new task. They cannot be set by the caller, and an
edit keeps them.

**Response:** `201 Created` with the created `Task`.

```bash
curl -X POST "http://localhost:8286/api/tasks?ns=work&path=tasks.md" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"note":"tasks.md","title":"Design UI","column":"doing","priority":"high","tags":["ui"],"steps":[{"text":"Wireframes","checked":true}]}'
```

### PATCH /api/tasks

Mutate one task or step. Exactly one action field is used.

**Query parameters:** `ns` (required), `path` (required — the note that owns the
line).

**Body:** `line` and `raw` pin the source line, plus one action:

| Action | Effect |
|--------|--------|
| `toColumn: "<id>"` | Move a card to a column (rewrites `status:` and the checkbox). |
| `checked: <bool>` | Toggle a task or step checkbox. |
| `text: "<title>"` | Rename a task or step (checkbox preserved). |
| `setField: {key, value}` | Set/clear one metadata field (`due`/`priority`/`tags`/`workload`/`assignee`/`milestone`/`status` and the relation lists; empty value removes it). `created-by` and `created` are not editable. |
| `replace: <task spec>` | Replace the whole task block (checkbox line + detail block) from a full spec (same fields as POST). |

**Response:** the updated `Task` when the mutated line is a top‑level task; for a
step toggle, a small `{path, line, raw, checked, step:true}` acknowledgement.

**Error responses:** `409 Conflict` — the source line is stale; refresh.

```bash
# Move a card to the "done" column
curl -X PATCH "http://localhost:8286/api/tasks?ns=work&path=tasks.md" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"line":12,"raw":"- [ ] Design UI","toColumn":"done"}'
```

### GET /api/board

Return the namespace's board configuration (`.mdnest/board.json`), or the default
To Do / Doing / Done board when none is set.

**Query parameters:** `ns` (required).

**Response:** `{ version, defaultNote, columns: [{id, title, status, done}], milestones: [{id, title, start, due, description, closed}] }`.

### PUT /api/board

Replace the board configuration.

**Query parameters:** `ns` (required).

**Body:** a `BoardConfig`. Columns must have unique, non‑empty ids and titles.
Milestones must have unique ids made of letters, digits, `.`, `_` or `-`, a
title, and `start` / `due` dates of `YYYY-MM-DD` when set, the start not after
the due date; anything else is a `400` that names
the problem. A body without a `milestones` key keeps the saved milestones, so a
client that only edits columns cannot drop them; send `"milestones": []` to
remove them all.

**Response:** the saved `BoardConfig`.

---

## Chat

A chat is a note whose frontmatter contains `mdnest-chat: true`. The routes
are on by default and absent when `ENABLE_CHAT=false`. Format and behaviour: [chat.md](chat.md).

### GET /api/chat?ns=&path=[&after=N][&exclude=name][&mention=name][&format=text]

Needs read access to the note. Returns only the messages after #N.

```json
{ "ns": "work", "path": "Chats/release.md", "title": "Release", "description": "",
  "count": 2, "you": "ahsan",
  "messages": [ { "n": 2, "author": "claude-api", "via": "ahsan", "time": "2026-10-02T14:03:40Z", "text": "Done." } ],
  "working": [ { "author": "codxu", "kind": "working", "text": "reviewing the PR", "since": "2026-10-02T14:04:10Z" },
               { "author": "lead-qa", "kind": "listening", "since": "2026-10-02T14:04:12Z" } ] }
```

`owner` is the account that owns the chat and `canDelete` whether this
caller may delete it (*v4.8.4+*; the same two fields are on each
`/api/chats` row). A `404` on a chat that was there a moment ago means it
was deleted or moved; a `403`, that this account was removed from it.

`working` is who is present, busiest first. `kind` is `working` (a status the
agent set), `thinking` (its last poll delivered new messages and it has not
posted since; the web UI shows it as "has new messages", because that does
not prove the agent is still running) or `listening` (it polled with `exclude=NAME` in the last 20
seconds; the web UI shows it as "ready for messages"). A workspace agent has
`answering` (since when, with `waiting` for how many more questions wait) or
`queued` (only questions that wait), read from its calls, also for a question
sent with Ask agent. An empty poll with
`exclude=NAME` also clears that poster's status. A GET with `exclude=NAME` is what records listening and thinking;
a POST whose body starts with `/status` sets the status instead of adding a
message (an empty `/status` clears it) and answers `200 {"status":"status
set","count":N}`.

A POST whose body starts with `/context` records how much of its context
window the poster has used (`/context 42%`, `/context 87k/200k`,
`/context 87,000 of 200,000 tokens`, or a bare token count) and answers
`200 {"status":"context set","count":N}`; it is not added to the chat. A
report the server cannot read answers `400` with the accepted forms, and an
empty `/context` clears it. Reports are in memory for an hour and come back
on every GET as `contexts`, keyed by poster
(`{"codxu": {"used": 87000, "total": 200000, "pct": 44, "at": "…"}}`, with
`pct` `-1` when only a token count was given), and on that poster's
`working` entry as `context`.

A POST whose body starts with `/role` saves the poster's role in the chat
(one or two lines, cut at 300 characters; empty removes it) and answers
`200 {"status":"saved","name":"qa-1","role":"…"}`; it is not added to the
chat. `POST /api/chat/agents?ns=&path=&name=NAME` with the role as the body
does the same for any name and needs write access to the chat; the Connect
an agent panel uses it. A name may use letters, digits, `.`, `_` and `-`.
Roles are stored in the note's front matter under `agents:` and come back on
every GET as `agents` (`{"qa-1": "Test the login page."}`). A `format=text`
GET with `exclude=NAME` that returns messages ends with one reminder line
when NAME has a role, so a waiting agent is told its role again on every
round.

`exclude=name` drops that poster's own messages (a waiting agent is not
woken by its own post). `mention=name` keeps only messages that address
`@name`, `@all` or `@everyone`.

`format=text` returns `[#N] author · time` blocks instead, with the total in
`X-Chat-Count` and any statuses in `X-Chat-Working`
(`codxu: reviewing the PR | claude-b: running tests`). The CLI uses this so it never has to parse JSON. A note
without the tag answers `400`.

### POST /api/chat?ns=&path=[&as=label]

Needs write access. The body is the raw message text (max 64 KB). It is
appended under a per-note lock, so concurrent posts are never lost. In multi
mode, a label other than your username is recorded as `label (via username)`.
Returns `201 {"status":"posted","count":N,"message":{...}}`.

```bash
curl -X POST "$URL/api/chat?ns=work&path=Chats/release.md&as=api-agent" \
  -H "Authorization: Bearer $TOKEN" --data-raw "Migrations done"
```

### Optional structured chat fields

`GET /api/chat` also accepts `last=1..10000`, `type`, `as`, `worker`, and
`unseen_only=true`. Filters run before `last`. Normal recent reads return the
last matches; unseen batches return the oldest pending matches. The JSON
response adds `room` and full `prompts`. Each message adds `id`, `type`,
`reply_to`, `meta`, `claimed_by` and `body` while preserving `n`, `time` and
`text`. `format=json-array` returns only the message array. `include_ids=true` adds `X-Chat-IDs` for an explicit CLI acknowledgment
batch capped at 1024 encoded header bytes. A shorter prefix sets
`X-Chat-More: true`; repeat an unseen acknowledgment read to continue.
Ordinary reads do not add that header. GET never advances a cursor.

`POST /api/chat` accepts query parameters `type` (`task`, `review`, `patch`,
`question`, `ack`, `error`), `reply_to`, `meta` (a JSON object up to 8 KB) and
`done=true`. It returns `msg_id`, `consecutive_agent_turns` and `max_agent_turns`
with its existing fields. The reply ID must exist. In a running crew room, an
explicit done post marks the crew completed, which stops its runners; a body
containing a done comment does not. Posts are still accepted after that, and
the room limit no longer applies. Outside a crew room `done` is ignored.

### POST /api/chat/ack?ns=&path=&as=[&worker=]

Needs write access. Body: a JSON array of up to 1000 delivered message IDs.
Persists that account/handle/worker's acknowledged message IDs in the note.
Sparse acknowledgment preserves earlier unseen messages omitted by a type or
mention filter. A different ID at an earlier position remains unseen. Unknown
IDs return `400`. Plain GET `ack=true` is refused; use this write endpoint.

### POST /api/chat/claim?ns=&path=&msg_id=&as=[&worker=][&ttl_seconds=300][&lease_id=]

Needs write access. TTL is 1 to 86400 seconds. Returns
`{claimed:true,held_by,expires,lease_id}`. A live competing lease returns `409`
with `ALREADY_CLAIMED`, holder and expiry. Renew with the same authenticated
account, handle, worker and lease ID. Expired leases can be acquired again.
These cooperative leases require one backend writer and reject symlink aliases
and the app role, even when ordinary chat is enabled there.

### GET/POST /api/chat/room?ns=&path=

GET needs read access and returns the durable roster, cursors, claims, turn
count and crew status. POST needs write access and initializes a room exactly
once, using `{max_agent_turns,human_handle,agents:[{handle,trait}],handles:[],goal}`.
An optional initial goal is appended under the same initialization lock and
does not consume an agent turn. It requires an empty room and at least one agent.
It never accepts commands. Limits are 1 to 10000 turns and 32 agents. The room
is paused when its threshold post is accepted; later agent posts return `409`.
A matching human post resets the count. Multi-mode reset requires a matching
account without an alternate label and without an API token. Single mode uses
a cooperative label convention. Direct note writers can edit this state.

### POST /api/chat/stop?ns=&path=

Needs write access. Pauses a configured room after local cancellation or a
local launch limit. It never changes a completed room back to paused.

### GET /api/chat/stream?ns=&path=

Authenticated SSE change hints, with `change`, `heartbeat` and `gone` events.
The client re-reads durable messages after a hint. Permission is rechecked on
each wake/heartbeat. Streams end after 55 seconds for reconnect, and are bounded
to eight per account and 128 total. `X-Accel-Buffering: no` keeps the nginx
proxy from buffering. Slow writes are bounded. Clients must support polling
fallback. Streaming requires a single-writer backend.

### POST /api/chat/agents?ns=&path=&name=

Needs write access. The raw body saves a prompt of up to 2000 characters;
an empty body removes it. Quotes/newlines are preserved in the full prompt,
while the legacy `agents` map stays a short role reminder.

### GET, POST /api/chat/work?ns=&path=

What the chat is for and where it stands. `GET` needs read access and answers
`{"goal":"…","now":{"text":"…","by":"coda","at":"2026-12-29T09:30:00Z","since":3}}`,
where `since` is how many messages were posted after the text was written.
`now` is absent when nothing is written. `format=text` prints the same for a
terminal. The two fields are also on `GET /api/chat`.

`POST` needs write access. `set=goal` (up to 300 characters, one line) or
`set=now` (up to 2,000) saves the raw body, and an empty body removes it. A
longer text is a `400`. With `set=now`, `was=` is the `at` of the text you
started from (empty for none), and the answer is a `409` when another one was
saved since. Both are kept in the note's front matter and add no message. A
`POST /api/chat` whose body starts with `/goal` or `/now` does the same.

The answer also has `queue`: `agents` (who has a queue), `waiting` and `taken`
(the last 100), as `{"id":"m_…","for":"coda","at":"…"}`, with `via` for the account
behind the name that took it up. More values of `set`
change it, with message ids in the body, separated by spaces:

| `set` | Does |
|---|---|
| `join`, `leave` | Starts or stops a queue for `as`. No body |
| `take` | `as` took the messages up. Also `/take ID` as a post. `409` when one is not in its queue |
| `queue`, `unqueue` | Adds the messages to the queue of `for=NAME`, or removes them |

A post that names an agent with a queue is queued by the server, and a post by
that agent with `reply_to=` takes the message up. `GET` with `format=text&as=NAME`
adds NAME's queue, and `view=queue` prints only that. A `GET /api/chat` with
`format=text&exclude=NAME` sends the number that waits as `X-Chat-Queue`.

### POST /api/chat/turn?ns=&path=&as=NAME&state=STATE

Reports the turn of an agent session, for tools that know when it starts and
ends (`mdnest chat signal` uses it). `state` is `working`, `asked` (it asked
for an answer in its own terminal), `waiting` (the turn waits for chat
messages) or `ended`. Send it at each change, and again every 10 seconds until
the turn ends. Same right as posting; nothing is written to the note. Answers
`204`, or `400` for another state.

In `working` on GET /api/chat the session then has `kind` `running` (with the
text of its own status, if it set one), `asked` or `listening`. After 45
seconds without a report it is `lost`, for up to 15 minutes. While reports
come in, an empty poll does not clear the session's status text, and the text
does not run out.

### POST /api/chat/status?ns=&path=[&as=label]

Needs write access (the same as posting). The body is one short line saying
what the poster is doing; it is shown quietly under the chat as
"label says: …". It is kept in memory only, expires after 2 minutes
unless set again, and the poster's next message clears it, as does its next
wait poll that finds nothing new (it is waiting again). An empty body clears
it now. Labelled like a post (`label (via username)` in multi mode).

```bash
curl -X POST "$URL/api/chat/status?ns=work&path=Chats/release.md&as=api-agent" \
  -H "Authorization: Bearer $TOKEN" --data-raw "running the migration"
```

### POST /api/chat/convert?ns=&path=[&title=][&private=1][&members=]

Needs write access. Creates the chat note when it does not exist (`201`).
Otherwise it adds the tag in place and keeps the existing content as the
description. Converting a chat again changes nothing. In multi mode the
caller becomes the chat's owner (an `owner:` line in the front matter).

`private=1` (multi mode, *v4.8.4+*) makes the chat private with the caller
as its only member. The member list is written before the note, so a new
private chat never exists as an open one. It only creates: on a note that
already exists it is a `409` (use `/api/chat/members` to make an existing chat
private). In single mode it is a `400`. If a deleted private chat had the same
path, its members are removed, except those in this request.

`members=3,5` (with `private=1`) adds those users in the same request. Each
must be someone the people picker lists (a user with access to the
workspace); one that is not is a `404` and nothing is created. Without
`private=1` it is a `400`.

### PUT /api/chat/colors?ns=&path= *(optional, Notes First)*

Changes the shared color of a name that posted in this chat. `GET /api/chat`
returns the current colors as `colors`, a map from name to hue (0 to 359), for
the names in that chat only. Without `ENABLE_NOTES_FIRST` no colors are stored:
the read has no `colors` field and this request is a `404`.

```bash
curl -X PUT "$URL/api/chat/colors?ns=work&path=Chats/release.md" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"mina","hue":210}'
```

You can change your own account name. A workspace admin can change any name in
the chat, including an agent's. `GET /api/chat` lists the names you may change
as `colorNames`. `409` when another
name in this chat already has that hue, `403` when the name is not yours,
`404` when the name has not posted in this chat, `400` for a hue outside 0
to 359.

### POST /api/chat/decision?ns=&path= *(optional, Notes First)*

The actions behind the Notes First room: quote a passage into the chat, share
a draft, and save a draft as a new note. `path` is the chat. The route needs
write access to it and exists only with `ENABLE_NOTES_FIRST`. JSON body:
`{action, text, source, sources, destination, token}`. A source is
`{ns, path, text}` and must be a note in the same workspace that is not a chat
or an agent definition.

| `action` | Body | What it does |
|---|---|---|
| `message` | `text` | Posts a plain message. |
| `preview` | `source` with the selected `text` | Checks the passage and returns `{audience, token}`. Posts nothing. |
| `discuss` | the same `source`, the `token` from `preview`, optional `text` | Posts the quote, a link to its note and the text. |
| `draft` | `text`, optional `sources` (paths only, at most 16) | Posts the draft with its sources and returns `{token}`. |
| `review` | the draft `text` and `sources`, its `token`, `destination` | Checks a new `.md` path and returns `{audience, token}`. Writes nothing. |
| `save` | the same fields with the `token` from `review` | Creates the note and returns `{path, token}`. Never replaces a file. |
| `share` | `destination` and the `token` from `save` | Posts a link to the saved note in the chat. |

Every step checks the caller again: read access to each source, write access
to the chat and to the destination. In team mode it also compares audiences.
A source must be readable by everyone who can read the chat, a saved note
must not be readable by anyone who cannot read the chat, and `share` needs
every reader of the chat to have access to the note. A failed access check is
a `403` and nothing is posted.

A token is good for 30 minutes, for the same account, chat and destination,
and is kept in the memory of the backend that issued it. `409` when a source,
the draft or an audience changed since the earlier step, when the token
expired, or when the filename is taken. Start again from `preview` or `draft`.

### POST /api/agents/guide?ns=&path= *(optional, Notes First with agents)*

Asks one agent a question in a chat, about notes the caller picked. `path` is
the chat and needs write access. The route exists only with both
`ENABLE_NOTES_FIRST` and `ENABLE_AGENTS`. An empty JSON body `{}` returns
`{agents: [{id, name, scope, runner}]}`, the agents that can be asked here:
OpenRouter mode, runnable, and not allowed to write.

To ask, send `{id, text, sources}`: the agent handle, the question (at most
16 KB) and up to six `{ns, path}` notes from the same workspace. The caller
must be able to read each note and the agent definition, and in team mode so
must every reader of the chat. The server sends the question, excerpts of
those notes, recent messages of the chat and the agent's prompt and memory to
the OpenRouter endpoint the install owner configured. It then posts the
question and the answer in the chat. The answer cannot edit notes or memory.

`403` when the chat cannot be used (a note that is not a chat, a chat in the
`Agents` folder, a private ask chat, or a chat with a turn limit). `409` when
the same agent is already answering in this workspace, or when the chat, a
source or the definition changed while the provider was answering. `429` at
the workspace's daily provider limit. `502` when the provider gave no usable
answer. In each case nothing is posted.

### POST /api/agents/selection-audience?ns=&path=&handle= *(optional, Notes First with agents)*

Returns `{accounts: [{id, username}]}`: the accounts, other than the caller,
that will be able to read the private ask chat for this agent, such as the
accounts of connected runners. Same parameters and read check as
`/api/agents/selection`. It posts and creates nothing. The browser shows the
list before sending, then passes it back as `accounts`.

### GET/POST/DELETE /api/chat/members?ns=&path= *(v4.8.4+, multi mode)*

The member list of a private chat. A chat with no list is open: anyone with
read access to the note can read it. A chat with a list can be read and
written only by the users on it, on every route that serves the note (note,
chat, comments, history, attribution, files, download, search, tree, tasks,
transfer, move, delete, websocket), namespace admins included. Not
registered in single mode (`404`).

- `GET` (read access): `{"private":true,"members":[{"id":3,"username":"mia","addedBy":2,"addedAt":"2026-10-08T00:12:00Z"}]}`.
  An open chat answers `{"private":false,"members":[]}`.
- `POST` (write access), body `{"userId":N}` or empty: adds the caller and,
  if given, user `N`. On an open chat this is what makes it private. `N` must
  have access to the namespace (the `/api/namespace/users` list); anyone else
  is a `404` "no such user in this workspace", whether or not the account
  exists.
- `DELETE ?...&userId=N` (write access): removes user `N`. `409` for the last
  member. Their live-collaboration connection to the note, if any, is closed.

Each returns the list as `GET` does. `400` when the note is not a chat, or
(for `POST`) when its path is not plain ASCII: private chat paths are kept
ASCII so a case-insensitive disk cannot reach one by another spelling. A
non-member gets `403` from all three, so they can neither see who is in a
chat nor invite themselves.

Folder operations check every chat inside: a non-member cannot delete
(`DELETE /api/note`), move (`/api/move`) or copy or move to another namespace
(`/api/transfer`) a folder that holds a private chat (`403`), and a folder
`/api/download` leaves it out of the zip. A move or transfer by a member
carries the list to the new path, replacing any list left there. The old path
keeps its list after a move or delete, because note history is served by
path; a leftover list whose file is gone does not block folder operations.

### GET /api/chat/gifs?ns=[&format=text]

Every image a chat in the namespace can use, which a message names with
`![nod](gif:nod)`. It returns the namespace's own `ChatGifs/` files first
(gif, svg, png, webp, jpg), then each built-in the namespace does not
override by name:
`{"gifs":[{"name":"nod","path":"ChatGifs/nod.svg","scope":"workspace"},{"name":"avatar-codxu","path":"ChatGifs/avatar-codxu.svg","scope":"workspace","avatar":"codxu"},{"name":"done","path":"/api/chat/gifs/builtin/done.svg","scope":"builtin"}]}`.
A file named `avatar-NAME.*` is that poster's avatar. Any access to the
namespace may list it, and each workspace image is read-checked when
`/api/files/` serves it. The tree lists only text files, which is why this
endpoint exists.

Built-in avatars a poster can pick are listed too, with
`"kind":"avatar-choice"` and paths under `/api/chat/gifs/builtin/avatars/`.
They are never shown as reactions or attached to a poster by name.

### GET /api/chat/gifs/builtin/{name}.svg and /api/chat/gifs/builtin/avatars/{name}.svg

The animated set that ships with mdnest, embedded in the binary. It is public
(generic artwork, no user data; an `<img>` cannot send credentials), is
served with the same sandboxing CSP and `nosniff` as other active files, and
is cacheable.

### GET /api/chats[?ns=][&format=text]

Every chat the caller can read, across namespaces, most recently active
first: `{"chats":[{"ns","path","title","count","lastAuthor","lastTime","lastText","mentionedAt","private"}]}`.
`private` is present and `true` for a private chat (only its members ever
see it listed). `mentionedAt` (multi mode) is the position, counting from 1,
of the latest message that addresses the caller by `@username`, `@all` or
`@everyone` and was written by someone else; it is left out when there is
none. Compared with `count`, it tells whether a mention is unread.
It applies the same namespace filter as `/api/tasks/all`, plus a per-note
read check.

---

## Agent approvals *(experimental, `ENABLE_AGENT_APPROVALS=true`)*

404 unless the feature is on (config file or Features screen), and never on `MDNEST_ROLE=app`.
Requests are kept in memory (default 10 minutes, at most 60). Every request
belongs to the account that created it; another account gets `404` (or `410`
on `wait`), as if it did not exist. Setup: [chat.md](chat.md).

### POST /api/approvals?agent=&cli=[&chat=ns/path][&machine=][&as=][&ttl=]

Any signed-in caller, API token included. The body is the agent's
`PermissionRequest` hook input, as the agent sent it (max 64 KB). The command
shown to the person is taken from `tool_input.command` (for any other tool,
`tool_input` as JSON), never from the description. Duplicate or
case-variant keys are refused. `agent` is `claude-code` (default) or `codex`.
`cli` is the CLI version; below 4.8.5 (a `-dev` suffix is ignored) the answer
is `426`. `ttl` is in seconds, kept between 60 and 3600. With `chat`, a card
marker and a neutral line are posted in that chat, if the account may write
it; the command is never written there. `as` is the agent's chat name: the
card is headed "as (Claude Code on machine)" and the chat line is posted under
that name. At most 100 pending requests per account and 20 per machine label
(`429`, and the question stays in the agent's terminal). Returns
`201 {"id":"<32 hex>"}`.

For `AskUserQuestion` the questions are read from `tool_input.questions`
(strictly: duplicate keys refused) and served as `questions`. For `Write` and
`Edit` a readable `details` object is served (`kind`, `path`, `content` or
`oldString` / `newString`). When the agent sent `permission_suggestions`
(Claude Code), `sessionScope` lists in words what "allow for this session"
would allow; only `addRules` and `addDirectories` suggestions are used.

### GET /api/approvals

The caller's pending requests and notices: `{"approvals":[{id, agent,
agentName, name, label, machine, toolName, command, description, cwd, chat,
state, createdAt, expiresAt, questions?, details?, sessionScope?}],
"notices":[{id, agent, agentName, name, machine, type, text, message, chat,
createdAt}]}`.

### GET /api/approvals/{id}

One request, for its owner, with `state` (`pending`, `allowed`, `denied`,
`expired` or `closed`) and, once decided, `decidedBy`, `decidedAt` and
`reason`.

Another account gets `404`, except when the request posted a card in a chat
that account may write. It then gets the state and nothing else:

```json
{"id":"<32 hex>","state":"allowed","question":false,"stateOnly":true}
```

### GET /api/approvals/{id}/wait

Long poll, up to 50 seconds. `204` while pending; `200` with the exact text
the agent's hook must print once decided; `410` once expired or closed.

```json
{"hookSpecificOutput":{"decision":{"behavior":"deny","message":"Run the tests first"},"hookEventName":"PermissionRequest"}}
```

### POST /api/approvals/{id}/decide

**Browser login only**: refused with `403` when the request was made with an
API token, because the agent itself runs on its owner's token. Owner only.
Body one of:

- `{"decision":"allow"}`
- `{"decision":"deny","reason":"optional, up to 500 characters"}`
- `{"decision":"allow_session"}`: allow, and return the agent's suggestions as
  `updatedPermissions` with `destination` forced to `session`. `400` when the
  agent offered none.
- `{"decision":"answer","answers":[{"selected":[0,2],"other":"typed text"}]}`:
  one entry per question, option indexes plus optional typed text. A
  single-select question takes exactly one of the two. The agent receives
  `updatedInput` with `answers` set to the picked labels in option order,
  joined with ", ", then the typed text, the same as Claude Code produces when
  a person answers in the terminal. A question cannot be plainly allowed.

`409` if the request is no longer pending.

### POST /api/approvals/close?session=

Owner only. Closes that session's pending requests as answered in the
terminal. The body may be the agent's `PostToolUse` or `Stop` hook input: a
`PostToolUse` closes only requests for the command that just ran, so a
parallel call still waiting keeps its card. It also clears the session's
notices. Returns `{"closed":N}`.

### POST /api/approvals/notices?agent=&cli=[&as=][&machine=][&chat=][&type=]

Any signed-in caller, API token included. The body is the agent's
`Notification` (or `Stop`) hook input. The kind is its `notification_type`,
or `stopped` for a `Stop` input or `type=stopped`. A `permission_prompt` is
skipped (`200 {"skipped":...}`) while the same session has an open request.
One notice per session and kind (a repeat replaces it); at most 50 per
account, the oldest dropped; kept 12 hours. With `chat`, one neutral line
("Builder on mini is waiting." / "... stopped.") is posted at most every five
minutes per session and kind; the agent's message text never goes into the
chat. Returns `201 {"id":"..."}`.

### DELETE /api/approvals/notices/{id}

Owner only. Dismisses a notice.

## File Serving

### GET /api/files/{namespace}/{path}

Serve a file from a namespace. Primarily used to display uploaded images in the preview. The namespace is embedded in the URL path, not as a query parameter.

**URL parameters:**

| Segment | Description |
|---------|-------------|
| `{namespace}` | Namespace name (first path segment after `/api/files/`) |
| `{path}` | Remaining path segments identify the file within the namespace |

**Response:** The raw file content with an appropriate `Content-Type` header inferred by the server.

**Example:**

```bash
curl "http://localhost:8286/api/files/personal/journal/screenshot.png" \
  -H "Authorization: Bearer $TOKEN" \
  --output screenshot.png
```

**Error responses:**

| Status | Body | Cause |
|--------|------|-------|
| 400 | `{"error":"missing path"}` | No path provided after `/api/files/` |
| 400 | `{"error":"invalid namespace"}` | Namespace contains slashes, dots, or traversal patterns |
| 400 | `{"error":"invalid path"}` | File path attempts directory traversal |
| 404 | `{"error":"namespace not found"}` | Namespace directory does not exist |
