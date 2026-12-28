// @vitest-environment jsdom
// T-170: the board asked once, for the whole workspace. A person with Can edit
// on one folder could do nothing on it, though the server allows it.
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const api = vi.hoisted(() => ({ getTasks: vi.fn(), getAllTasks: vi.fn(), createTask: vi.fn(), patchTask: vi.fn(), saveBoard: vi.fn() }));
vi.mock('../api', () => ({ ...api, deleteTask: vi.fn(), getNamespaceUsers: vi.fn(async () => []) }));
const { default: TaskBoard } = await import('../components/TaskBoard.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const columns = [{ id: 'todo', title: 'To Do' }, { id: 'done', title: 'Done', done: true }];
const task = (path, text, over) => ({ path, line: 3, raw: `- [ ] ${text}`, text, column: 'todo', tags: [], steps: [{ line: 4, raw: '  - [ ] step', text: 'step', checked: false }], defaultExpanded: true, ...over });
const tasks = [task('Garden/Herbs.md', 'Water'), task('Attic/Box.md', 'Sort')];
// Can edit on shop/Garden, and nothing else.
const canWriteIn = (ns, path) => ns === 'shop' && `${path}/`.startsWith('Garden/');
let host, root;
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  localStorage.clear();
  Object.values(api).forEach((f) => f.mockReset());
  api.getTasks.mockResolvedValue({ board: { columns, defaultNote: 'Attic/Box.md', milestones: [{ id: 'm', title: 'Spring' }] }, tasks });
  api.createTask.mockImplementation(async (ns, body) => ({ path: body.note, text: body.title }));
  api.patchTask.mockImplementation(async (ns, path, m) => ({ ...tasks.find((t) => t.path === path), checked: m.checked }));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });
const show = async (props = {}) => {
  await act(async () => { root.render(<TaskBoard ns="shop" canWriteIn={canWriteIn} writableFolder="Garden" currentPath={null} currentUser="felix" onOpenNote={() => {}} {...props} />); });
};
const button = (text, within = host) => [...within.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const click = (el) => act(async () => { el.click(); });
const card = (text) => [...host.querySelectorAll('.tb-card')].find((c) => c.querySelector('.tb-card-text').textContent === text);
const can = (text) => ({ edit: !!button('✎ edit', card(text)), del: !!card(text).querySelector('.tb-card-delete'), step: !card(text).querySelector('.tb-steps input').disabled, drag: card(text).querySelector('.tb-card-head').hasAttribute('role') });
const ALL = { edit: true, del: true, step: true, drag: true }, NONE = { edit: false, del: false, step: false, drag: false };

describe('a person with Can edit on one folder', () => {
  it('can change the cards of that folder, and no other', async () => {
    await show();
    expect(can('Water')).toEqual(ALL);
    expect(can('Sort')).toEqual(NONE);
  });
  it('can tick in the list, in that folder only', async () => {
    localStorage.setItem('mdnest_taskboard_mode', 'list');
    await show();
    const row = (text) => [...host.querySelectorAll('.tb-list-items li')].find((li) => li.textContent.includes(text));
    expect(row('Sort').querySelector('input').disabled).toBe(true);
    expect(row('Sort').querySelector('.tb-list-actions')).toBeNull();
    expect(row('Water').querySelector('.tb-list-actions')).not.toBeNull();
    await click(row('Water').querySelector('input'));
    expect(api.patchTask).toHaveBeenCalledWith('shop', 'Garden/Herbs.md', expect.objectContaining({ checked: true }));
  });
  it('gets + New task, for a note in that folder', async () => {
    await show();
    await click(button('+ New task'));
    const field = (label) => [...host.querySelectorAll('.tb-editor label')].find((l) => l.textContent.startsWith(label)).querySelector('input');
    expect(field('Note').value).toBe('Garden/tasks.md');
    expect([...host.querySelectorAll('#tb-editor-notes option')].map((o) => o.value)).toEqual(['Garden/Herbs.md']);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field('Title'), 'Buy seeds');
      field('Title').dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button('Create'));
    expect(api.createTask).toHaveBeenCalledWith('shop', expect.objectContaining({ title: 'Buy seeds', note: 'Garden/tasks.md' }));
  });
  it('is not offered what belongs to the whole workspace', async () => {
    await show();
    expect(button('Board settings')).toBeUndefined();
    await click(button('Milestones'));
    expect(button('+ New milestone')).toBeUndefined();
  });
  it('over all workspaces, is asked about each task in its own workspace', async () => {
    localStorage.setItem('mdnest_taskboard_scope', 'global');
    api.getAllTasks.mockResolvedValue({ board: { columns }, tasks: [task('Garden/Herbs.md', 'Water', { namespace: 'shop' }), task('Garden/Herbs.md', 'Prune', { namespace: 'office' })] });
    await show();
    expect(can('Water')).toEqual(ALL);
    expect(can('Prune')).toEqual(NONE);
  });
});

it('a reader is offered nothing', async () => {
  await show({ canWriteIn: () => false, writableFolder: null });
  expect(can('Water')).toEqual(NONE);
  expect(button('+ New task')).toBeUndefined();
});
