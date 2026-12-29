import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';
import './Popup.css';

// A popup over a dimmed screen, for things that are looked at next to the
// conversation (Work, Stickies, the Pages list). On a phone it comes up from the bottom. The × button,
// Escape, a press outside and the browser's Back close it. Render it only
// while it is open: a hidden dialog left in the page makes a side panel
// behind it ignore Escape.
//
// It is drawn in the body, not in the chat: the chat is a size container, and
// a fixed box inside one is placed against it instead of the window.
//
// tools: what sits beside the × button.
// returnTo: a ref to what gets the focus back (default: what had it before).
export default function Popup({ title, label = title, className = '', onClose, returnTo, tools, children }) {
  const box = useRef(null);
  useEscapeToClose(onClose);
  useEffect(() => {
    const previous = document.activeElement;
    box.current.focus();
    return () => {
      const target = returnTo?.current || previous;
      if (target?.isConnected) target.focus({ preventScroll: true });
    };
  }, [returnTo]);
  const keepTabInside = (e) => {
    if (e.key !== 'Tab') return;
    const controls = [...box.current.querySelectorAll('button, a[href], input, select, textarea, [tabindex="0"]')]
      .filter((el) => !el.disabled && el.offsetParent);
    const at = document.activeElement;
    const edge = e.shiftKey ? controls[0] : controls.at(-1);
    if (at !== edge && !(e.shiftKey && at === box.current)) return;
    e.preventDefault();
    (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
  };
  return createPortal(
    // React passes events on to the component that opened it, so a right-click
    // in here would otherwise open the menu of the chat behind.
    <div className="popup-backdrop" onContextMenu={(e) => e.stopPropagation()}
      onMouseDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose(); } }}>
      <section ref={box} className={`popup ${className}`} role="dialog" aria-modal="true" aria-label={label}
        tabIndex={-1} onKeyDown={keepTabInside}>
        <header className="popup-head"><h2>{title}</h2>{tools}<CloseButton onClick={onClose} /></header>
        {children}
      </section>
    </div>, document.body);
}
