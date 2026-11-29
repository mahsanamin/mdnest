// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Settings from '../components/Settings.jsx';
import { AgentsSettings } from '../agents/Agents.jsx';
import { listAgents } from '../agents/agentsApi.js';

vi.mock('../api.js', async (original) => ({ ...await original(), getWorkspaceStatus: vi.fn(async () => ({})), listTokens: vi.fn(async () => []) }));
vi.mock('../agents/agentsApi.js', () => ({ listAgents: vi.fn(), saveAgent: vi.fn(), askAgent: vi.fn(), askSelection: vi.fn() }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  listAgents.mockResolvedValue({ agents: [], runner: { connected: true, clis: ['claude'] }, canManage: false });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

it('hides agent settings and does no agent fetch when the feature is off', async () => {
  await act(async () => root.render(<Settings namespace="notes" agents={{ enabled: false }} onClose={() => {}} />));
  expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Agents')).toBe(false);
  expect(listAgents).not.toHaveBeenCalled();
  await act(async () => root.render(<Settings namespace="notes" agents={{ enabled: true }} onClose={() => {}} />));
  expect([...host.querySelectorAll('button')].some((button) => button.textContent === 'Agents')).toBe(true);
  expect(listAgents).not.toHaveBeenCalled();
});
it('shows the current runner status and pasteable commands without any credentials', async () => {
  await act(async () => root.render(<AgentsSettings ns="team notes" serverAlias="work" />));
  expect(host.textContent).toContain('Connected. Ready: claude.');
  expect(host.textContent).toContain("mdnest agent serve '@work/team notes'");
  expect(host.textContent).toContain("mdnest agent install-service '@work/team notes'");
  expect(host.textContent).toContain('Codex is unavailable');
  expect(listAgents).toHaveBeenCalledWith('team notes');
});
