// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { getChat, saveChatAgentRole } from '../api.js';
import { listAgents } from '../agents/agentsApi.js';

vi.mock('../api.js', async (original) => ({ ...await original(), getChat: vi.fn(), saveChatAgentRole: vi.fn() }));
vi.mock('../agents/agentsApi.js', () => ({ listAgents: vi.fn() }));
const { ChatAgentPanel } = await import('../components/ChatView.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root, roles, messages;
const den = [
  { handle: 'NoteGuide', title: 'Note guide', mascot: 'owl', mode: 'manual', runnable: true, prompt: 'Explain the notes.\nCite them.', job: 'helper' },
  { handle: 'Planner', title: 'Planner', mascot: 'fox', mode: 'login', runnable: true, prompt: 'Plans the work.', job: 'coordinator', status: { state: 'busy', answering: 'next steps', queued: 0 } },
  { handle: 'Offline', title: 'Offline', mascot: 'bat', mode: 'login', runnable: false, whyNot: 'no runner connected', prompt: 'x' },
];
beforeEach(() => {
  vi.useFakeTimers();
  roles = {};
  messages = [];
  getChat.mockImplementation(async (_ns, _path, after) => ({ agents: { ...roles }, prompts: {}, messages: after === 0 ? messages : [] }));
  listAgents.mockResolvedValue({ agents: den });
  saveChatAgentRole.mockImplementation(async (_ns, _path, name, role) => { roles[name] = role; });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.clearAllMocks(); });
const render = (props = {}) => act(async () => root.render(<ChatAgentPanel chat={{ ns: 'notes', path: 'team.md', title: 'Team' }} serverAlias="local" onClose={() => {}}
  AgentMascot={({ id }) => <svg data-mascot={id} />} agentsEnabled {...props} />));
const text = () => host.textContent;
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);

it('is titled Agents and never says Global', async () => {
  await render({ workspaceAgents: den });
  expect(host.querySelector('.chat-agent-head strong').textContent).toBe('Agents');
  expect(text()).not.toMatch(/global/i);
});

it('lists who takes part in this chat, with status and their job in one line', async () => {
  roles.codxu = 'Review the API pull requests and flag anything touching auth. Then do more.';
  messages = [{ author: 'Planner', meta: { globalAgent: 'Planner' }, text: 'hi' }, { author: 'ahsan', text: 'hello' }];
  await render({ workspaceAgents: den });
  const part = host.querySelector('[data-testid=chat-agents-here]');
  expect(part.textContent).toContain('In this chat');
  expect(getChat).toHaveBeenCalledWith('notes', 'team.md', 0);
  const rows = [...part.querySelectorAll('[data-testid=chat-agent-row]')];
  expect(rows.map((r) => r.dataset.name)).toEqual(['Planner', 'codxu']);
  expect(rows[0].textContent).toContain('Workspace agent');
  expect(rows[0].textContent).toContain('Busy');
  expect(rows[0].textContent).toContain('Plans the work.');
  expect(rows[0].querySelector('svg[data-mascot="fox"]')).not.toBeNull();
  expect(rows[1].textContent).toContain('Your session');
  expect(rows[1].textContent).toContain('Review the API pull requests and flag anything touching auth.');
  expect(rows[1].textContent).not.toContain('Then do more.');
});

it('loads the catalogue when Agents is on but the room snapshot has not landed yet', async () => {
  // Let the lazy import finish; fake timers would otherwise hold its loader.
  vi.useRealTimers();
  await render({ workspaceAgents: [], agentsEnabled: true });
  await vi.waitFor(() => expect(listAgents).toHaveBeenCalledWith('notes'));
  await vi.waitFor(() => expect(host.querySelectorAll('[data-testid=chat-den-agent]')).toHaveLength(den.length));
});

it('does no catalogue work when Agents is off', async () => {
  await render({ workspaceAgents: [], agentsEnabled: false });
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(listAgents).not.toHaveBeenCalled();
  expect(host.textContent).toContain('No workspace agents here');
});

it('refreshes live workspace status while the panel stays open', async () => {
  messages = [{ author: 'Planner', meta: { globalAgent: 'Planner' }, text: 'hi' }];
  await render({ workspaceAgents: den });
  const row = host.querySelector('[data-testid=chat-agent-row][data-name=Planner]');
  expect(row.textContent).toContain('Busy');
  listAgents.mockResolvedValue({ agents: den.map((a) => a.handle === 'Planner' ? { ...a, status: { state: 'ready', queued: 0, lastAnswer: '2026-11-30T10:00:00Z' } } : a) });
  await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
  expect(listAgents).toHaveBeenCalledWith('notes');
  expect(host.querySelector('[data-testid=chat-agent-row][data-name=Planner]').textContent).toContain('Ready');
});

