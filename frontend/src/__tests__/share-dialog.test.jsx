// @vitest-environment jsdom
// Manage access (T-069, T-070): offer everyone who cannot already open the
// folder, list who reaches it from above, and show the path with one slash.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { shareCandidates } from '../adminDirectory.js';

const users = [
  { id: 1, username: 'root', email: 'root@x', role: 'superadmin' },
  { id: 2, username: 'priya', email: 'priya@x', role: 'admin' },   // admin of engineering only
  { id: 3, username: 'noah', email: 'noah@x', role: 'collaborator' },
  { id: 4, username: 'olivia', email: 'olivia@x', role: 'collaborator' }, // edit on all of marketing
  { id: 5, username: 'mark', email: 'mark@x', role: 'admin' },     // admin of marketing
];
const grants = [{ id: 10, user_id: 4, namespace: 'marketing', path: '/', permission: 'write' }];
const nsAdmins = { marketing: [{ user_id: 5 }], engineering: [{ user_id: 2 }] };

vi.mock('../api.js', () => ({
  adminListUsers: vi.fn(async () => users),
  adminListGrants: vi.fn(async (q) => (q && q.path ? grants.filter((g) => g.namespace === q.namespace && g.path === q.path) : grants)),
  adminListGroups: vi.fn(async () => []),
  adminListGroupMembers: vi.fn(async () => []),
  adminListGroupGrants: vi.fn(async () => []),
  adminListNamespaceAdmins: vi.fn(async (ns) => nsAdmins[ns] || []),
  adminCreateGrant: vi.fn(), adminUpdateGrant: vi.fn(), adminDeleteGrant: vi.fn(),
}));
const { default: ShareDialog } = await import('../components/ShareDialog.jsx');

describe('shareCandidates', () => {
  it('offers everyone without their own access here, admins of other namespaces and superadmins included', () => {
    const r = shareCandidates({ users, grants, nsAdmins, namespace: 'marketing', path: '/Campaigns' });
    expect(r.map((u) => u.username)).toEqual(['noah', 'olivia', 'priya', 'root']);
    // A grant on exactly this folder takes the person off the list.
    const atRoot = shareCandidates({ users, grants, nsAdmins, namespace: 'marketing', path: '/' });
    expect(atRoot.map((u) => u.username)).toEqual(['noah', 'priya', 'root']);
  });
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('ShareDialog', () => {
  it('offers priya, who is admin of another namespace, and does not say admins always have access', async () => {
    await act(async () => { root.render(<ShareDialog namespace="marketing" path="/Campaigns" isSuperAdmin onClose={() => {}} />); });
    await act(async () => {});
    expect(host.textContent).not.toContain('Admins always have full access');
    const options = [...host.querySelectorAll('.share-add-form option')].map((o) => o.textContent);
    expect(options.some((o) => o.startsWith('priya'))).toBe(true);
    expect(options.some((o) => o.startsWith('mark'))).toBe(false);
  });
});
