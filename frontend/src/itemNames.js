import { isExcalidrawDoc } from './excalidraw.js';
import { taskListName } from './taskList.js';
import { chatPathFor } from './chat.js';

// What the name dialog asks for each kind of item, and the path a typed name
// becomes. `dir` is '' or a folder ending in a slash.
export const NEW_ITEMS = {
  note: { what: 'note', title: 'New note', placeholder: 'Trip plan', confirm: 'Create note' },
  drawing: { what: 'drawing', title: 'New drawing', placeholder: 'Sketch', confirm: 'Create drawing' },
  tasks: { what: 'task list', title: 'New task list', placeholder: 'Sprint 12', confirm: 'Create task list' },
  folder: { what: 'folder', title: 'New folder', placeholder: 'Travel', confirm: 'Create folder' },
  chat: { what: 'chat', title: 'New chat', placeholder: 'Release room', confirm: 'Create chat' },
};

export function newItemPath(kind, dir, typed) {
  if (kind === 'chat') return chatPathFor(typed, dir);
  const name = typed.trim().replace(/^\/+/, '');
  if (!name) throw new Error('Type a name.');
  if (kind === 'tasks') return dir + taskListName(name);
  if (kind === 'folder') return dir + name.replace(/\/+$/, '');
  if (kind === 'drawing') return dir + (isExcalidrawDoc(name) ? name : name + '.excalidraw.md');
  return dir + (name.endsWith('.md') ? name : name + '.md');
}

// The new name of a file, keeping its extension when none was typed: a file
// saved without one drops out of the tree.
export function renamedTo(oldName, typed, isFolder) {
  const name = typed.trim();
  if (isFolder || name.includes('.')) return name;
  const dot = oldName.lastIndexOf('.');
  return dot > 0 ? name + oldName.slice(dot) : name;
}

// The node at a path in the tree the server sent, or null.
export function nodeAt(tree, path) {
  let list = tree;
  let node = null;
  for (const part of path.split('/').filter(Boolean)) {
    node = (list || []).find((n) => n.name === part);
    if (!node) return null;
    list = node.children;
  }
  return node;
}
