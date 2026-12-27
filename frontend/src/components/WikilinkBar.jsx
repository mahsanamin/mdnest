// The small bar under a [[note]] link in the Live editor. A click or tap keeps
// its editing meaning (place the caret) and also shows this bar, with a button
// that opens the note, or the words that there is no such note. By keyboard:
// Ctrl/Cmd+Enter with the caret in the link shows the bar with the button in
// focus. Ctrl/Cmd+click opens the note at once.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { editorViewCtx } from '@milkdown/core';
import { parseWikiLink, resolveWikiLink } from '../wikilink.js';

const linkOf = (node) => {
  const el = node instanceof Element ? node : node?.parentElement;
  return el?.closest('.wikilink-live') || null;
};

// The link the caret is in, also when it stands right before or after it.
function linkAtCaret(view) {
  const { selection } = view.state;
  if (!selection.empty) return null;
  for (const side of [1, -1]) {
    const { node, offset } = view.domAtPos(selection.head, side);
    const found = linkOf(node) || linkOf(node.childNodes?.[side > 0 ? offset : offset - 1]);
    if (found) return found;
  }
  return null;
}

export default function WikilinkBar({ rootRef, editor, wikiIndex, currentPath, onOpen }) {
  const [bar, setBar] = useState(null); // { el, path, heading, text, focus }
  const barRef = useRef(null);

  const target = useCallback((el) => {
    const { page, heading, display } = parseWikiLink(el.getAttribute('data-wikilink') || '');
    const path = page ? resolveWikiLink(page, wikiIndex, currentPath) : currentPath;
    if (!path) return { text: `There is no note called "${page || display}"` };
    if (path === currentPath && !heading) return { text: 'This link points to the note you are in' };
    return { path, heading };
  }, [wikiIndex, currentPath]);

  const focusEditor = useCallback(() => {
    try { editor?.action((ctx) => ctx.get(editorViewCtx).focus()); } catch { /* editor gone */ }
  }, [editor]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return undefined;
    const onClick = (e) => {
      const el = linkOf(e.target);
      if (!el) return;
      const to = target(el);
      const modified = e.metaKey || e.ctrlKey;
      if (modified && to.path) {
        e.preventDefault();
        e.stopPropagation();
        setBar(null);
        onOpen?.(to.path, to.heading);
        return;
      }
      // The end of a selection drag is not a click on the link. (A Cmd+click
      // makes ProseMirror select the paragraph, so that one is not asked.)
      if (!modified && !window.getSelection()?.isCollapsed) return;
      setBar({ el, ...to });
    };
    const onKeyDown = (e) => {
      if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || !editor) return;
      let el = null;
      try { editor.action((ctx) => { el = linkAtCaret(ctx.get(editorViewCtx)); }); } catch { /* not ready */ }
      if (!el) return;
      e.preventDefault();
      e.stopPropagation();
      setBar({ el, ...target(el), focus: true });
    };
    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeyDown, true);
    return () => {
      root.removeEventListener('click', onClick);
      root.removeEventListener('keydown', onKeyDown, true);
    };
  }, [rootRef, editor, target, onOpen]);

  // Placed in .live-editor-wrapper, which does not scroll (the root inside it
  // does), under the link, or above it when there is no room.
  useLayoutEffect(() => {
    if (!bar) return undefined;
    const root = rootRef.current;
    const update = () => {
      const box = barRef.current;
      const wrapper = root?.parentElement;
      if (!box || !wrapper) return;
      if (!bar.el.isConnected) { setBar(null); return; } // the link was edited or removed
      const link = bar.el.getBoundingClientRect();
      const area = root.getBoundingClientRect();
      const wrap = wrapper.getBoundingClientRect();
      const below = link.bottom + 4;
      const top = below + box.offsetHeight > area.bottom ? link.top - 4 - box.offsetHeight : below;
      box.style.top = `${top - wrap.top}px`;
      box.style.left = `${Math.max(4, Math.min(link.left - wrap.left, wrapper.clientWidth - box.offsetWidth - 4))}px`;
      box.style.visibility = link.bottom < area.top || link.top > area.bottom ? 'hidden' : 'visible';
    };
    update();
    if (bar.focus) barRef.current?.querySelector('button, [tabindex]')?.focus();
    const onDown = (e) => { if (!barRef.current?.contains(e.target)) setBar(null); };
    const onKey = (e) => {
      const inside = barRef.current?.contains(e.target);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setBar(null);
        if (inside) focusEditor();
      } else if (!inside && !['Shift', 'Control', 'Meta', 'Alt'].includes(e.key)) {
        setBar(null); // back to writing
      }
    };
    root.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      root.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [bar, rootRef, focusEditor]);

  if (!bar) return null;
  return (
    <div ref={barRef} className="wikilink-bar" role="status">
      {bar.path ? (
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault() /* the caret stays in the text */}
          onClick={() => { setBar(null); onOpen?.(bar.path, bar.heading); }}
        >
          Open {bar.path.split('/').pop().replace(/\.md$/i, '')}{bar.heading ? ` # ${bar.heading}` : ''}
        </button>
      ) : <span tabIndex={-1}>{bar.text}</span>}
    </div>
  );
}
