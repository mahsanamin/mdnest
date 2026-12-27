import { useState, useRef, useMemo, useCallback } from 'react';

const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

// isFileDrag: the drag carries files from outside the browser (the
// desktop), not a tree row being moved.
export function isFileDrag(e) {
  return Array.from(e.dataTransfer?.types || []).includes('Files');
}

function TreeNode({ node, chatPaths, onSelect, currentPath, depth, onContextMenu, onDrop, expandedPaths, onToggleExpand, forceExpand, searchPick, pickedFolder, onPickFolder, pageHandles, onDropFiles }) {
  const isFolder = node.type === 'folder' || node.type === 'directory';
  const isActive = currentPath === node.path;
  const chat = !isFolder && chatPaths?.has(node.path);
  const menuNode = useMemo(() => chat ? { ...node, isChat: true } : node, [chat, node]);
  const longPressTimer = useRef(null);
  const touchMoved = useRef(false);
  const longPressFired = useRef(false);
  const [dragOver, setDragOver] = useState(false);

  // Expansion is controlled purely by the per-namespace `expandedPaths` set
  // owned by Sidebar (persisted, so it survives refresh / namespace switches),
  // plus `forceExpand` while a search is running so matches are visible. We do
  // NOT force a folder open just because it contains the active file — Sidebar
  // auto-adds the open file's ancestors to the set instead, which keeps them
  // collapsible (forcing it here made such folders impossible to collapse).
  const expanded = isFolder && (forceExpand || expandedPaths.has(node.path));

  const handleClick = () => {
    if (isFolder) {
      onToggleExpand(node.path);
      // Clicking a folder also aims the sidebar's "+ Note" / "+ Drawing" /
      // "+ Folder" buttons at it. They used to always create at the namespace
      // root, which is never what you want with a folder open in front of you.
      if (onPickFolder) onPickFolder(node.path);
    } else {
      onSelect(node.path);
    }
  };

  const handleRightClick = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    if (onContextMenu) onContextMenu(e.clientX, e.clientY, menuNode);
  }, [menuNode, onContextMenu]);

  const handleTouchStart = useCallback((e) => {
    // Stop the bubble so the parent .sidebar-tree's empty-area long-press
    // timer doesn't ALSO schedule and fire ~the same 500ms later with
    // target=null, overwriting our file/folder menu with the empty-area
    // ("New Note / New Folder" only) one. Mirrors what handleRightClick
    // does for desktop.
    e.stopPropagation();
    touchMoved.current = false;
    longPressFired.current = false;
    longPressTimer.current = setTimeout(() => {
      if (!touchMoved.current && onContextMenu) {
        longPressFired.current = true;
        const touch = e.touches[0];
        onContextMenu(touch.clientX, touch.clientY, menuNode);
      }
    }, 500);
  }, [menuNode, onContextMenu]);

  const handleTouchEnd = useCallback((e) => {
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
    // Prevent the tap from firing click after a long press opened the context menu
    if (longPressFired.current) {
      e.preventDefault();
      longPressFired.current = false;
    }
  }, []);

  const handleTouchMove = useCallback(() => {
    touchMoved.current = true;
    if (longPressTimer.current) { clearTimeout(longPressTimer.current); longPressTimer.current = null; }
  }, []);

  const handleDragStart = useCallback((e) => {
    e.stopPropagation();
    e.dataTransfer.setData('text/plain', JSON.stringify({ path: node.path, name: node.name, type: node.type }));
    e.dataTransfer.effectAllowed = 'move';
  }, [node]);

  const handleDragOver = useCallback((e) => {
    if (!isFolder) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(true);
  }, [isFolder]);

  const handleDragLeave = useCallback((e) => { e.stopPropagation(); setDragOver(false); }, []);

  const handleDrop = useCallback((e) => {
    // A file row is not a drop target. Bail BEFORE preventDefault/stopPropagation
    // so the event keeps bubbling: dropping on a file inside an open folder then
    // reaches that folder's children container and means "put it in here", which
    // is what the gesture looks like. Swallowing it here made such a drop a
    // silent no-op.
    if (!isFolder) return;
    // Files from the desktop (pages on): handed to the app, which publishes
    // HTML as a page in this folder and leaves anything else alone.
    if (onDropFiles && isFileDrag(e)) {
      e.preventDefault();
      e.stopPropagation();
      setDragOver(false);
      onDropFiles(node.path, e.dataTransfer);
      return;
    }
    if (!onDrop) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    try {
      const data = JSON.parse(e.dataTransfer.getData('text/plain'));
      if (data.path && data.path !== node.path) {
        // Block dropping a folder INTO its own descendant (circular move)
        // e.g. dragging Dir_O onto Dir_O/Dir_B — node.path starts with data.path
        if (node.path && node.path.startsWith(data.path + '/')) return;
        // Block dropping into the SAME parent it's already in (no-op)
        const fromParent = data.path.includes('/') ? data.path.substring(0, data.path.lastIndexOf('/')) : '';
        if (node.path === fromParent) return;
        onDrop(data.path, node.path);
      }
    } catch (err) { /* ignore */ }
  }, [isFolder, node, onDrop, onDropFiles]);

  // An expanded folder's contents are part of that folder as far as a drag is
  // concerned: dropping onto the space below its rows, or onto a file inside
  // it, means "put this in here". Without handlers on the children container
  // such a drop bubbled all the way to .sidebar-tree, which treats a drop as
  // "move to the namespace root" — so aiming carefully at an open folder
  // silently moved the file OUT to the root instead.
  const handleChildrenDragOver = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(true);
  }, []);

  const handleChildrenDrop = useCallback((e) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (onDropFiles && isFileDrag(e)) {
      onDropFiles(node.path, e.dataTransfer);
      return;
    }
    if (!onDrop) return;
    try {
      const data = JSON.parse(e.dataTransfer.getData('text/plain'));
      if (!data.path || data.path === node.path) return;
      if (node.path && node.path.startsWith(data.path + '/')) return;
      const fromParent = data.path.includes('/') ? data.path.substring(0, data.path.lastIndexOf('/')) : '';
      if (node.path === fromParent) return;
      onDrop(data.path, node.path);
    } catch (err) { /* ignore */ }
  }, [node, onDrop, onDropFiles]);

  const name = node.name || node.path.split('/').filter(Boolean).pop() || node.path;

  const hasChildren = isFolder && node.children && node.children.length > 0;

  return (
    <div className="tree-node">
      <div
        className={`tree-row${isActive ? ' active' : ''}${dragOver ? ' drag-over' : ''}${isFolder && pickedFolder === node.path ? ' folder-target' : ''}${!isFolder && searchPick === `file:${node.path}` ? ' search-pick' : ''}`}
        // CSS variable so .tree-row can compute its padding differently
        // per breakpoint (desktop: 0.75rem/level, mobile: 0.4rem/level).
        // See .tree-row in App.css.
        style={{ '--tree-depth': depth }}
        data-path={node.path}
        onClick={handleClick}
        onContextMenu={handleRightClick}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchMove={handleTouchMove}
        draggable={!isTouchDevice}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        title={chat ? 'Open chat · ' + node.path + '\nRight-click or long-press to open as a note' : name + (node.path ? '\n' + node.path : '')}
      >
        {isFolder ? (
          hasChildren
            ? <span className="tree-arrow">{expanded ? '\u25BE' : '\u25B8'}</span>
            : <span className="tree-arrow-spacer" />
        ) : (
          <span className="tree-arrow-spacer" />
        )}
        {chat ? <svg className="tree-icon-svg tree-chat-icon" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
          <path d="M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H10l-5 4v-4H4a1 1 0 0 1-1-1Z M7 9h10M7 12h6" />
        </svg> : <span className={`tree-icon-svg ${isFolder ? (expanded ? 'folder-open' : (hasChildren ? 'folder-full' : 'folder-empty')) : (pageHandles && name.endsWith('.page.md') ? 'page' : 'file')}`} />}
        <span className={`tree-label${isFolder && !hasChildren ? ' empty-folder' : ''}`}>{name}</span>
        {chat && <span className="tree-chat-badge">Chat</span>}
      </div>
      {isFolder && expanded && node.children && (
        <div
          className="tree-children"
          onDragOver={handleChildrenDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleChildrenDrop}
        >
          {node.children.map((child) => (
            <TreeNode
              key={child.path || child.name}
              node={child}
              chatPaths={chatPaths}
              onSelect={onSelect}
              currentPath={currentPath}
              depth={depth + 1}
              onContextMenu={onContextMenu}
              onDrop={onDrop}
              expandedPaths={expandedPaths}
              onToggleExpand={onToggleExpand}
              forceExpand={forceExpand}
              searchPick={searchPick}
              pickedFolder={pickedFolder}
              onPickFolder={onPickFolder}
              pageHandles={pageHandles}
              onDropFiles={onDropFiles}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export default TreeNode;
