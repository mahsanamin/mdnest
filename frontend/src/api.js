import { accountOf, markExpired } from './signInEnd.js';

const BASE = '/api';

const storedToken = () => localStorage.getItem('mdnest_token');

// The sign-in is kept per browser, not per tab. So when another tab signs in
// as somebody else, this page still shows the first person's notes, and what
// it sends would go out as the second person. App names the page's account
// once (bindAccount). From the moment the stored sign-in is another account's,
// this page sends nothing more, until it is loaded again.
let pageAccount = null;
let otherAccount = false;
let onOther = null;
export function bindAccount(account) { pageAccount = account; }
export function onAccountChanged(fn) { onOther = fn; }
export function accountChanged() {
  if (otherAccount || pageAccount === null) return otherAccount;
  const now = accountOf(storedToken());
  if (now === null || now === pageAccount) return false;
  otherAccount = true;
  // Later, not now: getToken() is also called while React renders.
  queueMicrotask(() => { if (onOther) onOther(); });
  return true;
}

// The sign-in to send, or null when there is none of this page's account.
function getToken() {
  return accountChanged() ? null : storedToken();
}

function setToken(token) {
  localStorage.setItem('mdnest_token', token);
}

function clearToken() {
  localStorage.removeItem('mdnest_token');
}

// The server no longer accepts this sign-in. Once per page, however many
// requests are refused at the same time. App's hook puts unsaved text aside
// first; when it returns false (it could not), the page stays as it is.
let ended = false;
let beforeEnd = null;
export function onSignInEnd(fn) { beforeEnd = fn; }
export function signInEnded(why = '') {
  // The refused one was this page's; the stored one is somebody else's.
  if (ended || accountChanged()) return;
  ended = true;
  // A wrong password or code (changing the password, two-factor settings)
  // also answers 401. That is not an expired sign-in, so it is not called one.
  if (getToken() && !/incorrect|invalid code/i.test(why)) markExpired();
  if (beforeEnd && beforeEnd() === false) return;
  clearToken();
  // A step through the browser's history (Back) cancels a reload that has not
  // started yet, and the page would stay up signed out. Reload again after it.
  window.addEventListener('popstate', () => window.location.reload());
  window.location.reload();
}

class PermissionError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PermissionError';
    // Callers that tell a 403 from a 404 read .status, as they do on errors
    // built from a response. Without it the chat's "you were removed" state
    // never showed: a removed member got a repeating error line instead.
    this.status = 403;
  }
}

export async function request(path, options = {}) {
  const token = getToken();
  if (accountChanged()) {
    const err = new Error('Another account is signed in now');
    err.status = 401;
    throw err;
  }
  const headers = { ...options.headers };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(`${BASE}${path}`, { ...options, headers });
  if (res.status === 401) {
    signInEnded(await res.text().catch(() => ''));
    const err = new Error('Unauthorized');
    err.status = 401;
    throw err;
  }
  if (res.status === 403) {
    const data = await res.json().catch(() => ({}));
    throw new PermissionError(data.error || 'Access denied');
  }
  return res;
}

// --- Public (no auth) ---

export async function fetchConfig() {
  const res = await fetch(`${BASE}/config`);
  if (!res.ok) return { authMode: 'single' };
  return res.json();
}

// --- Auth ---

// Accepts either (username, password) — classic local-mode form — or a
// single object body like { idToken } for Firebase sign-in. The backend
// picks the right branch based on which fields are present.
// `rememberMe`, when true, asks the backend to issue a 1-year JWT instead
// of the default 30 days — keeps the user logged in across browser
// restarts for a year. Passed through every step of the login flow
// (initial login + TOTP verify + forced password change) so the final
// token gets the right TTL regardless of which path the user took.
export async function login(a, b, rememberMe) {
  const body = typeof a === 'object' && a !== null
    ? { ...a, rememberMe: a.rememberMe ?? rememberMe }
    : { username: a, password: b, rememberMe };
  const res = await fetch(`${BASE}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Login failed');
  }
  const data = await res.json();
  // Multi-step login: may return status instead of token
  if (data.token) setToken(data.token);
  return data;
}

export async function verifyTOTP(tempToken, code, rememberMe) {
  const res = await fetch(`${BASE}/auth/verify-totp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tempToken, code, rememberMe }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Verification failed');
  }
  const data = await res.json();
  if (data.token) setToken(data.token);
  return data;
}

