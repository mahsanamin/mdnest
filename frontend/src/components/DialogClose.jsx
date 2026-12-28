import { useEffect, useRef, useState } from 'react';

// The one close button every dialog uses: an X icon whose accessible name is
// "Close". `corner` places it in the dialog's top-right corner (the dialog box
// is position: relative); without it the button sits where it is put, as in
// the Settings header.
export function CloseButton({ onClick, disabled = false, corner = false, className = '' }) {
  return (
    <button type="button" className={`dialog-close${corner ? ' corner' : ''}${className ? ' ' + className : ''}`}
      onClick={onClick} disabled={disabled} aria-label="Close" title="Close (Esc)">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
        <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
      </svg>
    </button>
  );
}

// Open dialogs, newest last. Escape closes only the newest one, so Escape in
// a dialog opened over another closes just the top one. The browser's Back
// button reads the same list (App.jsx).
const open = [];

const holds = (d) => !!d.latest.current.keep?.();

// For Back: how many dialogs are open, whether the top one holds typed text,
// and close it. A side panel is not a dialog: Back leaves it alone.
const dialogs = () => open.filter((d) => !d.panel);
export const openDialogs = () => dialogs().length;
export const topDialogHolds = () => { const top = dialogs().at(-1); return !!top && holds(top); };
export const closeTopDialog = () => { dialogs().at(-1)?.latest.current.onClose(); };

// useOpenDialog puts a dialog in that list while it is open. On its own it is
// for a dialog that handles Escape itself.
export function useOpenDialog(onClose, { enabled = true, keep, panel = false } = {}) {
  const latest = useRef({ onClose, keep });
  latest.current = { onClose, keep };
  const [me] = useState(() => ({ latest, panel }));
  useEffect(() => {
    if (!enabled) return undefined;
    open.push(me);
    return () => { open.splice(open.indexOf(me), 1); };
  }, [enabled, me]);
  return me;
}

// Whether Escape belongs to something other than an open side panel (`panel`
// is its element): a menu or dialog over it closes first, and Escape while
// typing in the note, or in another field outside the panel, belongs there.
// Every side panel uses this one rule (docs/dev/frontend.md, "Escape").
export function escapeIsElsewhere(panel) {
  if (document.querySelector('[role="dialog"], [role="menu"], [class*="-backdrop"]:not(.sidebar-backdrop)')) return true;
  const at = document.activeElement;
  if (!at || panel?.contains(at)) return false;
  return !!at.closest('.editor-wrapper, .excalidraw') || at.isContentEditable
    || at.matches('textarea, select, input:not([type="checkbox"], [type="radio"])');
}

// useEscapeToClose closes the dialog on Escape, wherever the focus is (a
// button that turns disabled drops the focus to the page). It does nothing
// while `keep()` says the dialog holds typed input that closing would throw
// away, or while `enabled` is false (for example while saving). A control
// inside the dialog that uses Escape itself (clearing a search box) stops the
// event or marks it handled, and then the dialog stays open.
export function useEscapeToClose(onClose, options = {}) {
  const { enabled = true } = options;
  const me = useOpenDialog(onClose, options);
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || open[open.length - 1] !== me) return;
      if (holds(me)) return;
      e.preventDefault();
      me.latest.current.onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled, me]);
}
