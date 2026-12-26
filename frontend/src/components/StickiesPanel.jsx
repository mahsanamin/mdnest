import { useRef, useEffect, useCallback } from 'react';
import StickyCard from './StickyCard.jsx';
import { useDeleteSticky } from './useDeleteSticky.jsx';
import StickiesLoadError from './StickiesLoadError.jsx';
import {
  newSticky,
  addSticky,
  editSticky,
  isBoardFull,
  MAX_STICKIES,
} from '../stickies.js';

const RESIZE_STEP = 16; // px per arrow key on the resize handle

export function PanelResizeHandle({ width, minWidth, maxWidth, onWidthChange }) {
  const clampWidth = (w) => Math.min(maxWidth, Math.max(minWidth, w));
  return (
    <div
      className="stickies-resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the side panel"
      aria-valuenow={width}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      tabIndex={0}
      title="Drag, or use the arrow keys, to resize"
      onKeyDown={(e) => {
        // Anchored to the right edge: Left widens, Right narrows.
        let next = null;
        if (e.key === 'ArrowLeft') next = (width || minWidth) + RESIZE_STEP;
        else if (e.key === 'ArrowRight') next = (width || minWidth) - RESIZE_STEP;
        else if (e.key === 'Home') next = minWidth;
        else if (e.key === 'End') next = maxWidth;
        if (next === null) return;
        e.preventDefault();
        onWidthChange(clampWidth(next));
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const startX = e.clientX;
        const startWidth = width || 320;
        let next = null;
        let frame = 0;
        // At most one width change per screen frame: each one re-renders
        // the app, and a mouse can report several moves per frame.
        const flush = () => {
          frame = 0;
          if (next !== null) onWidthChange(next);
        };
        const onMove = (ev) => {
          // Released somewhere we never heard about: end the drag.
          if (ev.buttons === 0) { onUp(); return; }
          // Anchored to the right edge, so dragging left widens it.
          next = clampWidth(startWidth + startX - ev.clientX);
          if (!frame) frame = requestAnimationFrame(flush);
        };
        const onUp = () => {
          if (frame) { cancelAnimationFrame(frame); flush(); }
          document.removeEventListener('pointermove', onMove);
          document.removeEventListener('pointerup', onUp);
          document.removeEventListener('pointercancel', onUp);
          window.removeEventListener('blur', onUp);
          document.body.style.cursor = '';
          document.body.style.userSelect = '';
          document.body.classList.remove('side-panel-resizing');
        };
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        // While dragging: no easing (the edge follows the pointer), and
        // iframes (an HTML page, a preview) ignore the pointer, so moving
        // over them, or letting go over them, still reaches this handler.
        // Without that the drag stalls going left and never ends.
        document.body.classList.add('side-panel-resizing');
        document.addEventListener('pointermove', onMove);
        document.addEventListener('pointerup', onUp);
        document.addEventListener('pointercancel', onUp);
        window.addEventListener('blur', onUp);
      }}
    />
  );
}

const TAB_LABELS = { chat: 'Chat', stickies: 'Stickies', pages: 'Pages', outline: 'Outline' };