export async function setupTOTPWithTemp(tempToken, code, rememberMe) {
  const res = await fetch(`${BASE}/auth/totp/setup-with-temp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tempToken, code: code || '', rememberMe }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Setup failed');
  }
  const data = await res.json();
  if (data.token) setToken(data.token);
  return data;
}

export async function forcedPasswordChange(tempToken, newPassword, rememberMe) {
  const res = await fetch(`${BASE}/auth/change-password-forced`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tempToken, newPassword, rememberMe }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Password change failed');
  }
  const data = await res.json();
  if (data.token) setToken(data.token);
  return data;
}

export function logout() {
  if (!accountChanged()) clearToken(); // never sign somebody else out
  window.location.reload();
}

export async function changePassword(currentPassword, newUsername, newPassword) {
  const res = await request('/auth/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newUsername, newPassword }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to change password');
  }
  return res.json();
}

export async function listTokens() {
  const res = await request('/auth/tokens');
  if (!res.ok) throw new Error('Failed to list tokens');
  return res.json();
}

export async function createToken(name) {
  const res = await request('/auth/tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error('Failed to create token');
  return res.json();
}

export async function revokeToken(id) {
  const res = await request(`/auth/tokens?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to revoke token');
  return res.json();
}

// --- User info (multi mode) ---

export async function fetchMe() {
  const res = await request('/me');
  if (!res.ok) return null;
  return res.json();
}

// --- Preferences (both auth modes) ---

// Per-user UI settings, stored server-side so they follow the person rather
// than the browser. Both calls fail soft: a preference is a convenience, and
// losing one must never block the app from loading or a setting from being
// changed locally for the session.

export async function fetchPreferences() {
  try {
    const res = await request('/preferences');
    if (!res.ok) return {};
    return await res.json();
  } catch {
    return {};
  }
}

// The same read, but a failure throws. For a preference that is saved WHOLE
// (pinned chats), a soft {} would read as "nothing saved" and the next save
// would replace the real value.
export async function fetchPreferencesStrict() {
  const res = await request('/preferences');
  if (!res.ok) throw new Error('Could not load your preferences');
  return res.json();
}

// The agents under Add agent, as saved. The server leaves this large value out
// of the ordinary read. A failure throws, for the same reason as above.
export async function fetchSavedAgents() {
  const res = await request('/preferences?with=saved_agents');
  if (!res.ok) throw new Error('Could not load your agents');
  return (await res.json()).saved_agents;
}

export async function savePreferences(prefs) {
  const res = await request('/preferences', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(prefs),
  });
  if (!res.ok) throw new Error('Failed to save preferences');
  return res.json();
}

// --- Stickies (both auth modes) ---

// The personal sticky board. Keyed server-side by the authenticated identity —
// there is no user id to pass, and no namespace: stickies are not notes and
// never appear in one.
//
// Neither call fails soft, and fetchStickies in particular MUST NOT.
//
// It did at first, returning [] on any error the way fetchPreferences does.
// That is right for a preference — losing one costs a click — and quietly
// catastrophic here, because the two are not symmetric: a preference is
// PATCHed key by key, but a board is PUT whole. So a GET that failed (the
// backend restarting, a dropped connection, a proxy hiccup) showed an empty
// board that was indistinguishable from a genuinely empty one, and the next
// character typed replaced the real board on the server with just that card.
// Fail-soft read plus whole-board write is a data-loss machine.
//
// It throws now, and the caller refuses to save anything until a load has
// actually succeeded.

export async function fetchStickies() {
  const res = await request('/stickies');
  if (!res.ok) throw new Error('Failed to load stickies');
  const data = await res.json();
  return Array.isArray(data.stickies) ? data.stickies : [];
}

export async function saveStickies(stickies) {
  const res = await request('/stickies', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ stickies }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to save stickies');
  }
  const data = await res.json();
  return Array.isArray(data.stickies) ? data.stickies : [];
}

// --- Namespaces & Files ---

export async function getNamespaces() {
  const res = await request('/namespaces');
  if (!res.ok) throw new Error('Failed to load namespaces');
  return res.json();
}

// getNamespaceList is getNamespaces plus, when the list is empty, the server's
// reason (X-Namespaces-Empty-Reason: none-mounted | files-at-root | no-access).
export async function getNamespaceList() {
  const res = await request('/namespaces');
  if (!res.ok) throw new Error('Failed to load namespaces');
  return { names: await res.json(), emptyReason: res.headers.get('X-Namespaces-Empty-Reason') || '' };
}

// getManageableNamespaces returns the namespaces the caller may administer
// (every namespace for a superadmin, the caller's scoped namespaces for a
// namespace admin). Unlike getNamespaces() this is not limited to the
// namespaces the caller can access, so a superadmin — who has no implicit data
// access — can still manage every namespace from the admin panel.
export async function getManageableNamespaces() {
  const res = await request('/namespaces?scope=manage');
  if (!res.ok) throw new Error('Failed to load namespaces');
  return res.json();
}

// grantSelfAllNamespaces gives the signed-in admin write access at the root of
// every namespace they can administer. It is the one-click fix on the empty
// page when notes are mounted but the account has no grant (a superadmin has
// no implicit data access). It uses the same grant API as Manage users &
// access, so the same checks apply. Returns how many grants were made; a
// namespace that already has one counts as done.
export async function grantSelfAllNamespaces(userId) {
  const names = await getManageableNamespaces();
  let granted = 0;
  let lastError = null;
  for (const ns of names) {
    try {
      await adminCreateGrant(userId, ns, '/', 'write');
      granted++;
    } catch (e) {
      if (/exist|duplicate/i.test(e.message)) granted++;
      else lastError = e;
    }
  }
  if (granted === 0 && lastError) throw lastError;
  return { granted, total: names.length };
}

export async function getTree(ns) {
  const res = await request(`/tree?ns=${encodeURIComponent(ns)}`);
  if (!res.ok) throw new Error('Failed to load tree');
  return res.json();
}

