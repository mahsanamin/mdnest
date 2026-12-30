// The size of an image set in the Live editor, read by Preview. Milkdown's
// image block keeps the size as a scale in the image's alt text and saves it
// that way: `![0.50](photo.png)` is the picture at half size. Preview draws
// the same size from the same text, so the note file needs nothing extra.
// Pure module: a marked extension and the <img> it leads to; no React.
import { escapeHtml } from './wikilink.js';

// Exactly what Milkdown writes (ratio.toFixed(2)): digits, a dot and two
// decimals. "2.5", "1", "50%" or " 0.50" are a person's alt text and stay
// alt text. "0.00" is no size (Milkdown reads it as full size).
const SCALE_RE = /^\d{1,3}\.\d{2}$/;

// The scale an alt text stands for, or null when it is plain alt text.
export function imageScale(alt) {
  if (typeof alt !== 'string' || !SCALE_RE.test(alt)) return null;
  const scale = Number(alt);
  return scale > 0 ? scale : null;
}

// Marks the images that have a size: token.scale on the image token, for
// the image renderer. Milkdown makes an image block, the only kind with a
// size, from an image that is alone in its paragraph. An image inside a line
// of text keeps its alt text in the Live editor, so it does here too. (A
// list item without blank lines holds a "text" token where a paragraph
// would be.)
export const imageScaleExtension = {
  walkTokens(token) {
    if (token.type !== 'paragraph' && token.type !== 'text') return;
    const only = token.tokens && token.tokens.length === 1 ? token.tokens[0] : null;
    if (!only || only.type !== 'image') return;
    const scale = imageScale(only.text);
    if (scale) only.scale = scale;
  },
};

// The inline style for a scale, built from the number alone so a note can
// put nothing else in it. zoom scales the picture's own size, and the
// max-width keeps the same share of the pane for a picture wider than the
// pane (Preview caps images at 100% of it). A scale over 1 never makes the
// picture wider than the pane. Full size needs no style.
export function scaleStyle(scale) {
  if (!(scale > 0) || scale === 1) return '';
  return `zoom:${scale};max-width:${Math.min(100, Math.round(scale * 100))}%`;
}

// The note supplies the address, so every value goes inside its quotes: a
// quote of its own would end the value and start a new attribute, and the
// address can carry the sign-in token (img-src.js). Only the quote is
// replaced, so entities such as &amp; read as before.
function inQuotes(value) {
  return String(value).replace(/"/g, '&quot;');
}

// The <img> for an image with a size. The alt text was the size, not a
// description, so it is not repeated: like the Live editor, the caption
// (the Markdown title) is the alt text, or none.
function scaledImageHtml(src, title, scale) {
  const style = scaleStyle(scale);
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  const styleAttr = style ? ` style="${style}"` : '';
  return `<img src="${inQuotes(src)}" alt="${escapeHtml(title || '')}"${titleAttr}${styleAttr} />`;
}

// The <img> for any Markdown image, sized or not.
export function imageHtml(src, title, text, scale) {
  if (scale) return scaledImageHtml(src, title, scale);
  const titleAttr = title ? ` title="${inQuotes(title)}"` : '';
  return `<img src="${inQuotes(src)}" alt="${inQuotes(text || '')}"${titleAttr} />`;
}
