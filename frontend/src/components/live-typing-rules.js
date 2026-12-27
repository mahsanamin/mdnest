// What the Live editor adds to the typing rules of Milkdown.
//
//   - linkInputRule: [text](address) becomes a link at the closing bracket.
//
// Input rules run for typed text only, never for a paste, and Milkdown does
// not run them in a code block.

import { linkSchema } from '@milkdown/preset-commonmark';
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