// With opts.ifNoneMatch (the etag we hold) an unchanged note comes back as
// { notModified: true } from a 304, so a frequent check costs no body.
export async function getNote(ns, path, opts = {}) {
  const headers = {};
  if (opts.ifNoneMatch) headers['If-None-Match'] = opts.ifNoneMatch;
  const res = await request(`/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, { headers, cache: 'no-store' });
  if (opts.ifNoneMatch && res.status === 304) return { notModified: true };
  if (!res.ok) {
    // Keep the status: a missing note (404) and a refused large one (413) need
    // different words for the person who clicked.
    const err = new Error('Failed to get note');
    err.status = res.status;
    throw err;
  }
  const text = await res.text();
  const etag = res.headers.get('ETag');
  const noteId = res.headers.get('X-Note-ID');
  return { text, etag, noteId };
}

// Where a note that is gone from `path` went, or null when the server cannot
// tell. `etag`: the version this page holds. `age`: how many ms ago the note
// was last seen at `path`; what happened under that name before is about
// another note.
export async function whereNoteWent(ns, path, etag, age) {
  const res = await request(`/note/moved?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&etag=${encodeURIComponent(etag || '')}&age=${age}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const to = await res.json();
  return to.path ? to : null;
}

export async function saveNote(ns, path, content, ifMatch, opts = {}) {
  const headers = {};
  if (ifMatch) headers['If-Match'] = ifMatch;
  let url = `/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`;
  if (opts.allowEmpty) url += '&allow-empty=1';
  if (opts.restoreFrom) url += `&restore-from=${encodeURIComponent(opts.restoreFrom)}`;
  const res = await request(url, {
    method: 'PUT',
    headers,
    body: content,
    // A connection that went dead without closing must end as a failed save
    // (which is tried again), not hold up every later one. Half a minute,
    // plus the time a slow uplink (20 KB/s) needs for this note.
    signal: AbortSignal.timeout?.(30_000 + Math.ceil(content.length / 20)),
  });
  if (res.status === 409) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.error || 'File was modified');
    err.status = 409;
    err.etag = data.etag;
    throw err;
  }
  if (res.status === 404) {
    // The note is gone from this path (moved to another place or namespace,
    // or deleted). PUT never re-creates it; the caller says so instead.
    const err = new Error('This note no longer exists here');
    err.status = 404;
    throw err;
  }
  if (!res.ok) {
    const err = new Error('Failed to save note');
    err.status = res.status;
    throw err;
  }
  return res.json();
}

