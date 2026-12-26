// @vitest-environment jsdom
// The admin forms share one look: fields in .adm-fields, one main button and
// a plain Cancel beside it in .adm-invite-actions (T-072 Reset password,
// T-078 Add person).
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

vi.mock('../api.js', async (importOriginal) => {
  const real = await importOriginal();
  return Object.fromEntries(Object.entries(real).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => []) : v]));
});
const { ResetPasswordModal, InviteForm, PeopleTab } = await import('../components/AdminPeople.jsx');
const { buildDirectory } = await import('../adminDirectory.js');

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe('Reset password', () => {
  it('uses the Add person form look: labelled fields, a main button and a plain Cancel', async () => {
    await act(async () => { root.render(<ResetPasswordModal user={{ id: 4, username: 'noah' }} onClose={() => {}} onDone={() => {}} />); });
    const form = host.querySelector('form');
    expect(form.classList.contains('adm-form')).toBe(true);
    const inputs = form.querySelectorAll('.adm-fields input[type=password]');
    expect(inputs).toHaveLength(2);
    for (const i of inputs) expect(i.getAttribute('aria-label')).toBeTruthy();
    const buttons = [...form.querySelectorAll('.adm-invite-actions button')];
    expect(buttons.map((b) => [b.textContent, b.className])).toEqual([['Cancel', 'adm-plain'], ['Reset password', '']]);
    expect(host.querySelector('[style]')).toBeNull();
  });
});

describe('Add person', () => {
  it('has one main Add person button with a plain Cancel beside it', async () => {
    const onCancel = vi.fn();
    await act(async () => { root.render(<InviteForm isSuperAdmin namespaces={[]} groups={[]} onDone={() => {}} onCancel={onCancel} />); });
    const buttons = [...host.querySelectorAll('.adm-invite-actions button')];
    expect(buttons.map((b) => [b.textContent, b.className])).toEqual([['Cancel', 'adm-plain'], ['Add person', '']]);
    await act(async () => { buttons[0].click(); });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('People intro', () => {
  const directory = () => ({ dir: { ...buildDirectory({ users: [{ id: 1, username: 'noah', role: 'collaborator' }] }), groups: [] }, error: '', reload: async () => {} });
  it('advises groups only to someone who can manage groups (a superadmin)', async () => {
    await act(async () => { root.render(<PeopleTab isSuperAdmin={false} namespaces={['engineering']} directory={directory()} />); });
    expect(host.querySelector('.adm-intro').textContent).not.toMatch(/group/i);
    await act(async () => { root.render(<PeopleTab isSuperAdmin namespaces={['engineering']} directory={directory()} />); });
    expect(host.querySelector('.adm-intro').textContent).toMatch(/through a group/);
  });
});
