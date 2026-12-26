import { useEffect, useState } from 'react';
import { getDeletedNotes, getNoteAtCommit, createNoteWithContent } from '../api.js';
import { takenMessage } from '../itemNames.js';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';

// DeletedNotesModal lists the notes deleted recently from a workspace or one
// of its folders and puts one back. It reads the git history the workspace
// already has (GET /api/note/deleted); nothing is kept anywhere else, so a
// workspace without history has nothing to show. Restoring creates the note
// again at its old place with the ordinary create call, which never writes
// over a note that is there.
export default function DeletedNotesModal({ ns, folder, canWrite, onClose, onRestored }) {
  const [notes, setNotes] = useState(null); // null = loading
  const [note, setNote] = useState(null); // the selected one
  const [text, setText] = useState(null); // its text, null = loading
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    getDeletedNotes(ns).then((rows) => {
      if (!live) return;
      if (rows === null) setMessage('This workspace has no version history, so deleted notes cannot be brought back here.');
      const inside = (rows || []).filter((n) => !folder || n.path.startsWith(folder + '/'));
      setNotes(inside);
      setNote(inside[0] || null);
    }).catch((e) => { if (live) { setNotes([]); setMessage(e.message); } });
    return () => { live = false; };
  }, [ns, folder]);

  useEffect(() => {
    setText(null);
    if (!note) return undefined;
    let live = true;
    getNoteAtCommit(ns, note.path, note.ref)
      .then((t) => { if (live) setText(t); })
      .catch((e) => { if (live) setMessage(e.message); });
    return () => { live = false; };
  }, [ns, note]);

  useEscapeToClose(onClose, { enabled: !busy });

  const restore = async () => {
    setBusy(true);
    setMessage('');
    try {
      const r = await createNoteWithContent(ns, note.path, text);
      if (r.status === 201 || r.status === 200) { await onRestored(note.path); return; }
      setMessage(r.status === 409
        ? `${takenMessage('note', note.path.split('/').pop())} Rename that one first.`
        : r.status === 403 ? 'You do not have write access there.' : r.body?.error || `It could not be restored (${r.status}).`);
    } catch (e) {
      setMessage(e.message || 'It could not be restored.');
    }
    setBusy(false);
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <div className="modal history-modal" role="dialog" aria-modal="true" aria-label="Deleted notes" onClick={(e) => e.stopPropagation()} data-testid="deleted-notes">
        <CloseButton corner onClick={onClose} disabled={busy} />
        <h3>Deleted notes</h3>
        <div className="moveto-source">From: <code>{ns}:/{folder}</code></div>
        {message && <div className="moveto-error" role="alert">{message}</div>}
        {notes === null && <div className="admin-hint">Loading…</div>}
        {notes?.length === 0 && !message && (
          <div className="admin-hint">No deleted notes in the recent version history. Chats and HTML pages are never listed.</div>
        )}
        {notes?.length > 0 && (
          <div className="history-body">
            <div className="history-list">
              {notes.map((n) => (
                <button
                  key={n.path}
                  type="button"
                  className={`history-commit-item${n === note ? ' selected' : ''}`}
                  aria-pressed={n === note}
                  onClick={() => { setNote(n); setMessage(''); }}
                >
                  <div className="history-commit-when">{n.path.split('/').pop().replace(/\.md$/i, '')}</div>
                  <div className="history-commit-msg" title={n.path}>{n.path}</div>
                  <div className="history-commit-meta">{n.unix_ts ? `Gone since ${new Date(n.unix_ts * 1000).toLocaleString()}` : 'Deleted just now'}</div>
                </button>
              ))}
            </div>
            <div className="history-preview">
              <div className="history-preview-header">The last text in the version history</div>
              {text === null ? !message && <div className="admin-hint">Loading…</div> : <pre className="history-content">{text}</pre>}
            </div>
          </div>
        )}
        <div className="moveto-actions">
          <button type="button" onClick={onClose} disabled={busy}>Close</button>
          {note && (
            <button type="button" className="primary" onClick={restore} disabled={busy || text === null || !canWrite(note.path)}
              title={canWrite(note.path) ? undefined : 'You have read-only access there'}>
              {busy ? 'Restoring…' : 'Restore this note'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