// A save sent while the page is going away (pagehide). `keepalive` lets the
// request outlive the page, but browsers cap a keepalive body at 64 KB; a
// bigger note is still sent, without the flag, and may be cut off by the
// unload. Fire and forget: nobody is left to read the answer.
export function saveNoteOnLeave(ns, path, content, ifMatch) {
  const headers = {};
  const token = getToken();
  if (accountChanged()) return;
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (ifMatch) headers['If-Match'] = ifMatch;
  const keepalive = new Blob([content]).size < 60 * 1024;
  try {
    fetch(`${BASE}/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
      method: 'PUT', headers, body: content, keepalive,
    }).catch(() => {});
  } catch { /* page is going away */ }
}

// Explicit "make this file empty" action. Bypasses the backend's refuse-to-
// truncate-to-empty guard via ?allow-empty=1. Use this for deliberate clear
// operations (e.g. a context-menu "Clear note" item); never for autosave.
export async function clearNote(ns, path, ifMatch) {
  return saveNote(ns, path, '', ifMatch, { allowEmpty: true });
}

// --- Note version history (v3.7.0+, requires git-sync sidecar) ---

// Fetch the per-file commit history. Returns an array of
// { commit, unix_ts, author, message } sorted newest-first, capped at 50.
// Returns null when git-sync isn't configured for this namespace (404)
// so callers can hide the History UI gracefully.
export async function getNoteHistory(ns, path) {
  const res = await request(`/note/history?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Failed to load history');
  return res.json();
}

// Notes deleted recently that the history still has, newest first:
// [{path, ref, unix_ts}] (unix_ts 0: the deletion is not synced yet). null
// where the workspace has no history.
export async function getDeletedNotes(ns) {
  const res = await request(`/note/deleted?ns=${encodeURIComponent(ns)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Failed to load deleted notes');
  return (await res.json()).notes;
}

// Files at a path (usually a folder) whose text is in no commit yet:
// {count, paths}, with the first names only. null where there is no history
// (the server answers null; a server from before that answers 404).
export async function getUnsaved(ns, path) {
  const res = await request(`/note/unsaved?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Failed to check the version history');
  return res.json();
}

// Fetch a file's content at a specific commit SHA.
// ref must be a hex string (commit SHA); branch names are rejected by
// the backend.
export async function getNoteAtCommit(ns, path, ref) {
  const res = await request(`/note/at?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&ref=${encodeURIComponent(ref)}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to load historical version');
  }
  return res.text();
}

// --- Note authorship / attribution (multi mode) ---

// Fetch who created, last edited, and contributed to a note. Returns
// { created, last_edited, contributors } where each contributor is
// { user_id, username, at }. Returns null when the endpoint isn't
// available (single mode / not found), so callers degrade gracefully.
export async function getNoteAttribution(ns, path) {
  const res = await request(`/note/attribution?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('Failed to load authorship');
  return res.json();
}

// Restore a file to a previous version. Goes through the regular saveNote
// path (so the empty-overwrite guard, ETag conflict detection, and
// websocket file-changed broadcast all run as usual), with restore-from
// tagging the broadcast so other connected users see a distinct
// "X restored this file" banner instead of the conflict banner.
export async function restoreNote(ns, path, ref, content, ifMatch) {
  return saveNote(ns, path, content, ifMatch, { restoreFrom: ref });
}

// Why the server said no: its own words, and the status, so the caller can
// tell a taken name (409) from anything else.
async function refusal(res, fallback) {
  const data = await res.json().catch(() => ({}));
  return Object.assign(new Error(data.error || fallback), { status: res.status });
}

// Tells the app that something was made where people already have access, for
// example under the name of a folder deleted earlier. `kind` is what was made.
let onExisting = null;
export function onExistingAccess(fn) { onExisting = fn; }
export function tellExistingAccess(ns, kind, body) {
  if (body?.existingAccess) onExisting?.({ ns, kind, ...body.existingAccess });
  return body;
}

export async function createNote(ns, path) {
  const res = await request(`/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'POST',
    body: '',
  });
  if (!res.ok) throw await refusal(res, 'Failed to create note');
  return tellExistingAccess(ns, 'note', await res.json());
}

export async function deleteNote(ns, path) {
  const res = await request(`/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    // Say why: a chat can only be deleted by its owner or an admin, and a
    // folder holding one says which.
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to delete note');
  }
  return res.json();
}

export async function createFolder(ns, path) {
  const res = await request(`/folder?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'POST',
  });
  if (!res.ok) throw await refusal(res, 'Failed to create folder');
  return tellExistingAccess(ns, 'folder', await res.json());
}

export async function uploadImage(ns, notePath, file) {
  const formData = new FormData();
  formData.append('file', file);
  const res = await request(`/upload?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(notePath)}`, {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) throw new Error('Failed to upload image');
  return tellExistingAccess(ns, 'file', await res.json());
}

export async function searchNotes(ns, query) {
  const res = await request(`/search?ns=${encodeURIComponent(ns)}&q=${encodeURIComponent(query)}`);
  if (!res.ok) throw new Error('Failed to search');
  return res.json();
}

// --- HTML pages (server: ENABLE_PAGES) ---
// The page calls live in pagesApi.js, which only the lazy pages chunks
// import, so an install with pages off downloads none of them. They go
// through request() and the token helpers below, exported for it.

// --- Tasks & kanban board (namespace-scoped) ---

// Aggregate every markdown task-list item in the namespace plus the board
// column layout. Returns { board: {version, columns}, tasks: [...] }.
// `force` asks the server to re-scan instead of answering from its task cache.
// The cache is validated against a directory walk, so it cannot serve stale
// data on its own; force exists for the explicit Refresh button and the one
// change a signature cannot see (a write that preserves size and mtime).
export async function getTasks(ns, path, force) {
  const q = path ? `&path=${encodeURIComponent(path)}` : '';
  const f = force ? '&refresh=1' : '';
  const res = await request(`/tasks?ns=${encodeURIComponent(ns)}${q}${f}`);
  if (!res.ok) throw new Error('Failed to load tasks');
  return res.json();
}

// Aggregate tasks across every workspace the caller can access (the global
// view). Each task carries its owning `namespace`; the board is the union of
// the per-workspace column layouts.
export async function getAllTasks(force) {
  const res = await request(`/tasks/all${force ? '?refresh=1' : ''}`);
  if (!res.ok) throw new Error('Failed to load tasks');
  return res.json();
}

// Create a task by appending it to a note. `body` is { text, note?, column? };
// when note is omitted the board's default note is used. The note is also sent
// as the `path` query param so the route's write-access check targets it.
export async function createTask(ns, body) {
  const q = body?.note ? `&path=${encodeURIComponent(body.note)}` : '';
  const res = await request(`/tasks?ns=${encodeURIComponent(ns)}${q}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to create task');
  }
  return tellExistingAccess(ns, 'note', await res.json());
}

// Move a task to a column or toggle its checkbox. `mutation` is
// { line, raw, toColumn } or { line, raw, checked }. `path` is the note that
// owns the task. Throws a 409-tagged error when the source line has shifted.
export async function patchTask(ns, path, mutation) {
  const res = await request(`/tasks?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(mutation),
  });
  if (res.status === 409) {
    const err = new Error('Task is out of date; refresh the board');
    err.status = 409;
    throw err;
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to update task');
  }
  return res.json();
}

export async function deleteTask(ns, path, line, raw) {
  const res = await request(`/tasks?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ line, raw }),
  });
  if (res.status === 409) {
    const err = new Error('Task is out of date; refresh the board');
    err.status = 409;
    throw err;
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to delete task');
  }
}

export async function getBoard(ns) {
  const res = await request(`/board?ns=${encodeURIComponent(ns)}`);
  if (!res.ok) throw new Error('Failed to load board');
  return res.json();
}

// List the users who have access to a namespace, to populate the task
// assignee picker. Returns [{ id, username }]. Returns [] when the endpoint
// isn't available (single mode / task board off), so callers degrade to a
// free-choice list built from the current user and any existing assignee.
export async function getNamespaceUsers(ns) {
  const res = await request(`/namespace/users?ns=${encodeURIComponent(ns)}`);
  if (res.status === 404) return [];
  if (!res.ok) throw new Error('Failed to load namespace users');
  return res.json();
}

