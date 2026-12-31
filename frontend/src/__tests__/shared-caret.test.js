// @vitest-environment jsdom
// Two real editors on one shared document, with shared-caret.js on the first
// (T-106). The second is what the other person sees.
import { afterEach, expect, test, vi } from 'vitest';
import * as Y from 'yjs';
import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { tableEditing, tableNodes, addColumnAfter, addRowAfter } from 'prosemirror-tables';
import { ySyncPlugin, ySyncPluginKey } from 'y-prosemirror';
import { keepTypingTogether, placeOfTyping } from '../shared-caret';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*', toDOM: () => ['p', 0] },
    blockquote: { group: 'block', content: 'block+', toDOM: () => ['blockquote', 0] },
    // Holds what a quote holds: only its name tells them apart.
    aside: { group: 'block', content: 'block+', toDOM: () => ['aside', 0] },
    bullet_list: { group: 'block', content: 'list_item+', toDOM: () => ['ul', 0] },
    list_item: { content: 'paragraph block*', toDOM: () => ['li', 0] },
    ...tableNodes({ tableGroup: 'block', cellContent: 'paragraph+', cellAttributes: {} }),
    // As Milkdown's line break: not text, though it reads as "\n".
    hard_break: { inline: true, group: 'inline', leafText: () => '\n', toDOM: () => ['br'] },
    text: { group: 'inline' },
  },
});

const p = (text) => schema.node('paragraph', null, text ? [schema.text(text)] : []);
const list = (...items) => schema.node('bullet_list', null, items.map((t) => schema.node('list_item', null, [p(t)])));
const quote = (text) => schema.node('blockquote', null, [p(text)]);

let views = [];
afterEach(() => { views.forEach((v) => v.destroy()); views = []; vi.restoreAllMocks(); });

function editor(ydoc) {
  const view = new EditorView(document.body.appendChild(document.createElement('div')), {
    state: EditorState.create({ schema, plugins: [ySyncPlugin(ydoc.getXmlFragment('doc')), tableEditing()] }),
  });
  views.push(view);
  return view;
}

// Both editors open on `blocks`, the first with shared-caret installed.
function pair(...blocks) {
  return start(keepTypingTogether, ...blocks);
}

function start(install, ...blocks) {
  const one = new Y.Doc();
  const two = new Y.Doc();
  // While held, each side's changes wait, as on a slow connection.
  const link = { held: null };
  const send = (to) => (u, origin) => {
    if (origin === 'relay') return;
    if (link.held) link.held.push([to, u]);
    else Y.applyUpdate(to, u, 'relay');
  };
  one.on('update', send(two));
  two.on('update', send(one));
  const hold = () => { link.held = []; };
  const release = () => { const queue = link.held; link.held = null; for (const [to, u] of queue) Y.applyUpdate(to, u, 'relay'); };
  const a = editor(one);
  a.dispatch(a.state.tr.replaceWith(0, a.state.doc.content.size, blocks));
  const b = editor(two);
  install(a);
  const binding = ySyncPluginKey.getState(a.state).binding;
  const shared = one.getXmlFragment('doc');
  return { a, b, one, two, hold, release, binding, shared };
}

// The position right after `words`.
function after(view, words) {
  let at = -1;
  view.state.doc.descendants((node, pos) => {
    if (at < 0 && node.isText && node.text.includes(words)) at = pos + node.text.indexOf(words) + words.length;
  });
  return at;
}

const select = (view, from, to = from) => view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
const type = (view, text) => view.dispatch(view.state.tr.insertText(text));

const SENTENCE = 'A sentence that is a good deal longer than everything that was selected before it.';

// Every place the selection can end: where the difference in size points in the
// old document depends on it, and for some it is between two blocks.
const ends = (doc) => {
  const found = [];
  doc.descendants((node, pos) => {
    if (node.isText) for (let i = 1; i <= node.nodeSize; i++) found.push(pos + i);
  });
  return found;
};

