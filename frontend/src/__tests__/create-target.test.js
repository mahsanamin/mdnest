// T-200: a person who may write in one folder can create there.
import { describe, it, expect } from 'vitest';
import { createFolderFor } from '../createTarget.js';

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
