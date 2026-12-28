// T-200: a person who may write in one folder can create there.
import { describe, it, expect } from 'vitest';
import { createFolderFor, newTaskNote } from '../createTarget.js';

const tree = [
  { name: 'Attic', path: 'Attic', type: 'folder', children: [] },
  { name: 'Kitchen', path: 'Kitchen', type: 'folder', children: [{ name: 'Rota', path: 'Kitchen/Rota', type: 'folder', children: [] }] },
];
const grant = (path, permission = 'write', namespace = 'shop') => ({ namespace, path, permission });
const may = (grants) => (path) => grants.some((g) => g.namespace === 'shop' && g.permission === 'write'
  && (g.path === '/' || `/${path}` === g.path || `/${path}`.startsWith(`${g.path}/`)));
const pick = (grants, wanted = '') => createFolderFor({ wanted, ns: 'shop', grants, tree, canWrite: may(grants) });

describe('where a new note goes', () => {
  it('stays where the person is when they may write there', () => {
    expect(pick([grant('/')])).toBe('');
    expect(pick([grant('/')], 'Attic')).toBe('Attic');
    expect(pick([grant('/Kitchen')], 'Kitchen/Rota')).toBe('Kitchen/Rota');
  });
  it('is the folder they were given when they may not write where they are', () => {
    expect(pick([grant('/Kitchen')])).toBe('Kitchen');
    expect(pick([grant('/Attic', 'read'), grant('/Kitchen')], 'Attic')).toBe('Kitchen');
  });
  it('is nowhere for a reader, in another workspace, or in a folder that is gone', () => {
    expect(pick([grant('/', 'read')])).toBeNull();
    expect(pick([grant('/Kitchen', 'write', 'other')])).toBeNull();
    expect(pick([grant('/Garden')])).toBeNull();
    expect(createFolderFor({ wanted: '', ns: 'shop', grants: undefined, tree: null, canWrite: () => false })).toBeNull();
  });
});

describe('which note a new task goes to (T-170)', () => {
  const note = (grants, over = {}) => newTaskNote({ notes: [null, 'Plans/todo.md'], folders: [null, 'Kitchen'], taskNotes: ['Attic/Box.md', 'Kitchen/Rota.md'], canWrite: may(grants), ...over });
  it('is the note the board would use when they may write there', () => {
    expect(note([grant('/')])).toBe('Plans/todo.md');
    expect(note([grant('/')], { notes: ['Attic/Box.md', 'Plans/todo.md'] })).toBe('Attic/Box.md');
    expect(note([grant('/')], { notes: [null, ''] })).toBe('tasks.md');
  });
  it('is tasks.md in the folder they were given', () => {
    expect(note([grant('/Kitchen')])).toBe('Kitchen/tasks.md');
    expect(note([grant('/Kitchen')], { folders: ['Kitchen/Rota', 'Kitchen'] })).toBe('Kitchen/Rota/tasks.md');
  });
  it('is a note inside the open folder first (T-259)', () => {
    const open = (grants, over) => note(grants, { folder: 'Kitchen', folders: ['Kitchen', ''], ...over });
    expect(open([grant('/')])).toBe('Kitchen/tasks.md');
    expect(open([grant('/')], { notes: [null, 'Kitchen/todo.md'] })).toBe('Kitchen/todo.md');
    // A neighbour with a longer name is not inside.
    expect(open([grant('/')], { notes: [null, 'Kitchen-old/todo.md'] })).toBe('Kitchen/tasks.md');
    // Only one note there may be written to.
    expect(open([grant('/Kitchen/Rota.md'), grant('/Attic')])).toBe('Kitchen/Rota.md');
    // Nothing there may be written to: as on the whole workspace.
    expect(open([grant('/Plans')])).toBe('Plans/todo.md');
    expect(open([grant('/', 'read')])).toBeNull();
  });
  it('is the one note they were given, or nothing for a reader', () => {
    expect(note([grant('/Kitchen/Rota.md')])).toBe('Kitchen/Rota.md');
    expect(note([grant('/', 'read')])).toBeNull();
  });
});