export async function saveBoard(ns, board) {
  const res = await request(`/board?ns=${encodeURIComponent(ns)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(board),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to save board');
  }
  return res.json();
}

// Moves this page asked for. The server tells everyone in the note about a
// move, this page too, and what the person does here is followed here already.
const ownMoves = new Set();
export function movedHere(ns, path) {
  return [...ownMoves].some((m) => m.ns === ns && (path === m.path || path.startsWith(`${m.path}/`)));
}
async function asOwnMove(ns, path, run) {
  const move = { ns, path };
  ownMoves.add(move);
  // The message may still be on its way when the answer is here.
  try { return await run(); } finally { setTimeout(() => ownMoves.delete(move), 3000); }
}

export async function moveItem(ns, fromPath, toPath) {
  const res = await asOwnMove(ns, fromPath, () => request(`/move?ns=${encodeURIComponent(ns)}&from=${encodeURIComponent(fromPath)}&to=${encodeURIComponent(toPath)}`, {
    method: 'POST',
  }));
  if (!res.ok) throw await refusal(res, 'Failed to move item');
  return tellExistingAccess(ns, 'folder', await res.json());
}

// --- Download, move/copy between namespaces, cross-server paste ---
//
// These return {status, body} instead of throwing on a refusal: the UI shows
// the server's 409/413/429/403 bodies (the colliding path, the real counts)
// rather than a generic "failed".

async function requestStatus(path, options) {
  try {
    const res = await request(path, options);
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  } catch (e) {
    if (e.name === 'PermissionError') return { status: 403, body: { error: e.message } };
    throw e;
  }
}

// getNamespacesDetail: [{name, canRead, canWrite}] at each namespace's root.
export async function getNamespacesDetail() {
  const res = await request('/namespaces?detail=1');
  if (!res.ok) throw new Error('Failed to load namespaces');
  return res.json();
}

// transferItem moves or copies {ns, path} to {ns, path}. With dryRun the
// server runs every check and writes nothing.
export async function transferItem(mode, from, to, { dryRun = false } = {}) {
  const send = () => requestStatus(`/transfer${dryRun ? '?dryRun=1' : ''}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ mode, from, to }),
  });
  const r = await (mode === 'move' && !dryRun ? asOwnMove(from.ns, from.path, send) : send());
  tellExistingAccess(to.ns, 'folder', r.body);
  return r;
}

// downloadItem fetches a file, or a folder as a zip. It resolves to
// {ok:true, blob, disposition} or {ok:false, status, body}. Pass an
// AbortSignal to cancel; the server stops and frees its slot.
export async function downloadItem(ns, path, signal) {
  const q = `ns=${encodeURIComponent(ns)}${path ? `&path=${encodeURIComponent(path)}` : ''}`;
  let res;
  try {
    res = await request(`/download?${q}`, { signal });
  } catch (e) {
    if (e.name === 'PermissionError') return { ok: false, status: 403, body: { error: e.message } };
    throw e;
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    return { ok: false, status: res.status, body };
  }
  const blob = await res.blob();
  return { ok: true, blob, disposition: res.headers.get('Content-Disposition') };
}

// createNoteWithContent creates a note (POST, never overwrites: 409 when the
// path exists). Used by "Paste text as note".
export async function createNoteWithContent(ns, path, content) {
  const r = await requestStatus(`/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'POST',
    body: content,
  });
  tellExistingAccess(ns, 'note', r.body);
  return r;
}

// --- Admin (multi mode) ---

export async function adminListUsers() {
  const res = await request('/admin/users');
  if (!res.ok) throw new Error('Failed to list users');
  return res.json();
}

export async function adminInviteUser(email, username, password, role, namespace) {
  const res = await request('/admin/invite', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, username, password, role, namespace }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to invite user');
  }
  return res.json();
}

export async function adminDeleteUser(id) {
  const res = await request(`/admin/users?id=${id}`, { method: 'DELETE' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to delete user');
  }
  return res.json();
}

export async function adminResetPassword(userId, newPassword) {
  const res = await request('/admin/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, new_password: newPassword }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to reset password');
  }
  return res.json();
}

export async function adminUpdateRole(id, role) {
  const res = await request(`/admin/users?id=${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ role }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to update role');
  }
  return res.json();
}

export async function adminListGrants(params) {
  const qs = new URLSearchParams(params).toString();
  const res = await request(`/admin/grants?${qs}`);
  if (!res.ok) throw new Error('Failed to list grants');
  return res.json();
}

export async function adminCreateGrant(userId, namespace, path, permission) {
  const res = await request('/admin/grants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, namespace, path, permission }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to create grant');
  }
  return res.json();
}

export async function adminUpdateGrant(id, permission) {
  const res = await request(`/admin/grants?id=${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ permission }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to update grant');
  }
  return res.json();
}

export async function adminDeleteGrant(id) {
  const res = await request(`/admin/grants?id=${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete grant');
  return res.json();
}

// --- Namespace admin assignments (v3.5.0+) ---

export async function adminListNamespaceAdmins(ns) {
  const res = await request(`/admin/namespace-admins?ns=${encodeURIComponent(ns)}`);
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to list namespace admins');
  }
  return res.json();
}

export async function adminAddNamespaceAdmin(userId, namespace) {
  const res = await request('/admin/namespace-admins', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user_id: userId, namespace }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to add namespace admin');
  }
  return res.json();
}

