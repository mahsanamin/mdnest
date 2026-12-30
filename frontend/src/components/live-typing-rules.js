// What the Live editor adds to the typing rules of Milkdown.
//
//   - linkInputRule: [text](address) becomes a link at the closing bracket.
//   - imageInputRule: ![text](address) becomes an image at the closing bracket.
//     Milkdown ships such a rule but never registers it, and its pattern is
//     not tied to the caret, so typing anywhere after one would fire it.
//   - listCheckboxInputRule: "- [ ] " on a line of a list makes it a task.
//   - listItemCaretPlugin: keeps the caret where it is while a new list item
//     is drawn.
//
// Input rules run for typed text only, never for a paste, and Milkdown does
// not run them in a code block.

import { nodeViewCtx, SchemaReady } from '@milkdown/core';
import { imageSchema, linkSchema } from '@milkdown/preset-commonmark';
import { InputRule } from '@milkdown/prose/inputrules';
import { $inputRule } from '@milkdown/utils';

// The text has no brackets, so [[note]](x) and [a] b (c) never match. The
// address may hold balanced brackets: at the first ")" of a_(b) it does not
// match yet.
const TYPED_LINK_RE = /\[([^[\]\n]*[^[\]\s][^[\]\n]*)\]\(((?:[^\s()<>]|\([^\s()<>]*\))+)(?:\s+"([^"\n]*)")?\)$/;

const isCode = (mark) => mark.type.name === 'inlineCode' || mark.type.spec.code;

export const linkInputRule = $inputRule((ctx) => new InputRule(TYPED_LINK_RE, (state, match, start, end) => {
  const [, text, href, title] = match;
  const before = match.input.slice(0, match.index);
  // ![alt](src) is an image, \[ is a bracket, and after an open ` it is code.
  if (/[!\\]$/.test(before) || (before.split('`').length - 1) % 2 === 1) return null;
  const link = linkSchema.type(ctx);
  let plain = state.doc.resolve(start).parent.type.allowsMarkType(link);
  state.doc.nodesBetween(start, end, (node) => {
    if (node.marks.some((m) => m.type === link || isCode(m))) plain = false;
  });
  if (!plain) return null;
  const textEnd = start + 1 + text.length;
  // Only the brackets and the address go, so bold in the text stays.
  return state.tr
    .delete(textEnd, end)
    .delete(start, start + 1)
    .addMark(start, textEnd - 1, link.create({ href, title: title || null }))
    .removeStoredMark(link);
}));

const TYPED_IMAGE_RE = /!\[([^[\]\n]*)\]\(((?:[^\s()<>]|\([^\s()<>]*\))+)(?:\s+"([^"\n]*)")?\)$/;

// \ in front makes it text, and after an open ` it is code.
const typedAsText = (match) => {
  const before = match.input.slice(0, match.index);
  return before.endsWith('\\') || (before.split('`').length - 1) % 2 === 1;
};

export const imageInputRule = $inputRule((ctx) => new InputRule(TYPED_IMAGE_RE, (state, match, start, end) => {
  const [, alt, src, title] = match;
  if (typedAsText(match)) return null;
  const image = imageSchema.type(ctx);
  const $start = state.doc.resolve(start);
  let plain = $start.parent.canReplaceWith($start.index(), $start.index(), image);
  state.doc.nodesBetween(start, end, (node) => { if (node.marks.some(isCode)) plain = false; });
  if (!plain) return null;
  return state.tr.replaceWith(start, end, image.create({ src, alt, title: title || '' }, null, $start.marks()));
}));

// Milkdown knows "[ ] " at the start of a list line, but in a list people type
// the whole "- [ ] ", as they would in a file.
export const listCheckboxInputRule = $inputRule(() => new InputRule(/^\s*[-+*]\s\[([ xX])\]\s$/, (state, match, start, end) => {
  const $start = state.doc.resolve(start);
  const depth = $start.depth - 1;
  if (depth < 1 || $start.node(depth).type.name !== 'list_item' || $start.index(depth) !== 0) return null;
  return state.tr
    .delete(start, end)
    .setNodeAttribute($start.before(depth), 'checked', match[1] !== ' ');
}));

// Milkdown's list item view remembers the caret when it is created and puts it
// back one frame later. A letter typed within that frame was then left behind
// the rest of the word ("book" became "ookb"). The editor state already has
// the right caret, so that late selection is dropped. The view's other
// transactions (ticking a checkbox) change the document and pass through.
export const listItemCaretPlugin = (ctx) => async () => {
  await ctx.wait(SchemaReady);
  let original = null;
  for (const [id, factory] of ctx.get(nodeViewCtx)) if (id === 'list_item') original = factory;
  if (!original) return () => {};
  const wrapped = (node, view, ...rest) => original(node, new Proxy(view, {
    get(target, prop) {
      if (prop === 'dispatch') return (tr) => { if (tr.docChanged) target.dispatch(tr); };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }), ...rest);
  ctx.update(nodeViewCtx, (views) => [...views, ['list_item', wrapped]]);
  return () => ctx.update(nodeViewCtx, (views) => views.filter(([, f]) => f !== wrapped));
};