it('a mentioned Manual agent shows as needing a pasted prompt only until it answers', async () => {
  messages = [{ author: 'ahsan', text: '@NoteGuide explain' }];
  await render({ workspaceAgents: den });
  const row = host.querySelector('[data-testid=chat-agent-row][data-name=NoteGuide]');
  expect(row.textContent).toContain('Needs a pasted prompt');
  messages = [...messages, { author: 'NoteGuide', text: 'Here is the answer.', meta: { globalAgent: 'NoteGuide' } }];
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  expect(host.querySelector('[data-testid=chat-agent-row][data-name=NoteGuide]').textContent).toContain('Ready');
  expect(host.querySelector('[data-testid=chat-agent-row][data-name=NoteGuide]').textContent).not.toContain('Needs a pasted prompt');
  // A new question after that reply needs a new paste, so the latest event
  // wins instead of treating any old reply as proof the agent is done.
  messages = [...messages, { author: 'ahsan', text: '@NoteGuide explain another note' }];
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  expect(host.querySelector('[data-testid=chat-agent-row][data-name=NoteGuide]').textContent).toContain('Needs a pasted prompt');
});

it('Add an agent offers both kinds, explained the same way', async () => {
  await render({ workspaceAgents: den });
  expect(text()).toContain('Add an agent');
  expect(text()).toContain('Workspace agent');
  expect(text()).toContain('lives in the namespace (Agent Den), mdnest runs it, anyone can @mention it, an admin manages it, it stays');
  expect(text()).toContain('Your session');
  expect(text()).toContain('a Claude or Codex session you already have open');
  const fromDen = host.querySelector('[data-testid=chat-add-workspace]');
  expect([...fromDen.querySelectorAll('[data-testid=chat-den-agent]')].map((r) => r.dataset.name)).toEqual(['NoteGuide', 'Planner', 'Offline']);
});

it('adding a workspace agent puts its @mention in the composer', async () => {
  const onMention = vi.fn();
  await render({ workspaceAgents: den, onMention });
  await act(async () => host.querySelector('[data-testid=chat-den-agent][data-name=Planner] button').click());
  expect(onMention).toHaveBeenCalledWith('Planner');
});

it('Your session uses Job presets and the short join prompt, with the long one behind a button', async () => {
  await render({ workspaceAgents: den });
  await act(async () => button('Your session').click());
  expect(host.querySelector('[aria-label="Job"]')).not.toBeNull();
  const jobs = [...host.querySelectorAll('[data-testid=chat-job-presets] [role=radio]')].map((b) => b.textContent);
  expect(jobs.slice(0, 5)).toEqual(['Coordinator', 'Researcher', 'Writer', 'Reviewer', 'Helper']);
  expect(text()).toContain('Software team');
  expect(text()).not.toMatch(/\btrait\b/i);
  await act(async () => host.querySelector('[data-testid=chat-job-presets] [role=radio]').click());
  expect(host.querySelector('[aria-label="Agent name"]').value).toBe('coordinator');
  const prompt = host.querySelector('[data-testid=chat-agent-prompt]').textContent;
  expect(prompt).toContain('mdnest chat join @local/notes/team.md --as coordinator');
  expect(prompt.split('\n').filter((l) => l.trim()).length).toBeLessThanOrEqual(6);
  // The full job text sits behind "Edit job".
  expect(host.querySelector('[aria-label="Job"]').closest('details')).not.toBeNull();
  await act(async () => button('Show full instructions').click());
  expect(host.querySelector('[data-testid=chat-agent-prompt]').textContent).toContain('mdnest chat wait @local/notes/team.md --as coordinator --timeout 120');
});

it('still saves a role without copying, for an older chat flow', async () => {
  await render({ workspaceAgents: den });
  await act(async () => button('Your session').click());
  const name = host.querySelector('[aria-label="Agent name"]');
  const job = host.querySelector('[aria-label="Job"]');
  await act(async () => {
    const set = (el, v) => {
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    set(name, 'builder'); set(job, 'Build it');
  });
  await act(async () => button('Save job').click());
  expect(saveChatAgentRole).toHaveBeenCalledWith('notes', 'team.md', 'builder', 'Build it');
});
