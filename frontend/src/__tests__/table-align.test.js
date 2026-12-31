// @vitest-environment jsdom
//
// A column with no colons in its divider row has no alignment. Shared editing
// keeps the note in Yjs, which does not store a null attribute, so the schema
// default must be null too or typing anywhere rewrites every divider (T-292).

import { describe, expect, it } from 'vitest';
import { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx } from '@milkdown/core';
import { commonmark, paragraphSchema, remarkPreserveEmptyLinePlugin } from '@milkdown/preset-commonmark';
import { gfm, tableCellSchema, tableHeaderSchema } from '@milkdown/preset-gfm';
import { DOMParser } from '@milkdown/prose/model';
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror';
import * as Y from 'yjs';
import { blankLines, withBlankCell, withBlankParagraph } from '../blank-lines.js';
import { withUnalignedCell } from '../table-align.js';

async function load(md) {
  const editor = Editor.make().config((ctx) => {
    ctx.set(rootCtx, document.createElement('div'));
    ctx.set(defaultValueCtx, md);
    ctx.update(paragraphSchema.key, withBlankParagraph);
    ctx.update(tableCellSchema.key, withBlankCell);
    ctx.update(tableHeaderSchema.key, withBlankCell);
    ctx.update(tableCellSchema.key, withUnalignedCell);
    ctx.update(tableHeaderSchema.key, withUnalignedCell);
  }).use(commonmark).use(gfm);
  await editor.remove(remarkPreserveEmptyLinePlugin);
  await editor.use(blankLines).create();
  return editor.action((ctx) => ({ view: ctx.get(editorViewCtx), write: ctx.get(serializerCtx) }));
}

// What a room gives back: the seeded document, read from a second client.
function shared(view) {
  const here = new Y.Doc();
  prosemirrorToYXmlFragment(view.state.doc, here.getXmlFragment('prosemirror'));
  const there = new Y.Doc();
  Y.applyUpdate(there, Y.encodeStateAsUpdate(here));
  return yXmlFragmentToProseMirrorRootNode(there.getXmlFragment('prosemirror'), view.state.schema);
}

const TABLES = [
  '| x      | y |\n| ------ | - |\n| <br /> | 2 |\n',
  '| left | center | right |\n| :--- | :----: | ----: |\n| 1    |    2   |     3 |\n',
  '| a | left | b | center | right |\n| - | :--- | - | :----: | ----: |\n| 1 | 2    | 3 |    4   |     5 |\n',
  'text\n\n| a | b |\n| - | - |\n|   | 2 |\n\n| c  |\n| :- |\n| 3  |\n',
];

describe('table alignment', () => {
  it.each(TABLES)('is written as it was read, alone and in a shared room: %j', async (md) => {
    const { view, write } = await load(md);
    expect(write(view.state.doc)).toBe(md);
    expect(write(shared(view))).toBe(md);
  });

  it('puts a style on screen only where the file has colons, and reads it back', async () => {
    const { view } = await load('| a | b | c |\n| - | :- | -: |\n| 1 | 2 | 3 |\n');
    const table = view.dom.querySelector('table') || view.dom;
    const styles = [...table.querySelectorAll('th, td')].map((cell) => cell.style.textAlign);
    expect(styles).toEqual(['', 'left', 'right', '', 'left', 'right']);
    // What a paste inside the editor or from another page reads.
    const read = DOMParser.fromSchema(view.state.schema).parse(view.dom);
    const aligns = [];
    read.descendants((node) => { if ('alignment' in node.attrs) aligns.push(node.attrs.alignment); });
    expect(aligns).toEqual([null, 'left', 'right', null, 'left', 'right']);
  });
});
