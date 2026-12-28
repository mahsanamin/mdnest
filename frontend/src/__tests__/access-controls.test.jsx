// @vitest-environment jsdom
// T-217: one click on "Can edit" changed it to "Can view", and one click on the
// x removed the access. Both are the same in all four places that list access:
// a person, a namespace (people and groups), a group, and Manage access.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { buildDirectory } from '../adminDirectory.js';

const users = [{ id: 2, username: 'felix', email: 'felix@x', role: 'collaborator' }];
const grants = [{ id: 41, user_id: 2, username: 'felix', namespace: 'shop', path: '/Garden', permission: 'write' }];
const groups = [{ id: 7, name: 'gardeners' }];
const groupGrants = [{ id: 51, group_id: 7, namespace: 'shop', path: '/', permission: 'write' }];
vi.mock('../api.js', async (original) => ({
  ...Object.fromEntries(Object.entries(await original()).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => []) : v])),
  adminListUsers: vi.fn(async () => users),
  adminListGrants: vi.fn(async () => grants),
  adminListGroups: vi.fn(async () => groups),
  adminListGroupGrants: vi.fn(async () => groupGrants),
}));
const api = await import('../api.js');
const { PeopleTab, NamespacesTab } = await import('../components/AdminPeople.jsx');
const { GroupsTab } = await import('../components/AdminPanel.jsx');
const { default: ShareDialog } = await import('../components/ShareDialog.jsx');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

const directory = { dir: { ...buildDirectory({ users, grants, groups, groupMembers: {}, groupGrants: { 7: groupGrants }, nsAdmins: {} }), groups }, reload: vi.fn(async () => {}) };
const show = async (el, open) => {
  await act(async () => root.render(el));
  await act(async () => {});
  const head = open && host.querySelector(open);
  if (head && head.getAttribute('aria-expanded') !== 'true') await act(async () => head.click());
  await act(async () => {});
};
const places = [
  ['a person', <PeopleTab isSuperAdmin namespaces={['shop']} directory={directory} />, '[data-testid="adm-person"] [role="button"]', '[aria-label="Remove this access"]', 'felix loses “Can edit” on shop/Garden.', ['adminUpdateGrant', 'adminDeleteGrant', 41]],
  ['a namespace, its people', <NamespacesTab isSuperAdmin namespaces={['shop']} directory={directory} />, '[data-testid="adm-namespace"] [role="button"]', '[aria-label="Remove direct access"]', 'felix loses “Can edit” on shop/Garden.', ['adminUpdateGrant', 'adminDeleteGrant', 41]],
  ['a namespace, its groups', <NamespacesTab isSuperAdmin namespaces={['shop']} directory={directory} />, '[data-testid="adm-namespace"] [role="button"]', '[aria-label="Remove this group\'s access"]', 'The group gardeners loses “Can edit” on everything in shop.', ['adminUpdateGroupGrant', 'adminDeleteGroupGrant', 51]],
  ['a group', <GroupsTab namespaces={['shop']} userProvider="local" />, '.grants-user-header', '[aria-label="Remove this group\'s access"]', 'The group gardeners loses “Can edit” on everything in shop.', ['adminUpdateGroupGrant', 'adminDeleteGroupGrant', 51]],
  ['Manage access', <ShareDialog namespace="shop" path="/Garden" isSuperAdmin onClose={() => {}} />, '', '[aria-label="Remove access"]', 'felix loses “Can edit” on shop/Garden.', ['adminUpdateGrant', 'adminDeleteGrant', 41]],
];
const dialog = () => document.querySelector('[data-testid="confirm-dialog"]');
const press = (label) => act(async () => [...dialog().querySelectorAll('button')].find((b) => b.textContent === label).click());

describe.each(places)('access of %s', (_name, el, open, x, line, [update, del, id]) => {
  it('is a list to choose from', async () => {
    await show(el, open);
    const pick = host.querySelector(x).parentElement.querySelector('select');
    expect(pick.value).toBe('write');
    expect([...pick.options].map((o) => o.textContent)).toEqual(['Can edit', 'Can view']);
    expect(pick.getAttribute('aria-label')).toMatch(/^Access of (felix|gardeners)$/);
    await act(async () => pick.click());
    expect(api[update]).not.toHaveBeenCalled();
    await act(async () => { pick.value = 'read'; pick.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(api[update]).toHaveBeenCalledExactlyOnceWith(id, 'read');
  });

  it('asks before it is removed, with Cancel selected', async () => {
    await show(el, open);
    await act(async () => host.querySelector(x).click());
    expect(api[del]).not.toHaveBeenCalled();
    expect(dialog().textContent).toContain(line);
    expect(document.activeElement.textContent).toBe('Cancel');
    await press('Cancel');
    expect(dialog()).toBeNull();
    expect(api[del]).not.toHaveBeenCalled();

    await act(async () => host.querySelector(x).click());
    await press('Remove access');
    expect(api[del]).toHaveBeenCalledExactlyOnceWith(id);
    expect(dialog()).toBeNull();
  });
});

it('says in the question itself why the access could not be removed', async () => {
  api.adminDeleteGrant.mockRejectedValueOnce(new Error('no connection'));
  await show(<ShareDialog namespace="shop" path="/Garden" isSuperAdmin onClose={() => {}} />);
  await act(async () => host.querySelector('[aria-label="Remove access"]').click());
  await press('Remove access');
  expect(dialog().querySelector('[role="alert"]').textContent).toBe('no connection');
});
