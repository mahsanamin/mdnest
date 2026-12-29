// @vitest-environment jsdom
// The task board for somebody who has never seen it (T-090, T-093 to T-096).
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';

const api = vi.hoisted(() => ({ getTasks: vi.fn(), createTask: vi.fn(), saveBoard: vi.fn() }));
vi.mock('../api', () => ({
  getTasks: api.getTasks, createTask: api.createTask, getAllTasks: vi.fn(), patchTask: vi.fn(),
  saveBoard: api.saveBoard, deleteTask: vi.fn(), getNamespaceUsers: vi.fn(async () => []),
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
  root.render(<TaskBoard ns="alpha" canWriteIn={() => true} currentPath={null} currentUser="mia" onOpenNote={() => {}} {...props} />);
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
  it('is created by Enter in the title, once (T-206)', async () => {
    let saved;
    api.createTask.mockImplementation(() => new Promise((r) => { saved = r; }));
    const enter = (init) => act(async () => {
      field('Title').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init }));
    });
    await show();
    await click(button('+ New task'));
    await type(field('Title'), 'Order balloons');
    await enter({ isComposing: true }); // picks a word in an input method
    expect(api.createTask).not.toHaveBeenCalled();
    await enter();
    await enter();
    expect(api.createTask).toHaveBeenCalledTimes(1);
    expect(api.createTask).toHaveBeenCalledWith('alpha', expect.objectContaining({ title: 'Order balloons', note: 'tasks.md' }));
    await act(async () => { saved({ path: 'tasks.md', text: 'Order balloons' }); });
    expect(host.querySelector('.tb-editor')).toBeNull();
  });
  it('goes to a note inside the open folder, also when the board has a default note elsewhere (T-259)', async () => {
    api.getTasks.mockResolvedValue({ board: { columns, defaultNote: 'Plans/todo.md' }, tasks: [] });
    const focusFolder = { path: 'Party/Food', n: 1 };
    await create({ focusFolder, writableFolder: 'Party/Food' }, () => { expect(field('Note').value).toBe('Party/Food/tasks.md'); });
    expect(api.createTask).toHaveBeenCalledWith('alpha', expect.objectContaining({ note: 'Party/Food/tasks.md' }));
    // Back on the whole workspace: the default note again.
    await click(button('Workspace'));
    await click(button('+ New task'));
    expect(field('Note').value).toBe('Plans/todo.md');
  });
  it('goes to the default note of the board, also when the field is emptied', async () => {
    api.getTasks.mockResolvedValue({ board: { columns, defaultNote: 'Plans/todo.md' }, tasks: [] });
    await create({}, () => type(field('Note'), ''));
    expect(api.createTask).toHaveBeenCalledWith('alpha', expect.objectContaining({ note: 'Plans/todo.md' }));
  });
});

describe('the task form (T-093)', () => {
  const tasks = [
    { path: 'a.md', line: 3, raw: '- [ ] Plain', text: 'Plain', column: 'todo', steps: [], tags: [], due: '2020-01-02', assignee: 'noah' },
    { path: 'a.md', line: 5, raw: '- [ ] Rich', text: 'Rich', column: 'todo', steps: [], tags: ['ui'], priority: 'high' },
  ];
  const edit = async (name) => {
    api.getTasks.mockResolvedValue({ board: { columns }, tasks });
    await show();
    await click([...host.querySelectorAll('.tb-card')].find((c) => c.textContent.includes(name)).querySelector('.tb-expand'));
  };
  const folded = (label) => !!field(label).closest('details:not([open])');
  it('starts with title, note, column, due and assignee; the rest is under More', async () => {
    await show();
    await click(button('+ New task'));
    for (const label of ['Title', 'Note', 'Column', 'Due', 'Assignee']) expect(field(label).closest('details'), label).toBeNull();
    for (const label of ['Priority', 'Workload', 'Tags']) expect(folded(label), label).toBe(true);
    expect(host.querySelector('.tb-editor').textContent).not.toContain('Expanded by default');
  });
  it('opens More for a task that uses something in it, and not for another', async () => {
    await edit('Rich');
    expect(folded('Priority')).toBe(false);
    await click(button('Cancel'));
    await edit('Plain');
    expect(folded('Priority')).toBe(true);
  });
});

