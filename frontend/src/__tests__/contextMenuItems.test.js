import { describe, it, expect } from 'vitest';
import { contextMenuGroups, chatRoomMenuGroups } from '../contextMenuItems.js';

const labels = (groups) => groups.map((g) => g.map((i) => i.label));
const file = { type: 'file', path: 'Notes/plan.md' };
const folder = { type: 'folder', path: 'Notes' };

describe('right-click menu groups', () => {
  // T-202: a new name is a new path in the folder above, so the server refuses
  // it to somebody who may write only inside the folder.
  it('leaves Rename out where only the folder itself may be written', () => {
    const actions = (canRename) => contextMenuGroups({ target: folder, hasWrite: true, canRename }).flat().map((i) => i.action);
    expect(actions(false)).not.toContain('rename');
    expect(actions(false)).toEqual(expect.arrayContaining(['new-note', 'move', 'delete-folder']));
    expect(actions(true)).toContain('rename');
  });

  it('a writable note: organize, share, info, then Delete alone and last', () => {
    expect(labels(contextMenuGroups({ target: file, hasWrite: true, multi: true, chat: true }))).toEqual([
      ['Rename', 'Move to…', 'Copy', 'Copy to…'],
      ['Download', 'Copy file contents', 'Copy browser link', 'Copy path for CLI'],
      ['History', 'Authors'],
      ['Delete'],
    ]);
  });

  it('a writable folder: create first, Delete folder last', () => {
    expect(labels(contextMenuGroups({ target: folder, hasWrite: true, isAdmin: true, excalidraw: true, marp: true, chat: true }))).toEqual([
      ['New note', 'New folder', 'New drawing', 'New slides', 'New chat', 'Paste text as note…'],
      ['Rename', 'Move to…', 'Copy', 'Paste here', 'Copy to…'],
      ['Download as zip', 'Copy path for CLI'],
      ['Deleted notes'],
      ['Manage access'],
      ['Delete folder'],
    ]);
  });

  it('only offers a usable tree paste after copying and outside the source subtree', () => {
    const paste = (target, copiedItem, hasWrite = true) =>
      contextMenuGroups({ target, selectedNs: 'work', copiedItem, hasWrite }).flat().find(i => i.action === 'paste-here');
    const source = { ns: 'work', path: 'Notes' };
    expect(paste(folder).disabled).toBe(true);
    expect(paste(folder, source).disabled).toBe(true);
    expect(paste({ ...folder, path: 'Notes/sub' }, source).disabled).toBe(true);
    expect(paste(folder, { ...source, ns: 'other' }).disabled).toBe(false);
    expect(paste(null, source).disabled).toBe(false);
    expect(paste(folder, { ns: 'work', path: 'a.md' }, false)).toBeUndefined();
    expect(paste(file, source)).toBeUndefined();
  });

  it('Delete is the last item whenever it is offered', () => {
    for (const target of [file, folder]) {
      const items = contextMenuGroups({ target, hasWrite: true, isAdmin: true, multi: true, excalidraw: true, chat: true }).flat();
      expect(items.at(-1).danger).toBe(true);
      expect(items.filter((i) => i.danger)).toHaveLength(1);
    }
  });

  it('read-only: only what reading allows, and no Delete', () => {
    expect(labels(contextMenuGroups({ target: file, hasWrite: false }))).toEqual([
      ['Copy', 'Copy to…'],
      ['Download', 'Copy file contents', 'Copy browser link', 'Copy path for CLI'],
      ['History'],
    ]);
    expect(labels(contextMenuGroups({ target: folder, hasWrite: false }))).toEqual([
      ['Copy', 'Copy to…'],
      ['Download as zip', 'Copy path for CLI'],
      ['Deleted notes'],
    ]);
  });

  it('Authors only in multi mode, where its route exists', () => {
    const single = contextMenuGroups({ target: file, hasWrite: true, multi: false }).flat().map((i) => i.label);
    expect(single).not.toContain('Authors');
  });

  it('no "Make it a chat": a note is not converted from the menu any more', () => {
    const all = contextMenuGroups({ target: file, hasWrite: true, multi: true, chat: true }).flat();
    expect(all.map((i) => i.action)).not.toContain('convert-chat');
  });

  it('Copy for another mdnest only for text notes, and drawings get New drawing only when enabled', () => {
    const png = contextMenuGroups({ target: { type: 'file', path: 'a/pic.png' }, hasWrite: true }).flat().map((i) => i.label);
    expect(png).not.toContain('Copy file contents');
    const noDraw = contextMenuGroups({ target: folder, hasWrite: true, excalidraw: false }).flat().map((i) => i.label);
    expect(noDraw).not.toContain('New drawing');
  });

  it('New slides only when Marp is on, where one can write, on folders and the root', () => {
    const items = (opts) => contextMenuGroups(opts).flat().map((i) => i.action);
    expect(items({ target: folder, hasWrite: true, marp: true })).toContain('new-slides');
    expect(items({ target: null, hasWrite: true, marp: true })).toContain('new-slides');
    expect(items({ target: folder, hasWrite: true, marp: false })).not.toContain('new-slides');
    expect(items({ target: folder, hasWrite: false, marp: true })).not.toContain('new-slides');
    expect(items({ target: file, hasWrite: true, marp: true })).not.toContain('new-slides');
  });

  it('the namespace root: create, paste and admin', () => {
    expect(labels(contextMenuGroups({ target: null, hasWrite: true, isAdmin: true }))).toEqual([
      ['New note', 'New folder', 'Paste text as note…'],
      ['Paste here'],
      ['Deleted notes'],
      ['Manage access'],
    ]);
  });

  it('Task board on folders and the root when the board is on, read-only included; never on a note', () => {
    const info = (target, opts = {}) => contextMenuGroups({ target, hasWrite: false, ...opts }).flat().filter((i) => i.action === 'task-board');
    expect(info(folder, { taskBoard: true }).map((i) => i.label)).toEqual(['Task board']);
    expect(info(null, { taskBoard: true })).toHaveLength(1);
    expect(info(file, { taskBoard: true })).toHaveLength(0);
    expect(info(folder)).toHaveLength(0);
  });

  it('every item has an icon', () => {
    const all = contextMenuGroups({ target: file, hasWrite: true, multi: true }).flat()
      .concat(contextMenuGroups({ target: folder, hasWrite: true, isAdmin: true, excalidraw: true, chat: true, taskBoard: true }).flat());
    for (const i of all) expect(i.icon, i.label).toBeTruthy();
  });
});


describe('chatRoomMenuGroups', () => {
  const actions = (o) => chatRoomMenuGroups(o).flat().map((i) => i.action);
  it('offers Copy message only on a message, and Copy selected text only with a selection', () => {
    expect(actions({})).not.toContain('copy-message');
    expect(actions({ hasMessage: true })[0]).toBe('copy-message');
    expect(actions({ hasMessage: true, hasSelection: true }).slice(0, 2)).toEqual(['copy-selection', 'copy-message']);
  });
  it('keeps the chat actions, members only in multi mode and delete only when allowed', () => {
    expect(actions({})).toEqual(['connect-agent', 'open-note', 'copy-path']);
    expect(actions({ canMembers: true, canDelete: true })).toEqual(['chat-members', 'connect-agent', 'open-note', 'copy-path', 'delete-chat']);
  });
});
