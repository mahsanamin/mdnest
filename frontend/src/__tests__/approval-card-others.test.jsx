// @vitest-environment jsdom
// T-215: somebody in the chat who does not own the agent sees whether the
// request was answered, and nothing else about it.
import { it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const api = vi.hoisted(() => ({ getApproval: vi.fn() }));
vi.mock('../api.js', () => ({ getApproval: api.getApproval, decideApproval: vi.fn() }));
const { default: ApprovalCard } = await import('../components/ApprovalCard.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const cardFor = async (view) => {
  api.getApproval.mockResolvedValue({ id: 'x', stateOnly: true, ...view });
  const host = document.createElement('div');
  const root = createRoot(host);
  await act(async () => { root.render(<ApprovalCard id="x" />); });
  const seen = { text: host.textContent, buttons: host.querySelectorAll('button').length };
  act(() => root.unmount());
  return seen;
};

it('says how it stands, without buttons', async () => {
  expect(await cardFor({ state: 'pending' })).toEqual({ text: 'Not answered yet. Only the person this agent works for can answer.', buttons: 0 });
  expect(await cardFor({ state: 'allowed' })).toEqual({ text: 'Allowed.', buttons: 0 });
  expect(await cardFor({ state: 'allowed', question: true })).toEqual({ text: 'Answered.', buttons: 0 });
  expect(await cardFor({ state: 'denied' })).toEqual({ text: 'Denied.', buttons: 0 });
  expect((await cardFor({ state: 'closed' })).text).toBe('Answered in the terminal');
});
