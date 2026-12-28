import { nodeAt } from './itemNames.js';
import { inFolder } from './taskScope.js';

// Where a new task goes when the board has no default note set. The form shows
// it filled in, so a title is all a new task needs.
export const DEFAULT_TASK_NOTE = 'tasks.md';

// The folder the create buttons make things in. `wanted` is where the person
// is: the folder they clicked, or the open note's. When they may not write
// there, it is the first folder they were given with Can edit, so a person with
// one folder can still make a note. null means nowhere: no create buttons.
// A grant can name a folder that is gone, so it has to be in the tree.
export function createFolderFor({ wanted, ns, grants, tree, canWrite }) {
  if (canWrite(wanted)) return wanted;
  for (const g of grants || []) {
    if (g.namespace !== ns || g.permission !== 'write') continue;
    const path = g.path.replace(/^\/+|\/+$/g, '');
    if (nodeAt(tree, path)?.type === 'folder') return path;
  }
  return null;
}

// The note a new task goes to: the first of `notes` (what the board would use)
// this person may write to, else tasks.md in one of `folders`, else any note
// they may write to that has a task. With a `folder` open, the first of these
// inside it wins, so the new task shows up in what the person is looking at.
// null means nowhere: no + New task.
export function newTaskNote({ notes, folders, taskNotes, canWrite, folder = '' }) {
  const inFolders = folders.filter((f) => typeof f === 'string').map((f) => (f ? `${f}/${DEFAULT_TASK_NOTE}` : DEFAULT_TASK_NOTE));
  const mine = [...notes, DEFAULT_TASK_NOTE, ...inFolders, ...taskNotes].filter((n) => n && canWrite(n));
  return mine.find((n) => inFolder(n, folder)) || mine[0] || null;
}