describe('Board settings (T-094)', () => {
  it('opens from a button of the same name, and its boxes have names', async () => {
    await show();
    await click(button('Board settings'));
    const dialog = host.querySelector('[role=dialog][aria-label="Board settings"]');
    expect([...dialog.querySelectorAll('.tb-col-head span')].map((e) => e.textContent)).toEqual(['Name', 'Status word']);
    expect(dialog.querySelector('[aria-label="Name of column 2"]').value).toBe('Doing');
    expect(dialog.querySelector('[aria-label="Status word of column 2"]')).not.toBeNull();
    // No words run together around the bold and code parts.
    expect(dialog.querySelector('.tb-modal-hint').textContent).toMatch(/status word is written in the task's status: line in its note\. Tick Done on the column/);
  });

  it('says in the window why it could not be saved, and keeps what was typed (T-171)', async () => {
    const settings = () => host.querySelector('[role=dialog][aria-label="Board settings"]');
    let fail;
    api.saveBoard.mockReset().mockImplementationOnce(() => new Promise((_, no) => { fail = no; }));
    await show();
    await click(button('Board settings'));
    await type(settings().querySelector('[aria-label="Name of column 2"]'), 'In progress');
    const save = [...settings().querySelectorAll('button')].find((b) => b.textContent === 'Save');
    await click(save);
    await click(save); // still saving: not a second time
    expect(api.saveBoard).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error('the disk is full')));
    expect(settings().querySelector('[role=alert]').textContent).toBe('the disk is full');
    expect(host.querySelectorAll('.tb-error')).toHaveLength(1); // not on the board as well
    expect(settings().querySelector('[aria-label="Name of column 2"]').value).toBe('In progress');

    api.saveBoard.mockImplementation(async (ns, b) => b);
    await click(save);
    expect(settings()).toBeNull();
    expect(host.querySelector('.tb-error')).toBeNull();
  });
});

describe('the List view (T-095)', () => {
  it('shows due date, person and column, and marks what is overdue', async () => {
    localStorage.setItem('mdnest_taskboard_mode', 'list');
    api.getTasks.mockResolvedValue({ board: { columns }, tasks: [
      { path: 'a.md', line: 3, raw: '- [ ] Late', text: 'Late', column: 'doing', due: '2020-01-02', assignee: 'noah' },
      { path: 'a.md', line: 9, raw: '- [ ] Later', text: 'Later on', column: 'todo', due: '2999-01-02' },
    ] });
    await show();
    const [late, later] = host.querySelectorAll('.tb-list-items li');
    expect(late.querySelector('.tb-due.overdue').textContent).toBe('📅 2020-01-02 overdue');
    expect([...late.querySelectorAll('.tb-chip')].map((e) => e.textContent)).toEqual(['👤 noah', 'Doing']);
    expect(later.querySelector('.tb-due.overdue')).toBeNull();
    expect(later.textContent).toContain('2999-01-02');
    expect(late.querySelector('[aria-label="Edit task"]')).not.toBeNull();
  });
});

describe('an empty board (T-096)', () => {
  const empty = () => host.querySelector('.tb-empty').textContent.trim();
  it('says in plain words how to add the first task', async () => {
    await show();
    expect(empty()).toBe('No tasks yet. Press + New task, or type - [ ] in a note.');
  });
  it('does not point a person who can only read at a button they do not have', async () => {
    await show({ canWriteIn: () => false });
    expect(empty()).toBe('No tasks yet.');
  });
  it('that failed to load says so, and not that there are no tasks (T-089)', async () => {
    api.getTasks.mockRejectedValue(new Error('access denied'));
    await show();
    expect(host.querySelector('.tb-error').textContent).toBe('access denied');
    expect(host.querySelector('.tb-empty')).toBeNull();
  });
});
