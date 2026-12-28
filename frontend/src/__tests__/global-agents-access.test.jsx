// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { PeopleTab } from '../components/AdminPeople.jsx';
import { buildDirectory } from '../adminDirectory.js';
import { adminDeleteGrant } from '../api.js';

vi.mock('../api.js', async (original) => ({ ...await original(), adminDeleteGrant: vi.fn(async () => ({})) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
afterEach(() => { if (root) act(() => root.unmount()); host?.remove(); vi.clearAllMocks(); });

it('shows an ask-chat grant label and lets an admin revoke that exact grant', async () => {
  const grant = { id: 41, user_id: 2, namespace: 'notes', path: '/Chats/ask-Expert-2.md', permission: 'write', label: 'ask-chat for Expert' };
  const dir = { ...buildDirectory({ users: [{ id: 2, username: 'reader', role: 'collaborator' }], grants: [grant] }), groups: [] };
  const reload = vi.fn(async () => {});
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<PeopleTab isSuperAdmin namespaces={['notes']} userProvider="local" directory={{ dir, reload }} />));
  await act(async () => host.querySelector('[data-testid="adm-person"] [role="button"]').click());
  const row = [...host.querySelectorAll('.grants-item')].find((item) => item.textContent.includes('ask-chat for Expert'));
  expect(row).toBeTruthy();
  expect(row.textContent).toContain('Chats/ask-Expert-2.md');
  await act(async () => row.querySelector('[aria-label="Remove this access"]').click());
  await act(async () => [...document.querySelectorAll('[data-testid="confirm-dialog"] button')].find((b) => b.textContent === 'Remove access').click());
  expect(adminDeleteGrant).toHaveBeenCalledWith(41);
  expect(reload).toHaveBeenCalledOnce();
});
