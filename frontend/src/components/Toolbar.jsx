import { useState, useCallback, useEffect, useRef } from 'react';
import AgentDenIcon from './AgentDenIcon.jsx';

// The three panel buttons' icons, 16px, in the toolbar's stroke style. Chats
// keeps its two round bubbles and Stickies its yellow note (theme tokens), so
// people who know them still do; Pages is a browser window holding </>.
const PANEL_ICONS = {
  outline: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <line x1="4" y1="6" x2="20" y2="6"/>
      <line x1="8" y1="12" x2="20" y2="12"/>
      <line x1="8" y1="18" x2="20" y2="18"/>
    </svg>
  ),
  chats: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <defs><mask id="panel-chats-dots"><rect width="24" height="24" fill="#fff"/><circle cx="6.3" cy="14" r="1.2" fill="#000"/><circle cx="9.6" cy="14" r="1.2" fill="#000"/><circle cx="12.9" cy="14" r="1.2" fill="#000"/></mask></defs>
      <path d="M9.2 5.6A7 7 0 0 1 21.3 12.9l.9 3.6-3.6-.9a7 7 0 0 1-1.8.9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M9.6 7.4a6.6 6.6 0 1 1-3.4 12.3L2.3 20.8l1.1-3.7A6.6 6.6 0 0 1 9.6 7.4z" fill="currentColor" mask="url(#panel-chats-dots)"/>
    </svg>
  ),
  pages: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4" width="19" height="16" rx="2"/>
      <line x1="2.5" y1="8.5" x2="21.5" y2="8.5"/>
      <polyline points="9.5 11.5 7 14.25 9.5 17"/>
      <polyline points="14.5 11.5 17 14.25 14.5 17"/>
    </svg>
  ),
  stickies: (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" strokeLinejoin="round" aria-hidden="true">
      <path d="M4.5 3h15A1.5 1.5 0 0 1 21 4.5V15l-6 6H4.5A1.5 1.5 0 0 1 3 19.5v-15A1.5 1.5 0 0 1 4.5 3z" className="sticky-icon-front" />
      <path d="M21 15h-4.5A1.5 1.5 0 0 0 15 16.5V21z" className="sticky-icon-fold" />
      <path d="M7 8.5h10M7 12.5h6.5" className="sticky-icon-ink" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  ),
};

function ThemeIcon({ theme }) {
  return theme === 'dark' ? (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4"/></svg>
  ) : (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>
  );
}

export function ThemeSwitch({ theme, onToggle }) {
  const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  return <button type="button" className="nf-theme" title={label} aria-label={label} onClick={onToggle}>
    <ThemeIcon theme={theme} />
  </button>;
}

