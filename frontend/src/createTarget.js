import { nodeAt } from './itemNames.js';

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
