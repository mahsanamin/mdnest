// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import Settings from '../components/Settings.jsx';
import Agents, { AgentsSettings, Mascot, AgentCalls } from '../agents/Agents.jsx';
import { listAgents } from '../agents/agentsApi.js';

vi.mock('../api.js', async (original) => ({ ...await original(), getWorkspaceStatus: vi.fn(async () => ({})), listTokens: vi.fn(async () => []), getTree: vi.fn(async () => ({ children: [{ type: 'folder', name: 'Projects', children: [{ type: 'folder', name: 'Alpha', children: [] }, { type: 'file', name: 'a.md' }] }, { type: 'folder', name: 'Shared', children: [] }] })) }));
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
  listAgents.mockResolvedValue({ agents: [], canManage: true, runner: { connected: true, clis: ['claude'], forwardedEnv: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'not-a-credential-name'] } });
  for (const view of [<AgentsSettings ns="notes" />, <Agents ns="notes" onClose={() => {}} />]) {
    await act(async () => root.render(view));
    expect(host.textContent).toContain('uses these credentials from its environment');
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
  listAgents.mockResolvedValue({ agents: [], runner: { connected: true, clis: ['claude'] }, canManage: true });
  await act(async () => root.render(<AgentsSettings ns="team notes" serverAlias="work" />));
  expect(host.textContent).toContain('Connected. Ready: claude.');
  expect(host.textContent).toContain("mdnest agent serve '@work/team notes'");
  expect(host.textContent).toContain("mdnest agent install-service '@work/team notes'");
  expect(host.textContent).toContain('Codex is unavailable');
  expect(listAgents).toHaveBeenCalledWith('team notes');
});

const openDen = async (agents, ns = 'bigproject') => {
  listAgents.mockResolvedValue({ canManage: true, runner: { connected: true, clis: ['claude'] }, agents });
  await act(async () => root.render(<Agents ns={ns} onClose={() => {}} />));
  const label = agents.length ? 'Edit' : 'Create agent';
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === label).click());
  return host.querySelector('input[role="combobox"]');
};
const expert = (knowledge) => ({ path: 'Agents/Expert.md', handle: 'Expert', title: 'Expert', mascot: 'fox', mode: 'manual', knowledge, prompt: 'Help.', memory: '', runnable: true });
const type = (input, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const key = (input, k) => act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })));
const rows = () => [...host.querySelectorAll('[role="listbox"] li')].map((o) => o.textContent);
const chips = () => [...host.querySelectorAll('.agents-knowledge-picked li span')].map((o) => o.textContent);
const saveButton = () => host.querySelector('form footer .agents-primary');
const everyFolder = ['Projects 1 note', 'Projects/Alpha 0 notes', 'Shared 0 notes'];

it('a new agent cannot be saved until a knowledge folder is picked', async () => {
  const { saveAgent } = await import('../agents/agentsApi.js');
  saveAgent.mockResolvedValue({});
  const input = await openDen([]);
  expect(saveButton().disabled).toBe(true);
  expect(host.textContent).toContain('Pick at least one knowledge folder to save.');
  expect(host.textContent).not.toContain('Whole workspace');
  expect(host.querySelector('#agents-knowledge-help').textContent).toContain('It only uses notes the person asking can read.');
  // The list opens on focus, before typing. Enter alone never picks.
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  await act(async () => input.focus());
  expect(rows()).toEqual(everyFolder);
  expect(input.placeholder).toBe('Search folders in bigproject');
  await key(input, 'Enter');
  expect(chips()).toEqual([]);
  // Closed with Escape while still focused, a click opens it again.
  await key(input, 'Escape');
  expect(host.querySelector('[role="listbox"]')).toBeNull();
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => input.click());
  expect(rows()).toEqual(everyFolder);
  await key(input, 'ArrowDown'); await key(input, 'Enter');
  expect(chips()).toEqual(['Projects']);
  expect(saveButton().disabled).toBe(false);
  expect(host.textContent).not.toContain('Pick at least one knowledge folder');
  await act(async () => host.querySelector('[aria-label="Remove Projects"]').click());
  expect(saveButton().disabled).toBe(true);
  expect(document.activeElement).toBe(input);
});

it('an agent saved without a folder opens with nothing picked and cannot be saved as it is', async () => {
  await openDen([{ ...expert(''), runnable: false, whyNot: 'choose a knowledge folder' }]);
  expect(chips()).toEqual([]);
  expect(saveButton().disabled).toBe(true);
});

