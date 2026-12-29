// @vitest-environment jsdom
// T-073: the Groups tab in plain words; company sign-in (OIDC) group fields
// only when company sign-in is on; Delete group looks like Delete person.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

let members = [];
vi.mock('../api.js', async (importOriginal) => {
  const real = await importOriginal();
  const stub = (k) => vi.fn(async () => (k === 'adminListGroups' ? [{ id: 1, name: 'design' }] : k === 'adminListGroupMembers' ? members : []));
  return Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? stub(k) : v]));
});
const { GroupsTab, GroupMembers } = await import('../components/AdminPanel.jsx');
const api = await import('../api.js');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); members = []; });

describe('Groups tab', () => {
  it('explains groups in one plain sentence, with no OIDC words without company sign-in', async () => {
    await act(async () => { root.render(<GroupsTab namespaces={['a']} userProvider="local" />); });
    await act(async () => {});
    const hint = host.querySelector('.admin-hint').textContent;
    expect(hint).toContain('Put people in a group and give the group access once.');
    expect(hint).not.toMatch(/OIDC|IdP|union/);
  });

  it('Delete group is styled like Delete person', async () => {
    await act(async () => { root.render(<GroupsTab namespaces={['a']} userProvider="local" />); });
    await act(async () => {});
    await act(async () => { host.querySelector('.grants-user-header').click(); });
    const del = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Delete group');
    expect(del.className).toBe('admin-action-btn danger');
  });

  it('shows the company sign-in group fields only when company sign-in is on', async () => {
    await act(async () => { root.render(<GroupMembers groupId={1} users={[]} userProvider="local" />); });
    expect(host.textContent).not.toMatch(/OIDC/);
    await act(async () => { root.render(<GroupMembers groupId={1} users={[]} userProvider="sso" />); });
    expect(host.querySelector('input[placeholder*="group ID"]')).not.toBeNull();
  });

  // T-241: the x took a member out at once. A company sign-in group is a
  // member too, and taking it out removes the group's access from everyone in it.
  it('asks before a company sign-in group is taken out of a group', async () => {
    members = [{ oidc_group: 'abc-123', oidc_label: 'Field team' }];
    await act(async () => { root.render(<GroupMembers groupId={1} groupName="design" users={[]} userProvider="sso" />); });
    await act(async () => {});
    const x = host.querySelector('button[aria-label="Remove Field team from design"]');
    await act(async () => { x.click(); });
    await act(async () => {});
    const dialog = document.querySelector('[data-testid="confirm-dialog"]');
    expect(dialog.textContent).toContain('Everyone in the company sign-in group Field team is taken out of design and loses the access that group gives.');
    expect(document.activeElement.textContent).toBe('Cancel');
    expect(api.adminRemoveGroupOIDC).not.toHaveBeenCalled();
    await act(async () => { [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Remove from group').click(); });
    await act(async () => {});
    expect(api.adminRemoveGroupOIDC).toHaveBeenCalledWith(1, 'abc-123');
    expect(document.querySelector('[data-testid="confirm-dialog"]')).toBeNull();
  });
});
