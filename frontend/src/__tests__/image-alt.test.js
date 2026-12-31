// @vitest-environment jsdom
//
// An image alone on its line keeps its alt text, title and address in the
// Live editor, after an edit elsewhere and through the shared document.

import { describe, expect, it } from 'vitest';
import { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx } from '@milkdown/core';
import { commonmark, imageSchema } from '@milkdown/preset-commonmark';
import { imageBlockSchema, remarkImageBlockPlugin } from '@milkdown/components/image-block';
import { prosemirrorToYXmlFragment, yXmlFragmentToProseMirrorRootNode } from 'y-prosemirror';
import * as Y from 'yjs';
import { withDefaultImageTitle } from '../image-title-default.js';
import { withImageAlt } from '../image-alt.js';

async function load(md) {
  const editor = Editor.make().config((ctx) => {
    ctx.set(rootCtx, document.createElement('div'));
    ctx.set(defaultValueCtx, md);
    ctx.update(imageSchema.key, withDefaultImageTitle);
    ctx.update(imageBlockSchema.key, withDefaultImageTitle);
    ctx.update(imageBlockSchema.key, withImageAlt);
  }).use(commonmark).use(remarkImageBlockPlugin).use(imageBlockSchema);
  await editor.create();
  return editor.action((ctx) => ({ view: ctx.get(editorViewCtx), write: ctx.get(serializerCtx) }));
}

const block = (view) => {
  let found = null;
  view.state.doc.descendants((node, pos) => { if (node.type.name === 'image-block') found = { node, pos }; });
  return found;
};

const FORMS = [
  '![some alt](pic.png)\n',
  '![some alt](pic.png "My title")\n',
  '![some alt](images/pic.png)\n',
  '![some alt](<my pic.png>)\n',
  '![2024](pic.png)\n',
  '![1.5](pic.png)\n',
  '![1.00](pic.png)\n',
  '![0.50](pic.png "half")\n',
  '![](pic.png)\n',
  'see ![some alt](pic.png) here\n',
  'first\n\n![some alt](nope.png)\n\nlast\n',
];

describe('an image alone on its line', () => {
  it.each(FORMS)('is written as it was read: %j', async (md) => {
    const { view, write } = await load(md);
    expect(write(view.state.doc)).toBe(md);
    view.dispatch(view.state.tr.insert(view.state.doc.content.size, view.state.schema.nodes.paragraph.create(null, view.state.schema.text('typed'))));
    expect(write(view.state.doc)).toBe(`${md}\ntyped\n`);
    const fragment = new Y.Doc().getXmlFragment('prosemirror');
    prosemirrorToYXmlFragment(view.state.doc, fragment);
    expect(write(yXmlFragmentToProseMirrorRootNode(fragment, view.state.schema))).toBe(`${md}\ntyped\n`);
  });

  it('gets its size written when it is resized, and its alt text back at full size', async () => {
    const { view, write } = await load('![a cat](c.png)\n');
    const resize = (ratio) => view.dispatch(view.state.tr.setNodeAttribute(block(view).pos, 'ratio', ratio));
    resize(0.5);
    expect(write(view.state.doc)).toBe('![0.50](c.png)\n');
    resize(1);
    expect(write(view.state.doc)).toBe('![a cat](c.png)\n');
  });

  it('keeps the size it was saved with, and can go back to full size', async () => {
    const { view, write } = await load('![0.50](c.png)\n');
    expect(block(view).node.attrs.ratio).toBe(0.5);
    view.dispatch(view.state.tr.setNodeAttribute(block(view).pos, 'ratio', 1));
    expect(write(view.state.doc)).toBe('![1.00](c.png)\n');
  });
});