function Toolbar({ onShowFeatures, notesFirst, backToRoom, currentPath, onToggleSidebar, onRevealInTree, onChangePassword, onManageUsers, onRename, onDelete, viewMode, onViewModeChange, editorMode, onEditorModeChange, onRefresh, wsStatus, commentCount, onToggleComments, onSetBoardActive, boardActive, onSetChatsActive, chatsActive, chatsBackLabel, marpLocked, liveLockReason, basicLockReason, mobileView, onMobileViewChange, drawingDoc, drawingSource, onDrawingSourceChange, theme, onToggleTheme, presence, approvalCount = 0, onShowApprovals, pageActive = false, pagesActive = false, panelButtons, onOpenAgents, agentsNamespace, saveStatus }) {
  const [refreshing, setRefreshing] = useState(false);
  // Phone overflow menu. On a phone the bar keeps only what is used per note
  // (sidebar, filename, comments, the mode switch); every other control lives
  // in this menu. On desktop the menu holds only theme, Settings and Manage
  // users (phone-only entries carry .more-phone / .more-file).
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef(null);
  const moreBtnRef = useRef(null);
  // Agent Den renders only with Agents on and a workspace selected (App).
  const showAgentDen = !!onOpenAgents && !!agentsNamespace;
  const agentDenTitle = showAgentDen ? `Agents in ${agentsNamespace}` : '';
  useEffect(() => {
    if (!moreOpen) return undefined;
    const onDown = (e) => { if (moreRef.current && !moreRef.current.contains(e.target)) setMoreOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [moreOpen]);
  const runMore = (fn) => () => { setMoreOpen(false); fn?.(); };
  // One quiet dot (v4.8.13): 'connected' is Live; 'down' (the socket has been
  // down for a couple of seconds) is Not live. Nothing else is said, because
  // nothing waits for the connection: changes save either way.
  const statusLabel = wsStatus === 'connected' ? 'Live' : 'Not live';
  const statusTitle = wsStatus === 'connected'
    ? 'Live: others in this note see your changes as you type.'
    : "Not live. Changes save normally; others won't see your typing until it reconnects.";
  const handleRefresh = useCallback(() => {
    if (refreshing || !onRefresh) return;
    setRefreshing(true);
    onRefresh().finally(() => setTimeout(() => setRefreshing(false), 2000));
  }, [refreshing, onRefresh]);

  // Allow flipping Basic/Live even when no file is open — so a user whose
  // Live-mode crashed on the previous file can pre-switch to Basic before
  // opening the next one. Requires viewMode !== 'preview' (editor isn't
  // visible in preview-only mode anyway).
  //
  // Hidden entirely while the board is open: they change how the open *file*
  // is edited, and the board has replaced it, so there is nothing for them to
  // act on. Leaving them visible-but-inert was the confusing part — they read
  // as view switches for what is on screen.
  // On a phone the same control also carries Preview (see below), so it must
  // show even when the desktop view mode is preview-only.
  const showEditorToggle = (viewMode !== 'preview' || !!onMobileViewChange) && onEditorModeChange && !boardActive && !chatsActive;
  // Phone only: one Basic | Live | Preview control instead of the Basic/Live
  // pair plus a full-width Edit/Preview row under the toolbar. Basic and Live
  // mean "edit, in this mode"; Preview means "read".
  const mobilePreview = !!onMobileViewChange && mobileView === 'preview';

  return (
    <div className={`toolbar${notesFirst ? ' toolbar--nf' : ''}${boardActive || chatsActive || pageActive || pagesActive ? ' toolbar--view' : ''}${chatsActive ? ' toolbar--chats' : ''}`}>
      {/* Groups, not a flat row. Every control used to sit the same 0.5rem
          from its neighbour, so "Rename / Delete" read as no more related to
          each other than to the file path beside them, and the trailing icons
          read as a fourth unrelated thing. Related controls are now a
          .toolbar-group at --gap-within; the groups themselves are separated
          by --gap-between, four times wider. Nothing is added to the screen —
          the same buttons just stop competing for the eye. */}
      <div className="toolbar-group">
        <button className="toolbar-hamburger" onClick={onToggleSidebar} title="Toggle sidebar">
          &#9776;
        </button>
      {/* One button that swaps to name where it takes you: on a note it says
          Board, on the board it says Editor. A pair of buttons showed the
          inactive half permanently greyed for no benefit, and a single
          pressed/unpressed toggle never said what pressing it would do.
          The class follows the destination too (.toolbar-view-board takes you
          to the board, .toolbar-view-editor brings you back), so the name is
          about intent rather than which half is lit. */}
      {/* Chat mode has ONE exit, and it says where it goes: back to the note or
          board you came from. Board/Chats/Editor are hidden there, because
          leaving by switching to some other view is a side effect, not an
          exit. (On a phone the chats header carries the ←, see CSS.) */}
      {chatsActive && (
        <button
          className="toolbar-view-btn toolbar-chats-back"
          onClick={() => onSetChatsActive(false)}
          title={`Back to ${chatsBackLabel || 'the editor'}`}
        >
          <span className="toolbar-chats-back-arrow" aria-hidden="true">&#8592;</span>
          <span className="toolbar-chats-back-label">Back to {chatsBackLabel || 'the editor'}</span>
          <span className="toolbar-chats-back-short">Back</span>
        </button>
      )}
      {boardActive ? (
        <button
          className="toolbar-view-btn toolbar-view-editor"
          onClick={() => onSetBoardActive(false)}
          title={currentPath ? `Back to ${currentPath}` : 'Back to the editor'}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="13" y2="17"/></svg>
          <span>Editor</span>
        </button>
      ) : null}
      {onSetBoardActive && !boardActive && !chatsActive && (
        <button
          className="toolbar-view-btn toolbar-view-board"
          onClick={() => onSetBoardActive(true)}
          title="Task board for this workspace"
          aria-label="Board"
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>
          <span>Board</span>
        </button>
      )}
      {/* Agent approvals belong with chats: most requests arrive in a chat,
          so the count sits beside the Chats button (and beside Back while a
          chat is open) rather than in the sidebar footer. */}
      {approvalCount > 0 && onShowApprovals && (
        <button
          type="button"
          className="approvals-badge"
          data-testid="approvals-badge"
          onClick={onShowApprovals}
          title={`${approvalCount} agent request${approvalCount === 1 ? '' : 's'} waiting for you`}
        >
          {approvalCount} waiting
        </button>
      )}
      </div>

      {showEditorToggle && (!notesFirst || drawingDoc) && (
        <div className="editor-mode-toggle">
          {/* A drawing is still a markdown file, so the toggle offers its two
              real views: the canvas, or the source behind it. Live is not one
              of them — the rich editor would reformat the scene JSON. */}
          {showEditorToggle && drawingDoc && (
            <>
              {/* Same order as the normal Basic|Live pair: the raw view on the
                  left, the rich one on the right. Basic means the same thing in
                  both — the plain text behind what you're looking at. */}
              <button
                className={drawingSource ? 'active' : ''}
                onClick={() => onDrawingSourceChange(true)}
                title="Markdown source behind this drawing"
              >Basic</button>
              <button
                className={!drawingSource ? 'active' : ''}
                onClick={() => onDrawingSourceChange(false)}
                title="Drawing canvas"
              >Drawing</button>
            </>
          )}
          {showEditorToggle && !drawingDoc && (
            <>
              <button
                className={editorMode === 'basic' && !mobilePreview ? 'active' : ''}
                onClick={() => { onEditorModeChange('basic'); onMobileViewChange?.('editor'); }}
                disabled={!!basicLockReason}
                title={basicLockReason || 'Plain text editor'}
              >Basic</button>
              <button
                className={editorMode === 'live' && !mobilePreview ? 'active' : ''}
                onClick={() => { onEditorModeChange('live'); onMobileViewChange?.('editor'); }}
                disabled={marpLocked}
                title={marpLocked ? (liveLockReason || 'Disabled for Marp slides — the rich editor would reformat and break the deck') : 'Live rich editor'}
              >Live</button>
              {onMobileViewChange && (
                <button
                  className={mobilePreview ? 'active' : ''}
                  onClick={() => onMobileViewChange('preview')}
                  title="Rendered preview"
                >Preview</button>
              )}
            </>
          )}
        </div>
      )}
      {/* Phone only (CSS): on the board or the chats view the bar names that
          view instead of the note underneath it, which it is not showing. */}
      {(boardActive || chatsActive || pageActive || pagesActive) && (
        <span className="toolbar-view-title">{boardActive ? 'Task board' : chatsActive ? 'Chats' : pagesActive ? 'Pages' : 'Page'}</span>
      )}
      {/* Path display splits dir + basename so the filename never gets
          ellipsized away on narrow screens. .toolbar-path-dir shrinks
          and ellipsizes; .toolbar-path-base has flex-shrink: 0 so it
          stays visible even when the toolbar is cramped. Full path is
          on the title="" attribute for desktop hover reveal. */}
      <span className="toolbar-path" title={currentPath || ''}>
        {/* "No file selected" is guidance for an empty editor. On the board
            there is nothing to select a file for, so the prompt is just noise
            — the board is showing the whole workspace. */}
        {!currentPath && !boardActive && !pageActive && !pagesActive && 'No file selected'}
        {currentPath && (() => {
          const idx = currentPath.lastIndexOf('/');
          const dir = idx >= 0 ? currentPath.substring(0, idx + 1) : '';
          const base = idx >= 0 ? currentPath.substring(idx + 1) : currentPath;
          return (
            <>
              {dir && <span className="toolbar-path-dir">{dir}</span>}
              <span className="toolbar-path-base">{base}</span>
            </>
          );
        })()}
        {currentPath && onRevealInTree && (
          <button
            className="toolbar-inline-reveal"
            onClick={onRevealInTree}
            title="Reveal in tree"
            aria-label="Reveal current file in the tree"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="7" />
              <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
              <line x1="12" y1="2" x2="12" y2="5" />
              <line x1="12" y1="19" x2="12" y2="22" />
              <line x1="2" y1="12" x2="5" y2="12" />
              <line x1="19" y1="12" x2="22" y2="12" />
            </svg>
          </button>
        )}
        {currentPath && (
          <button
            className={`toolbar-inline-refresh${refreshing ? ' spinning' : ''}`}
            onClick={handleRefresh}
            disabled={refreshing}
            title="Refresh"
          >&#8635;</button>
        )}
        {currentPath && (onRename || onDelete) && (
          <span className="toolbar-path-actions">
            {onRename && <button className="toolbar-inline-action" onClick={onRename} title="Rename">Rename</button>}
            {onDelete && <button className="toolbar-inline-action danger" onClick={onDelete} title="Delete">Delete</button>}
          </span>
        )}
      </span>
      {/* View mode toggle is shown even without a file open so the user can
          never get trapped in a mode that crashed on the previous file. The
          buttons just mutate the persisted preference; they take effect
          when the next file is opened. */}
      {notesFirst && !drawingDoc && !boardActive && !chatsActive && onEditorModeChange && (
        <div className="editor-mode-toggle nf-modes" role="group" aria-label="Note mode" data-testid="nf-mode">
          {['live', 'basic', 'preview'].map(mode => {
            const preview = mobilePreview || (!onMobileViewChange && viewMode === 'preview');
            const active = mode === (preview ? 'preview' : editorMode);
            const reason = mode === 'basic' ? basicLockReason : mode === 'live' && marpLocked
              ? liveLockReason || 'Live editing is unavailable for slides' : null;
            return <button type="button" key={mode} className={active ? 'active' : ''} aria-pressed={active}
              disabled={!!reason} title={reason || undefined} onClick={() => {
                const view = mode === 'preview' ? 'preview' : 'editor';
                if (onMobileViewChange) onMobileViewChange(view);
                else if (view !== viewMode) onViewModeChange?.(view);
                if (view === 'editor') onEditorModeChange(mode);
              }}>{mode[0].toUpperCase() + mode.slice(1)}</button>;
          })}
        </div>
      )}
      {!notesFirst && onViewModeChange && (
        <div className="toolbar-view-toggle">
          <button
            className={viewMode === 'editor' ? 'active' : ''}
            onClick={() => onViewModeChange('editor')}
            title="Editor only"
          >
            &#9998;
          </button>
          <button
            className={viewMode === 'split' ? 'active' : ''}
            onClick={() => onViewModeChange('split')}
            title="Split view"
          >
            &#9109;
          </button>
          <button
            className={viewMode === 'preview' ? 'active' : ''}
            onClick={() => onViewModeChange('preview')}
            title="Preview only"
          >
            &#9673;
          </button>
        </div>
      )}
      {/* Status and app-level utilities: not file actions, so they are their
          own group and carry a divider. */}
      <div className="toolbar-group toolbar-utility">
      {/* Who else has this note open. It lives in the toolbar, in the flow:
          floated over the content it covered the editor's own toolbar. */}
      {currentPath && presence}
      {/* Only when text is not saved: a note that is saved says nothing. */}
      {saveStatus && <span className="save-status" role="status" data-testid="save-status">{saveStatus}</span>}
      {wsStatus && currentPath && (
        <span className={`ws-status ${wsStatus}`} title={statusTitle}>
          <span className={`ws-status-dot ${wsStatus}`} />
          <span className="ws-status-text">{statusLabel}</span>
        </span>
      )}
      {currentPath && onToggleComments && (
        <button className="toolbar-comments" onClick={onToggleComments} title="Comments">
          {/* A note ON this file: square bubble with text lines. */}
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M20 3H4a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 4 17h3v4l4.5-4H20a1.5 1.5 0 0 0 1.5-1.5v-11A1.5 1.5 0 0 0 20 3z"/>
            <path d="M7 8h10M7 12h6"/>
          </svg>
          {commentCount > 0 && <span className="comment-badge">{commentCount}</span>}
        </button>
      )}
      {/* Chats, Pages and Stickies: one group, one place, on the right. Each
          opens the side panel on its tab (or, where the panel cannot fit, the
          view full screen); the button for what is showing is pressed, and
          clicking it again closes it. Not gated on currentPath: they are about
          the person and the workspace, not the open note. App builds the list
          (panelButtons), so a button appears only when its feature is on. */}
      {/* Agent Den opens the workspace's agent catalogue. It sits beside the
          panel group but is not one of its toggles: it opens a dialog, not a
          side-panel tab, so it has no pressed state. On a phone, and in the
          narrowest desktop toolbar, it moves into the ⋯ menu (CSS). */}
      {showAgentDen && (
        <button
          type="button"
          className="toolbar-den-btn"
          aria-label="Agent Den"
          title={agentDenTitle}
          onClick={onOpenAgents}
          data-testid="toolbar-agent-den"
        >
          <AgentDenIcon />
          <span className="toolbar-den-label">Agent Den</span>
        </button>
      )}
      {backToRoom}
      {panelButtons && panelButtons.length > 0 && (
        <div className="toolbar-panel-group" role="group" aria-label="Side panel">
          {panelButtons.map((b) => (
            <button
              key={b.id}
              type="button"
              className={`toolbar-panel-btn toolbar-panel-${b.id}${b.active ? ' active' : ''}`}
              aria-pressed={!!b.active}
              aria-label={b.label}
              title={b.title}
              onClick={b.onClick}
              data-testid={`toolbar-${b.id}`}
            >
              {PANEL_ICONS[b.id]}
              <span className="toolbar-panel-label">{b.label}</span>
              {b.badge > 0 && <span className="mention-badge" aria-hidden="true">{b.badge}</span>}
            </button>
          ))}
        </div>
      )}
      {notesFirst && onToggleTheme && <ThemeSwitch theme={theme} onToggle={onToggleTheme} />}
      {/* Settings and Manage users live in the ⋯ menu on every
          screen size: rarely used, and the menu pins one control to the
          top-right corner whatever else the bar is showing. */}
      <div className="toolbar-more" ref={moreRef}>
        <button
          ref={moreBtnRef}
          className={`toolbar-more-btn${moreOpen ? ' active' : ''}`}
          onClick={() => setMoreOpen((v) => !v)}
          aria-label="More"
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          title="More"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>
        </button>
        {moreOpen && (
          <div className="toolbar-more-menu" role="menu">
            {wsStatus && currentPath && (
              <div className="toolbar-more-status more-phone" role="presentation">
                <span className={`ws-status-dot ${wsStatus}`} /> {statusLabel}
              </div>
            )}
            {onSetBoardActive && (
              <button role="menuitem" className="more-phone" onClick={runMore(() => onSetBoardActive(!boardActive))}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/></svg>
                {boardActive ? 'Close board' : 'Board'}
              </button>
            )}
            {onSetChatsActive && (
              <button role="menuitem" className="more-phone" onClick={runMore(() => onSetChatsActive(!chatsActive))}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <defs><mask id="chats-menu-dots"><rect width="24" height="24" fill="#fff"/><circle cx="6.3" cy="14" r="1.2" fill="#000"/><circle cx="9.6" cy="14" r="1.2" fill="#000"/><circle cx="12.9" cy="14" r="1.2" fill="#000"/></mask></defs>
                  <path d="M9.2 5.6A7 7 0 0 1 21.3 12.9l.9 3.6-3.6-.9a7 7 0 0 1-1.8.9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                  <path d="M9.6 7.4a6.6 6.6 0 1 1-3.4 12.3L2.3 20.8l1.1-3.7A6.6 6.6 0 0 1 9.6 7.4z" fill="currentColor" mask="url(#chats-menu-dots)"/>
                </svg>
                {chatsActive && !notesFirst ? 'Close chats' : 'Chats'}
              </button>
            )}
            {/* The same Agent Den entry, for a bar with no room for it. Focus
                goes back to ⋯ first, so the dialog returns focus to a control
                that still exists after it closes. */}
            {showAgentDen && (
              <button
                role="menuitem"
                className="more-agents"
                title={agentDenTitle}
                onClick={() => { setMoreOpen(false); moreBtnRef.current?.focus(); onOpenAgents(); }}
                data-testid="more-agent-den"
              >
                {/* 15px like every other menu icon, so the labels line up. */}
                <AgentDenIcon size={15} />
                Agent Den
              </button>
            )}
            {/* The side panel buttons a phone's bar has no room for (CSS picks
                which): the note's name needs the space more. */}
            {(panelButtons || []).filter((b) => b.id !== 'chats').map((b) => (
              <button key={b.id} role="menuitem" className={`more-panel more-panel-${b.id}`} title={b.title} onClick={runMore(b.onClick)} data-testid={`more-${b.id}`}>
                {PANEL_ICONS[b.id]}
                {b.active ? `Close ${b.label.toLowerCase()}` : b.label}
              </button>
            ))}
            {/* In chat mode the note underneath is not on screen, so its file
                actions are not offered: Delete would act on a note you cannot
                see. */}
            {currentPath && !chatsActive && (onRevealInTree || onRefresh || onRename || onDelete) && <div className="toolbar-more-sep more-file" />}
            {currentPath && !chatsActive && onRevealInTree && (
              <button role="menuitem" className="more-file" onClick={runMore(onRevealInTree)}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>
                Show in tree
              </button>
            )}
            {currentPath && !chatsActive && onRefresh && (
              <button role="menuitem" className="more-file" onClick={runMore(handleRefresh)}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>
                Reload note
              </button>
            )}
            {currentPath && !chatsActive && onRename && (
              <button role="menuitem" className="more-file" onClick={runMore(onRename)}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
                Rename
              </button>
            )}
            {currentPath && !chatsActive && onDelete && (
              <button role="menuitem" className="danger more-file" onClick={runMore(onDelete)}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>
                Delete
              </button>
            )}
            {/* The editor / split / preview switch, for a toolbar too narrow
                to show it (the side panel open on a small laptop): CSS shows
                these only then. */}
            {onViewModeChange && (
              <>
                <div className="toolbar-more-sep more-view" />
                {[['editor', 'Editor only', '\u270E'], ['split', 'Split view', '\u23D5'], ['preview', 'Preview only', '\u25C9']].map(([mode, label, glyph]) => (
                  <button key={mode} role="menuitemradio" aria-checked={viewMode === mode} className={`more-view${viewMode === mode ? ' active' : ''}`} onClick={runMore(() => onViewModeChange(mode))}>
                    <span className="more-view-glyph" aria-hidden="true">{glyph}</span>
                    {label}
                  </button>
                ))}
              </>
            )}
            <div className="toolbar-more-sep more-phone" />
            {onToggleTheme && (
              <button role="menuitem" className="toolbar-more-theme" onClick={runMore(onToggleTheme)}>
                <ThemeIcon theme={theme} />
                {theme === 'dark' ? 'Light mode' : 'Dark mode'}
              </button>
            )}
            {/* Same entry, same gate (admin, multi mode) as the sidebar's
                account menu, which on a phone is two taps further away. */}
            {onManageUsers && (
              <button role="menuitem" className="toolbar-more-users" onClick={runMore(onManageUsers)}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/></svg>
                Manage users &amp; access
              </button>
            )}
            <button role="menuitem" className="toolbar-more-settings" onClick={runMore(onChangePassword)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>
              Settings
            </button>
            {/* Also in the sidebar's account menu; here too because on a phone
                the sidebar (and that menu) is hidden until opened. */}
            {onShowFeatures && (
              <button role="menuitem" className="toolbar-more-features" data-testid="more-features" onClick={runMore(onShowFeatures)}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>
                Features
              </button>
            )}
          </div>
        )}
      </div>
      </div>
    </div>
  );
}

export default Toolbar;
