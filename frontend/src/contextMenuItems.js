// Pure module: what the tree's right-click menu offers, in what order.
//
// The menu used to grow one feature at a time, so it read as a pile: Delete
// sat in the middle of the file menu, the copy actions were split across two
// groups, and Authors was offered in single mode, where its route does not
// exist. Items now come in fixed groups, in this order, with Delete always
// last and on its own:
//
//   create    New note / folder / drawing / slides / chat, Paste text as note (folder, root)
//   organize  Rename, Move to…, Copy, Paste here, Copy to…
//   share     Download, Copy file contents, Copy browser link, Copy path for CLI
//   info      History, Authors (files); Task board, Deleted notes (folder, root)
//   admin     Manage access
//   danger    Delete
//
// Each group is a list of { label, action, icon, hint?, danger? }; the component
// draws a divider between non-empty groups. Labels are what the browser specs
// click, so change one only together with tests/browser.

import { isInvalidDestination } from './transfer.js';

export function canPasteItem(item, ns, folder) {
  return !!(item?.ns && item.path && ns) && !isInvalidDestination({
    sourceNs: item.ns, sourcePath: item.path, destNs: ns, destFolder: folder,
  });
}

export function contextMenuGroups({
  target, copiedItem, selectedNs, hasWrite = true, canRename = hasWrite, isAdmin = false, multi = false, excalidraw = false, marp = false, chat = false, taskBoard = false,
}) {
  const isFolder = !!target && (target.type === 'folder' || target.type === 'directory');
  const isFile = !!target && !isFolder && !!target.path;
  const isRoot = !target;
  const path = (target?.path || '').toLowerCase();

  const create = [];
  if ((isFolder || isRoot) && hasWrite) {
    create.push({ label: 'New note', action: 'new-note', icon: 'note' });
    create.push({ label: 'New folder', action: 'new-folder', icon: 'folder' });
    if (excalidraw) create.push({ label: 'New drawing', action: 'new-drawing', icon: 'drawing' });
    if (marp) create.push({ label: 'New slides', action: 'new-slides', icon: 'slides' });
    if (chat) create.push({ label: 'New chat', action: 'new-chat', icon: 'chat' });
    // A new note from the clipboard, e.g. one copied with "Copy file contents" on another server.
    create.push({ label: 'Paste text as note…', action: 'paste-text', icon: 'clipboard' });
  }

  const organize = [];
  if (isFile && target.isChat) {
    organize.push({ label: 'Open as note', action: 'open-chat-source', icon: 'note', hint: 'View the Markdown behind this chat' });
  }
  if ((isFile || isFolder) && hasWrite) {
    // A new name is a new path in the folder above, so that folder has to be
    // writable too (T-202).
    if (canRename) organize.push({ label: 'Rename', action: 'rename', icon: 'rename' });
    organize.push({ label: 'Move to…', action: 'move', icon: 'move' });
  }
  // Copy needs only read access here: the picker's dry run checks write on
  // the destination.
  if (isFile || isFolder) organize.push({ label: 'Copy', action: 'copy', icon: 'copy' });
  if ((isFolder || isRoot) && hasWrite) {
    organize.push({
      label: 'Paste here', action: 'paste-here', icon: 'paste',
      disabled: !canPasteItem(copiedItem, selectedNs, target?.path),
      hint: copiedItem ? copiedItem.ns + '/' + copiedItem.path : 'Copy a file or folder first',
    });
  }
  if (isFile || isFolder) organize.push({ label: 'Copy to…', action: 'copy-to', icon: 'copy' });

  const share = [];
  if (isFile || isFolder) {
    share.push({ label: isFolder ? 'Download as zip' : 'Download', action: 'download', icon: 'download' });
    if (isFile && (path.endsWith('.md') || path.endsWith('.txt'))) {
      share.push({ label: 'Copy file contents', action: 'copy-clipboard', icon: 'clipboard', hint: 'Copies the note as plain text. Paste it anywhere, or use Paste text as note in any mdnest to make a new note' });
    }
    // Files only: a folder has no page of its own, and its path in the hash
    // would be opened as a note.
    if (isFile) {
      share.push({ label: 'Copy browser link', action: 'copy-link', icon: 'link', hint: 'Copies the link from the address bar for this note. The mdnest CLI accepts it too' });
    }
    // It copies an mdnest:// address for the CLI and agents, not a file-system
    // path; the plain "Copy path" read as the latter.
    share.push({ label: 'Copy path for CLI', action: 'copy-path', icon: 'link', hint: 'Copies an mdnest:// address that the mdnest CLI and agents accept' });
  }

  // History works for any readable file; the modal explains when git-sync is
  // off. Authors reads the attribution route, which only exists with a
  // database (multi mode).
  const info = [];
  if (isFile) {
    info.push({ label: 'History', action: 'history', icon: 'history' });
    if (multi) info.push({ label: 'Authors', action: 'authors', icon: 'people' });
  }
  // The task board (List, Kanban, Milestones) over the tasks of this folder.
  if ((isFolder || isRoot) && taskBoard) {
    info.push({ label: 'Task board', action: 'task-board', icon: 'board', hint: isFolder ? 'Tasks of this folder and its sub-folders' : 'Tasks of the whole workspace' });
  }

  // Lists what the git history still has; the dialog explains when there is none.
  if (isFolder || isRoot) {
    info.push({ label: 'Deleted notes', action: 'deleted-notes', icon: 'history', hint: isFolder ? 'Notes deleted from this folder recently' : 'Notes deleted from this workspace recently' });
  }

  const admin = [];
  if ((isFolder || isRoot) && isAdmin) admin.push({ label: 'Manage access', action: 'manage-access', icon: 'lock' });

  const danger = [];
  if (isFile && hasWrite) danger.push({ label: 'Delete', action: 'delete-file', icon: 'trash', danger: true });
  if (isFolder && hasWrite) danger.push({ label: 'Delete folder', action: 'delete-folder', icon: 'trash', danger: true });

  return [create, organize, share, info, admin, danger].filter((g) => g.length > 0);
}

