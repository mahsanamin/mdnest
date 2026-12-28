// What the delete and restore dialogs say. "It can be brought back" is only
// said when the text was found in the history.
import { beforeEach, describe, it, expect, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getChat: vi.fn(), getNote: vi.fn(), getNoteAtCommit: vi.fn(), getNoteHistory: vi.fn(), getTree: vi.fn(), getUnsaved: vi.fn(),
}));
vi.mock('../api.js', () => api);
const { noteDeleteFacts, folderDeleteFacts, restoreFacts } = await import('../deleteFacts.js');

// versions: texts, newest first; null is a commit that deleted the note.
function note(text, versions) {
  api.getNote.mockResolvedValue({ text, etag: 'e1' });
  api.getUnsaved.mockResolvedValue(versions && { count: 0, paths: [] });
  api.getNoteHistory.mockResolvedValue(versions && versions.map((_, i) => ({ commit: `c${i}`, unix_ts: 1000 - i })));
  api.getNoteAtCommit.mockImplementation(async (ns, p, ref) => {
    const v = versions[Number(ref.slice(1))];
    if (v === null) throw new Error('file not found at that commit');
    return v;
  });
}
const said = (f) => f.lines.join(' ');
beforeEach(() => {
  vi.resetAllMocks();
  api.getChat.mockRejectedValue(new Error('not a chat'));
});

describe('deleting a note', () => {
  it('its text is the newest version: it can be brought back', async () => {
    note('new', ['new', 'old']);
    const f = await noteDeleteFacts('n', 'a.md');
    expect(f.lost).toBeFalsy();
    expect(said(f)).toContain('You can bring it back');
  });
  it('newer than the last version: that text is lost, with a copy', async () => {
    note('newer', ['new', 'old']);
    const f = await noteDeleteFacts('n', 'a.md');
    expect(f).toMatchObject({ lost: true, copy: 'newer' });
    expect(said(f)).toContain('gone for good');
  });
  it('restored and not synced: says which version Deleted notes gives', async () => {
    note('old', [null, 'new', 'old']);
    const f = await noteDeleteFacts('n', 'a.md');
    expect(f.lost).toBeFalsy();
    expect(said(f)).toContain('an older one');
  });
  it('never synced, or no history at all: cannot be brought back', async () => {
    note('x', []);
    expect(said(await noteDeleteFacts('n', 'a.md'))).toContain('cannot be brought back');
    note('x', null);
    const f = await noteDeleteFacts('n', 'a.md');
    expect(f).toMatchObject({ lost: true, copy: 'x' });
    expect(said(f)).toContain('no version history');
  });
  it('a plain note with no history: asks nothing the server would refuse (T-257)', async () => {
    note('x', null);
    await noteDeleteFacts('n', 'a.md');
    expect(api.getChat).not.toHaveBeenCalled();
    expect(api.getNoteHistory).not.toHaveBeenCalled();
  });
  it('the history cannot be read: promises nothing', async () => {
    api.getNote.mockRejectedValue(new Error('offline'));
    api.getNoteHistory.mockRejectedValue(new Error('offline'));
    const f = await noteDeleteFacts('n', 'a.md');
    expect(f.lost).toBe(true);
    expect(said(f)).not.toContain('You can bring it back');
  });
  it('typing that could not be saved is offered as a copy', async () => {
    note('new', ['new']);
    expect(await noteDeleteFacts('n', 'a.md', 'new and more')).toMatchObject({ lost: true, copy: 'new and more' });
  });
  it('an HTML page is gone for good', async () => {
    expect(said(await noteDeleteFacts('n', 'r.page.md'))).toContain('for good');
  });
  it('a chat note while chat is switched off: no promise, it is never in Deleted notes', async () => {
    const text = '---\nmdnest-chat: true\n---\n\nhi\n';
    note(text, [text]);
    const f = await noteDeleteFacts('n', 'c.md');
    expect(f.lost).toBe(true);
    expect(said(f)).not.toContain('You can bring it back');
  });
  it('a chat: the chat warning, and a refusal for someone who may not', async () => {
    note('---\nmdnest-chat: true\n---\n\nhi\n', null);
    api.getChat.mockResolvedValue({ title: 'Room', count: 2, canDelete: true });
    expect((await noteDeleteFacts('n', 'c.md')).title).toBe('Delete the chat "Room" for everyone?');
    api.getChat.mockResolvedValue({ title: 'Room', count: 2, canDelete: false, owner: 'mia' });
    const f = await noteDeleteFacts('n', 'c.md');
    expect(f.refused).toBe(true);
    expect(said(f)).toContain('mia');
  });
});

describe('deleting a folder', () => {
  const file = (name) => ({ name, type: 'file' });
  beforeEach(() => api.getTree.mockResolvedValue({ children: [
    { name: 'Trips', type: 'folder', path: 'Trips', children: [file('a.md'), { name: 'Old', type: 'folder', path: 'Trips/Old', children: [file('b.md')] }, file('r.page.md')] },
    { name: 'Empty', type: 'folder', path: 'Empty', children: [] },
  ] }));
  it('counts the notes in it and in its folders, and names what is not saved', async () => {
    api.getUnsaved.mockResolvedValue({ count: 7, paths: ['Trips/a.md', 'Trips/Old/b.md', '3', '4', '5', '6'] });
    const f = await folderDeleteFacts('n', 'Trips');
    expect(f.lost).toBe(true);
    expect(said(f)).toContain('2 notes and 1 HTML page');
    expect(said(f)).toMatch(/7 files have text .*: a\.md, Old\/b\.md, .* and 2 more/);
  });
  it('everything saved, empty, and no history', async () => {
    api.getUnsaved.mockResolvedValue({ count: 0, paths: [] });
    expect(said(await folderDeleteFacts('n', 'Trips'))).toContain('Its notes can be brought back');
    expect(await folderDeleteFacts('n', 'Empty')).toMatchObject({ lost: false });
    api.getUnsaved.mockResolvedValue(null);
    expect(said(await folderDeleteFacts('n', 'Trips'))).toContain('nothing in it can be brought back');
  });
});

describe('restoring a version', () => {
  it('says the current text is lost unless a version has it, and names the others', async () => {
    note('now', ['before']);
    const f = await restoreFacts('n', 'a.md', { others: ['mia', 'nate'] });
    expect(f).toMatchObject({ lost: true, copy: 'now', etag: 'e1' });
    expect(said(f)).toContain('mia, nate have this note open');
    note('now', ['now', 'before']);
    expect((await restoreFacts('n', 'a.md')).lost).toBeFalsy();
  });
});
