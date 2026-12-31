// Whether a ProseMirror transaction is the person changing the document. Not
// when it came from outside (a merge or the shared room: addToHistory false),
// and not when the editor appended it to a transaction that changed nothing
// (the empty line added under a note ending in a picture, list or code).
export function isPersonsChange(tr) {
  const root = tr.getMeta('appendedTransaction') || tr;
  return tr.docChanged && root.docChanged && root.getMeta('addToHistory') !== false;
}
