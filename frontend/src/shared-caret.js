// Two people typing at the same spot keep their words apart (T-106).
//
// y-prosemirror 1.3.7 has two habits that mixed their letters:
//   - it remembers a caret as "in front of the next thing" (at the end of a
//     line: the end of the line), so the other person's letter, arriving at
//     that spot, pushed the caret past it and the next letter followed theirs;
//   - it finds typed text by comparing the old and new line, so a letter equal
//     to the one beside it was recorded on the far side of that one.
// Both are about where THIS editor says its caret and its typing are. How the
// shared document orders text, and what is saved, do not change.
import * as Y from 'yjs';
import { ySyncPluginKey, getRelativeSelection, absolutePositionToRelativePosition } from 'y-prosemirror';

// The XmlText and index of a place in the editor, or null between blocks.
function textPlace(binding, pos) {
  const rel = absolutePositionToRelativePosition(pos, binding.type, binding.mapping);
  const abs = Y.createAbsolutePositionFromRelativePosition(rel, binding.doc);
  return abs && abs.type instanceof Y.XmlText ? abs : null;
}

// What was typed to turn `before` into the editor's document: plain text
// ending at the caret, inside one line. Null for any other change.
function typed(before, state) {
  const { doc, selection } = state;
  const length = doc.content.size - before.content.size;
  const from = selection.head - length;
  const { $head } = selection;
  if (!selection.empty || length <= 0 || !$head.parent.isTextblock || from < $head.start()) return null;
  const text = doc.textBetween(from, selection.head);
  if (text.length !== length) return null;
  // `from` points into the old document. After a change across blocks it can
  // fall between two of them there, where nothing was typed.
  if (from > before.content.size || !before.resolve(from).parent.isTextblock) return null;
  const same = before.replace(from, from, doc.slice(from, selection.head)).eq(doc);
  return same ? { from, text } : null;
}

// The library keeps a map from each shared node to the editor node it shows,
// and works out every position from the sizes in it. Finding our line already
// right, it updates the map for the top block only, so the nodes under it
// (a list, its item, the line) would keep their old sizes. These are the
// entries to set, or null when the two trees do not line up.
function mapEntries(binding, ytext, doc, from) {
  const $from = doc.resolve(from);
  const run = [];
  let pos = $from.start();
  for (let i = 0, found = false; i < $from.parent.childCount; i++) {
    const child = $from.parent.child(i);
    if (child.isText) run.push(child);
    else if (found) break;
    else run.length = 0;
    pos += child.nodeSize;
    if (child.isText && pos > from) found = true;
  }
  const entries = [[ytext, run]];
  let y = ytext.parent;
  for (let depth = $from.depth; depth > 0; depth--, y = y.parent) {
    if (y?.nodeName !== $from.node(depth).type.name) return null;
    entries.push([y, $from.node(depth)]);
  }
  return y === binding.type ? entries : null;
}

// Put what was typed into the shared text at the caret. Returns the map entries
// to set once the library has run, or null having changed nothing: the library
// then writes the whole edit its own way. It must never stop the library, or
// the edit would not reach the shared document at all.
function insertTyped(binding, shown, state) {
  try {
    const t = typed(shown, state);
    const place = t && textPlace(binding, t.from);
    const entries = place && mapEntries(binding, place.type, state.doc, t.from);
    if (!entries) return null;
    place.type.insert(place.index, t.text);
    return entries;
  } catch (e) {
    console.warn('shared-caret: left this edit to the library', e);
    return null;
  }
}

// Call once the editor is bound to the shared document. Returns the undo.
export function keepTypingTogether(view) {
  const binding = ySyncPluginKey.getState(view.state)?.binding;
  if (!binding) return () => {};
  const { doc } = binding;

  // The caret to restore after a change from someone else: right AFTER the
  // character in front of it.
  const reanchor = () => {
    if (!view.state.selection.empty) return;
    binding.beforeTransactionSelection ??= getRelativeSelection(binding, view.state);
    const sel = binding.beforeTransactionSelection;
    const abs = sel.anchor && Y.createAbsolutePositionFromRelativePosition(sel.anchor, doc);
    if (!abs || !(abs.type instanceof Y.XmlText)) return;
    const asSaved = sel.anchor;
    const behind = Y.createRelativePositionFromTypeIndex(abs.type, abs.index, -1);
    // Read after the change is in. If the change removed the character in front
    // of the caret, "right after it" is the gap it left, so keep the library's
    // place: a caret at the end of a rewritten line stays at the end.
    const get = () => (behind.item && Y.getItem(doc.store, behind.item).deleted ? asSaved : behind);
    for (const end of ['anchor', 'head']) Object.defineProperty(sel, end, { get, enumerable: true, configurable: true });
  };

  const before = () => {
    try {
      reanchor();
    } catch (e) {
      console.warn('shared-caret: kept the library caret', e);
    }
  };

  let shown = view.state.doc; // what the shared document holds now
  const after = () => { shown = view.state.doc; };

  // Put typed text in at the caret ourselves. The library then finds that
  // line already right.
  const changed = binding._prosemirrorChanged;
  binding._prosemirrorChanged = function typingFirst(next) {
    const entries = next === view.state.doc ? insertTyped(this, shown, view.state) : null;
    changed.call(this, next);
    for (const [type, node] of entries || []) this.mapping.set(type, node);
    shown = next;
  };

  doc.on('beforeAllTransactions', before);
  doc.on('afterAllTransactions', after);
  return () => {
    doc.off('beforeAllTransactions', before);
    doc.off('afterAllTransactions', after);
    binding._prosemirrorChanged = changed;
  };
}
