// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { fetchSavedAgents, savePreferences } from '../api.js';

vi.mock('../api.js', async (original) => ({ ...await original(), getChat: vi.fn(async () => ({ agents: {}, prompts: {}, messages: [] })), getChatMembers: vi.fn(async () => null), fetchSavedAgents: vi.fn(), savePreferences: vi.fn() }));
const { ChatAgentPanel } = await import('../components/ChatView.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
const render = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<ChatAgentPanel chat={{ ns: 'notes', path: 'team.md', title: 'Team' }} decisionRoom={{}} serverAlias="local" onClose={() => {}} />));
};
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });
const button = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);

it('says so when the 51st agent cannot be saved, and keeps the form', async () => {
  const full = JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ id: 'own-' + i, name: 'a' + i, job: 'x' })));
  fetchSavedAgents.mockResolvedValue(full);
  await render();
  await act(async () => host.querySelector('[aria-label="Use Coordinator"]').click());
  // An unchanged built-in one is in the list already: nothing to save.
  expect(button('Save to my agents')).toBeUndefined();
  const name = host.querySelector('[aria-label="Agent name"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(name, 'planner');
    name.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Save to my agents').click());
  expect(savePreferences).not.toHaveBeenCalled();
  expect(host.textContent).toContain('You can save up to 50 agents');
  expect(host.querySelector('[aria-label="Agent name"]').value).toBe('planner');
});

it('still offers the built-in agents when the list cannot be loaded, without a way to overwrite it', async () => {
  fetchSavedAgents.mockRejectedValue(new Error('Could not load your agents'));
  await render();
  expect(host.querySelectorAll('[data-testid=saved-agents] li')).toHaveLength(12);
  expect(host.textContent).toContain('Could not load your agents');
  expect(button('Arrange').disabled).toBe(true);
});