it('several folders show as chips, a missing one is marked, and the search adds another', async () => {
  const { saveAgent } = await import('../agents/agentsApi.js');
  saveAgent.mockResolvedValue({});
  const input = await openDen([expert('Old/Gone // Projects/Alpha')]);
  expect(chips()).toEqual(['Old/Gone (missing)', 'Projects/Alpha']);
  expect(host.textContent).toContain('A missing folder is skipped.');
  await act(async () => input.focus());
  expect(rows()).toEqual(['Projects 1 note', 'Shared 0 notes']);
  await type(input, 'shar');
  expect(rows()).toEqual(['Shared 0 notes']);
  await key(input, 'Enter');
  expect(chips()).toEqual(['Old/Gone (missing)', 'Projects/Alpha', 'Shared']);
  // A parent takes the place of the folder inside it, and says so.
  await type(input, 'projects'); await key(input, 'Enter');
  expect(chips()).toEqual(['Old/Gone (missing)', 'Shared', 'Projects']);
  expect(host.textContent).toContain('Projects already includes Projects/Alpha.');
  await act(async () => host.querySelector('form').requestSubmit());
  expect(saveAgent.mock.calls[0][2]).toContain('knowledge: "Old/Gone // Shared // Projects"');
});

it('the knowledge picker says when a workspace has no folders, and when they could not be loaded', async () => {
  const { getTree } = await import('../api.js');
  getTree.mockResolvedValueOnce({ children: [{ type: 'file', name: 'readme.md' }] });
  let input = await openDen([], 'empty');
  await act(async () => input.focus());
  expect(rows()).toEqual(['This workspace has no folders yet. Put its notes in a folder first: an agent only reads from folders.']);
  expect(saveButton().disabled).toBe(true);
  act(() => root.unmount()); root = createRoot(host);
  getTree.mockRejectedValueOnce(new Error('offline'));
  input = await openDen([expert('Shared')], 'offline');
  await act(async () => input.focus());
  expect(rows()).toEqual(['Could not load the folders.']);
  expect(chips()).toEqual(['Shared']);
});

it('a large folder gets a warning with its note count and can still be saved', async () => {
  const { getTree } = await import('../api.js');
  getTree.mockResolvedValueOnce({ children: [{ type: 'folder', name: 'Archive', children: Array.from({ length: 1240 }, (_, i) => ({ type: 'file', name: `n${i}.md` })) }] });
  const input = await openDen([]);
  await act(async () => input.focus());
  expect(rows()).toEqual(['Archive 1,240 notes']);
  expect(host.querySelector('[data-testid="agents-knowledge-size"]')).toBeNull();
  await key(input, 'ArrowDown'); await key(input, 'Enter');
  expect(host.querySelector('[data-testid="agents-knowledge-size"]').textContent).toContain('This folder holds 1,240 notes.');
  expect(saveButton().disabled).toBe(false);
});

it('a normal user sees only whether agents can be used, not the server setup (T-101)', async () => {
  listAgents.mockResolvedValue({ agents: [], runner: { connected: false }, canManage: false });
  await act(async () => root.render(<AgentsSettings ns="notes" serverAlias="work" />));
  expect(host.textContent).toContain('Agents cannot answer in this workspace yet');
  expect(host.textContent).toContain('A workspace admin connects the runner');
  for (const word of ['launchd', 'systemd', 'HOME', 'install-service', 'Node 22']) expect(host.textContent).not.toContain(word);
  listAgents.mockResolvedValue({ agents: [], runner: { connected: true, clis: ['claude'] }, canManage: false });
  await act(async () => root.render(<AgentsSettings key="on" ns="notes" serverAlias="work" />));
  expect(host.textContent).toContain('Agents can answer in this workspace');
});

it('an admin sees the runner setup as numbered steps with boxed commands (T-101)', async () => {
  listAgents.mockResolvedValue({ agents: [], runner: { connected: false }, canManage: true });
  await act(async () => root.render(<AgentsSettings ns="notes" serverAlias="work" />));
  const steps = [...host.querySelectorAll('.settings-step .step-num')].map((n) => n.textContent);
  expect(steps).toEqual(['1', '2', '3']);
  const boxes = [...host.querySelectorAll('.settings-code code, .settings-code pre')].map((n) => n.textContent);
  expect(boxes.some((t) => t.includes('mdnest agent serve @work/notes'))).toBe(true);
  expect(boxes.some((t) => t.includes('mdnest agent install-service @work/notes'))).toBe(true);
});
