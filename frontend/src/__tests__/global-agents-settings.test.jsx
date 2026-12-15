// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Settings from '../components/Settings.jsx';
import Agents, { AgentsSettings, Mascot, AgentCalls } from '../agents/Agents.jsx';
import { listAgents } from '../agents/agentsApi.js';

vi.mock('../api.js', async (original) => ({ ...await original(), getWorkspaceStatus: vi.fn(async () => ({})), listTokens: vi.fn(async () => []), getTree: vi.fn(async () => ({ children: [{ type: 'folder', name: 'Projects', children: [{ type: 'folder', name: 'Alpha', children: [] }] }, { type: 'folder', name: 'Shared', children: [] }] })) }));
vi.mock('../agents/agentsApi.js', () => ({ listAgents: vi.fn(), saveAgent: vi.fn(), askAgent: vi.fn(), askSelection: vi.fn() }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  listAgents.mockResolvedValue({ agents: [], runner: { connected: true, clis: ['claude'] }, canManage: false });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

it('renders the real drawings and keeps unknown mascot and state fallbacks', async () => {
  for (const [id, state, expectedId, expectedState] of [['fox', 'thinking', 'fox', 'thinking'], ['octopus', 'answering', 'octopus', 'answering'], ['unknown', 'invalid', 'owl', 'idle']]) {
    await act(async () => root.render(<Mascot id={id} state={state} />));
    const svg = host.querySelector('.agent-mascot svg');
    expect(svg.dataset.mascot).toBe(expectedId);
    expect(svg.dataset.state).toBe(expectedState);
    expect(svg.querySelectorAll('.mn-state')).toHaveLength(4);
    expect(svg.querySelector('title').textContent).toBeTruthy();
  }
});

it('shows forwarded credential names in settings and the catalogue, never values', async () => {
  listAgents.mockResolvedValue({ agents: [], canManage: false, runner: { connected: true, clis: ['claude'], forwardedEnv: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'not-a-credential-name'] } });
  for (const view of [<AgentsSettings ns="notes" />, <Agents ns="notes" onClose={() => {}} />]) {
    await act(async () => root.render(view));
    expect(host.textContent).toContain('uses explicitly forwarded credentials');
    expect(host.textContent).toContain('ANTHROPIC_AUTH_TOKEN, ANTHROPIC_BASE_URL');
    expect(host.textContent).not.toContain('not-a-credential-name');
  }
});

it('shows the full-user-access warning only for an explicitly trusted runner', async () => {
  listAgents.mockResolvedValue({ agents: [], canManage: false, runner: { connected: true, clis: ['claude', 'codex'], trusted: true } });
  for (const view of [<AgentsSettings ns="notes" />, <Agents ns="notes" onClose={() => {}} />]) {
    await act(async () => root.render(view));
    expect(host.textContent).toContain('Trusted runner');
    expect(host.textContent).toContain("runs with this machine's full user access; only turn this on where everyone who can use the agents is trusted");
  }
  listAgents.mockResolvedValue({ agents: [], runner: { connected: true, clis: ['claude'], trusted: false } });
  await act(async () => root.render(<AgentsSettings key="restricted" ns="notes" />));
  expect(host.textContent).not.toContain("this machine's full user access");
});

it('Manual calls show one cue: a copy card for the asker, the chat note for other readers', async () => {
  const agent = { handle: 'NoteGuide', mascot: 'owl', mode: 'manual', runnable: true };
  const message = { id: 'm_q', author: 'alice', text: '@NoteGuide explain this' };
  const chat = { ns: 'notes', path: 'Chats/team.md' };
  await act(async () => root.render(<AgentCalls agents={[agent]} message={message} calls={[{ messageId: 'm_q', handle: 'NoteGuide', state: 'manual', id: '' }]} chat={chat} />));
  expect(host.querySelector('.agent-call')).toBeNull();
  await act(async () => root.render(<AgentCalls agents={[agent]} message={message} calls={[{ messageId: 'm_q', handle: 'NoteGuide', state: 'manual', id: 'one-use-id' }]} chat={chat} />));
  expect(host.querySelector('.agent-call')).not.toBeNull();
  expect(host.textContent).toContain('Copy prompt');
  await act(async () => root.render(<AgentCalls agents={[agent]} message={message} calls={[{ messageId: 'm_q', handle: 'NoteGuide', state: 'completed', id: '' }]} chat={chat} />));
  expect(host.textContent).not.toContain('needs you to copy its prompt');
});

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

it('the knowledge picker opens an agent whose folder is gone, and picks a folder with the keyboard', async () => {
  const { saveAgent } = await import('../agents/agentsApi.js');
  saveAgent.mockResolvedValue({});
  listAgents.mockResolvedValue({ canManage: true, runner: { connected: true, clis: ['claude'] }, agents: [{ path: 'Agents/Expert.md', handle: 'Expert', title: 'Expert', mascot: 'fox', mode: 'manual', knowledge: 'Old/Gone', prompt: 'Help.', memory: '', runnable: true }] });
  await act(async () => root.render(<Agents ns="notes" onClose={() => {}} />));
  await act(async () => host.querySelector('[aria-label="Edit Expert"]').click());
  const input = host.querySelector('input[role="combobox"]');
  expect(input.value).toBe('Old/Gone (missing)');
  expect(host.textContent).toContain('This folder no longer exists');
  const type = async (value) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const key = async (k) => act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
  await act(async () => input.focus());
  expect([...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Whole workspace', 'Old/Gone (missing)', 'Projects', 'Projects/Alpha', 'Shared']);
  await type('alp');
  expect([...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['Projects/Alpha']);
  // Escape closes the list without closing the dialog or changing the value.
  await key('Escape');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  expect(input.value).toBe('Old/Gone (missing)');
  await type('s');
  await key('ArrowDown');
  await key('Enter');
  expect(input.value).toBe('Shared');
  expect(host.textContent).not.toContain('This folder no longer exists');
  await act(async () => host.querySelector('form').requestSubmit());
  expect(saveAgent.mock.calls[0][2]).toContain('knowledge: "Shared"');
});
