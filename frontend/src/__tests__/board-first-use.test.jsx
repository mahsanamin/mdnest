// @vitest-environment jsdom
// The task board for somebody who has never seen it (T-090, T-093 to T-096).
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const api = vi.hoisted(() => ({ getTasks: vi.fn(), createTask: vi.fn() }));
vi.mock('../api', () => ({
  getTasks: api.getTasks, createTask: api.createTask, getAllTasks: vi.fn(), patchTask: vi.fn(),
  saveBoard: vi.fn(), deleteTask: vi.fn(), getNamespaceUsers: vi.fn(async () => []),
}));
const { default: TaskBoard } = await import('../components/TaskBoard.jsx');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const columns = [{ id: 'todo', title: 'To Do' }, { id: 'doing', title: 'Doing' }, { id: 'done', title: 'Done', done: true }];
let host, root;
beforeEach(() => {
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  localStorage.clear();
  api.getTasks.mockReset().mockResolvedValue({ board: { columns }, tasks: [] });
  api.createTask.mockReset().mockImplementation(async (ns, body) => ({ path: body.note, text: body.title }));
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const show = (props = {}) => act(async () => {
  root.render(<TaskBoard ns="alpha" canWrite currentPath={null} currentUser="mia" onOpenNote={() => {}} {...props} />);
});
const button = (text) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const click = (el) => act(async () => { el.click(); });
const type = (el, value) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const field = (label) => [...host.querySelectorAll('.tb-editor label')].find((l) => l.textContent.startsWith(label))?.querySelector('input, select, textarea');

describe('a new task (T-090)', () => {
  const create = async (props, before) => {
    await show(props);
    await click(button('+ New task'));
    if (before) await before();
    await type(field('Title'), 'Buy paper');
    await click(button('Create'));
  };
  it('needs only a title: the note is filled in, and the board says where the task went', async () => {
    const onOpenNote = vi.fn();
    await create({ onOpenNote }, () => { expect(field('Note').value).toBe('tasks.md'); });
    expect(api.createTask).toHaveBeenCalledWith('alpha', expect.objectContaining({ title: 'Buy paper', note: 'tasks.md' }));
    expect(host.querySelector('.tb-editor')).toBeNull();
    expect(host.querySelector('[role=status]').textContent).toBe('Task saved in tasks.md');
    await click(button('tasks.md'));
    expect(onOpenNote).toHaveBeenCalledWith('tasks.md');
  });
  it('goes to the default note of the board, also when the field is emptied', async () => {
    api.getTasks.mockResolvedValue({ board: { columns, defaultNote: 'Plans/todo.md' }, tasks: [] });
    await create({}, () => type(field('Note'), ''));
    expect(api.createTask).toHaveBeenCalledWith('alpha', expect.objectContaining({ note: 'Plans/todo.md' }));
  });
});