test.each([
  ['a paragraph into a list', () => [p('Shopping:'), list('milk', 'eggs')]],
  ['a list into a paragraph', () => [list('milk', 'eggs'), p('Shopping:')]],
  ['a quote into a paragraph', () => [quote('milk and eggs'), p('Shopping:')]],
])('text inserted over a selection from %s reaches the other person', (_, blocks) => {
  const warn = vi.spyOn(console, 'warn');
  const lost = [];
  for (const end of ends(schema.node('doc', null, blocks()))) {
    const { a, b } = pair(...blocks());
    select(a, TextSelection.atStart(a.state.doc).from, end);
    try {
      type(a, SENTENCE);
      // Their next letter must not take the sentence away.
      select(b, TextSelection.atEnd(b.state.doc).from);
      type(b, '!');
      if (!a.state.doc.textContent.includes(SENTENCE) || !b.state.doc.eq(a.state.doc)) lost.push(end);
    } catch (e) {
      lost.push(`${end}: ${e.message}`);
    }
  }
  expect(lost).toEqual([]);
  // Such a change is turned down on purpose, not caught after it threw.
  expect(warn.mock.calls.filter(([what]) => String(what).startsWith('shared-caret'))).toEqual([]);
});

test('letters typed after such an insert still go where they are typed', () => {
  const { a, b } = pair(p('Shopping:'), list('milk', 'eggs'));
  select(a, TextSelection.atStart(a.state.doc).from, after(a, 'eg'));
  type(a, SENTENCE);
  for (const letter of ' more') type(a, letter);
  expect(b.state.doc.textContent).toContain(`${SENTENCE} more`);
  expect(b.state.doc.toJSON()).toEqual(a.state.doc.toJSON());
});

test('their letter at your caret lands after yours', () => {
  const { a, b } = pair(p('Notes: '));
  select(a, after(a, 'Notes: '));
  select(b, after(b, 'Notes: '));
  type(a, 'a');
  type(b, 'x');
  type(a, 'b');
  expect(a.state.doc.textContent).toBe('Notes: abx');
});

test('a caret at the end of a line someone else rewrites stays at the end', () => {
  const { a, two } = pair(p('version two'));
  select(a, after(a, 'version two'));
  const line = two.getXmlFragment('doc').get(0).get(0);
  two.transact(() => { line.delete(8, 3); line.insert(8, 'one'); });
  expect(a.state.doc.textContent).toBe('version one');
  expect(a.state.selection.head).toBe(after(a, 'version one'));
});

const linesOf = (view) => {
  const found = [];
  view.state.doc.descendants((node) => { if (node.isTextblock) found.push(node.textContent); });
  return found;
};

test('a line break leaves no newline beside it in the shared document', () => {
  const { a, b, shared } = pair(p(''));
  select(a, 1);
  for (const letter of 'hello') type(a, letter);
  a.dispatch(a.state.tr.replaceSelectionWith(schema.node('hard_break')));
  expect(shared.get(0).get(0).toString()).toBe('hello');
  expect(b.state.doc.toJSON()).toEqual(a.state.doc.toJSON());
});

test('a letter typed while a table is being squared up stays on its line', () => {
  const cell = (text) => schema.node('table_cell', null, [p(text)]);
  const row = (...texts) => schema.node('table_row', null, texts.map(cell));
  const { a, b, hold, release } = pair(schema.node('table', null, [row('1', '2'), row('3', '4')]), p('first line'), p('second line here'));
  const inside = after(a, '4');
  hold();
  select(a, inside);
  addRowAfter(a.state, a.dispatch);
  select(b, after(b, '4'));
  addColumnAfter(b.state, b.dispatch);
  select(a, after(a, 'first line'));
  release();
  type(a, 'X');
  expect(linesOf(b)).toContain('first lineX');
  expect(linesOf(b)).toContain('second line here');
  expect(linesOf(a)).toEqual(linesOf(b));
});

