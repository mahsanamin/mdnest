import { useEffect, useState } from 'react';

// Read only the two note surfaces. In particular, selections in a chat or
// comment must never acquire the open note's identity.
export function readPassage(surface, target) {
  let selection, start, end, rect, heading = '';
  if (target?.matches?.('.editor-textarea') && surface.contains(target)) {
    start = target.selectionStart;
    end = target.selectionEnd;
    selection = target.value.slice(start, end);
    rect = target.getBoundingClientRect();
    for (const line of target.value.slice(0, start).split('\n')) {
      if (/^#{1,6} /.test(line)) heading = line.replace(/^#+\s*/, '');
    }
  } else {
    const selected = window.getSelection();
    if (!selected?.rangeCount || selected.isCollapsed) return null;
    const range = selected.getRangeAt(0);
    if (!surface.contains(range.startContainer) || !surface.contains(range.endContainer)) return null;
    selection = selected.toString();
    const prefix = range.cloneRange();
    prefix.selectNodeContents(surface.querySelector('.ProseMirror, .preview-pane') || surface);
    prefix.setEnd(range.startContainer, range.startOffset);
    start = prefix.toString().length;
    end = start + selection.length;
    rect = range.getBoundingClientRect?.();
    for (const h of surface.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      if (h.contains(range.startContainer) || (h.compareDocumentPosition(range.startContainer) & Node.DOCUMENT_POSITION_FOLLOWING)) heading = h.textContent;
    }
  }
  if (!selection.trim()) return null;
  return { selection, heading, rangeStart: start, rangeEnd: end, rect };
}

export default function NoteActions({ editor, preview, actions, onChoose }) {
  const [passage, setPassage] = useState(null);
  useEffect(() => {
    let timer;
    const hide = () => { clearTimeout(timer); setPassage(null); };
    const update = event => {
      if (event.target.closest?.('.nf-actions')) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        const active = document.activeElement;
        if (active?.closest('.nf-actions')) return;
        const surfaces = [editor.current, preview.current].filter(Boolean);
        setPassage(surfaces.map(s => readPassage(s, active)).find(Boolean) || null);
      }, 120);
    };
    const dismiss = e => {
      if (e.key === 'Escape' || (e.type !== 'keydown' && !e.target.closest?.('.nf-actions'))) hide();
    };
    const events = { selectionchange: update, select: update, pointerup: update, pointerdown: dismiss, keydown: dismiss, contextmenu: dismiss, scroll: hide };
    for (const [name, fn] of Object.entries(events)) document.addEventListener(name, fn, true);
    return () => {
      clearTimeout(timer);
      for (const [name, fn] of Object.entries(events)) document.removeEventListener(name, fn, true);
    };
  }, [editor, preview]);
  if (!passage) return null;
  const { rect } = passage;
  const top = rect.bottom + 60 < window.innerHeight ? rect.bottom + 8 : Math.max(6, rect.top - 54);
  return <div role="group" aria-label="Selected passage" className="nf-actions"
    style={{ top, left: Math.max(4, Math.min(rect.left, window.innerWidth - 330)) }}
    onMouseDown={e => e.preventDefault()}>
    {actions.map(({ action, label, id }) => <button key={action} data-testid={id}
      onClick={() => { setPassage(null); onChoose(action, passage); }}>{label}</button>)}
  </div>;
}
