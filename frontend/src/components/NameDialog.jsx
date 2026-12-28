import { useEffect, useRef, useState } from 'react';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';

// NameDialog asks for one name: a new note, drawing, task list, folder or
// chat, or a new name for something. Enter confirms and Escape cancels, as in
// the browser popup it replaces. `onSubmit(name)` does the work and closes
// the dialog by unmounting it; when it throws, the reason shows next to the
// box and what was typed stays.
export default function NameDialog({ title, what = 'item', where, initial = '', placeholder, confirmLabel, onSubmit, onClose }) {
  const [name, setName] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const openedFrom = useRef(document.activeElement);

  useEffect(() => {
    const input = inputRef.current;
    input.focus();
    // Renaming: select the name and leave the extension, as file managers do.
    const dot = initial.indexOf('.');
    input.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);

  // Back to where the person was. Only on cancel: after a create the cursor
  // belongs in the new note.
  const cancel = () => { onClose(); openedFrom.current?.focus?.(); };
  useEscapeToClose(cancel, { enabled: !busy });

  const submit = async (e) => {
    e.preventDefault();
    if (busy || !name.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onSubmit(name.trim());
    } catch (err) {
      setError(err.message || 'That did not work. Try again.');
      setBusy(false);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  };

  return (
    // mousedown, not click: selecting the name with the mouse and letting go
    // outside the dialog must not close it.
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) cancel(); }}>
      <form className="modal moveto-modal" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit} data-testid="name-dialog">
        <CloseButton corner onClick={cancel} disabled={busy} />
        <h3>{title}</h3>
        <div className="moveto-source">In: <code>{where}</code></div>
        <label className="moveto-field">
          <span>Name</span>
          <input
            ref={inputRef}
            type="text"
            value={name}
            placeholder={placeholder}
            onChange={(e) => { setName(e.target.value); setError(''); }}
            className={error ? 'conflict' : ''}
            aria-label={`Name of the ${what}`}
            aria-invalid={!!error}
            aria-describedby={error ? 'name-dialog-error' : undefined}
            readOnly={busy}
            autoComplete="off"
          />
        </label>
        {error && <div className="moveto-error" id="name-dialog-error" role="alert">{error}</div>}
        <div className="moveto-actions">
          <button type="button" onClick={cancel} disabled={busy}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !name.trim()}>{busy ? 'Working…' : confirmLabel}</button>
        </div>
      </form>
    </div>
  );
}