// The right-edge side panel. Its first job was the sticky board as a drawer,
// the quick way in for jotting one down without leaving the note you are
// reading; the full-screen corkboard (StickiesBoard) is the same cards laid
// out spatially, and the Expand button swaps between them. When chat can dock
// here, the panel can also show Chat (`chat` is what it shows), and with HTML
// pages on, Pages (`pages`), and beside a note, its Outline (`outline`).
// `tabs` lists what it can show; `tab` picks one.
// The panel has no tab bar of its own: the toolbar's Outline | Chats | Pages | Stickies
// buttons switch it, so the header only names what is showing. One panel
// rather than a second drawer: two panels on one edge would have to fight over
// the same strip of screen.
//
// width / minWidth / maxWidth come from App per tab, already clamped to what
// leaves the editor usable, so the drag and the arrow keys only clamp again.
function StickiesPanel({
  stickies, onChange, onClose, onExpand, saveState, loadState, onRetry,
  width, minWidth = 260, maxWidth = 760, onWidthChange,
  tab = 'stickies', onTab, chat, pages, outline, tabs: offered,
  // The ⤢ button on the Chat and Pages tabs: their full-screen views. On the
  // Chat tab it is offered only while the chat list shows (an open chat
  // carries its own expand button).
  onExpandTab, expandChatInPanel = true,
}) {
  const focusIdRef = useRef(null); // card to focus after the next render
  const tabs = onTab && offered && offered.length > 1 ? offered : null;
  const showChat = tab === 'chat' && !!tabs && tabs.includes('chat');
  const showPages = tab === 'pages' && !!tabs && tabs.includes('pages');
  const showOutline = tab === 'outline' && !!tabs && tabs.includes('outline');
  const showStickies = !showChat && !showPages && !showOutline;
  const shownTab = showChat ? 'chat' : showPages ? 'pages' : showOutline ? 'outline' : 'stickies';

  const full = isBoardFull(stickies);
  const [askDelete, deleteDialog] = useDeleteSticky(stickies, onChange);

  const handleAdd = useCallback(() => {
    if (full) return;
    const card = newSticky();
    // Focus is deferred to an effect rather than done here: the textarea does
    // not exist until React has rendered the new card.
    focusIdRef.current = card.id;
    onChange(addSticky(stickies, card));
  }, [stickies, onChange, full]);

  useEffect(() => {
    if (!focusIdRef.current) return;
    const node = document.querySelector(`[data-sticky-id="${focusIdRef.current}"] .sticky-title`);
    focusIdRef.current = null;
    if (node) node.focus();
  }, [stickies]);

  // Escape closes the panel, but only once nothing smaller is open: a popup
  // or a menu closes first (they handle Escape themselves), then the panel.
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (document.querySelector('.context-menu, .chat-dialog-backdrop')) return;
    e.stopPropagation();
    onClose();
  };

  return (<>
    <div
      className={`stickies-panel${showChat ? ' side-panel-chat' : ''}${showPages ? ' side-panel-pages' : ''}${showOutline ? ' side-panel-outline' : ''}`}
      style={width ? { width } : undefined}
      onKeyDown={onKeyDown}
      data-testid="side-panel"
    >
      {onWidthChange && <PanelResizeHandle {...{ width, minWidth, maxWidth, onWidthChange }} />}

      <div className="stickies-header">
        <h3 data-testid="side-panel-title" data-tab={shownTab}>
          {TAB_LABELS[shownTab]}
        </h3>
        {onExpandTab && ((showChat && expandChatInPanel) || showPages) && (
          <button
            className="stickies-expand"
            onClick={() => onExpandTab(tab)}
            title={showPages ? 'Open the full Pages view' : 'Open chats full screen'}
            aria-label={showPages ? 'Open the full Pages view' : 'Open chats full screen'}
            data-testid="side-panel-expand"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" />
              <line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" />
            </svg>
          </button>
        )}
        {showStickies && <>
          {/* The save state is shown, not hidden behind a silent autosave. The
              board is the one place in mdnest holding content that exists
              nowhere else — no namespace, no git remote — so "did that land?"
              is a fair question and an error must be visible, not console-only. */}
          <span className={`stickies-save-state ${saveState}`}>
            {saveState === 'saving' && 'Saving…'}
            {saveState === 'error' && 'Not saved'}
          </span>
          <button
            className="stickies-expand"
            onClick={onExpand}
            title="Open the full board"
            aria-label="Open the full board"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" />
              <line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" />
            </svg>
          </button>
        </>}
        <button
          className="stickies-close"
          onClick={onClose}
          aria-label={tabs ? 'Close the side panel' : 'Close stickies'}
          title={tabs ? (showChat ? 'Close the side panel (Esc). The chat and its draft are kept.' : 'Close the side panel (Esc)') : 'Close stickies'}
        >&times;</button>
      </div>

      <div
        className="side-panel-body"
        id="side-panel-body"
      >
        {showChat ? chat : showPages ? pages : showOutline ? outline : <>
          <div className="stickies-add-row">
            <button
              className="stickies-add"
              onClick={handleAdd}
              disabled={full || loadState !== 'ready'}
              title={full ? `A board holds at most ${MAX_STICKIES} stickies` : 'Add a sticky'}
            >
              + New sticky
            </button>
          </div>

          <div className="stickies-list">
            {loadState === 'error' && <StickiesLoadError onRetry={onRetry} />}
            {loadState === 'loading' && <div className="stickies-empty">Loading…</div>}

            {loadState === 'ready' && stickies.length === 0 && (
              <div className="stickies-empty">
                <p>No stickies yet.</p>
                {/* Said here rather than in the docs alone: this is the one place
                    in mdnest where content is deliberately not backed up, and the
                    moment to know that is before you paste something into it. */}
                <p className="stickies-empty-note">
                  Private to you and kept on this server only — stickies are never
                  synced to a git remote. Anything you need backed up belongs in a note.
                </p>
              </div>
            )}

            {loadState === 'ready' && stickies.map((c) => (
              <StickyCard
                key={c.id}
                card={c}
                onCardChange={(next) => onChange(editSticky(stickies, c.id, next))}
                onDelete={() => askDelete(c)}
              />
            ))}
          </div>
        </>}
      </div>
    </div>
    {deleteDialog}
  </>);
}

export default StickiesPanel;
