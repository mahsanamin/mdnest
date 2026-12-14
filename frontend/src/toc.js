// Automatic table of contents: a line holding only [TOC] (or [TOC:3] to stop
// at heading level 3) is drawn as a nested list of links to the note's
// headings. The stored markdown keeps the literal line; the list is built at
// render time, by Preview from its rendered headings and by the Live editor
// from the document's heading nodes, so it never goes stale.
//
// Pure apart from the DOM nodes it is handed; no React. Each entry carries the
// heading's visible text and which occurrence of that text it is, so
// findHeading reaches the right one when two headings read the same.
import { HEADING_SELECTOR, findHeading, headingText } from './headingLink.js';

const MARKER_RE = /^ {0,3}\[toc(?::([1-6]))?\][ \t]*$/i;

// The marker on one line: { depth } (deepest heading level listed), or null.
export function parseTocMarker(line) {
  const m = MARKER_RE.exec(String(line ?? ''));
  return m ? { depth: m[1] ? Number(m[1]) : 6 } : null;
}

// Headings ({ level, text }, in document order) to nested entries
// ({ level, text, occurrence, children }). A skipped level (h1 then h3) nests
// one step, not two. Headings deeper than `depth` are left out but still
// counted, so an occurrence always means the nth heading with that text.
export function buildToc(headings, depth = 6) {
  const seen = new Map();
  const root = { level: 0, children: [] };
  const stack = [root];
  for (const h of headings || []) {
    const text = String(h.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const key = text.toLowerCase();
    const occurrence = seen.get(key) || 0;
    seen.set(key, occurrence + 1);
    if (h.level > depth) continue;
    while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
    const entry = { level: h.level, text, occurrence, children: [] };
    stack[stack.length - 1].children.push(entry);
    stack.push(entry);
  }
  return root.children;
}

// The headings rendered under root, as buildToc takes them.
export function domHeadings(root) {
  return [...root.querySelectorAll(HEADING_SELECTOR)].map((h) => ({
    level: Number(h.tagName[1]),
    text: headingText(h),
  }));
}

// The <nav> drawn in place of a marker. hrefFor(text) gives each link a real
// address, so a modified click or "open in new tab" still lands on the heading.
export function tocElement(doc, entries, hrefFor) {
  const nav = doc.createElement('nav');
  nav.className = 'note-toc';
  nav.setAttribute('aria-label', 'Table of contents');
  const title = doc.createElement('div');
  title.className = 'note-toc-title';
  title.textContent = 'Contents';
  nav.appendChild(title);
  if (entries.length === 0) {
    const empty = doc.createElement('div');
    empty.className = 'note-toc-empty';
    empty.textContent = 'No headings yet';
    nav.appendChild(empty);
    return nav;
  }
  const list = (items) => {
    const ul = doc.createElement('ul');
    for (const e of items) {
      const li = doc.createElement('li');
      const a = doc.createElement('a');
      a.className = 'toc-link';
      a.href = hrefFor ? hrefFor(e.text) : '#';
      a.dataset.heading = e.text;
      a.dataset.occurrence = String(e.occurrence);
      a.textContent = e.text;
      li.appendChild(a);
      if (e.children.length) li.appendChild(list(e.children));
      ul.appendChild(li);
    }
    return ul;
  };
  nav.appendChild(list(entries));
  return nav;
}

// A plain click on an entry scrolls root to its heading; a modified or middle
// click is left to the link's href.
export function handleTocClick(e, root) {
  const a = e.target.closest?.('a.toc-link');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  const h = findHeading(root, a.dataset.heading, Number(a.dataset.occurrence) || 0);
  if (h) h.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Preview: replace each placeholder the marked extension rendered with the
// list of root's headings.
export function fillTocs(root, hrefFor) {
  const navs = root.querySelectorAll('nav.note-toc[data-toc-depth]');
  if (navs.length === 0) return;
  const headings = domHeadings(root);
  for (const placeholder of navs) {
    const nav = tocElement(root.ownerDocument, buildToc(headings, Number(placeholder.dataset.tocDepth) || 6), hrefFor);
    nav.addEventListener('click', (e) => handleTocClick(e, root));
    placeholder.replaceWith(nav);
  }
}

// marked block extension: a marker that is a block of its own (a blank line
// or the end of the note after it), the same rule the Live editor's parser
// applies, so a [TOC] line glued to a paragraph is text in both views. No
// start(): a paragraph is never cut short to look for one.
export const tocMarkedExtension = {
  extensions: [
    {
      name: 'toc',
      level: 'block',
      tokenizer(src) {
        const m = /^( {0,3}\[toc(?::([1-6]))?\][ \t]*)(?:\n(?=[ \t]*(?:\n|$))|\n?$)/i.exec(src);
        if (!m) return undefined;
        return { type: 'toc', raw: m[0], depth: m[2] ? Number(m[2]) : 6 };
      },
      renderer(token) {
        return `<nav class="note-toc" data-toc-depth="${token.depth}"></nav>`;
      },
    },
  ],
};

// Milkdown's serializer escapes the marker's brackets (\[TOC]) like any
// bracket in text. Put back the whole-line markers only, so a note keeps the
// bytes it was written with, the same guarantee restoreWikilinks gives.
const ESCAPED_MARKER_RE = /^( {0,3})\\\[(toc(?::[1-6])?)\\?\]([ \t]*)$/gim;

export function restoreTocMarkers(markdown) {
  if (!markdown || markdown.indexOf('\\[') === -1) return markdown;
  return markdown.replace(ESCAPED_MARKER_RE, '$1[$2]$3');
}
