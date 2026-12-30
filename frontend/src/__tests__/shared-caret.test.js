// @vitest-environment jsdom
// Two real editors on one shared document, with shared-caret.js on the first
// (T-106). The second is what the other person sees.
import { afterEach, expect, test } from 'vitest';
import * as Y from 'yjs';
import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { ySyncPlugin } from 'y-prosemirror';
import { keepTypingTogether } from '../shared-caret';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*', toDOM: () => ['p', 0] },
    blockquote: { group: 'block', content: 'block+', toDOM: () => ['blockquote', 0] },
    bullet_list: { group: 'block', content: 'list_item+', toDOM: () => ['ul', 0] },
    list_item: { content: 'paragraph block*', toDOM: () => ['li', 0] },
    text: {},
  },
});

const p = (text) => schema.node('paragraph', null, text ? [schema.text(text)] : []);
const list = (...items) => schema.node('bullet_list', null, items.map((t) => schema.node('list_item', null, [p(t)])));
const quote = (text) => schema.node('blockquote', null, [p(text)]);

let views = [];
afterEach(() => { views.forEach((v) => v.destroy()); views = []; });

function editor(ydoc) {
  const view = new EditorView(document.body.appendChild(document.createElement('div')), {
    state: EditorState.create({ schema, plugins: [ySyncPlugin(ydoc.getXmlFragment('doc'))] }),
  });
  views.push(view);
  return view;
}

// Both editors open on `blocks`, the first with shared-caret installed.
function pair(...blocks) {
  const one = new Y.Doc();
  const two = new Y.Doc();
  one.on('update', (u, origin) => { if (origin !== 'relay') Y.applyUpdate(two, u, 'relay'); });
  two.on('update', (u, origin) => { if (origin !== 'relay') Y.applyUpdate(one, u, 'relay'); });
  const a = editor(one);
  a.dispatch(a.state.tr.replaceWith(0, a.state.doc.content.size, blocks));
  const b = editor(two);
  keepTypingTogether(a);
  return { a, b, one, two };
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