export async function adminRemoveNamespaceAdmin(userId, ns) {
  const res = await request(`/admin/namespace-admins?user_id=${userId}&ns=${encodeURIComponent(ns)}`, {
    method: 'DELETE',
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to remove namespace admin');
  }
  return res.json();
}

export async function adminSyncStatus(ns) {
  const res = await request(`/admin/sync-status?ns=${encodeURIComponent(ns)}`);
  if (!res.ok) return null;
  return res.json();
}

export async function adminSyncNamespace(ns) {
  const res = await request(`/admin/sync?ns=${encodeURIComponent(ns)}`, { method: 'POST' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || data.error || 'Sync failed');
  }
  return res.json();
}

// --- Per-workspace git remotes (multi mode, opt-in) ---
// The stored credential (PAT / SSH key) is never returned by the server; these
// responses only report has_credential.

export async function adminListWorkspaces() {
  const res = await request('/admin/workspaces');
  if (!res.ok) throw new Error('Failed to list workspaces');
  return res.json();
}

export async function adminSaveWorkspace(payload, id) {
  const res = await request(id ? `/admin/workspaces?id=${id}` : '/admin/workspaces', {
    method: id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to save workspace');
  }
  return res.json();
}

export async function adminDeleteWorkspace(id) {
  const res = await request(`/admin/workspaces?id=${id}`, { method: 'DELETE' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to delete workspace');
  }
  return res.json();
}

// Workspace groups: a shared git remote base (one repo per namespace), the
// UI equivalent of the GIT_REMOTE_URL env provisioning.

export async function adminListWorkspaceGroups() {
  const res = await request('/admin/workspace-groups');
  if (!res.ok) throw new Error('Failed to list workspace groups');
  return res.json();
}

export async function adminSaveWorkspaceGroup(payload, id) {
  const res = await request(id ? `/admin/workspace-groups?id=${id}` : '/admin/workspace-groups', {
    method: id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to save workspace group');
  }
  return res.json();
}

export async function adminDeleteWorkspaceGroup(id) {
  const res = await request(`/admin/workspace-groups?id=${id}`, { method: 'DELETE' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to delete workspace group');
  }
  return res.json();
}

// Create a workspace inside a group: only the namespace is needed; it inherits
// the group's remote base + credential.
export async function adminCreateWorkspaceInGroup(namespace, groupId) {
  const res = await request('/admin/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ namespace, group_id: groupId }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to create workspace in group');
  }
  return res.json();
}

// Whether namespaces and git backups can be set up from the app on this server.
// False on the plain-files backend (every setup.sh install), where namespaces
// come from mdnest.conf and git-sync does the backup; also false in single
// mode, where the route does not exist.
export async function getWorkspaceStatus() {
  try {
    const res = await request('/workspaces/status');
    if (!res.ok) return { mirroring: false, encryption: false };
    return res.json();
  } catch {
    return { mirroring: false, encryption: false };
  }
}

// --- Git backup of your personal namespace (Settings → Personal namespace) ---
// The server API keeps its name: /me/workspace is the caller's personal
// namespace and its git config. The token is never returned (has_credential).

export async function getMyGitBackup() {
  const res = await request('/me/workspace');
  if (!res.ok) throw new Error('Could not load your personal namespace');
  return res.json();
}

export async function saveMyGitBackup(payload) {
  const res = await request('/me/workspace', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not save the Git backup');
  }
  return res.json();
}

export async function turnOffMyGitBackup() {
  const res = await request('/me/workspace', { method: 'DELETE' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not turn off the Git backup');
  }
  return res.json();
}

// --- Comments ---

export async function listComments(ns, path) {
  const res = await request(`/comments?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`);
  if (!res.ok) return [];
  return res.json();
}

export async function createComment(ns, path, { rangeStart, rangeEnd, anchorText, body, parentId }) {
  const res = await request(`/comments?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rangeStart, rangeEnd, anchorText, body, parentId: parentId || '' }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to create comment');
  }
  return res.json();
}

export async function resolveComment(ns, path, commentId, resolved) {
  const res = await request(`/comments?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&id=${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ resolved }),
  });
  if (!res.ok) throw new Error('Failed to update comment');
  return res.json();
}

export async function editComment(ns, path, commentId, body) {
  const res = await request(`/comments?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&id=${encodeURIComponent(commentId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to edit comment');
  }
  return res.json();
}

export async function deleteComment(ns, path, commentId) {
  const res = await request(`/comments?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&id=${encodeURIComponent(commentId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete comment');
  return res.json();
}

// --- Marp themes (centralized presentation catalog) ---

// getMarpThemes returns the shared Marp theme catalog: [{name, css, templates}].
// Readable by any authenticated user; used by MarpDeck to register themes
// globally. `templates` is the theme's slide templates deck ('' when none).
export async function getMarpThemes() {
  const res = await request('/marp/themes');
  if (!res.ok) return [];
  return res.json();
}

// templates: the slide templates deck; '' removes it, undefined leaves it as is.
export async function saveMarpTheme(name, css, templates) {
  const res = await request('/marp/themes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(templates === undefined ? { name, css } : { name, css, templates }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to save theme');
  }
  return res.json();
}

// --- Role-based access "Groups" (superadmin only) ---

export async function adminListGroups() {
  const res = await request('/admin/groups');
  if (!res.ok) throw new Error('Failed to list groups');
  return res.json();
}

// Everyone's API tokens with their owner (superadmin). Settings lists only your own.
export async function adminListTokens() {
  const res = await request('/admin/tokens');
  if (!res.ok) throw new Error('Failed to list API tokens');
  return res.json();
}

export async function adminRevokeToken(id) {
  const res = await request(`/admin/tokens?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to revoke the token');
  return res.json();
}

export async function adminCreateGroup(name, description) {
  const res = await request('/admin/groups', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, description }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to create group');
  }
  return res.json();
}

export async function deleteMarpTheme(name) {
  const res = await request(`/marp/themes?name=${encodeURIComponent(name)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete theme');
  return res.json();
}

export async function adminUpdateGroup(id, name, description) {
  const res = await request('/admin/groups', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, name, description }),
  });
  if (!res.ok) throw new Error('Failed to update group');
}

export async function adminDeleteGroup(id) {
  const res = await request(`/admin/groups?id=${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete group');
}

export async function adminListGroupMembers(groupId) {
  const res = await request(`/admin/groups/members?group_id=${groupId}`);
  if (!res.ok) throw new Error('Failed to list members');
  return res.json();
}

export async function adminAddGroupUser(groupId, userId) {
  const res = await request('/admin/groups/members', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group_id: groupId, user_id: userId }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to add member');
  }
}

export async function adminAddGroupOIDC(groupId, oidcGroup, oidcLabel) {
  const res = await request('/admin/groups/members', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group_id: groupId, oidc_group: oidcGroup, oidc_label: oidcLabel }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to add OIDC group');
  }
}

export async function adminRemoveGroupUser(groupId, userId) {
  const res = await request(`/admin/groups/members?group_id=${groupId}&user_id=${userId}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to remove member');
}

export async function adminRemoveGroupOIDC(groupId, oidcGroup) {
  const res = await request(`/admin/groups/members?group_id=${groupId}&oidc_group=${encodeURIComponent(oidcGroup)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to remove member');
}

export async function adminListGroupGrants(groupId) {
  const res = await request(`/admin/groups/grants?group_id=${groupId}`);
  if (!res.ok) throw new Error('Failed to list group grants');
  return res.json();
}

export async function adminCreateGroupGrant(groupId, namespace, path, permission) {
  const res = await request('/admin/groups/grants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ group_id: groupId, namespace, path, permission }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to create grant');
  }
}

export async function adminUpdateGroupGrant(id, permission) {
  const res = await request(`/admin/groups/grants?id=${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, permission }),
  });
  if (!res.ok) throw new Error('Failed to update grant');
}

export async function adminDeleteGroupGrant(id) {
  const res = await request(`/admin/groups/grants?id=${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete grant');
}

export { getToken, setToken, clearToken, PermissionError };

// --- File-based chat (ENABLE_CHAT) ---
// A chat is a note tagged `mdnest-chat: true`; posting appends to it.

async function chatError(res, fallback) {
  const data = await res.json().catch(() => ({}));
  const err = new Error(data.error || fallback);
  // 404/403 on an open chat means it was deleted, moved, or you were removed,
  // unless featureOff says that Chats itself is switched off.
  err.status = res.status;
  err.featureOff = data.featureOff;
  return err;
}

// ns: only that namespace's chats (what the chats view shows). Omit for every
// namespace you can read.
export async function listChats(ns) {
  const res = await request(ns ? `/chats?ns=${encodeURIComponent(ns)}` : '/chats');
  if (!res.ok) throw await chatError(res, 'Failed to load chats');
  return (await res.json()).chats || [];
}

// after: only messages after #N (the chat's message count you already have).
export async function getChat(ns, path, after = 0) {
  const res = await request(`/chat?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&after=${after}`);
  if (!res.ok) throw await chatError(res, 'Failed to load chat');
  return res.json();
}

// Change the shared color of a name that posted in this chat. The server
// refuses a color another name already has, and a name that is not yours.
export async function setChatColor(ns, path, name, hue) {
  const res = await request(`/chat/colors?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, hue: Math.round(hue) }),
  });
  if (!res.ok) throw await chatError(res, 'Failed to change the color');
  return res.json();
}

