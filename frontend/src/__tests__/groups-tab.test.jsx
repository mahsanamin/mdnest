// @vitest-environment jsdom
// T-073: the Groups tab in plain words; company sign-in (OIDC) group fields
// only when company sign-in is on; Delete group looks like Delete person.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api.js', async (importOriginal) => {
  const real = await importOriginal();
  const stub = (k) => vi.fn(async () => (k === 'adminListGroups' ? [{ id: 1, name: 'design' }] : []));
  return Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? stub(k) : v]));
});
const { GroupsTab, GroupMembers } = await import('../components/AdminPanel.jsx');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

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
});
