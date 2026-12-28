import { useLayoutEffect, useRef, useState } from 'react';
import AgentDenIcon from './AgentDenIcon.jsx';
import { useDismiss } from '../useDismiss.js';

// The bar above a note in Notes First: the note's name, its mode, then its
// tools and the ⋯ menu, always on one row (docs/dev/frontend.md, "The top bar
// in Notes First").

// The owner has not decided yet whether the task board belongs in the bar.
// true shows it as an icon there and takes it out of the ⋯ menu.
const BOARD_IN_BAR = false;

const svg = (children, size = 16) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
// Comments are lines of text with a remark on them, so they never read as
// Chats, which is two speech bubbles.
const ICONS = {
  comments: svg(<><path d="M3 5h18M3 11h6M3 17h4" /><path d="M12 10h9v7h-4.5L13 20v-3h-1z" fill="currentColor" /></>),
  approvals: svg(<><path d="M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>),
  board: svg(<><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18M15 3v18" /></>),
  split: svg(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M12 4v16" /></>),
  expand: svg(<path d="M4 4h16M6 10l6 6 6-6" />),
  collapse: svg(<path d="M4 20h16M6 14l6-6 6 6" />),
  pdf: svg(<><path d="M12 3v11M7.5 9.5 12 14l4.5-4.5" /><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" /></>),
  tree: svg(<><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></>),
  reload: svg(<><path d="M21 12a9 9 0 1 1-2.6-6.4" /><path d="M21 3v6h-6" /></>),
  history: svg(<><path d="M3 12a9 9 0 1 0 2.6-6.4" /><path d="M3 4v4h4M12 8v4l3 2" /></>),
  rename: svg(<><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></>),
  delete: svg(<path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14" />),
  users: svg(<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></>),
  settings: svg(<><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>),
  features: svg(<><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>),
};

// How much the bar gives up so the note's name keeps its room: 0 shows words
// and icons, 1 icons only, 2 also folds the mode switch into one button. A
// width alone cannot decide it, because names differ in length, so each step
// is tried until the last folder and the file name fit whole. Set on the
// element, not in state: it must be right before the first paint, and it runs
// only when the bar's width or what it holds changes, never on typing.
const LAST_STEP = 2;
function useBarFit(ref, contents) {
  useLayoutEffect(() => {
    const bar = ref.current;
    const fit = () => {
      const name = bar.querySelector('.toolbar-path');
      delete bar.dataset.dir;
      for (let step = 0; step <= LAST_STEP; step++) {
        bar.dataset.fit = step;
        // Until the last step the folder and the name do not shrink, so a
        // name with too little room runs over its box.
        if (name.scrollWidth <= name.clientWidth && bar.scrollWidth <= bar.clientWidth) break;
      }
      // One or two letters of the far folders say nothing: leave them out.
      const dir = name.querySelector('.toolbar-path-dir');
      if (dir && dir.scrollWidth > dir.clientWidth && dir.clientWidth < 40) bar.dataset.dir = 'off';
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return undefined;
    let width = bar.clientWidth;
    const observer = new ResizeObserver(() => {
      if (bar.clientWidth === width) return;
      width = bar.clientWidth;
      fit();
    });
    observer.observe(bar);
    return () => observer.disconnect();
  }, [ref, contents]);
}

function BarButton({ icon, label, title, count = 0, className = '', active, ...rest }) {
  return (
    <button type="button" className={`bar-btn ${className}${active ? ' active' : ''}`} title={title || label}
      aria-label={count > 0 ? `${label} (${count})` : label} aria-pressed={active} {...rest}>
      {icon}
      <span className="bar-label">{label}</span>
      {count > 0 && <span className="mention-badge" aria-hidden="true">{count}</span>}
    </button>
  );
}

export default function NoteBar(props) {
  const {
    currentPath, onToggleSidebar, boardActive, onSetBoardActive, pagesActive, isPhone,
    drawingDoc, drawingSource, onDrawingSourceChange,
    viewMode, onViewModeChange, mobileView, onMobileViewChange, editorMode, onEditorModeChange,
    marpLocked, liveLockReason, basicLockReason, presence, wsStatus, statusLabel, statusTitle,
    saveStatus, approvalCount, onShowApprovals, commentCount, onToggleComments, panelButtons, panelIcons, backToRoom,
    previewActions, onOpenAgents, agentsNamespace, onRevealInTree, onRefresh, onHistory, onRename, onDelete,
    theme, themeIcon, onToggleTheme, onManageUsers, onChangePassword, onShowFeatures,
  } = props;
  const bar = useRef(null);
  const more = useRef(null);
  const moreButton = useRef(null);
  const [open, setOpen] = useState(false);
  useDismiss(open, more, () => setOpen(false));

  // ── The note's name ────────────────────────────────────────────────
  const view = boardActive ? 'Task board' : pagesActive ? 'Pages' : null;
  const parts = (currentPath || '').split('/');
  const base = parts.pop();
  const parent = parts.pop();

  // ── The mode switch ────────────────────────────────────────────────
  const preview = onMobileViewChange ? mobileView === 'preview' : viewMode === 'preview';
  const chooseMode = (mode) => {
    const next = mode === 'preview' ? 'preview' : 'editor';
    if (onMobileViewChange) onMobileViewChange(next);
    else if (next !== viewMode) onViewModeChange?.(next);
    if (next === 'editor') onEditorModeChange(mode);
  };
  // Nothing to choose a mode for while no note is open.
  const modes = !currentPath || boardActive || !onEditorModeChange ? [] : drawingDoc ? [
    { id: 'basic', label: 'Basic', title: 'Markdown source behind this drawing', active: drawingSource, choose: () => onDrawingSourceChange(true) },
    { id: 'drawing', label: 'Drawing', title: 'Drawing canvas', active: !drawingSource, choose: () => onDrawingSourceChange(false) },
  ] : [
    { id: 'live', label: 'Live', title: 'Write with formatting shown', off: marpLocked && (liveLockReason || 'Live editing is unavailable for slides') },
    { id: 'basic', label: 'Basic', title: 'Write the plain Markdown text', off: basicLockReason },
    { id: 'preview', label: 'Preview', title: 'Read the finished note' },
  ].map(m => ({ ...m, active: m.id === (preview ? 'preview' : editorMode), choose: () => chooseMode(m.id) }));

  // ── Tools: on a phone only Chats stays in the bar, the rest is in ⋯ ──
  const board = onSetBoardActive && !boardActive && {
    id: 'board', label: 'Task board', title: 'Task board for this workspace', icon: ICONS.board, onClick: () => onSetBoardActive(true),
  };
  const comments = currentPath && !boardActive && onToggleComments && {
    id: 'comments', label: 'Comments', title: 'Comments on this note', icon: ICONS.comments, count: commentCount, onClick: onToggleComments,
  };
  const panel = (id) => {
    const b = (panelButtons || []).find(p => p.id === id);
    return b && { ...b, icon: panelIcons[id], count: b.badge };
  };
  const agents = onOpenAgents && agentsNamespace && {
    id: 'agent-den', label: 'Agent Den', title: `Agents in ${agentsNamespace}`, icon: <AgentDenIcon size={16} />,
    onClick: () => { moreButton.current?.focus(); onOpenAgents(); },
  };
  const noteTools = [comments, panel('outline'), panel('stickies')];
  // With a way back to the chat on show, a second button to it adds nothing.
  const tools = [BOARD_IN_BAR && board, ...(isPhone ? [!backToRoom && panel('chats')] : noteTools)].filter(Boolean);

  const menu = [
    // The sidebar holds Agent Den, and on a phone the sidebar is hidden.
    [!BOARD_IN_BAR && board, panel('pages'), ...(isPhone ? [...noteTools, agents] : [])],
    [
      !isPhone && onViewModeChange && !boardActive && !drawingDoc && {
        id: 'split', label: viewMode === 'split' ? 'Close split view' : 'Split view', title: 'Write and read side by side', icon: ICONS.split,
        onClick: () => onViewModeChange(viewMode === 'split' ? 'editor' : 'split'),
      },
      ...(previewActions ? [
        { id: 'expand', label: 'Expand all sections', icon: ICONS.expand, onClick: () => previewActions.current?.expandAll() },
        { id: 'collapse', label: 'Collapse all sections', icon: ICONS.collapse, onClick: () => previewActions.current?.collapseAll() },
        { id: 'pdf', label: 'Export PDF', icon: ICONS.pdf, onClick: () => previewActions.current?.exportPdf() },
      ] : []),
    ],
    currentPath ? [
      onRevealInTree && { id: 'reveal', label: 'Show in tree', icon: ICONS.tree, onClick: onRevealInTree },
      onRefresh && { id: 'reload', label: 'Reload note', icon: ICONS.reload, onClick: onRefresh },
      onHistory && { id: 'history', label: 'History', icon: ICONS.history, onClick: onHistory },
      onRename && { id: 'rename', label: 'Rename', icon: ICONS.rename, onClick: onRename },
      onDelete && { id: 'delete', label: 'Delete', icon: ICONS.delete, menuClass: 'danger', onClick: onDelete },
    ] : [],
    [
      onToggleTheme && { id: 'theme', label: theme === 'dark' ? 'Light mode' : 'Dark mode', icon: themeIcon, menuClass: 'toolbar-more-theme', onClick: onToggleTheme },
      onManageUsers && { id: 'users', label: 'Manage users & access', icon: ICONS.users, menuClass: 'toolbar-more-users', onClick: onManageUsers },
      { id: 'settings', label: 'Settings', icon: ICONS.settings, menuClass: 'toolbar-more-settings', onClick: onChangePassword },
      onShowFeatures && { id: 'features', label: 'Features', icon: ICONS.features, menuClass: 'toolbar-more-features', onClick: onShowFeatures },
    ],
  ].map(group => group.filter(Boolean)).filter(group => group.length > 0);

  const approvals = approvalCount > 0 && onShowApprovals;
  useBarFit(bar, [currentPath, view, isPhone, modes.length, saveStatus, approvals && approvalCount, wsStatus, !!presence, !!backToRoom,
    ...tools.map(t => t.id + (t.count || ''))].join('|'));

  return (
    <div className="toolbar note-bar" ref={bar}>
      <button type="button" className="toolbar-hamburger bar-btn" onClick={onToggleSidebar} title="Files and chats" aria-label="Files and chats">
        {svg(<path d="M4 6h16M4 12h16M4 18h16" />)}
      </button>
      {view ? <span className="toolbar-path toolbar-view-title">{view}</span> : (
        <span className="toolbar-path" title={currentPath || undefined}>
          {!currentPath && <span className="toolbar-path-none">No file selected</span>}
          {parts.length > 0 && <><span className="toolbar-path-dir">{parts.join('/')}</span><span className="toolbar-path-slash">/</span></>}
          {parent && <span className="toolbar-path-parent">{parent}/</span>}
          {currentPath && <span className="toolbar-path-base">{base}</span>}
        </span>
      )}
      {/* Only when text is not saved: a note that is saved says nothing. */}
      {saveStatus && <span className="save-status" role="status" title={saveStatus} data-testid="save-status">{saveStatus}</span>}
      {modes.length > 0 && (
        <>
          <div className="bar-switch bar-modes" role="group" aria-label="Note mode" data-testid="nf-mode">
            {modes.map(m => (
              <button type="button" key={m.id} className={m.active ? 'active' : ''} aria-pressed={!!m.active}
                disabled={!!m.off} title={m.off || m.title} onClick={m.choose}>{m.label}</button>
            ))}
          </div>
          <select className="bar-mode-select" aria-label="Note mode" title="Note mode" data-testid="nf-mode-select"
            value={modes.find(m => m.active)?.id} onChange={e => modes.find(m => m.id === e.target.value).choose()}>
            {modes.map(m => <option key={m.id} value={m.id} disabled={!!m.off}>{m.label}</option>)}
          </select>
        </>
      )}
      <div className="bar-tools">
        {currentPath && !view && presence}
        {wsStatus && currentPath && !view && (
          <span className={`ws-status ${wsStatus}`} role="img" aria-label={statusLabel} title={statusTitle}>
            <span className={`ws-status-dot ${wsStatus}`} />
            {wsStatus !== 'connected' && <span className="ws-status-text bar-label">{statusLabel}</span>}
          </span>
        )}
        {approvals && (
          <button type="button" className="bar-btn bar-approvals" data-testid="approvals-badge" onClick={onShowApprovals}
            title={`${approvalCount} agent request${approvalCount === 1 ? '' : 's'} waiting for your approval`}
            aria-label={`${approvalCount} approval${approvalCount === 1 ? '' : 's'}`}>
            {ICONS.approvals}
            <span className="bar-label">{approvalCount} approval{approvalCount === 1 ? '' : 's'}</span>
            <span className="mention-badge bar-short" aria-hidden="true">{approvalCount}</span>
          </button>
        )}
        {backToRoom}
        {tools.map(({ id, badge, ...tool }) => <BarButton key={id} data-testid={`toolbar-${id}`} {...tool} />)}
        <div className="toolbar-more" ref={more}>
          <button type="button" ref={moreButton} className={`bar-btn toolbar-more-btn${open ? ' active' : ''}`} onClick={() => setOpen(v => !v)}
            aria-label="More" aria-haspopup="menu" aria-expanded={open} title="More">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
          </button>
          {open && (
            <div className="toolbar-more-menu" role="menu">
              {isPhone && wsStatus && currentPath && !view && (
                <div className="toolbar-more-status" role="presentation"><span className={`ws-status-dot ${wsStatus}`} /> {statusLabel}</div>
              )}
              {menu.map((group, i) => (
                <div key={group[0].id} role="group" className="bar-menu-group">
                  {i > 0 && <div className="toolbar-more-sep" role="separator" />}
                  {group.map(item => (
                    <button key={item.id} type="button" role="menuitem" className={item.menuClass} title={item.title} data-testid={`more-${item.id}`}
                      onClick={() => { setOpen(false); item.onClick(); }}>
                      {item.icon}
                      {item.active ? `Close ${item.label.toLowerCase()}` : item.label}
                      {item.count > 0 && <span className="mention-badge">{item.count}</span>}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