test('letters typed in a list go on in order after theirs arrive', () => {
  const { a, b } = pair(list('milk', 'eggs'), p('end'));
  select(a, after(a, 'milk'));
  for (const letter of ' and') type(a, letter);
  select(b, after(b, 'end'));
  type(b, '!');
  for (const letter of ' tea') type(a, letter);
  expect(linesOf(a)).toEqual(['milk and tea', 'eggs', 'end!']);
  expect(linesOf(b)).toEqual(linesOf(a));
});

// Where the typing would go: null unless the shared document is proven to hold
// what the editor showed. `spoil` changes the shared document out of sight.
function placeAfterTyping(spoil) {
  const { a, binding, shared } = pair(p('one'), quote('two'));
  select(a, after(a, 'one'));
  if (spoil) binding.mux(() => spoil(shared));
  const shown = a.state.doc;
  const state = a.state.apply(a.state.tr.insertText('X'));
  return placeOfTyping(shared, shown, state);
}

test('a place is given when the shared document holds what was shown', () => {
  expect(placeAfterTyping()).toMatchObject({ offset: 3, text: 'X' });
});

test.each([
  ['other letters somewhere', (f) => f.get(1).get(0).get(0).insert(0, 'z')],
  ['one node more', (f) => f.insert(2, [new Y.XmlElement('paragraph')])],
  ['another kind of node', (f) => { const el = new Y.XmlElement('aside'); const line = new Y.XmlElement('paragraph'); line.insert(0, [new Y.XmlText('two')]); el.insert(0, [line]); f.delete(1, 1); f.insert(1, [el]); }],
])('no place is given when the shared document has %s', (_, spoil) => {
  expect(placeAfterTyping(spoil)).toBeNull();
});

test('no place is given for a line break', () => {
  const { a, shared } = pair(p('one'));
  select(a, after(a, 'one'));
  const state = a.state.apply(a.state.tr.replaceSelectionWith(schema.node('hard_break')));
  expect(placeOfTyping(shared, a.state.doc, state)).toBeNull();
});

test('typing still reaches the other person when putting it at the caret fails', () => {
  const { a, b } = pair(p('Notes: '));
  select(a, after(a, 'Notes: '));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(Y.XmlText.prototype, 'insert').mockImplementationOnce(() => { throw new Error('no'); });
  type(a, 'a');
  expect(b.state.doc.textContent).toBe('Notes: a');
});

test('their change still arrives when keeping the caret fails', () => {
  const { a, b, binding } = pair(p('Notes: '), p('other'));
  select(a, after(a, 'Notes: '));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let failed = false;
  const place = {};
  for (const end of ['anchor', 'head']) {
    Object.defineProperty(place, end, {
      configurable: true,
      enumerable: true,
      get: () => { if (!failed) { failed = true; throw new Error('no'); } return null; },
    });
  }
  binding.beforeTransactionSelection = place;
  select(b, after(b, 'other'));
  type(b, '!');
  expect(a.state.doc.textContent).toBe('Notes: other!');
});

// The library's own step, with something done to the shared document after it.
function typeWithLibrary(then) {
  const { a, binding, shared } = start(() => {}, p('one'));
  const real = binding._prosemirrorChanged;
  binding._prosemirrorChanged = function library(next) {
    real.call(this, next);
    if (next.textContent === 'oneX') then(shared); // only after the typing
  };
  keepTypingTogether(a);
  select(a, after(a, 'one'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  type(a, 'X');
  return { binding, shared, warn };
}

test('the position map is left alone when the line does not match afterwards', () => {
  const { binding, shared } = typeWithLibrary((f) => f.get(0).get(0).insert(0, 'z'));
  const mapped = binding.mapping.get(shared.get(0).get(0));
  expect(mapped.map((n) => n.text)).not.toEqual(['oneX']);
});

test('a line that is gone afterwards stops nothing', () => {
  const { warn } = typeWithLibrary((f) => f.delete(0, f.length));
  expect(warn).toHaveBeenCalledWith('shared-caret: left the position map to the library', expect.anything());
});