// The right-click menu inside an open chat (the room), so a pinned chat has
// mdnest's menu rather than the browser's. hasMessage: the click was on a
// message; hasSelection: text is selected. The composer keeps the browser's
// own menu, which carries the spelling suggestions.
// queueFor: agents whose queue the message can go in (chat.js queueChoices).
export function chatRoomMenuGroups({ queueFor = [], hasMessage = false, hasSelection = false, canDelete = false, canMembers = false } = {}) {
  return [
    [
      ...(hasSelection ? [{ label: 'Copy selected text', action: 'copy-selection', icon: 'copy' }] : []),
      ...(hasMessage ? [{ label: 'Copy message', action: 'copy-message', icon: 'copy', hint: 'Copies the message as written, in Markdown' }] : []),
    ],
    queueFor.map((name) => ({ label: `Add to queue for ${name}`, action: `queue:${name}`, icon: 'link', hint: `${name} finds this message in its queue when it is done with its current step` })),
    [
      ...(canMembers ? [{ label: 'Members…', action: 'chat-members', icon: 'people', hint: 'See who can open this chat, and add people' }] : []),
      { label: 'Agents…', action: 'connect-agent', icon: 'link', hint: 'See the agents in this chat, and add one' },
    ],
    [{ label: 'Open as note', action: 'open-note', icon: 'note' }],
    [{ label: 'Copy path for CLI', action: 'copy-path', icon: 'link', hint: 'Copies an mdnest:// address that the mdnest CLI and agents accept' }],
    canDelete ? [{ label: 'Delete chat', action: 'delete-chat', icon: 'trash', danger: true }] : [],
  ].filter((g) => g.length > 0);
}

// The chat list's right-click menu (one chat). Same component and look as the
// tree's; open is the plain click, so the menu holds what a click cannot do.
// pinned: undefined when pins could not be loaded, so no pin item is offered.
// canMembers: multi mode, where a chat can have a member list.
export function chatMenuGroups({ canDelete = false, canMembers = false, pinned } = {}) {
  return [
    ...(pinned === undefined ? [] : [[pinned
      ? { label: 'Unpin', action: 'unpin-chat', icon: 'pin' }
      : { label: 'Pin to the Pinned tab', action: 'pin-chat', icon: 'pin' }]]),
    [
      ...(canMembers ? [{ label: 'Members…', action: 'chat-members', icon: 'people', hint: 'See who can open this chat, and add people' }] : []),
      { label: 'Agents…', action: 'connect-agent', icon: 'link', hint: 'See the agents in this chat, and add one' },
    ],
    [{ label: 'Open as note', action: 'open-note', icon: 'note' }],
    [{ label: 'Copy path for CLI', action: 'copy-path', icon: 'link', hint: 'Copies an mdnest:// address that the mdnest CLI and agents accept' }],
    canDelete ? [{ label: 'Delete chat', action: 'delete-chat', icon: 'trash', danger: true }] : [],
  ].filter((g) => g.length > 0);
}
