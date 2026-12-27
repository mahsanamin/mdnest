import { useEffect, useRef, useState } from 'react';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';
import { copyPlainText } from '../mermaid-text.js';

// ConfirmDialog asks before something is deleted or written over, and says
// what will be lost. `load()` finds that out and resolves to
// { title?, lines, refused?, copy?, lost? }; the confirm button waits for it,
// so nobody agrees to something they were not told.
//   refused  it cannot be done at all: the lines say why, there is only Close
//   lost     something goes for good: the lines stand out
//   copy     text offered as "Copy current text"
// Before it acts it loads again, and asks again when the answer changed in the
// meantime (someone saved the note, or a sync ran). When something is deleted or lost,
// Cancel has the focus, so Enter never does it. Otherwise the confirm button
// has it. Escape always cancels.
export default function ConfirmDialog({ title, load, confirmLabel, lostLabel, busyLabel = 'Working…', danger = false, onConfirm, onClose }) {
  const [facts, setFacts] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const [copied, setCopied] = useState('');
  const confirmRef = useRef(null);
  const cancelRef = useRef(null);
  const boxRef = useRef(null);
  const openedFrom = useRef(document.activeElement);
  const loadRef = useRef(load);

  useEffect(() => {
    let live = true;
    boxRef.current?.focus();
    loadRef.current().then(
      (f) => { if (live) setFacts(f); },
      (e) => { if (live) setFacts({ lines: [e.message || 'This could not be checked.'], refused: true }); },
    );
    return () => { live = false; };
  }, []);
  useEffect(() => {
    if (!facts || busy) return;
    const safe = danger || facts.lost || facts.refused;
    (safe ? cancelRef : confirmRef).current?.focus();
  }, [facts, busy, danger]);

  const cancel = () => { onClose(); openedFrom.current?.focus?.(); };
  useEscapeToClose(cancel, { enabled: !busy });

  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      const now = await loadRef.current();
      if (JSON.stringify(now) !== JSON.stringify(facts)) {
        setFacts(now);
        setChanged(true);
        setCopied('');
        setBusy(false);
        return;
      }
      await onConfirm(facts);
    } catch (e) {
      setError(e.message || 'That did not work. Try again.');
      setBusy(false);
    }
  };
  const heading = facts?.title || title;

  return (
    <div className="modal-backdrop confirm-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) cancel(); }}>
      <div ref={boxRef} tabIndex={-1} className="modal moveto-modal confirm-dialog" role="dialog" aria-modal="true" aria-label={heading} data-testid="confirm-dialog">
        <CloseButton corner onClick={cancel} disabled={busy} />
        <h3>{heading}</h3>
        <div className={`confirm-lines${facts?.lost ? ' lost' : ''}`} aria-live="polite">
          {changed && <p><strong>This changed a moment ago. Please read it again.</strong></p>}
          {facts ? facts.lines.map((l) => <p key={l}>{l}</p>) : <p>Checking what will be lost…</p>}
        </div>
        {facts?.copy && (
          <div className="confirm-copy">
            <button type="button" onClick={() => setCopied(copyPlainText(facts.copy) ? 'Copied.' : 'The browser blocked the clipboard.')}>Copy current text</button>
            <span role="status">{copied}</span>
          </div>
        )}
        {error && <div className="moveto-error" role="alert">{error}</div>}
        <div className="moveto-actions">
          <button ref={cancelRef} type="button" onClick={cancel} disabled={busy}>{facts?.refused ? 'Close' : 'Cancel'}</button>
          {!facts?.refused && (
            <button ref={confirmRef} type="button" className={danger ? 'danger' : 'primary'} onClick={confirm} disabled={!facts || busy}>
              {busy ? busyLabel : (facts?.lost && lostLabel) || confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
