// @vitest-environment jsdom
// T-207: the file search works from the keyboard. Enter opens the first
// result and the arrow keys move through the results.
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const api = vi.hoisted(() => ({ searchNotes: vi.fn() }));
vi.mock('../api.js', async (original) => ({ ...await original(), searchNotes: api.searchNotes }));
const { default: Sidebar } = await import('../components/Sidebar.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const tree = [
  { name: 'Garden', path: 'Garden', type: 'folder', children: [{ name: 'plan.md', path: 'Garden/plan.md', type: 'file' }] },
  { name: 'planning.md', path: 'planning.md', type: 'file' },
];
let host, root, onSelect;
beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  api.searchNotes.mockReset().mockResolvedValue([]);
  onSelect = vi.fn();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  act(() => root.render(<Sidebar visible tree={tree} namespaces={['home']} selectedNs="home" onSelect={onSelect} onClose={() => {}} />));
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

const box = () => host.querySelector('.search-input');
const type = (value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(box(), value);
  box().dispatchEvent(new Event('input', { bubbles: true }));
});
const key = (k) => act(async () => { box().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(500); });
const picked = () => [...host.querySelectorAll('.search-pick')].map((el) => el.textContent);

it('opens the first result on the screen with Enter', async () => {
  api.searchNotes.mockResolvedValue([{ path: 'todo.md', line: 0, snippet: '' }, { path: 'todo.md', line: 4, snippet: 'the plan' }]);
  await type('plan');
  await settle();
  await key('Enter');
  expect(onSelect.mock.calls).toEqual([['todo.md']]);
});
it('moves through text matches and then file names with the arrow keys', async () => {
  api.searchNotes.mockResolvedValue([{ path: 'todo.md', line: 4, snippet: 'the plan' }]);
  await type('plan');
  await settle();
  await key('ArrowDown');
  expect(picked()).toEqual(['todo.md:4the plan']);
  await key('ArrowDown');
  expect(picked()).toEqual(['plan.md']);
  await key('ArrowDown');
  await key('ArrowDown'); // the last one stays
  expect(picked()).toEqual(['planning.md']);
  await key('ArrowUp');
  await key('Enter');
  expect(onSelect.mock.calls).toEqual([['Garden/plan.md']]);
});
it('waits for the search when Enter comes first, and never opens a result of the older word', async () => {
  api.searchNotes.mockResolvedValue([{ path: 'old.md', line: 1, snippet: 'zeb' }]);
  await type('zeb');
  await settle();
  api.searchNotes.mockResolvedValue([{ path: 'new.md', line: 1, snippet: 'zebra' }]);
  await type('zebra');
  await key('Enter');
  expect(onSelect).not.toHaveBeenCalled();
  await settle();
  expect(onSelect.mock.calls).toEqual([['new.md']]);
});
it('does nothing without a search or without a result', async () => {
  await key('Enter');
  await type('nothing');
  await settle();
  await key('ArrowDown');
  await key('Enter');
  expect(onSelect).not.toHaveBeenCalled();
});
