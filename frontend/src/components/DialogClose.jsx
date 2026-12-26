import { useEffect, useRef } from 'react';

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

// Open dialogs that close on Escape, newest last. Only the newest one closes,
// so Escape in a dialog opened over another closes just the top one.
const open = [];

// useEscapeToClose closes the dialog on Escape, wherever the focus is (a
// button that turns disabled drops the focus to the page). It does nothing
// while `keep()` says the dialog holds typed input that closing would throw
// away, or while `enabled` is false (for example while saving). A control
// inside the dialog that uses Escape itself (clearing a search box) stops the
// event or marks it handled, and then the dialog stays open.
export function useEscapeToClose(onClose, { enabled = true, keep } = {}) {
  const latest = useRef({ onClose, keep });
  latest.current = { onClose, keep };
  useEffect(() => {
    if (!enabled) return undefined;
    const me = {};
    open.push(me);
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || open[open.length - 1] !== me) return;
      if (latest.current.keep?.()) return;
      e.preventDefault();
      latest.current.onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      open.splice(open.indexOf(me), 1);
    };
  }, [enabled]);
}
