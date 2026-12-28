// Pure helpers for the admin panel's People and Namespaces views. The server
// keeps access in four places: a user's own grants, groups (members plus the
// group's grants), namespace admins, and the role. The panel used to show each
// in its own tab, so answering "what can alex reach?" meant visiting three of
// them. buildDirectory joins them once, per person and per namespace.
//
// No React here, so it is unit-tested on its own.

const RANK = { read: 1, write: 2 };

// The stronger of two permissions ('write' beats 'read').
export function strongerPermission(a, b) {
  return (RANK[b] || 0) > (RANK[a] || 0) ? b : a;
}

export function pathLabel(path) {
  return !path || path === '/' ? 'everything' : path;
}

// One row per (namespace, path) a user can reach, with every reason they can
// reach it. via items: {kind:'direct'} | {kind:'group', name} | {kind:'admin'}.
function addAccess(map, namespace, path, permission, via) {
  const key = `${namespace}\u0000${path || '/'}`;
  const row = map.get(key) || { namespace, path: path || '/', permission: null, via: [] };
  row.permission = row.permission ? strongerPermission(row.permission, permission) : permission;
  row.via.push(via);
  map.set(key, row);
}

function sortAccess(rows) {
  return rows.sort((a, b) => a.namespace.localeCompare(b.namespace) || a.path.localeCompare(b.path));
}

// users:        [{id, username, email, role}]
// grants:       [{id, user_id, namespace, path, permission}]       (direct)
// groups:       [{id, name, description}]
// groupMembers: {[groupId]: [{user_id?, username?, oidc_group?}]}
// groupGrants:  {[groupId]: [{id, namespace, path, permission}]}
// nsAdmins:     {[namespace]: [{user_id}]}
export function buildDirectory({ users = [], grants = [], groups = [], groupMembers = {}, groupGrants = {}, nsAdmins = {} }) {
  const groupsByUser = new Map();
  for (const g of groups) {
    for (const m of groupMembers[g.id] || []) {
      if (m.user_id == null) continue;
      if (!groupsByUser.has(m.user_id)) groupsByUser.set(m.user_id, []);
      groupsByUser.get(m.user_id).push(g);
    }
  }
  const adminOfByUser = new Map();
  for (const [ns, rows] of Object.entries(nsAdmins)) {
    for (const a of rows || []) {
      if (!adminOfByUser.has(a.user_id)) adminOfByUser.set(a.user_id, []);
      adminOfByUser.get(a.user_id).push(ns);
    }
  }

  const people = users.map((u) => {
    const direct = grants.filter((g) => g.user_id === u.id);
    const memberOf = groupsByUser.get(u.id) || [];
    const adminOf = (adminOfByUser.get(u.id) || []).slice().sort();
    const access = new Map();
    for (const g of direct) addAccess(access, g.namespace, g.path, g.permission, { kind: 'direct' });
    for (const grp of memberOf) {
      for (const g of groupGrants[grp.id] || []) addAccess(access, g.namespace, g.path, g.permission, { kind: 'group', name: grp.name });
    }
    // A namespace admin reaches the whole namespace they administer.
    for (const ns of adminOf) addAccess(access, ns, '/', 'write', { kind: 'admin' });
    return { user: u, direct, groups: memberOf, adminOf, access: sortAccess([...access.values()]) };
  });

  return { people, byNamespace: (ns) => namespaceAccess(people, groups, groupGrants, nsAdmins, ns) };
}

// Everyone who can reach one namespace, and every group with access to it.
function namespaceAccess(people, groups, groupGrants, nsAdmins, ns) {
  const admins = new Set((nsAdmins[ns] || []).map((a) => a.user_id));
  const members = [];
  for (const p of people) {
    const rows = p.access.filter((r) => r.namespace === ns);
    if (rows.length === 0 && !admins.has(p.user.id)) continue;
    members.push({ person: p, rows, isAdmin: admins.has(p.user.id) });
  }
  members.sort((a, b) => (b.isAdmin - a.isAdmin) || name(a.person.user).localeCompare(name(b.person.user)));
  const groupRows = [];
  for (const g of groups) {
    for (const gr of groupGrants[g.id] || []) if (gr.namespace === ns) groupRows.push({ group: g, grant: gr });
  }
  return { members, groups: groupRows };
}