export async function postChatMessage(ns, path, text, as) {
  const res = await request(`/chat?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&as=${encodeURIComponent(as || '')}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: text,
  });
  if (!res.ok) throw await chatError(res, 'Failed to send');
  return res.json();
}

// Saves an agent's role in the chat (an empty role removes it). The server
// keeps it in the note and repeats it to the agent while it waits.
export async function saveChatAgentRole(ns, path, name, role) {
  const res = await request(`/chat/agents?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&name=${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: role || '',
  });
  if (!res.ok) throw await chatError(res, 'Failed to save the role');
  return res.json();
}

// Save what a chat is for (set 'goal') or where it stands ('now'); an empty
// text removes it. `was` is the time of the text you started from: the server
// answers 409 when somebody saved another one since.
export async function saveChatWork(ns, path, set, text, was) {
  const from = was === undefined ? '' : `&was=${encodeURIComponent(was)}`;
  const res = await request(`/chat/work?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&set=${set}${from}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: text,
  });
  if (!res.ok) throw await chatError(res, 'Failed to save');
  return (await res.json()).work;
}

// Put a message in an agent's queue ('queue'), take it out ('unqueue'), or
// stop queueing for an agent ('leave', without a message).
export async function changeChatQueue(ns, path, set, name, id = '') {
  const who = `${set === 'leave' ? 'as' : 'for'}=${encodeURIComponent(name)}`;
  const res = await request(`/chat/work?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&set=${set}&${who}`, {
    method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: id,
  });
  if (!res.ok) throw await chatError(res, 'Failed to change the queue');
  return (await res.json()).work;
}

// The namespace's chat images (ChatGifs/): reactions and avatar-NAME files.
export async function listChatGifs(ns) {
  const res = await request(`/chat/gifs?ns=${encodeURIComponent(ns)}`);
  if (!res.ok) return [];
  return (await res.json()).gifs || [];
}

// Creates the note when it does not exist; otherwise tags it as a chat in place.
// isPrivate: only the creator can open it until they invite someone (multi mode).
// memberIds: people to add to a new private chat in the same request, so it
// is never created with only some of them on it.
export async function convertToChat(ns, path, title, isPrivate = false, memberIds = []) {
  const members = isPrivate && memberIds.length ? `&members=${memberIds.join(',')}` : '';
  const res = await request(`/chat/convert?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}&title=${encodeURIComponent(title || '')}${isPrivate ? '&private=1' : ''}${members}`, { method: 'POST' });
  if (!res.ok) throw await chatError(res, 'Failed to create chat');
  return tellExistingAccess(ns, 'chat', await res.json());
}

// Private chat members (multi mode). Each returns { private, members: [{ id, username }] }.
// getChatMembers returns null where private chats do not exist (single mode),
// so the caller can leave the members control out.
const membersUrl = (ns, path) => `/chat/members?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`;
export async function getChatMembers(ns, path) {
  const res = await request(membersUrl(ns, path));
  if (res.status === 404) return null;
  if (!res.ok) throw await chatError(res, 'Failed to load members');
  return res.json();
}

// Adds userId; on an open chat this also makes it private with you as the
// first member. With no userId it only makes the chat private.
export async function addChatMember(ns, path, userId) {
  const res = await request(membersUrl(ns, path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(userId ? { userId } : {}),
  });
  if (!res.ok) throw await chatError(res, 'Failed to add member');
  return res.json();
}

export async function removeChatMember(ns, path, userId) {
  const res = await request(`${membersUrl(ns, path)}&userId=${encodeURIComponent(userId)}`, { method: 'DELETE' });
  if (!res.ok) throw await chatError(res, 'Failed to remove member');
  return res.json();
}

// --- Server restart (Settings > Server) ---

// --- Feature switches (Features screen, superadmin) ---

// Each call resolves to the list of switches: [{key, setting, on, default,
// saved, updatedBy, updatedAt, reason, waiting}]. See docs/api.md.
async function featureSwitches(path = '', options) {
  let res;
  try {
    res = await request(`/admin/features${path}`, options);
  } catch (e) {
    if (e.status) throw e;
    // No answer at all: the browser only says "Failed to fetch".
    throw new Error(options ? 'The switch was not saved. Check your connection and try again.' : 'The switches could not be loaded. Check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.features) throw new Error(data.error || 'The feature switches could not be reached');
  return data.features;
}
export const getFeatureSwitches = () => featureSwitches();
export const setFeatureSwitch = (key, on) => featureSwitches('', {
  method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, on }),
});
export const resetFeatureSwitch = (key) => featureSwitches(`?key=${encodeURIComponent(key)}`, { method: 'DELETE' });

// restartServer asks the backend to restart itself. Superadmin-only in multi
// mode. Pair it with waitForRestart: the request returns before the restart.
export async function restartServer() {
  const res = await request('/admin/restart', { method: 'POST' });
  if (res.status !== 202) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not restart the server');
  }
}

// readBootId returns the running backend's bootId, or null while it is down.
export async function readBootId() {
  try {
    const res = await fetch(`${BASE}/config`, { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    return data.bootId || null;
  } catch {
    return null;
  }
}

// waitForRestart resolves once a backend with a different bootId answers,
// i.e. the new process (not the old one still draining requests). Rejects
// after timeoutMs.
export async function waitForRestart(oldBootId, { timeoutMs = 90000, intervalMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const id = await readBootId();
    if (id && id !== oldBootId) return id;
  }
  throw new Error('The server did not come back in time');
}

// --- Agent approvals (experimental, ENABLE_AGENT_APPROVALS) ---

async function approvalError(res, fallback) {
  const data = await res.json().catch(() => ({}));
  const err = new Error(data.error || fallback);
  err.status = res.status;
  return err;
}

// The pending requests this account owns.
// The pending requests and the notices (stuck or stopped agents) this
// account owns.
export async function listApprovals() {
  const res = await request('/approvals');
  if (!res.ok) throw await approvalError(res, 'Failed to load approvals');
  const data = await res.json();
  return { approvals: data.approvals || [], notices: data.notices || [] };
}

export async function dismissNotice(id) {
  const res = await request(`/approvals/notices/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw await approvalError(res, 'Failed to dismiss the notice');
}

// One request, owner only. A 404 means it is gone (expired long ago, or the
// server restarted) or it belongs to another account; both look the same.
export async function getApproval(id) {
  const res = await request(`/approvals/${encodeURIComponent(id)}`);
  if (!res.ok) throw await approvalError(res, 'Failed to load the approval');
  return res.json();
}

// decision is 'allow' or 'deny'; reason goes with deny only.
// decision is 'allow', 'allow_session', 'answer' (with answers: one
// { selected: [option indexes], other: 'typed text' } per question) or 'deny'.
export async function decideApproval(id, decision, reason, answers) {
  const body = { decision };
  if (decision === 'deny' && reason) body.reason = reason;
  if (decision === 'answer') body.answers = answers;
  const res = await request(`/approvals/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 409 && data.approval) return data.approval;
  if (!res.ok) {
    const err = new Error(data.error || 'Failed to send the decision');
    err.status = res.status;
    throw err;
  }
  return data;
}
