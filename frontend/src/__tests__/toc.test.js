// @vitest-environment jsdom

// [TOC]: the marker, the nested list built from the headings, the Preview
// pipeline (marked extension + fillTocs), click navigation, and the Live
// editor half (Milkdown parse -> serialize keeps the marker byte-identical,
// findTocMarkers reads the same headings).

import { describe, it, expect, vi, afterEach } from 'vitest';
import { Marked } from 'marked';
import { Editor, rootCtx, defaultValueCtx, editorViewCtx, serializerCtx } from '@milkdown/core';
import { commonmark } from '@milkdown/preset-commonmark';
import { gfm } from '@milkdown/preset-gfm';
import { parseTocMarker, buildToc, fillTocs, tocMarkedExtension, restoreTocMarkers } from '../toc.js';
import { findHeading } from '../headingLink.js';
import { restoreWikilinks, wikiLinkExtension } from '../wikilink.js';
import { sanitizeHtml } from '../sanitize.js';
import { findTocMarkers } from '../components/live-editor-plugins.jsx';

const NOTE = `[TOC]

# Plan

## 1. Scope?

### R&D / Input–Output

## Notes

\`\`\`md
# Not a heading
[TOC]
\`\`\`

## Notes

### Deep **bold** \`code\`

#### Level four
`;

// The Preview pipeline: marked with the extension, sanitized, then filled.
function preview(md) {
  const inst = new Marked({ breaks: true, gfm: true });
  inst.use(tocMarkedExtension);
  inst.use(wikiLinkExtension({ resolve: () => 'x.md', ns: 'ns' }));
  const el = document.createElement('div');
  el.innerHTML = sanitizeHtml(inst.parse(md));
  document.body.appendChild(el);
  fillTocs(el, (text) => `#ns/a.md#${encodeURIComponent(text)}`);
  return el;
}

// The list as indented lines: "  text@occurrence".
function outline(nav) {
  const lines = [];
  const walk = (ul, depth) => {
    for (const li of ul.children) {
      const a = li.querySelector(':scope > a');
      lines.push(`${'  '.repeat(depth)}${a.textContent}@${a.dataset.occurrence}`);
      const sub = li.querySelector(':scope > ul');
      if (sub) walk(sub, depth + 1);
    }
  };
  walk(nav.querySelector(':scope > ul'), 0);
  return lines.join('\n');
}

// jsdom has no scrollIntoView; the click tests put their own on Element.
afterEach(() => { document.body.innerHTML = ''; delete Element.prototype.scrollIntoView; });

describe('parseTocMarker', () => {
  it('reads the marker and its depth, on a line of its own', () => {
    expect(parseTocMarker('[TOC]')).toEqual({ depth: 6 });
    expect(parseTocMarker('[toc]  ')).toEqual({ depth: 6 });
    expect(parseTocMarker('[TOC:3]')).toEqual({ depth: 3 });
    expect(parseTocMarker('see [TOC]')).toBeNull();
    expect(parseTocMarker('[TOC:7]')).toBeNull();
    expect(parseTocMarker('[TOC] more')).toBeNull();
  });
});

describe('buildToc', () => {
  it('nests by level, a skipped level nests one step, depth stops the list', () => {
    const h = [
      { level: 1, text: 'A' }, { level: 3, text: 'A.1' }, { level: 2, text: 'B' },
      { level: 4, text: 'B.1.1' }, { level: 1, text: 'C' },
    ];
    const toc = buildToc(h);
    expect(toc.map((e) => e.text)).toEqual(['A', 'C']);
    expect(toc[0].children.map((e) => e.text)).toEqual(['A.1', 'B']);
    expect(toc[0].children[1].children.map((e) => e.text)).toEqual(['B.1.1']);
    expect(buildToc(h, 2)[0].children.map((e) => e.text)).toEqual(['B']);
  });

  it('numbers repeated texts case-insensitively, even past the depth', () => {
    const toc = buildToc([
      { level: 3, text: 'notes' }, { level: 2, text: 'Notes' }, { level: 2, text: '  NOTES ' }, { level: 2, text: '' },
    ], 2);
    expect(toc.map((e) => [e.text, e.occurrence])).toEqual([['Notes', 1], ['NOTES', 2]]);
  });
});