export function name(u) {
  return u.username || u.email || `user #${u.id}`;
}

// How a person's access reads in one short line: "Direct", "qa-team",
// "Admin", "Direct, qa-team".
export function viaLabel(via) {
  const seen = [];
  for (const v of via) {
    const label = v.kind === 'direct' ? 'Direct' : v.kind === 'admin' ? 'Admin' : v.name;
    if (!seen.includes(label)) seen.push(label);
  }
  return seen.join(', ');
}

// The one-line summary on a person's card.
export function accessSummary(person) {
  const spaces = new Set(person.access.map((r) => r.namespace)).size;
  const parts = [];
  if (person.groups.length) parts.push(`${person.groups.length} group${person.groups.length === 1 ? '' : 's'}`);
  if (spaces) parts.push(`${spaces} namespace${spaces === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

// Free-text filter over name, email and group names.
export function matchesPerson(person, query) {
  const q = (query || '').trim().toLowerCase();
  if (!q) return true;
  const hay = [person.user.username, person.user.email, ...person.groups.map((g) => g.name)].join(' ').toLowerCase();
  return hay.includes(q);
}

// The "Give access" picker on a namespace card lists every person, which on a
// big SSO install is everyone who has signed in. pickerChoices narrows it with
// the same filter as the People tab, and always keeps the current selection,
// or the <select> would show a different person than the one it submits.
export function pickerChoices(people, groups, query, selected) {
  const q = (query || '').trim().toLowerCase();
  const keep = (key) => key === selected;
  return {
    people: people.filter((p) => keep(`u:${p.user.id}`) || matchesPerson(p, q)),
    groups: groups.filter((g) => keep(`g:${g.id}`) || !q || (g.name || '').toLowerCase().includes(q)),
  };
}

// A person's name in a picker. The email is added when there is a separate
// username, so two people with the same name can be told apart.
export function pickerLabel(u) {
  return u.username && u.email && u.username !== u.email ? `${u.username} (${u.email})` : name(u);
}

// Where a namespace's git backup comes from, for its card in the Namespaces
// tab. workspaces: the admin workspace list (one row per namespace that has a
// git config); connections: the saved git connections (the API calls them
// workspace groups), each with base_url and, for the deployment's default
// connection, implicit_namespaces.
//   {kind:'connection', ws, connection, repo}  mirrors to <base>/<ns>.git
//   {kind:'own', ws, repo}                      mirrors to its own repository
//   {kind:'default', connection, repo}          the deployment's default remote
//   {kind:'none'}
export function gitBackupFor(ns, workspaces = [], connections = []) {
  const base = (c) => (c?.base_url || '').replace(/\/+$/, '');
  const ws = workspaces.find((w) => w.namespace === ns && !w.is_personal);
  if (ws && ws.group_id != null) {
    const connection = connections.find((c) => c.id === ws.group_id) || { id: ws.group_id, name: ws.group_name || 'connection' };
    return { kind: 'connection', ws, connection, repo: `${base(connection)}/${ns}.git` };
  }
  if (ws) return { kind: 'own', ws, repo: ws.remote_url };
  const def = connections.find((c) => (c.implicit_namespaces || []).includes(ns));
  if (def) return { kind: 'default', connection: def, repo: `${base(def)}/${ns}.git` };
  return { kind: 'none' };
}

// The Git backup of a person's personal namespace (set up by them in Settings),
// for their card in the People tab, or null. Only the personal row counts: a
// team namespace never has an owner, but match is_personal so it never could.
export function personalBackupOf(userId, workspaces = []) {
  return workspaces.find((w) => w.is_personal && w.owner_id === userId) || null;
}

// Manage access on one folder (ShareDialog). `path` is the folder ("/" for the
// whole namespace); `grants` are every direct grant the caller can see.

// Everyone who can be given their own access to this folder: all accounts
// except those with a grant on exactly this path and the admins of this
// namespace (who can open all of it already). A superadmin or an admin of
// another namespace has no access here until given some, so they are offered.
export function shareCandidates({ users = [], grants = [], nsAdmins = {}, namespace, path }) {
  const p = normFolder(path);
  const admins = new Set((nsAdmins[namespace] || []).map((a) => a.user_id));
  const here = new Set(grants.filter((g) => g.namespace === namespace && normFolder(g.path) === p).map((g) => g.user_id));
  return users.filter((u) => !admins.has(u.id) && !here.has(u.id))
    .sort((a, b) => name(a).localeCompare(name(b)));
}

function normFolder(path) {
  const s = '/' + String(path || '').replace(/^\/+|\/+$/g, '');
  return s;
}

function covers(outer, inner) {
  return outer === '/' || inner === outer || inner.startsWith(outer + '/');
}

// Everyone who can already open this folder without a grant on exactly this
// path: the namespace's admins, and people with access to the namespace or a
// parent folder, directly or through a group. One line per person, with the
// strongest reason (admin first, then edit before view, then the widest path).
export function reachesFromAbove({ users = [], grants = [], nsAdmins = {}, groups = [], groupMembers = {}, groupGrants = {}, namespace, path }) {
  const p = normFolder(path);
  const admins = new Set((nsAdmins[namespace] || []).map((a) => a.user_id));
  const reasons = new Map();
  const groupRows = [];
  const add = (userId, r) => { if (!reasons.has(userId)) reasons.set(userId, []); reasons.get(userId).push(r); };
  for (const g of grants) {
    if (g.namespace !== namespace) continue;
    const gp = normFolder(g.path);
    if (gp !== p && covers(gp, p)) add(g.user_id, { permission: g.permission, path: gp });
  }
  for (const grp of groups) {
    const rows = (groupGrants[grp.id] || []).filter((g) => g.namespace === namespace && covers(normFolder(g.path), p));
    if (!rows.length) continue;
    for (const m of groupMembers[grp.id] || []) {
      if (m.user_id == null) continue;
      for (const g of rows) add(m.user_id, { permission: g.permission, path: normFolder(g.path), group: grp.name });
    }
    // Members who come in through a company sign-in group have no account
    // here until they sign in, so the group itself is listed.
    const idp = (groupMembers[grp.id] || []).filter((m) => m.oidc_group).map((m) => m.oidc_group);
    if (idp.length) groupRows.push({ group: grp, idp, ...describeBest(rows.map((g) => ({ permission: g.permission, path: normFolder(g.path) })), namespace, p) });
  }
  const out = [];
  for (const u of users) {
    let label = null;
    if (admins.has(u.id)) {
      label = `Admin of ${namespace}`;
    } else if (reasons.has(u.id)) {
      const { label: l, best } = describeBest(reasons.get(u.id), namespace, p);
      label = `${l}${best.group ? `, through the group ${best.group}` : ''}`;
    }
    if (label) out.push({ user: u, label, admin: admins.has(u.id) });
  }
  out.sort((a, b) => (b.admin - a.admin) || name(a.user).localeCompare(name(b.user)));
  // Callers that only need people read the array; groups ride along.
  out.groups = groupRows.map((g) => ({ name: g.group.name, idp: g.idp, label: g.label }));
  return out;
}

// The strongest of several reasons, as "Can edit everything in marketing".
function describeBest(reasons, namespace, p) {
  const best = reasons.slice().sort((a, b) =>
    (RANK[b.permission] - RANK[a.permission]) || (a.path.length - b.path.length) || (a.group ? 1 : 0) - (b.group ? 1 : 0))[0];
  const verb = best.permission === 'write' ? 'Can edit' : 'Can view';
  const where = best.path === '/' ? `everything in ${namespace}` : best.path === p ? 'this folder' : namespace + best.path;
  return { label: `${verb} ${where}`, best };
}
