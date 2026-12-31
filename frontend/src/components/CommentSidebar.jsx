import { useState, useCallback, useRef, useEffect, useReducer } from 'react';
import { createComment, resolveComment, deleteComment, editComment } from '../api.js';
import { NO_GRAMMAR_ASSIST } from '../noGrammarAssist.js';
import { CloseButton, escapeIsElsewhere, useEscapeToClose } from './DialogClose.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import { commentDraftKey, readCommentDraft, writeCommentDraft } from '../commentDrafts.js';

function CommentSidebar({ comments, ns, currentPath, onRefresh, onClose, account, userInfo, pendingSelection, onSelectionConsumed, onGoTo, highlightedId, onHighlightConsumed, width, onWidthChange }) {
  // What is being written is kept per person and note (commentDrafts.js). The
  // store is the one copy of it; `redraw` shows a change.
  // `account` is from the sign-in token, so it is known from the start;
  // userInfo arrives later.
  const draftKey = commentDraftKey(account, ns, currentPath);
  const draft = readCommentDraft(draftKey);
  const [, redraw] = useReducer((n) => n + 1, 0);
  // `key`: an answer from the server clears the note it was written on, also
  // when another is open by then.
  const keepDraft = useCallback((changes, key = draftKey) => {
    writeCommentDraft(key, { ...readCommentDraft(key), ...changes });
    redraw();
  }, [draftKey]);
  const known = (id) => (comments || []).some((c) => c.id === id);
  const newComment = draft.text || '';
  const anchor = pendingSelection || draft.anchor || null;
  const replyingTo = known(draft.replyTo) ? draft.replyTo : null; // parent comment id
  const replyBody = draft.reply || '';
  const editingId = known(draft.editId) ? draft.editId : null; // comment id being edited
  const editBody = draft.edit || '';
  const typeComment = (text) => keepDraft({
    text,
    anchor: text && anchor ? { rangeStart: anchor.rangeStart, rangeEnd: anchor.rangeEnd, anchorText: anchor.anchorText } : null,
  });
  // What is half written on a thread stays with it (`held`) while another
  // reply, or an edit, is open. Cancel gives up the open one.
  const setAside = (now) => {
    const held = { ...now.held };
    if (now.replyTo && now.reply) held[now.replyTo] = now.reply;
    return held;
  };
  const openReply = (id) => {
    if (id === draft.replyTo) return;
    const held = setAside(draft);
    const reply = held[id] || '';
    delete held[id];
    keepDraft({ replyTo: id, reply, held });
  };
  const closeReply = () => keepDraft({ replyTo: null, reply: '' });
  const [adding, setAdding] = useState(false);
  const [replyPosting, setReplyPosting] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [deleting, setDeleting] = useState(null); // comment being asked about
  const [flashingId, setFlashingId] = useState(null);
  const textareaRef = useRef(null);
  const replyRef = useRef(null);
  const itemRefs = useRef({}); // commentId -> DOM node

  // Escape closes the panel, unless it holds something typed. A reply or edit
  // box closes itself first (below).
  const panelRef = useRef(null);
  useEscapeToClose(onClose, {
    panel: true,
    keep: () => !!newComment.trim() || !!replyingTo || !!editingId
      || escapeIsElsewhere(panelRef.current),
  });

  useEffect(() => {
    if (pendingSelection && textareaRef.current) {
      textareaRef.current.focus();
    }
  }, [pendingSelection]);

  useEffect(() => {
    if (replyingTo && replyRef.current) {
      replyRef.current.focus();
    }
  }, [replyingTo]);

  // When a comment is requested to be highlighted (click-through from editor
  // or Go To), scroll its card into view and briefly flash it.
  useEffect(() => {
    if (!highlightedId) return;
    // Walk up: if this is a reply, scroll to the parent thread card.
    let targetId = highlightedId;
    const target = (comments || []).find((c) => c.id === highlightedId);
    if (target && target.parentId) targetId = target.parentId;
    const node = itemRefs.current[targetId];
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    setFlashingId(targetId);
    const t = setTimeout(() => {
      setFlashingId(null);
      if (onHighlightConsumed) onHighlightConsumed();
    }, 1600);
    return () => clearTimeout(t);
  }, [highlightedId, comments, onHighlightConsumed]);

  const handleAdd = useCallback(async () => {
    if (!newComment.trim() || !ns || !currentPath) return;
    setAdding(true);
    try {
      await createComment(ns, currentPath, {
        rangeStart: anchor?.rangeStart || 0,
        rangeEnd: anchor?.rangeEnd || 0,
        anchorText: anchor?.anchorText || '',
        body: newComment.trim(),
      });
      keepDraft({ text: '', anchor: null }, draftKey);
      if (onSelectionConsumed) onSelectionConsumed();
      if (onRefresh) onRefresh();
    } catch (e) {
      console.error('Failed to add comment:', e);
    } finally {
      setAdding(false);
    }
  }, [newComment, ns, currentPath, anchor, draftKey, keepDraft, onRefresh, onSelectionConsumed]);

  const handleReply = useCallback(async (parent) => {
    if (!replyBody.trim() || !ns || !currentPath) return;
    setReplyPosting(true);
    try {
      await createComment(ns, currentPath, {
        parentId: parent.id,
        rangeStart: parent.rangeStart,
        rangeEnd: parent.rangeEnd,
        anchorText: parent.anchorText,
        body: replyBody.trim(),
      });
      // Only the thread that was sent: another may be open by now.
      const now = readCommentDraft(draftKey);
      const held = { ...now.held };
      delete held[parent.id];
      keepDraft(now.replyTo === parent.id ? { replyTo: null, reply: '', held } : { held }, draftKey);
      if (onRefresh) onRefresh();
    } catch (e) {
      console.error('Failed to add reply:', e);
    } finally {
      setReplyPosting(false);
    }
  }, [replyBody, ns, currentPath, draftKey, keepDraft, onRefresh]);

  const handleResolve = useCallback(async (id, resolved) => {
    try {
      await resolveComment(ns, currentPath, id, resolved);
      if (onRefresh) onRefresh();
    } catch (e) {
      console.error('Failed to resolve comment:', e);
    }
  }, [ns, currentPath, onRefresh]);

  // Asked first: other people may have read it, and it cannot come back. A
  // failure throws, so the dialog stays open and shows it.
  const handleDelete = async () => {
    await deleteComment(ns, currentPath, deleting.id);
    setDeleting(null);
    if (onRefresh) onRefresh();
  };
  const deleteFacts = async () => {
    const replies = (comments || []).filter((c) => c.parentId === deleting.id).length;
    const text = deleting.body.length > 120 ? `${deleting.body.slice(0, 120).trimEnd()}…` : deleting.body;
    return {
      lines: [
        `${deleting.author}: “${text}”`,
        ...(replies ? [replies === 1 ? 'The reply to it goes too.' : `The ${replies} replies to it go too.`] : []),
        'This cannot be undone.',
      ],
    };
  };

  const startEdit = useCallback((c) => {
    keepDraft({ replyTo: null, reply: '', held: setAside(readCommentDraft(draftKey)), editId: c.id, edit: c.body });
  }, [keepDraft, draftKey]);

  const cancelEdit = useCallback(() => {
    keepDraft({ editId: null, edit: '' });
  }, [keepDraft]);

  const handleEdit = useCallback(async (c) => {
    const body = editBody.trim();
    if (!body || body === c.body) { cancelEdit(); return; }
    setEditSaving(true);
    try {
      await editComment(ns, currentPath, c.id, body);
      cancelEdit();
      if (onRefresh) onRefresh();
    } catch (e) {
      console.error('Failed to edit comment:', e);
    } finally {
      setEditSaving(false);
    }
  }, [editBody, ns, currentPath, onRefresh, cancelEdit]);

  // Group comments into threads: top-level (no parentId) with their replies.
  const threads = (comments || []).reduce((acc, c) => {
    if (!c.parentId) {
      acc.push({ ...c, replies: [] });
    }
    return acc;
  }, []);
  const byId = new Map(threads.map((t) => [t.id, t]));
  for (const c of comments || []) {
    if (c.parentId && byId.has(c.parentId)) {
      byId.get(c.parentId).replies.push(c);
    }
  }
  // Sort replies oldest-first within each thread
  for (const t of threads) {
    t.replies.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }

  const activeThreads = threads.filter((t) => !t.resolved);
  const resolvedThreads = threads.filter((t) => t.resolved);

  // Authors can always delete their own. Superadmins and (today)
  // namespace-scoped admins can delete anyone's — preserves pre-v3.5.0
  // behavior where role==='admin' could moderate. The pre-existing
  // gap that any admin can delete across any namespace is out of scope
  // for this release; revisit alongside per-namespace comment auth.
  const canDelete = (c) => userInfo && (userInfo.is_super_admin || userInfo.role === 'admin' || userInfo.id === c.authorId);
  // Only the author may edit the words attributed to them.
  const canEdit = (c) => userInfo && userInfo.id === c.authorId;

  // Comment text can hold multiple lines; render it with preserved line
  // breaks (CSS white-space: pre-wrap) or swap in the inline edit form.
  const renderBody = (c) => (
    editingId === c.id ? (
      <div className="comment-edit-form">
        <textarea
          {...NO_GRAMMAR_ASSIST}
          className="comment-edit-textarea"
          value={editBody}
          onChange={(e) => keepDraft({ edit: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); handleEdit(c); }
            if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
          }}
          rows={3}
          autoFocus
        />
        <div className="comment-reply-actions">
          <button onClick={() => handleEdit(c)} disabled={editSaving || !editBody.trim()}>
            {editSaving ? 'Saving...' : 'Save'}
          </button>
          <button onClick={cancelEdit}>Cancel</button>
        </div>
      </div>
    ) : (
      <div className="comment-body">
        {c.body}
        {c.editedAt && <span className="comment-edited"> (edited)</span>}
      </div>
    )
  );

  const renderReply = (r) => (
    <div key={r.id} className="comment-reply">
      <div className="comment-item-header">
        <span className="comment-author">{r.author}</span>
        <span className="comment-time">{formatTime(r.createdAt)}</span>
      </div>
      {renderBody(r)}
      {editingId !== r.id && (canEdit(r) || canDelete(r)) && (
        <div className="comment-actions">
          {canEdit(r) && <button onClick={() => startEdit(r)}>Edit</button>}
          {canDelete(r) && <button className="danger" onClick={() => setDeleting(r)}>Delete</button>}
        </div>
      )}
    </div>
  );

  const renderThread = (c) => (
    <div
      key={c.id}
      ref={(el) => { itemRefs.current[c.id] = el; }}
      className={`comment-item${c.resolved ? ' resolved' : ''}${flashingId === c.id ? ' flashing' : ''}`}
    >
      <div className="comment-item-header">
        <span className="comment-author">{c.author}</span>
        <span className="comment-time">{formatTime(c.createdAt)}</span>
      </div>
      {c.anchorText && (
        <div className="comment-anchor">&ldquo;{c.anchorText.slice(0, 60)}{c.anchorText.length > 60 ? '...' : ''}&rdquo;</div>
      )}
      {renderBody(c)}

      {c.replies.length > 0 && (
        <div className="comment-thread">
          {c.replies.map(renderReply)}
        </div>
      )}

      {editingId !== c.id && (
      <div className="comment-actions">
        {c.anchorText && onGoTo && (
          <button onClick={() => onGoTo(c)}>Go to</button>
        )}
        {!c.resolved && (
          <button onClick={() => openReply(c.id)}>Reply</button>
        )}
        {!c.resolved && (
          <button onClick={() => handleResolve(c.id, true)}>Resolve</button>
        )}
        {c.resolved && (
          <button onClick={() => handleResolve(c.id, false)}>Reopen</button>
        )}
        {canEdit(c) && (
          <button onClick={() => startEdit(c)}>Edit</button>
        )}
        {canDelete(c) && (
          <button className="danger" onClick={() => setDeleting(c)}>Delete</button>
        )}
      </div>
      )}

      {replyingTo === c.id && (
        <div className="comment-reply-form">
          <textarea
            {...NO_GRAMMAR_ASSIST}
            ref={replyRef}
            placeholder="Reply..."
            value={replyBody}
            onChange={(e) => keepDraft({ reply: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleReply(c); }
              if (e.key === 'Escape') { e.preventDefault(); closeReply(); }
            }}
            rows={2}
          />
          <div className="comment-reply-actions">
            <button onClick={() => handleReply(c)} disabled={replyPosting || !replyBody.trim()}>
              {replyPosting ? 'Sending...' : 'Send'}
            </button>
            <button onClick={closeReply}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );

  return (<>
    <div className="comment-sidebar" ref={panelRef} style={width ? { width } : undefined}>
      {onWidthChange && (
        <div
          className="comment-resize-handle"
          onMouseDown={(e) => {
            e.preventDefault();
            const startX = e.clientX;
            const startWidth = width || 320;
            const onMove = (ev) => {
              // Panel is anchored to the right edge, so dragging the handle
              // left (smaller clientX) widens it.
              const newWidth = Math.min(760, Math.max(260, startWidth + startX - ev.clientX));
              onWidthChange(newWidth);
            };
            const onUp = () => {
              document.removeEventListener('mousemove', onMove);
              document.removeEventListener('mouseup', onUp);
              document.body.style.cursor = '';
              document.body.style.userSelect = '';
            };
            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
          }}
        />
      )}
      <div className="comment-sidebar-header">
        <h3>Comments</h3>
        <CloseButton onClick={onClose} />
      </div>

      <div className="comment-sidebar-add">
        {anchor?.anchorText && (
          <div className="comment-anchor-preview">
            &ldquo;{anchor.anchorText.slice(0, 100)}{anchor.anchorText.length > 100 ? '...' : ''}&rdquo;
          </div>
        )}
        <textarea
          {...NO_GRAMMAR_ASSIST}
          ref={textareaRef}
          placeholder={anchor?.anchorText ? "Comment on this selection..." : "Add a general comment..."}
          value={newComment}
          onChange={(e) => typeComment(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleAdd(); } }}
          rows={2}
        />
        <button
          onClick={handleAdd}
          disabled={adding || !newComment.trim()}
        >
          {adding ? 'Adding...' : 'Comment'}
        </button>
      </div>

      <div className="comment-sidebar-list">
        {activeThreads.length === 0 && resolvedThreads.length === 0 && (
          <div className="comment-empty">No comments yet</div>
        )}

        {activeThreads.map(renderThread)}

        {resolvedThreads.length > 0 && (
          <>
            <div className="comment-section-label">Resolved</div>
            {resolvedThreads.map(renderThread)}
          </>
        )}
      </div>
    </div>
    {deleting && (
      <ConfirmDialog
        key={deleting.id}
        title={deleting.parentId ? 'Delete this reply?' : 'Delete this comment?'}
        load={deleteFacts}
        confirmLabel="Delete"
        busyLabel="Deleting…"
        danger
        onConfirm={handleDelete}
        onClose={() => setDeleting(null)}
      />
    )}
  </>);
}

function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const diff = now - d;
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
  return d.toLocaleDateString();
}

export default CommentSidebar;
