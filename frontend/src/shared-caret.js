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
import { ySyncPluginKey, getRelativeSelection } from 'y-prosemirror';

// The editor's children as the shared document groups them: each run of text
// is one XmlText, every other node its own element.
function grouped(node) {
  const out = [];
  let run = null;
  node.forEach((child) => {
    if (!child.isText) {
      out.push(child);
      run = null;
    } else if (run) {
      run.push(child);
    } else {
      out.push((run = [child]));
    }
  });
  return out;
}

const letters = (nodes) => nodes.map((n) => n.text).join('');

// The characters of a shared text. toDelta() gives them too, but builds the
// formatting as well, which is far slower over a whole document.
function lettersOf(ytext) {
  let out = '';
  for (let item = ytext._start; item; item = item.right) {
    if (!item.deleted && item.content instanceof Y.ContentString) out += item.content.str;
  }
  return out;
}

// Whether the shared node holds what this editor node shows: the same shape
// and the same characters, all the way down. The two can differ (a table cell
// the editor added by itself to square up a table), and then no position in
// one can be trusted in the other.
function holds(y, node) {
  const kids = grouped(node);
  if (y.length !== kids.length) return false;
  return y.toArray().every((child, i) => {
    const kid = kids[i];
    // An element has no letters and a text has no name, so a shared node of
    // the other sort never matches.
    if (Array.isArray(kid)) return lettersOf(child) === letters(kid);
    return child.nodeName === kid.type.name && holds(child, kid);
  });
}

// What was typed to turn `before` into the editor's document: plain text
// ending at the caret, inside one line. Null for any other change. A line
// break or an image is not text, though a break reads as "\n".
function typed(before, state) {
  const { doc, selection } = state;
  const length = doc.content.size - before.content.size;
  const from = selection.head - length;
  if (length <= 0 || from < selection.$head.start()) return null;
  const slice = doc.slice(from, selection.head);
  // Only letters count, so a break or an image leaves them short of `length`.
  const text = letters(slice.content.content);
  if (text.length !== length) return null;
  try {
    return before.replace(from, from, slice).eq(doc) ? { from, text } : null;
  } catch {
    // `from` points into the old document. After a change across blocks it
    // may not even be a place text fits there.
    return null;
  }
}

// The shared nodes down to the line at `pos`, walking the same child numbers as
// the editor's document. `entries` pairs each with what it shows there, the
// text first; `offset` is the place inside that text. Null when `pos` has no
// text beside it.
function lineAt(root, doc, pos) {
  const $pos = doc.resolve(pos);
  const above = [];
  let y = root;
  for (let depth = 1; depth <= $pos.depth; depth++) {
    y = y.get($pos.index(depth - 1));
    above.unshift([y, $pos.node(depth)]);
  }
  let start = 0;
  const kids = grouped($pos.parent);
  for (let i = 0; i < kids.length; i++) {
    const length = Array.isArray(kids[i]) ? letters(kids[i]).length : 1;
    const offset = $pos.parentOffset - start;
    if (Array.isArray(kids[i]) && offset >= 0 && offset <= length) {
      return { ytext: y.get(i), offset, entries: [[y.get(i), kids[i]], ...above] };
    }
    start += length;
  }
  return null;
}

// Where in the shared document to put what was just typed, or null unless that
// document is proven to hold exactly what the editor showed before it.
export function placeOfTyping(root, shown, state) {
  const t = typed(shown, state);
  if (!t || !holds(root, shown)) return null;
  const line = lineAt(root, shown, t.from);
  return line && { ...t, ytext: line.ytext, offset: line.offset };
}

// Put what was typed into the shared text at the caret. Returns where it went,
// or null having changed nothing: the library then writes the whole edit its
// own way. It must never stop the library, or the edit would not reach the
// shared document at all.
function insertTyped(binding, shown, state) {
  try {
    const place = placeOfTyping(binding.type, shown, state);
    if (!place) return null;
    place.ytext.insert(place.offset, place.text);
    return place;
  } catch (e) {
    console.warn('shared-caret: left this edit to the library', e);
    return null;
  }
}

// The library keeps a map from each shared node to the editor node it shows,
// and works out every position from the sizes in it. Finding our line already
// right, it updates the map for the top block only, so the nodes under it
// (a list, its item, the line) would keep their old sizes. It also never looks
// again at a node the map calls unchanged, so set these only once the block
// around the line is proven to match.
function remap(binding, doc, from) {
  try {
    const line = lineAt(binding.type, doc, from);
    const top = line.entries.at(-1); // the block in the document
    if (!holds(...top)) return;
    for (const [type, node] of line.entries) binding.mapping.set(type, node);
  } catch (e) {
    console.warn('shared-caret: left the position map to the library', e);
  }
}

// Call once the editor is bound to the shared document. Returns the undo.
export function keepTypingTogether(view) {
  const binding = ySyncPluginKey.getState(view.state)?.binding;
  // Not there, or a library that works another way: change nothing.
  const changed = binding?._prosemirrorChanged;
  if (typeof changed !== 'function') return () => {};
  const { doc } = binding;

  // A caret their delete moved is not where you put it, so it is the library's
  // until you move or type: their undo then puts it back behind the restored
  // text. `pushed` is that caret; the next move or letter makes a new object.
  let pushed = null;
  let lost = false; // this change took the caret's place, or it was gone

  // The caret to restore after a change from someone else: right AFTER the
  // character in front of it.
  const reanchor = () => {
    if (!view.state.selection.empty) return;
    if (view.state.selection === pushed) {
      lost = true;
      return;
    }
    binding.beforeTransactionSelection ??= getRelativeSelection(binding, view.state);
    const sel = binding.beforeTransactionSelection;
    const abs = sel.anchor && Y.createAbsolutePositionFromRelativePosition(sel.anchor, doc);
    if (!abs || !(abs.type instanceof Y.XmlText)) return;
    const asSaved = sel.anchor;
    const behind = Y.createRelativePositionFromTypeIndex(abs.type, abs.index, -1);
    // Read after the change is in. If the change removed the character in front
    // of the caret, "right after it" is the gap it left, so keep the library's
    // place: a caret at the end of a rewritten line stays at the end.
    const get = () => {
      if (!behind.item || !Y.getItem(doc.store, behind.item).deleted) return behind;
      lost = true;
      return asSaved;
    };
    for (const end of ['anchor', 'head']) Object.defineProperty(sel, end, { get, enumerable: true, configurable: true });
  };

  // Only for someone else's change. Your own undo and redo also pass through
  // the shared document, and there the library knows where the caret belongs.
  const before = (transaction) => {
    if (transaction.local) return;
    try {
      reanchor();
    } catch (e) {
      console.warn('shared-caret: kept the library caret', e);
    }
  };

  let shown = view.state.doc; // what the shared document holds now
  const after = () => {
    shown = view.state.doc;
    if (lost) pushed = view.state.selection;
    lost = false;
  };

  // Put typed text in at the caret ourselves. The library then finds that
  // line already right.
  binding._prosemirrorChanged = function typingFirst(next, ...rest) {
    const place = insertTyped(this, shown, view.state);
    changed.call(this, next, ...rest);
    if (place) remap(this, next, place.from);
  };

  doc.on('beforeTransaction', before);
  doc.on('afterAllTransactions', after);
  return () => {
    doc.off('beforeTransaction', before);
    doc.off('afterAllTransactions', after);
    binding._prosemirrorChanged = changed;
  };
}
