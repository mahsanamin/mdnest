// @vitest-environment jsdom
// Manage access (T-069, T-070): offer everyone who cannot already open the
// folder, list who reaches it from above, and show the path with one slash.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { shareCandidates, reachesFromAbove } from '../adminDirectory.js';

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

describe('reachesFromAbove', () => {
  it('lists admins and people with access to the namespace or a parent folder', () => {
    const groups = [{ id: 7, name: 'qa' }];
    const r = reachesFromAbove({
      users, nsAdmins, namespace: 'marketing', path: '/Campaigns/2027',
      grants: [...grants,
        { id: 11, user_id: 3, namespace: 'marketing', path: '/Campaigns', permission: 'read' },
        { id: 12, user_id: 3, namespace: 'marketing', path: '/Campaigns/2027', permission: 'write' }, // own row, listed above it
        { id: 13, user_id: 2, namespace: 'marketing', path: '/Brand', permission: 'write' },         // a sibling, no reach
        { id: 14, user_id: 2, namespace: 'engineering', path: '/', permission: 'write' }],
      groups, groupMembers: { 7: [{ user_id: 1 }] }, groupGrants: { 7: [{ namespace: 'marketing', path: '/Campaigns', permission: 'read' }] },
    });
    expect(r.map((a) => [a.user.username, a.label])).toEqual([
      ['mark', 'Admin of marketing'],
      ['noah', 'Can view marketing/Campaigns'],
      ['olivia', 'Can edit everything in marketing'],
      ['root', 'Can view marketing/Campaigns, through the group qa'],
    ]);
  });
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('reachesFromAbove with company sign-in groups', () => {
  it('lists a group whose members come in through company sign-in', () => {
    const r = reachesFromAbove({
      users, nsAdmins: {}, namespace: 'marketing', path: '/Campaigns', grants: [],
      groups: [{ id: 8, name: 'sso-marketing' }], groupMembers: { 8: [{ oidc_group: 'mkt-staff' }] },
      groupGrants: { 8: [{ namespace: 'marketing', path: '/', permission: 'read' }] },
    });
    expect(r).toHaveLength(0);
    expect(r.groups).toEqual([{ name: 'sso-marketing', idp: ['mkt-staff'], label: 'Can view everything in marketing' }]);
  });
});

describe('ShareDialog', () => {
  it('shows who reaches the folder from above, and the path with one slash', async () => {
    await act(async () => { root.render(<ShareDialog namespace="marketing" path="/Campaigns" isSuperAdmin onClose={() => {}} />); });
    await act(async () => {});
    expect(host.querySelector('.share-path').textContent).toBe('marketing/Campaigns');
    expect(host.textContent).not.toContain('No one has specific access');
    const above = [...host.querySelectorAll('.share-above-row')].map((r) => r.textContent);
    expect(above).toEqual(['markAdmin of marketing', 'oliviaCan edit everything in marketing']);
  });

  it('offers priya, who is admin of another namespace, and does not say admins always have access', async () => {
    await act(async () => { root.render(<ShareDialog namespace="marketing" path="/Campaigns" isSuperAdmin onClose={() => {}} />); });
    await act(async () => {});
    expect(host.textContent).not.toContain('Admins always have full access');
    const options = [...host.querySelectorAll('.share-add-form option')].map((o) => o.textContent);
    expect(options.some((o) => o.startsWith('priya'))).toBe(true);
    expect(options.some((o) => o.startsWith('mark'))).toBe(false);
  });

  it('a namespace admin, who cannot read groups, is not told that no one has access', async () => {
    await act(async () => { root.render(<ShareDialog namespace="engineering" path="/Specs" onClose={() => {}} />); });
    await act(async () => {});
    expect(host.textContent).not.toContain('No one has access to this folder yet');
    expect(host.querySelector('[data-testid="share-incomplete"]').textContent).toContain('only a superadmin can see');
  });
});
