// @vitest-environment jsdom
//
// What the Live editor writes for empty lines: never a <br /> that was not in
// the file, and always the one that was.

import { describe, expect, it } from 'vitest';
import { Editor, rootCtx, defaultValueCtx, editorViewCtx, parserCtx, serializerCtx } from '@milkdown/core';
import { commonmark, paragraphSchema, remarkPreserveEmptyLinePlugin } from '@milkdown/preset-commonmark';
import { extendListItemSchemaForTask, gfm, tableCellSchema, tableHeaderSchema } from '@milkdown/preset-gfm';
import { blankLines, keepBlankLines, restoreCaretLine, withBlankCell, withBlankParagraph, withBlankTask } from '../blank-lines.js';

async function load(md) {
  const editor = Editor.make().config((ctx) => {
    ctx.set(rootCtx, document.createElement('div'));
    ctx.set(defaultValueCtx, md);
    ctx.update(paragraphSchema.key, withBlankParagraph);
    ctx.update(tableCellSchema.key, withBlankCell);
    ctx.update(tableHeaderSchema.key, withBlankCell);
    ctx.update(extendListItemSchemaForTask.key, withBlankTask);
  }).use(commonmark).use(gfm);
  await editor.remove(remarkPreserveEmptyLinePlugin);
  await editor.use(blankLines).create();
  return editor.action((ctx) => ({
    view: ctx.get(editorViewCtx), parse: ctx.get(parserCtx), write: ctx.get(serializerCtx),
  }));
}
const p = (view, text) => view.state.schema.nodes.paragraph.create(null, text ? view.state.schema.text(text) : null);
const doc = (view, ...lines) => view.state.schema.nodes.doc.create(null, lines.map((t) => p(view, t)));

describe('empty lines', () => {
  it('writes one or several as one empty line, and none at the end', async () => {
    const { view, write } = await load('');
    expect(write(doc(view, 'a', '', 'b', ''))).toBe('a\n\nb\n');
    expect(write(doc(view, 'a', '', '', '', 'b', '', ''))).toBe('a\n\nb\n');
    expect(write(doc(view, ''))).toBe('');
  });

  it.each([
    'a\n\n<br />\n\nb\n',
    'a\n\n<br>\n\n<br/>\n\nb\n\n<br />\n',
    'line<br />next\n',
    '> quote\n>\n> <br />\n',
    '* one\n\n  <br />\n* two\n',
    '* <br />\n* two\n',
    '* [ ] <br />\n',
    '| a      | b |\n| ------ | - |\n| <br /> | 2 |\n| <br>   |   |\n',
    '| <br /> | b |\n| :----: | - |\n|    1   | 2 |\n',
  ])('writes a tag that was in the file back as it was: %j', async (md) => {
    const { view, write } = await load(md);
    expect(write(view.state.doc)).toBe(md);
  });

  it.each([
    '* one\n*\n* three\n',
    '* [ ]\n* [x]\n* [ ] three\n',
    '* [ ]\n  * inside\n',
    '*\n',
    '1. one\n2.\n',
    '| a | b |\n| - | - |\n|   | 2 |\n',
  ])('keeps an empty list line, checkbox or cell without a tag: %j', async (md) => {
    const { view, parse, write } = await load(md);
    expect(write(view.state.doc)).toBe(md);
    expect(write(parse(write(view.state.doc)))).toBe(md);
  });

  it('forgets the tag of a line that got text', async () => {
    const { view, write } = await load('a\n\n<br />\n\nb\n\n<br />\n');
    const { TextSelection } = await import('@milkdown/prose/state');
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 4)));
    view.dispatch(view.state.tr.insertText('x'));
    expect(write(view.state.doc)).toBe('a\n\nx\n\nb\n\n<br />\n');
    view.dispatch(view.state.tr.delete(4, 5));
    expect(write(view.state.doc)).toBe('a\n\nb\n\n<br />\n');
  });

  it('reads an empty checkbox as a checkbox', async () => {
    const { view } = await load('* [x]\n');
    const item = view.state.doc.firstChild.firstChild;
    expect(item.attrs.checked).toBe(true);
    expect(item.textContent).toBe('');
  });
});

describe('keepBlankLines', () => {
  const lines = (d) => { const out = []; d.forEach((n) => out.push(n.textContent)); return out; };
  const key = (n) => JSON.stringify(n.toJSON());
  it('puts the empty lines on screen into a document from the file', async () => {
    const { view } = await load('');
    const run = (now, file, head = 0) => lines(keepBlankLines(doc(view, ...now), doc(view, ...file), key, head));
    expect(run(['a', '', 'b'], ['a', 'b', 'c'])).toEqual(['a', '', 'b', 'c']);
    expect(run(['a', '', '', 'b'], ['new', 'a', 'b'])).toEqual(['new', 'a', '', '', 'b']);
    expect(run(['a', '', 'b'], ['a changed', 'b'])).toEqual(['a changed', '', 'b']);
    // At the end only with the caret in it: "a" is 3 long, so 4 is inside.
    expect(run(['a', ''], ['a', 'agent'])).toEqual(['a', 'agent']);
    expect(run(['a', ''], ['a', 'agent'], 4)).toEqual(['a', '', 'agent']);
    expect(run(['a', 'b'], ['a'])).toEqual(['a']);
  });
});

describe('restoreCaretLine', () => {
  const key = (n) => JSON.stringify(n.toJSON());
  it('puts back the empty line the caret was in, once', async () => {
    const { view } = await load('');
    const { EditorState } = await import('@milkdown/prose/state');
    const run = (before, shared, head) => {
      const { tr } = EditorState.create({ doc: doc(view, ...shared) });
      const out = [];
      restoreCaretLine(tr, doc(view, ...before), head, key).doc.forEach((n) => out.push(n.textContent));
      return out;
    };
    expect(run(['a', '', 'b'], ['a', 'b'], 4)).toEqual(['a', '', 'b']);
    expect(run(['a', ''], ['a'], 4)).toEqual(['a', '']);
    expect(run(['a', '', 'b'], ['a', '', 'b'], 4)).toEqual(['a', '', 'b']);
    expect(run(['a', '', 'b'], ['a', 'b'], 1)).toEqual(['a', 'b']); // caret in text
  });
});