describe('Preview', () => {
  it('renders the marker as a nested list of the headings, code blocks left out', () => {
    const el = preview(NOTE);
    const navs = el.querySelectorAll('nav.note-toc');
    expect(navs).toHaveLength(1);
    expect(outline(navs[0])).toBe([
      'Plan@0',
      '  1. Scope?@0',
      '    R&D / Input–Output@0',
      '  Notes@0',
      '  Notes@1',
      '    Deep bold code@0',
      '      Level four@0',
    ].join('\n'));
    expect(el.querySelector('pre').textContent).toContain('[TOC]');
  });

  it('links carry the heading in their href for a new tab', () => {
    const a = preview(NOTE).querySelector('a.toc-link');
    expect(a.getAttribute('href')).toBe('#ns/a.md#Plan');
    expect(a.getAttribute('target')).toBeNull();
  });

  it('[TOC:2] stops at level 2; a marker glued to a paragraph stays text', () => {
    const el = preview('[TOC:2]\n\n# A\n\n## B\n\n### C\n\nintro\n[TOC]\n');
    expect(outline(el.querySelector('nav.note-toc'))).toBe('A@0\n  B@0');
    expect(el.querySelectorAll('nav.note-toc')).toHaveLength(1);
    expect(el.textContent).toContain('intro[TOC]');
  });

  it('a note without headings says so', () => {
    expect(preview('[TOC]\n\ntext\n').querySelector('.note-toc-empty')).not.toBeNull();
  });

  it('a click scrolls to the right one of two headings with the same text', () => {
    const el = preview(NOTE);
    const scrolled = [];
    Element.prototype.scrollIntoView = function () { scrolled.push(this); };
    const second = [...el.querySelectorAll('a.toc-link')].find((a) => a.dataset.occurrence === '1');
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
    second.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(scrolled).toEqual([findHeading(el, 'Notes', 1)]);
    expect(scrolled[0]).not.toBe(findHeading(el, 'Notes'));
  });

  it('a modified click is left to the browser', () => {
    const el = preview(NOTE);
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    el.querySelector('a.toc-link').dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });
});

async function loadEditor(md) {
  return Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, document.createElement('div'));
      ctx.set(defaultValueCtx, md);
    })
    .use(commonmark)
    .use(gfm)
    .create();
}

const LIVE = `# Report

[TOC]

## Scope & aims

[TOC:2]

See [[Other Note]] for details.

\`\`\`text
## not a heading
\`\`\`

## Scope & aims
`;

describe('Live editor', () => {
  it('keeps [TOC] lines byte-identical through the serializer', async () => {
    const editor = await loadEditor(LIVE);
    const raw = editor.action((ctx) => ctx.get(serializerCtx)(ctx.get(editorViewCtx).state.doc));
    await editor.destroy();
    expect(restoreTocMarkers(restoreWikilinks(raw))).toBe(LIVE);
  });

  it('finds the markers and the headings, not the code block', async () => {
    const editor = await loadEditor(LIVE);
    const { markers, headings } = editor.action((ctx) => findTocMarkers(ctx.get(editorViewCtx).state.doc));
    await editor.destroy();
    expect(markers.map((m) => m.depth)).toEqual([6, 2]);
    expect(headings).toEqual([
      { level: 1, text: 'Report' }, { level: 2, text: 'Scope & aims' }, { level: 2, text: 'Scope & aims' },
    ]);
    expect(buildToc(headings)[0].children.map((e) => e.occurrence)).toEqual([0, 1]);
  });

  it('only whole-line escaped markers are restored', () => {
    expect(restoreTocMarkers('\\[TOC]\ntext \\[TOC] here\n  \\[toc:3]\n')).toBe('[TOC]\ntext \\[TOC] here\n  [toc:3]\n');
  });
});
