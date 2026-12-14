// The Outline side panel: the open note's headings, read from the pane that
// shows them, and which one the reader is in. Pure apart from the DOM nodes it
// is handed; no React (components/OutlinePanel.jsx draws it).
import { HEADING_SELECTOR, headingText } from './headingLink.js';

// The element that scrolls and holds the headings: the Live editor when it is
// showing and has headings (that is where the reader edits), else Preview.
// The Basic editor draws no headings, so Basic alone has none (null).
export function outlineScroller(editorWrapper, previewWrapper) {
  const wrapper = editorWrapper && editorWrapper.style.display !== 'none'
    ? editorWrapper.querySelector('.live-editor-wrapper')
    : null;
  // The wrapper does not scroll; the Crepe root inside it does.
  const live = wrapper ? wrapper.querySelector('.live-editor-crepe-root') || wrapper : null;
  if (live && outlineContent(live).querySelector(HEADING_SELECTOR)) return live;
  return previewWrapper?.querySelector('.preview-pane') || live || null;
}

// The note itself inside a scroller: in the Live editor, the document, not
// the editor's menus (its slash menu titles its groups with headings).
export function outlineContent(scroller) {
  return scroller?.querySelector('.ProseMirror') || scroller || null;
}

// Every heading under root, in order: { el, text, level, occurrence, indent }.
// Nesting follows buildToc in toc.js (a skipped level nests one step), and
// occurrence is the nth heading with the same text, as findHeading counts.
export function scanOutline(root) {
  const items = [];
  if (!root) return items;
  const seen = new Map();
  const stack = [];
  for (const el of root.querySelectorAll(HEADING_SELECTOR)) {
    const text = headingText(el);
    if (!text) continue;
    const level = Number(el.tagName[1]);
    const key = text.toLowerCase();
    const occurrence = seen.get(key) || 0;
    seen.set(key, occurrence + 1);
    while (stack.length && stack[stack.length - 1] >= level) stack.pop();
    items.push({ el, text, level, occurrence, indent: stack.length });
    stack.push(level);
  }
  return items;
}

// The section being read: the last heading whose top (relative to the top of
// the scroller) has reached `margin`. At the very top that is the first one
// even below the margin; at the very end it is the last one, which may never
// reach the top of a short last section. -1 when there are no headings.
export function activeIndex(tops, { atStart = false, atEnd = false, margin = 48 } = {}) {
  if (!tops.length) return -1;
  if (atEnd) return tops.length - 1;
  let found = -1;
  for (let i = 0; i < tops.length && tops[i] <= margin; i++) found = i;
  return found === -1 && atStart ? 0 : found;
}
