import { useState, useEffect, useLayoutEffect, useCallback, useMemo, useReducer, useRef } from 'react';
import { parseRoute, formatRoute, noteLink } from './hashRoute';
import { isChatDoc, unreadMentions, mentionsLabel, CHAT_LIST_POLL_MS } from './chat.js';
import Login from './components/Login.jsx';
import LoginFirebase from './components/LoginFirebase.jsx';
import LoginSSO from './components/LoginSSO.jsx';
import LoginDev from './components/LoginDev.jsx';
import NoteActions, { readPassage } from './components/NoteActions.jsx';
import Sidebar from './components/Sidebar.jsx';
import Toolbar, { ThemeSwitch } from './components/Toolbar.jsx';
import { lazy, Suspense } from 'react';
import Editor from './components/Editor.jsx';
import EditorErrorBoundary from './components/EditorErrorBoundary.jsx';
import ChunkErrorBoundary from './components/ChunkErrorBoundary.jsx';
import { loadWithRetry } from './lazyWithRetry.js';
import { createPresenceHold } from './presence-hold.js';
// Live (rich) editor — Crepe-based since v3.10.0. Lazy-loaded so the
// ~217 KB-gzipped chunk only downloads when the user actually opens
// Live mode.
const LiveEditor = lazy(() => loadWithRetry(() => import('./components/LiveEditorCrepe.jsx')));
// Lazy like the Live editor: the board pulls in @dnd-kit and its own CSS, and
// it is off by default (ENABLE_TASK_BOARD), so an install that doesn't use it
// must not carry the chunk on first paint.
const TaskBoard = lazy(() => loadWithRetry(() => import('./components/TaskBoard.jsx')));
// Lazy Marp slide-deck renderer: pulls in the Marp engine, off by default
// (ENABLE_MARP), so an install that doesn't use it never carries the chunk.
const MarpDeck = lazy(() => loadWithRetry(() => import('./components/MarpDeck.jsx')));
// Lazy Excalidraw drawing editor: pulls in the (large) Excalidraw bundle, off
// by default (ENABLE_EXCALIDRAW), so notes-only installs never carry the chunk.
const ExcalidrawEditor = lazy(() => loadWithRetry(() => import('./components/ExcalidrawEditor.jsx')));
// Lazy chats view, off by default (ENABLE_CHAT): notes-only installs never
// download it.
const ChatView = lazy(() => loadWithRetry(() => import('./components/ChatView.jsx')));
const Agents = lazy(() => loadWithRetry(() => import('./agents/Agents.jsx')));
const AskSelection = lazy(() => loadWithRetry(() => import('./agents/Agents.jsx')).then((m) => ({ default: m.AskSelection })));
// HTML pages (server: ENABLE_PAGES): the sidebar list and the framed viewer,
// one chunk, never loaded when the server has pages off.
const PagesView = lazy(() => loadWithRetry(() => import('./components/Pages.jsx')).then((m) => ({ default: m.PagesView })));
const PagesPanel = lazy(() => loadWithRetry(() => import('./components/Pages.jsx')).then((m) => ({ default: m.PagesPanel })));
const PageView = lazy(() => loadWithRetry(() => import('./components/Pages.jsx')).then((m) => ({ default: m.PageView })));
// The Features screen (account menu, ⋯ menu, version popover): loaded only when opened.
const FeaturesScreen = lazy(() => loadWithRetry(() => import('./components/FeaturesScreen.jsx')));
// The two buttons that move a chat between full screen and the side panel.
// Defined here, not in ChatView, so the chat chunk stays free of App's
// layout decisions: ChatView just renders whatever action it is handed.
const PIN_SIDE_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2" /><line x1="14" y1="4" x2="14" y2="20" />
  </svg>
);
const EXPAND_ICON = (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="15 3 21 3 21 9" /><polyline points="9 21 3 21 3 15" />
    <line x1="21" y1="3" x2="14" y2="10" /><line x1="3" y1="21" x2="10" y2="14" />
  </svg>
);
import Preview from './components/Preview.jsx';
import { canPasteItem } from './contextMenuItems.js';
import ContextMenu from './components/ContextMenu.jsx';
import Settings from './components/Settings.jsx';
import AdminPanel from './components/AdminPanel.jsx';
import PresenceBar from './components/PresenceBar.jsx';
import HeadingLinks from './components/HeadingLinks.jsx';
import { findHeading } from './headingLink.js';
import { outlineScroller } from './outline.js';
import OutlinePanel from './components/OutlinePanel.jsx';
import CommentSidebar from './components/CommentSidebar.jsx';
import { forgetCommentDrafts, moveCommentDrafts } from './commentDrafts.js';
import StickiesPanel, { PanelResizeHandle } from './components/StickiesPanel.jsx';
import { canDockChat, canDockPages, sidePanelBounds, sidePanelWidth } from './sidePanel.js';
import StickiesBoard from './components/StickiesBoard.jsx';
import ShareDialog from './components/ShareDialog.jsx';
import HistoryModal from './components/HistoryModal.jsx';
import AttributionModal from './components/AttributionModal.jsx';
import MoveToModal from './components/MoveToModal.jsx';
import ConfirmDialog from './components/ConfirmDialog.jsx';
import DeletedNotesModal from './components/DeletedNotesModal.jsx';
import { noteDeleteFacts, folderDeleteFacts } from './deleteFacts.js';
import NameDialog from './components/NameDialog.jsx';
import NewDeckModal from './components/NewDeckModal.jsx';
import PasteModal from './components/PasteModal.jsx';
import { copyPlainText } from './mermaid-text.js';
import EmptyNamespaces from './components/EmptyNamespaces';
import { mdnestUri } from './mdnestUri.js';
import {
  baseName, stripNoteMarker, utf8Bytes, describeRefusal, filenameFromDisposition, formatBytes, existingAccessText,
  localLinks, CLIPBOARD_MAX_BYTES,
} from './transfer.js';
import ReleaseNotesModal from './components/ReleaseNotesModal.jsx';
import ApprovalsPanel from './components/ApprovalsPanel.jsx';
import useApprovals from './useApprovals.js';
import { titleWithCount } from './approvals.js';
import CollabClient from './collab.js';
import { normalizeBoard, putBackCards, unsavedCards } from './stickies.js';
import { isMarpDoc, effectiveEditorMode } from './marp.js';
import { nextConfig, offNotice, withSwitches } from './featureFlags.js';
import { isTaskListPath, isTaskOnlyDoc } from './taskList.js';
import { focusNewNote } from './focusNewNote.js';
import { NEW_ITEMS, newItemPath, renamedTo, nodeAt, takenMessage } from './itemNames.js';
import { createFolderFor } from './createTarget.js';
import { isExcalidrawDoc } from './excalidraw.js';
import { isSharedEligible } from './sharedEligible.js';
import { TREE_POLL_MS, shouldPollTree } from './tree-refresh.js';

// How often the open note is checked for outside changes when nothing pushes
// them (no live collaboration): the CLI, agents, git-sync. A 304 when nothing
// changed, so the check is cheap.
const NOTE_POLL_MS = 5000;
// The connection dot turns grey only after the socket has been down this
// long, so a blip (or anything during a note switch) never flickers it.
const LIVE_DOWN_AFTER_MS = 2000;
// A shared note not bound by then is logged to the console (whyUnbound), for
// a support report. Nothing waits for it and the person sees nothing.
const SHARED_SLOW_LOG_MS = 5000;
import {
  getToken,
  getNote,
  listComments,
  saveNote,
  movedHere,
  whereNoteWent,
  onSignInEnd,
  bindAccount,
  onAccountChanged,
  accountChanged,
  saveNoteOnLeave,
  getTree,
  getNamespaces,
  getNamespaceList,
  createNote,
  createFolder,
  deleteNote,
  getChat,
  moveItem,
  downloadItem,
  fetchConfig,
  fetchMe,
  fetchPreferences,
  savePreferences,
  fetchStickies,
  saveStickies,
  logout as apiLogout,
  PermissionError, convertToChat, listChats, onExistingAccess } from './api.js';
import { readLayoutChoice, saveLayoutChoice, readLastChat, saveLastChat, readChatOpen, saveChatOpen } from './chatLayout.js';
import { buildPathIndex } from './wikilink.js';
import { fileSizeIn, isLargeSize, isLargeText, largeFileQuestion } from './largeFile.js';
import { readPlace, writePlace, samePlace, stepFor } from './place.js';
import { openDialogs, topDialogHolds, closeTopDialog } from './components/DialogClose.jsx';
import { movedText, noteOpenError, workspaceLinkError } from './noteErrors.js';
import { parseDockedChats, serializeDockedChats, withDockedChat, withoutChat } from './dockedChats.js';
import { createEchoGate } from './echo-gate.js';
import { broadcastTabMessage, onTabMessage } from './tab-sync.js';
import { clearMarpThemeCache } from './marpThemes.js';
import { initFirebase, signOutFirebase } from './firebase-config.js';
import {
  resolveTheme,
  applyTheme,
  currentTheme,
  osPrefersDark,
  cacheTheme,
  isTheme,
} from './theme.js';
import { UnsavedNotes, stuckReason } from './unsaved.js';
import { accountOf, forgetText, keepStickies, keepText, signInNotice, takeStickies, takeText } from './signInEnd.js';
import './App.css';

// Top-level logout. In Firebase mode we also clear the local Google session
// so the Google account chooser shows up on next sign-in. Does NOT revoke
// the user's Google account globally.
// Set on sign-out: the chat that was open must not stay in this tab's storage
// for whoever signs in next (the pagehide handler would write it back).
let signingOut = false;
function logout() {
  signingOut = true;
  forgetText();
  forgetCommentDrafts();
  try { sessionStorage.removeItem('mdnest_room_reload'); } catch { /* private window */ }
  signOutFirebase().finally(apiLogout);
}

// If we arrived here from /api/auth/sso/callback the JWT is sitting in the
// URL fragment as #sso_token=<jwt>, and errors as #sso_error=<code>.
// Reads once on page load, strips the hash, and returns any error code for
// the LoginSSO component to render. Lazy useState initialiser calls it
// exactly once per mount so it doesn't race with React's normal hash
// handling used for note navigation.
function consumeSSOHashOnLoad() {
  if (typeof window === 'undefined') return null;
  const h = window.location.hash || '';
  // Find the SSO marker anywhere in the fragment, not just at the start.
  // URLs only allow ONE fragment, so if the user had a stale note hash like
  // "#finops" before logout, the SSO callback redirect can end up producing
  // "#finops#sso_token=..." (the second "#" gets folded into the fragment
  // string). A naive startsWith would miss it and the user would get stuck
  // on the login screen. The backend now strips fragments from the SSO
  // "from" path so this shouldn't happen anymore — but be defensive.
  const findValue = (marker) => {
    const idx = h.indexOf(marker);
    if (idx < 0) return null;
    const tail = h.slice(idx + marker.length);
    const amp = tail.indexOf('&');
    return amp >= 0 ? tail.slice(0, amp) : tail;
  };

  const tokenRaw = findValue('sso_token=');
  if (tokenRaw !== null) {
    let token = '';
    try { token = decodeURIComponent(tokenRaw); } catch {}
    if (token) {
      try { localStorage.setItem('mdnest_token', token); } catch {}
    }
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return null;
  }

  const errRaw = findValue('sso_error=');
  if (errRaw !== null) {
    let code = '';
    try { code = decodeURIComponent(errRaw); } catch {}
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return code;
  }
  return null;
}

// URL helpers — the route shapes live in hashRoute.js.
function parseHash() {
  return parseRoute(window.location.hash);
}

// The place the app last wrote or acted on (place.js). When the address bar
// holds anything else, the user (a pasted link, back/forward) or the test
// harness changed it and its event has not been handled yet: the browser
// updates location.hash at once but dispatches hashchange later. Writing the
// app's state over it in that gap threw the request away, so a link opened
// as the app finished loading landed on the bare namespace instead.
// null: not read yet, nothing to protect.
let here = null;

// writeRoute replaces the address without adding a Back step: for what the
// app corrects by itself. A move of the person goes through the "keep the
// address in step" effect, which decides (docs/dev/frontend.md).
function writeRoute(url) {
  here = { ...(here || readPlace()), url };
  writePlace(here);
  here.url = window.location.hash;
}

// adoptPlace records that the current address has been acted on.
function adoptPlace(place = readPlace()) {
  here = place;
}

// hashIsPending: the address changed and the app has not handled it yet.
function hashIsPending() {
  return here !== null && window.location.hash !== here.url;
}

function setHash(ns, path, stickiesBoard, taskBoard, milestone = null) {
  writeRoute(formatRoute({ ns, path, stickies: stickiesBoard, board: taskBoard, milestone }));
}

// decodeJwtSub returns the `sub` claim of the JWT (the username), without
// verifying the signature. Used in single-user mode where there's no
// /api/me endpoint to fetch user info from — we just need the display
// name for the sidebar, and the JWT already carries it.
function decodeJwtSub(token) {
  if (!token) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(atob(parts[1])).sub || null;
  } catch {
    return null;
  }
}

// A save still on its way after this long is shown as not saved.
const SLOW_SAVE_MS = 4000;

const PICK_NOTE_NOTICE = 'Pick a note from Files to open it beside this chat.';

function App() {
  const [ssoError, setSsoError] = useState(() => consumeSSOHashOnLoad());
  const [authenticated, setAuthenticated] = useState(!!getToken());
  // Whose page this is. Read once: another tab can sign out, or sign someone
  // else in, while this page still holds this person's text.
  const [account] = useState(() => {
    const who = accountOf(getToken());
    bindAccount(who);
    return who;
  });
  // Another tab signed in as somebody else: their name. This page has stopped
  // (api.accountChanged) and only offers its text.
  const [otherAccount, setOtherAccount] = useState(null);
  // The sign-in ended and the browser would not put the unsaved text aside:
  // the page stays, so that the text can be copied.
  const [signInOver, setSignInOver] = useState(false);
  const [namespaces, setNamespaces] = useState([]);
  // False until the namespace list has answered once: before that, an empty
  // list means "not loaded yet", not "there are none", so the no-namespaces
  // page must not flash on a reload.
  const [namespacesLoaded, setNamespacesLoaded] = useState(false);
  // Read by the hashchange handler, which is not re-bound on every list change.
  const namespacesRef = useRef(namespaces);
  namespacesRef.current = namespaces;
  const [namespacesEmptyReason, setNamespacesEmptyReason] = useState(''); // why the list is empty (issue #123)
  const [selectedNs, setSelectedNs] = useState(null);
  const [tree, setTree] = useState([]);
  // True while a getTree() request is in flight. Surfaced in the sidebar
  // so slow connections show a "Loading…" hint instead of the
  // "No files yet" empty-state copy (which made it look like the
  // namespace itself was empty mid-fetch).
  const [treeLoading, setTreeLoading] = useState(false);
  const [currentPath, setCurrentPath] = useState(null);
  // null = no note loaded yet (initial mount, after closing a note, or while
  // a getNote() is in flight). The editor components key off this — they
  // only mount when content is a real string, so the "empty during async
  // load" state never enters Milkdown's undo stack as a reachable history
  // entry. Pre-v3.6.1 this defaulted to '' and pressing Cmd+Z could walk
  // the undo stack into that empty state, wiping real content.
  const [content, setContent] = useState(null);
  const [sidebarWidth, setSidebarWidth] = useState(260);
  const [commentWidth, setCommentWidth] = useState(() => {
    const v = parseInt(localStorage.getItem('mdnest_comment_width'), 10);
    return Number.isFinite(v) ? Math.min(760, Math.max(260, v)) : 340;
  });
  const [savedContent, setSavedContent] = useState('');
  const saveTimerRef = useRef(null);
  // The queued autosave itself, so navigating away can RUN it instead of
  // dropping it. Cleared as soon as it executes.
  const pendingSaveRef = useRef(null);
  // Saves run one at a time. Two overlapping PUTs carried the same If-Match
  // etag, so on a slow link every second save came back 409: a "modified by
  // another user" banner with nobody else there, and when the last save was
  // the rejected one the final words never reached the server. A save now
  // waits for the one in flight (and so sends the etag it returned); a queued
  // save that a newer one has superseded is skipped, since the newer one
  // carries all of the text.
  const saveChainRef = useRef(Promise.resolve());
  const saveSeqRef = useRef(0);
  // An editor that debounces internally (the drawing canvas) registers a
  // callback here so its unsaved scene can be drained before we navigate.
  const editorFlushRef = useRef(null);
  const liveCaretRef = useRef(null);
  const basicCaretRef = useRef(null);
  // Called by every note loader with the text it just loaded. Assigned after
  // enterChats exists (further down) so the loaders, defined earlier, can
  // reach it without depending on it.
  const noteLoadedRef = useRef(null);
  const registerEditorFlush = useCallback((fn) => { editorFlushRef.current = fn; }, []);
  // A caret carried from Live belongs to the note it was taken in. When Basic
  // did not open for that note, it must not be applied to the next one.
  useEffect(() => { basicCaretRef.current = null; }, [selectedNs, currentPath]);
  // Run a queued autosave now rather than discarding it.
  //
  // Opening another note used to just clearTimeout() the previous file's
  // pending save, so every edit made inside the debounce window was silently
  // lost. Drawings hit this on almost every switch: the canvas debounces its
  // own changes for 500ms before calling onChange, so the app-level timer had
  // barely started when the click landed on the next file.
  //
  // Callers must flush BEFORE loading the next note: etagRef is shared, so a
  // save that ran afterwards would send the new file's etag with the old
  // file's content.
  // The open note's shared editing session (sharedDoc.js), when there is one.
  const sharedRef = useRef(null);
  // Text that is not in its file yet, for the open note and for notes left
  // while they could not be saved (unsaved.js). Its callbacks are assigned
  // further down, once what they use exists.
  const unsavedHooks = useRef({});
  const [, unsavedChanged] = useReducer((n) => n + 1, 0);
  const [unsaved] = useState(() => {
    const list = new UnsavedNotes({
    saveNote,
    getNote,
    loadMerge: () => loadWithRetry(() => import('./sharedText.js')).then((m) => m.mergeThreeWay),
    isOpen: (ns, path) => unsavedHooks.current.isOpen(ns, path),
    retryOpen: () => unsavedHooks.current.retryOpen(),
    savesDone: () => saveChainRef.current,
    onChange: unsavedChanged,
    onConflict: (note) => unsavedHooks.current.onConflict(note),
    });
    if (authenticated) list.restore(takeText(account));
    return list;
  });
  // The shared room's own report that this tab's typing is not in the file.
  const [roomUnsaved, setRoomUnsaved] = useState(false);
  const flushPendingSave = useCallback(async () => {
    // First let the active editor hand over anything it is still debouncing.
    // It calls handleContentChange synchronously, which queues the save we
    // then run below — so this has to come first.
    if (editorFlushRef.current) editorFlushRef.current();
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    const pending = pendingSaveRef.current;
    pendingSaveRef.current = null;
    if (pending) await pending();
    // In a shared note the saver writes the room's text now.
    if (sharedRef.current) {
      try { await sharedRef.current.flush(); } catch { /* reported by the session */ }
    }
  }, []);
  // Load a note to show it. `shown` is the server's text with anything typed
  // here that never got saved put back into it.
  const loadNote = useCallback(async (ns, path) => {
    // Only this note's own save is waited for: a slow one of the note being
    // left must not hold up opening the next.
    if (unsaved.get(ns, path)) await unsaved.deliver(ns, path);
    const { text, etag } = await getNote(ns, path);
    const shown = await unsaved.reopen(ns, path, text, etag);
    // Typed in the note being left while this one loaded.
    if (editorFlushRef.current) editorFlushRef.current();
    return { text, etag, shown };
  }, [unsaved]);
  // Give up the open note's unsaved text: the person asked for the server's.
  const dropUnsaved = useCallback((ns, path) => {
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    pendingSaveRef.current = null;
    unsaved.drop(ns, path);
  }, [unsaved]);
  const [sidebarVisible, setSidebarVisible] = useState(false);
  // Bumped by the toolbar "reveal in tree" button; Sidebar watches it to expand
  // ancestors, scroll the active row into view, and flash it.
  const [revealNonce, setRevealNonce] = useState(0);
  // What a reveal shows: a path from the Pages view, or the open note (null).
  const [revealPath, setRevealPath] = useState(null);
  const revealInTree = useCallback((path) => {
    setRevealPath(typeof path === 'string' ? path : null);
    setSidebarVisible(true); // ensure the tree is on-screen (mobile overlay)
    setRevealNonce((n) => n + 1);
  }, []);
  const [mobileView, setMobileView] = useState(() => {
    const saved = localStorage.getItem('mdnest_mobile_view');
    if (saved) return saved;
    const vm = localStorage.getItem('mdnest_view_mode');
    if (vm === 'preview') return 'preview';
    return 'editor';
  });
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);
  // The side panel's chat width is clamped against it, on every resize and
  // not only on drag, so a window made narrower never ends up with the panel
  // covering the editor.
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);

  // Track screen width changes for responsive rendering
  useEffect(() => {
    const onResize = () => { setIsMobile(window.innerWidth <= 768); setViewportWidth(window.innerWidth); };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  const [savedViewMode, setViewMode] = useState(() => localStorage.getItem('mdnest_view_mode') || 'editor');
  const [editorMode, setEditorMode] = useState('live');
  const [editorModeReady, setEditorModeReady] = useState(false);
  // When the Live editor throws on a specific file, remember that path
  // so the post-fallback banner can name it. Cleared on file change.
  const [liveCrashedFor, setLiveCrashedFor] = useState(null);

  // Helper: get/set per-file preferences from localStorage
  const getFilePrefs = useCallback((ns, path) => {
    if (!ns || !path) return null;
    try {
      const key = `mdnest_file_prefs:${ns}/${path}`;
      return JSON.parse(localStorage.getItem(key));
    } catch { return null; }
  }, []);

  const setFilePrefs = useCallback((ns, path, prefs) => {
    if (!ns || !path) return;
    const key = `mdnest_file_prefs:${ns}/${path}`;
    const existing = getFilePrefs(ns, path) || {};
    localStorage.setItem(key, JSON.stringify({ ...existing, ...prefs }));
  }, [getFilePrefs]);

  // Per-namespace "last opened file" memory. When the user switches
  // namespaces and switches back, we restore whatever file they had open
  // in that namespace (with scroll position via the per-file prefs above).
  // A stale entry (file got deleted/moved on disk) is cleared by the
  // note-loading effect's catch handler, so the worst case is one failed
  // load instead of a permanent broken state.
  const getLastPath = useCallback((ns) => {
    if (!ns) return null;
    try { return localStorage.getItem(`mdnest_last_path:${ns}`) || null; } catch { return null; }
  }, []);

  const setLastPath = useCallback((ns, path) => {
    if (!ns) return;
    try {
      if (path) localStorage.setItem(`mdnest_last_path:${ns}`, path);
      else localStorage.removeItem(`mdnest_last_path:${ns}`);
    } catch { /* localStorage unavailable / quota exceeded */ }
  }, []);
  const [splitRatio, setSplitRatio] = useState(50);
  const [ctxMenu, setCtxMenu] = useState({ visible: false, x: 0, y: 0, target: null });
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [showAdminPanel, setShowAdminPanel] = useState(false);
  const [adminTab, setAdminTab] = useState('people');
  // `move` says: what changes now is the person going somewhere, so it is a
  // step of the Back button. Call it next to the state changes it belongs to.
  // Without it a change is the app's own correction and adds no step.
  const [moves, move] = useReducer((n) => n + 1, 0);
  const handledMove = useRef(0);
  // Bumped when the address has to be compared with the screen again.
  const [resyncs, resync] = useReducer((n) => n + 1, 0);
  // Notes being loaded to be opened: the address waits for them, so closing
  // one view and opening a note is one step, not two.
  const opening = useRef(0);
  // A step the app itself is making through the history: { n, land, ignore }.
  const steering = useRef(null);
  // The chat a Back or Forward into another workspace brings with it (`path`
  // null: none). The workspace's own last chat is not opened then.
  const arriving = useRef(null);
  // Pages stays open when Back or Forward changes the note under it.
  const keepPages = useRef(false);
  const [comments, setComments] = useState([]);
  const [showComments, setShowComments] = useState(false);
  // Personal sticky board. Not per-note and not per-namespace, so it lives at
  // the top of the app and is loaded once per session.
  const [stickies, setStickies] = useState([]);
  // The right-edge side panel and the sticky board, as ONE value:
  // 'closed' | 'stickies' | 'chat' (the panel, on that tab) | 'board' (the
  // full-screen sticky board). One value rather than several booleans: the
  // panel shows one tab at a time and the board replaces the panel, and a set
  // of flags would make "two of them open at once" representable when it
  // never is.
  const [sidePanel, setSidePanel] = useState(() => {
    // The panel's open/closed state and its tab are remembered per browser,
    // the way the view mode and the sidebar width already are. Not in the
    // URL: only the full-screen board gets a route, because the panel sits
    // beside a note and a shared link should not force someone's stickies or
    // chat open. The key keeps its old name so an open drawer stays open
    // across the upgrade.
    if (localStorage.getItem('mdnest_stickies_open') !== '1') return 'closed';
    const last = localStorage.getItem('mdnest_side_panel_tab');
    return last === 'chat' || last === 'pages' || last === 'outline' ? last : 'stickies';
  });
  // On a phone the outline is a drawer over one note ("ns/path"), closed once
  // a heading is picked or another note opens. Not remembered.
  const [phoneOutline, setPhoneOutline] = useState(null);
  // The chat docked in the panel ({ns, path} | null = the chat list), kept
  // apart from openChat (the full-screen one) so expanding and pinning are
  // explicit moves between the two. Chat follows the workspace chosen in the
  // main dropdown, so one chat is remembered per workspace (dockedChats.js):
  // switching workspace shows that workspace's chat, and switching back
  // brings the earlier one back. Remembered across a reload; the chat itself
  // checks it is still readable and falls back to the list.
  const [dockedChats, setDockedChats] = useState(() => {
    try { return parseDockedChats(localStorage.getItem('mdnest_docked_chat')); } catch { return {}; }
  });
  const dockedChat = (selectedNs && dockedChats[selectedNs]) || null;
  const setDockedChat = useCallback((chat) => {
    setDockedChats((m) => withDockedChat(m, selectedNs, chat));
  }, [selectedNs]);
  const [chatPanelWidth, setChatPanelWidth] = useState(() => {
    const v = parseInt(localStorage.getItem('mdnest_chat_panel_width'), 10);
    return Number.isFinite(v) ? v : null; // null = the default, min(40vw, 960px)
  });
  const [stickySaveState, setStickySaveState] = useState('idle'); // idle | saving | error
  // 'loading' | 'ready' | 'error'. Load state is tracked, not collapsed into
  // an empty array: the board is written back WHOLE, so "we could not read
  // your board" must never be allowed to look like "your board is empty".
  const [stickiesLoad, setStickiesLoad] = useState('loading');
  const stickySaveTimerRef = useRef(null);
  const stickyLatestRef = useRef([]);
  const stickySavedRef = useRef([]); // the board as the server last took it
  // Mirrored in a ref because the save path is a callback that would otherwise
  // close over a stale value.
  const stickiesLoadRef = useRef('loading');
  const [showTaskBoard, setShowTaskBoard] = useState(false);
  // A form on the board holds something typed: the board then stays on screen
  // when Task board is switched off, until that form is closed.
  const [boardUnsaved, setBoardUnsaved] = useState(false);
  // The note the automatic task-list view was decided for, and whether the
  // board showing was opened by it (then a prose note opened next closes it).
  const autoViewFor = useRef(null);
  const autoBoard = useRef(false);
  // The board's milestones view in the URL: null = not in it, '' = all milestones, else a milestone id.
  const [boardMilestone, setBoardMilestone] = useState(null);
  // The chats view replaces the editor area like the board does. openChat is
  // the conversation shown in it ({ns, path} | null) — chats span namespaces,
  // so it is independent of the note open underneath.
  const [chatsOpen, setChatsOpen] = useState(false);
  // The Pages view (toolbar "Pages", server: ENABLE_PAGES): every HTML page in
  // the workspace as cards. A view like chats and the board: opening a note
  // closes it.
  const [pagesViewOpen, setPagesViewOpen] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(false);
  // The control that opened Agent Den. Remembered BEFORE the lazy dialog
  // loads: the first open shows a Suspense fallback, focus falls to the page
  // body meanwhile, and the dialog would then "restore" focus to the body.
  const agentsOpener = useRef(null);
  const openAgents = useCallback(() => {
    move();
    agentsOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAgentsOpen(true);
  }, []);
  const closeAgents = useCallback(() => {
    move();
    setAgentsOpen(false);
    const opener = agentsOpener.current;
    agentsOpener.current = null;
    // After React unmounts the dialog, so its own cleanup cannot win.
    if (opener?.isConnected) requestAnimationFrame(() => { if (opener.isConnected) opener.focus(); });
  }, []);
  const [askSelection, setAskSelection] = useState(null);
  // The tab the full Pages view opens on ('pages' | 'unlinked'): the side
  // panel's "Unlinked (n)" link opens it on its Unlinked tab.
  const [pagesViewTab, setPagesViewTab] = useState('pages');
  const [openChat, setOpenChat] = useState(null);
  // Chat mode is a place you visit and come back from. chatsReturnTo is the
  // view you came from ('editor' | 'board'), so the one Back button lands you
  // exactly there. The chat list always shows selectedNs, the workspace in
  // the main dropdown: a separate chat workspace picker let the two drift
  // apart, so a chat could be on screen that did not belong to the workspace
  // around it.
  const [chatsReturnTo, setChatsReturnTo] = useState('editor');
  // Set when chat mode was entered by NAVIGATING to a chat note (tree click,
  // address bar): by then the note underneath is the chat itself, so Back
  // must reopen the note you were on before, not the chat's raw markdown.
  const [chatsReturnNote, setChatsReturnNote] = useState(null);
  const chatRedirectFrom = useRef(null);
  // Set to `${ns}/${path}` when the user NAVIGATES to a note (tree click,
  // address bar). If that note turns out to be a chat, it opens in the chat
  // view instead of the editor, so a chat always opens as a chat. "Open the
  // note" from inside a chat does not set it, which is how you still reach
  // the raw markdown on purpose.
  const chatRedirectFor = useRef(null);
  // Whether the chat mode was "pinned" when that navigation started. A chat
  // opened from the tree then goes into the side panel instead of full
  // screen (see chatMode).
  const chatRedirectDock = useRef(false);
  // The chat mode the person last picked: 'pinned' (Pin) or 'full' (Expand).
  // A chat opened from the tree uses it, also after the panel was closed or
  // a reload. Remembered per browser, like the panel's width and tab.
  const [chatMode, setChatMode] = useState(() => {
    try { return localStorage.getItem('mdnest_chat_mode') === 'pinned' ? 'pinned' : 'full'; } catch { return 'full'; }
  });
  const pickChatMode = useCallback((mode) => {
    setChatMode(mode);
    try { localStorage.setItem('mdnest_chat_mode', mode); } catch { /* storage unavailable: kept until the tab closes */ }
  }, []);
  // Bumped by the toolbar Refresh so the task board reloads its tasks too
  // (the board isn't part of the note/tree refresh path).
  const [boardRefreshNonce, setBoardRefreshNonce] = useState(0);
  const [pendingCommentSelection, setPendingCommentSelection] = useState(null);
  const [highlightedCommentId, setHighlightedCommentId] = useState(null);
  const goToCommentRef = useRef(null);
  const editorWrapperRef = useRef(null);
  const previewWrapperRef = useRef(null);
  // Notes First: Preview's expand, collapse and PDF actions, for the ⋯ menu.
  const previewActions = useRef(null);
  const scrollSyncRef = useRef(false);
  const scrollPositions = useRef({}); // {ns/path: scrollPercent}
  const [shareTarget, setShareTarget] = useState(null); // {namespace, path}
  const [initialized, setInitialized] = useState(false);
  const contentRef = useRef(content);
  const savedContentRef = useRef(savedContent);
  const selectedNsRef = useRef(selectedNs);
  const currentPathRef = useRef(currentPath);
  contentRef.current = content;
  savedContentRef.current = savedContent;
  selectedNsRef.current = selectedNs;
  currentPathRef.current = currentPath;

  // Multi-user state
  const [appConfig, setAppConfig] = useState(null); // {authMode, version, liveCollab}
  const [userInfo, setUserInfo] = useState(null); // {id, username, role, grants, is_super_admin, admin_namespaces}
  const isMulti = appConfig?.authMode === 'multi';
  // v3.5.0 role hierarchy: superadmin (global), admin (namespace-scoped),
  // collaborator (grants-only). isSuperAdmin gates global-only UI
  // (delete user, role toggle, reset 2FA); adminNamespaces is the list
  // of namespaces this user can manage; isAnyAdmin is the predicate for
  // showing the admin panel button at all. Single-user mode is treated
  // as full superadmin.
  const isSuperAdmin = !isMulti || !!userInfo?.is_super_admin;
  const adminNamespaces = userInfo?.admin_namespaces || [];
  const isAnyAdmin = isSuperAdmin || adminNamespaces.length > 0;
  const isAdmin = isAnyAdmin;
  // The Admin Panel, once the server has said who this is (`id`): before that
  // the page does not know, and must not show it for a moment.
  const mayAdmin = isMulti && isAdmin && userInfo?.id != null;
  // Comments need real user identity AND the WebSocket hub (so other clients
  // see new/resolved comments without a manual refresh), so gate on liveCollab
  // — which itself is only true when multi mode is on.
  const commentsEnabled = !!appConfig?.liveCollab;
  // The task board. When off, /api/tasks and /api/board answer 404, so the
  // button must not be offered. A superadmin can switch it, and the features
  // below, while this tab is open.
  const taskBoardEnabled = !!appConfig?.taskBoard;
  const chatEnabled = !!appConfig?.chat;
  const preferenceKey = chatEnabled && appConfig?.notesFirst && (!isMulti || userInfo?.username)
    ? 'mdnest_notes_first:' + JSON.stringify(isMulti ? userInfo.username : null) : null;
  const [preference, setPreference] = useState(null);
  // On for everyone once the server turns it on. A person can switch back to
  // the classic layout in Settings (kept per browser), and ?notesFirst=1 or
  // ?notesFirst=0 picks one for a single visit.
  const visitChoice = new URLSearchParams(location.search).get('notesFirst');
  const notesFirst = authenticated && !!preferenceKey && (preference?.key === preferenceKey
    ? preference.enabled
    : visitChoice === '1' || (visitChoice !== '0' && localStorage.getItem(preferenceKey) !== '0'));
  const [chatList, setChatList] = useState(false);
  const [discussion, setDiscussion] = useState(null);
  const [quote, setQuote] = useState(null);
  const [returnRoom, setReturnRoom] = useState(null);
  const workSnapshot = useRef(null);
  const chatListRefresh = useRef(null);
  const refreshChatList = useCallback(() => chatListRefresh.current?.(), []);
  const room = notesFirst && discussion?.ns === selectedNs && discussion?.key === preferenceKey ? discussion.chat : null;
  const roomShown = !!room && sidePanel === 'discussion';
  // A room opened directly owns the workspace. Discuss keeps the source
  // beside it. Expanding keeps the room and the chat list mounted.
  // The layout is one choice, kept in this browser (chatLayout.js). besideNote
  // is what shows now: the choice, or beside for a passage being discussed.
  const layoutChoice = useRef(readLayoutChoice());
  const [besideNote, setBesideNote] = useState(layoutChoice.current);
  const chooseLayout = useCallback((beside) => {
    layoutChoice.current = beside;
    saveLayoutChoice(beside);
    setBesideNote(beside);
  }, []);
  const [chatHome, setChatHome] = useState(null);
  const sessionSpace = viewportWidth - sidebarWidth;
  const onePane = isMobile || sessionSpace < 720;
  // A workspace switch with a chat open opens the new workspace's last chat
  // in the same place. roomWasShown holds the last render's roomShown: the
  // render that switches already has no room, as the room is per workspace.
  const roomWasShown = useRef(false);
  // "ns/path" of a note opened from the address bar (a pasted link). It is
  // shown even when a chat fills the screen (T-213).
  const noteFromAddress = useRef(null);
  const showAddressNoteRef = useRef(null);
  const lastScope = useRef(null);
  const reopenChat = useRef(null);
  const openRoomRef = useRef(null);
  useEffect(() => {
    const scope = { notesFirst, preferenceKey, selectedNs, authenticated };
    const before = lastScope.current;
    lastScope.current = scope;
    const switched = !!before && notesFirst && authenticated && before.notesFirst && before.authenticated &&
      before.preferenceKey === preferenceKey && before.selectedNs !== selectedNs;
    setDiscussion(null);
    setChatList(false);
    setReturnRoom(null);
    setAskSelection(null);
    setSidePanel(tab => tab === 'discussion' ? 'closed' : tab);
    setBesideNote(layoutChoice.current);
    // Each workspace comes back the way it was left: a chat that was open
    // there when you left opens again, whatever you looked at in between. A
    // workspace never left before follows the one you are leaving.
    if (switched) saveChatOpen(preferenceKey, before.selectedNs, roomWasShown.current);
    // Back or Forward says itself which chat was open there, if any.
    if (switched && arriving.current?.ns === selectedNs) {
      if (arriving.current.path) openRoomRef.current?.(selectedNs, arriving.current.path);
      return;
    }
    const reopen = switched && (readChatOpen(preferenceKey, selectedNs) ?? roomWasShown.current);
    const path = reopen ? readLastChat(preferenceKey, selectedNs) : null;
    if (path) reopenChat.current?.(selectedNs, path, preferenceKey, noteFromAddress.current?.startsWith(selectedNs + '/'));
  }, [notesFirst, preferenceKey, selectedNs, authenticated]);
  useEffect(() => {
    setQuote(null);
    if (notesFirst) setPendingCommentSelection(null);
  }, [notesFirst, preferenceKey, selectedNs, currentPath, authenticated]);
  const pagesEnabled = !!appConfig?.pages?.enabled;
  // HTML pages live in the tree as handle files (<name>.page.md). With pages
  // on, opening one shows the page in the sandboxed viewer instead of the
  // editor; with pages off it is an ordinary small note.
  const pageHandleActive = pagesEnabled && !!currentPath && currentPath.endsWith('.page.md') && !chatsOpen && !showTaskBoard && !pagesViewOpen;
  const pagesViewShown = pagesEnabled && pagesViewOpen && !!selectedNs;
  // The layout is the person's choice and holds whatever fills the main
  // area: a note, the task board or Pages. Hiding the choice over the board
  // made a chat beside a note jump to full size when the board opened, with
  // no button to put it back.
  const canChooseLayout = !onePane;
  const besideWhat = showTaskBoard ? 'board' : pagesViewShown ? 'pages' : 'note';
  const canSplit = canChooseLayout && (!!currentPath || showTaskBoard || pagesViewShown);
  const splitRoom = roomShown && besideNote && canSplit;
  // Chats never covers what fills the main area. With nothing there, the
  // main area says how to start (one line and New chat).
  const mainEmpty = !currentPath && !showTaskBoard && !pagesViewShown;
  const homeShown = notesFirst && chatList && !isMobile && !roomShown && !quote && sidePanel === 'closed' && mainEmpty;
  const chatInFront = homeShown || (roomShown && !splitRoom);

  // "Basic" on a drawing shows the file's markdown source rather than the
  // canvas. Per-note and not persisted: a drawing should open as a drawing, so
  // this resets whenever the open note changes (see the effect below).
  const [drawingSource, setDrawingSource] = useState(false);

  // ENABLE_MARP on the backend. When on, a note whose frontmatter says
  // `marp: true` is shown as a slide deck in the Live view instead of the editor.
  const marpEnabled = !!appConfig?.marp;
  const marpActive = marpEnabled && isMarpDoc(content);
  // On a desktop a deck opens in split view (text left, slides right) unless
  // a view was picked for that file before; a pick on a deck is kept with the
  // file (mdnest_file_prefs), not as the app-wide mode, so other notes and the
  // phone layout are unaffected.
  const [fileView, setFileView] = useState(null); // { ns, path, mode }
  useEffect(() => {
    const mode = getFilePrefs(selectedNs, currentPath)?.viewMode;
    setFileView(mode ? { ns: selectedNs, path: currentPath, mode } : null);
  }, [selectedNs, currentPath, getFilePrefs]);
  const deckViewMode = marpActive && !isMobile
    ? ((fileView && fileView.ns === selectedNs && fileView.path === currentPath && fileView.mode) || 'split')
    : null;
  const viewMode = deckViewMode || savedViewMode;
  const chooseViewMode = useCallback((mode) => {
    if (deckViewMode) {
      setFilePrefs(selectedNs, currentPath, { viewMode: mode });
      setFileView({ ns: selectedNs, path: currentPath, mode });
      return;
    }
    setViewMode(mode);
    localStorage.setItem('mdnest_view_mode', mode);
  }, [deckViewMode, selectedNs, currentPath, setFilePrefs]);
  const chatNoteActive = chatEnabled && isChatDoc(content);
  // Chats, slide decks and drawings must never go through the Live editor. It
  // rewrites the whole body on the first edit: a chat's messages lose their
  // ids and types, a deck loses its image layout, a drawing's text is escaped.
  // They are locked to Basic by what the note IS, not by whether its feature
  // is on, so turning a feature off and on again never costs anyone a note.
  const drawingAsText = !appConfig?.excalidraw && isExcalidrawDoc(currentPath);
  const liveLockReason = isMarpDoc(content) ? 'Disabled for slides: the rich editor would reformat and break the deck'
    : isChatDoc(content) ? 'Disabled for chats: the rich editor would rewrite the messages'
    : drawingAsText ? 'Disabled for drawings: the rich editor would rewrite the drawing file'
    : null;
  // A very large note (over 1 MB) froze the tab in the Live editor and the
  // preview, so it is shown as plain text only (largeFile.js).
  const largeNote = isLargeText(content);
  const editorModeChosen = effectiveEditorMode(editorMode, !!liveLockReason || drawingSource || largeNote);
  // `.excalidraw.md` files open in the drawing editor (opt-in ENABLE_EXCALIDRAW),
  // bypassing the text editor/preview entirely.
  const excalidrawEnabled = !!appConfig?.excalidraw;
  // A .excalidraw.md is a real markdown file, so "Basic" has to mean something
  // on it: it shows the underlying source (the scene JSON plus the mirrored
  // text elements) instead of the canvas. Previously the canvas short-circuited
  // the whole editor branch and the Basic/Live buttons were simply inert.
  const isDrawingDoc = excalidrawEnabled && isExcalidrawDoc(currentPath);
  const excalidrawActive = isDrawingDoc && !drawingSource;
  // A task list (a .tasks.md, or a note holding only tasks) opens on the board.
  const taskListActive = taskBoardEnabled && !!currentPath && !marpActive && !chatNoteActive && !isDrawingDoc
    && (isTaskListPath(currentPath) || isTaskOnlyDoc(content));
  // Editor scroll ratio (0..1), mirrored to the Marp deck's current slide in
  // split view. The deck is paginated (not scrollable), so unlike the plain
  // Preview it can't share a scrollTop — we map the ratio to a slide instead.
  const [marpScrollPct, setMarpScrollPct] = useState(0);
  // The editor line the caret is on, so split view shows the slide being
  // edited. A new object on every caret move or keystroke (`at`), which is
  // what tells the deck to leave a slide picked with its own buttons.
  const [marpCaret, setMarpCaret] = useState(null); // { line, at }

  // Live collaboration state
  const [presenceUsers, setPresenceUsers] = useState([]);
  const presenceUsersRef = useRef(presenceUsers);
  presenceUsersRef.current = presenceUsers;
  // Presence is held for a few seconds before a departure is believed, so a
  // reconnect or a snapshot racing a join doesn't flicker someone out and
  // straight back in. See presence-hold.js.
  const presenceHold = useRef(null);
  if (!presenceHold.current) presenceHold.current = createPresenceHold();
  const presenceTimer = useRef(null);
  const applyPresence = useCallback(() => {
    setPresenceUsers(presenceHold.current.visible());
    if (presenceTimer.current) { clearTimeout(presenceTimer.current); presenceTimer.current = null; }
    const next = presenceHold.current.msUntilNextChange();
    // One timer, set to the earliest expiry — no polling.
    if (next !== null) {
      presenceTimer.current = setTimeout(() => {
        presenceTimer.current = null;
        setPresenceUsers(presenceHold.current.visible());
      }, next + 50);
    }
  }, []);
  const [remoteCursors, setRemoteCursors] = useState({});
  const [typingUsers, setTypingUsers] = useState({}); // {userId: username}
  const [conflictBanner, setConflictBanner] = useState(null); // {username, etag}
  // Set when an outside change and this tab's typing touched the same lines
  // and the merge kept both versions.
  const [mergeNotice, setMergeNotice] = useState(false);
  useEffect(() => { setMergeNotice(false); }, [selectedNs, currentPath]);
  // Bumped only on remote-driven reloads (another user's save/restore, or an
  // explicit Reload). The Excalidraw editor is keyed on it so its canvas remounts
  // with the fresh scene — otherwise a drawing would keep the stale scene and
  // the next stroke would silently overwrite the remote change (LWW).
  const [drawingReloadKey, setDrawingReloadKey] = useState(0);

  // Where the sidebar's "+ Note" / "+ Drawing" / "+ Folder" buttons create.
  // Clicking a folder aims them at it; otherwise they follow the open note's
  // folder, and fall back to the namespace root. They used to always create at
  // the root, so with a folder open in front of you the new file appeared
  // outside it.
  const [pickedFolder, setPickedFolder] = useState(null);
  // The folder the task board is asked to show ({ path, n }, '' = the whole
  // workspace): set from the tree while the board is open, or by the folder's
  // "Task board" menu item. `n` makes picking the same folder again count.
  const [boardFolder, setBoardFolder] = useState(null);
  const pickFolder = useCallback((path) => {
    setPickedFolder(path);
    if (showTaskBoard) setBoardFolder({ path, n: Date.now() });
  }, [showTaskBoard]);
  // A board opened later (toolbar, link) starts from its remembered scope.
  useEffect(() => { if (!showTaskBoard) setBoardFolder(null); }, [showTaskBoard]);

  // Source view is a per-file choice, not a preference: a drawing always opens
  // as a drawing, even if the last one was left showing its markdown.
  useEffect(() => { setDrawingSource(false); }, [selectedNs, currentPath]);
  useEffect(() => { setPickedFolder(null); setBoardFolder(null); }, [selectedNs]);
  // restoreBanner is shown when another user used the History modal to
  // restore an older version of the current file. It's deliberately a
  // separate state from conflictBanner because a restore is an
  // intentional action by another user, not a conflict — the UX is an
  // info banner, not a warning banner.
  const [restoreBanner, setRestoreBanner] = useState(null); // {ns, path, username, ref, etag}
  // It is about one note, so it goes when another one is opened.
  useEffect(() => { setRestoreBanner(null); }, [selectedNs, currentPath]);
  // historyModal is { ns, path } when the History modal is open, null otherwise.
  const [historyModal, setHistoryModal] = useState(null);
  // attributionModal is { ns, path } when the Authors modal is open, null otherwise.
  const [attributionModal, setAttributionModal] = useState(null);
  // moveModal is { ns, target } when the Move-to picker is open. The
  // picker replaces drag-and-drop on touch devices (where draggable is
  // false on tree rows) and is also available from the context menu on
  // desktop as a more accessible alternative to dragging.
  const [moveModal, setMoveModal] = useState(null);
  // "+ Slides" dialog: {ns, dir} while open.
  const [newDeck, setNewDeck] = useState(null);
  // The name dialog: { ns, item, dir } for something new, { ns, target } for
  // a rename.
  const [nameDialog, setNameDialog] = useState(null);
  const [deleteDialog, setDeleteDialog] = useState(null); // { ns, path, folder }
  const [deletedNotes, setDeletedNotes] = useState(null); // { ns, folder }
  // A reference within this tab. The server checks the source again on paste.
  const [copiedItem, setCopiedItem] = useState(null);
  useEffect(() => { setCopiedItem(null); }, [userInfo?.id, userInfo?.username]);
  // "Paste text as note" target: {ns, folder}.
  const [pasteModal, setPasteModal] = useState(null);
  // One status line at the bottom for downloads and clipboard copies:
  // {kind: 'running'|'ok'|'error'|'info', text, cancel?, action?: {label, run}}.
  const [notice, setNotice] = useState(null);
  // Said after something is made where people already have access. Its own
  // state, so "Moved to ..." does not replace it; it stays until dismissed.
  const [accessNotice, setAccessNotice] = useState(null);
  useEffect(() => {
    onExistingAccess((a) => setAccessNotice({
      kind: 'info',
      text: existingAccessText(a),
      // The server sends the path only to someone who may change the access.
      action: a.path && { label: 'Manage access', run: () => { setAccessNotice(null); setShareTarget({ namespace: a.ns, path: a.path }); } },
    }));
    return () => onExistingAccess(null);
  }, []);
  // "Pick a note" has done its job once a note is open; left up, it covered
  // the chat composer's buttons.
  useEffect(() => {
    if (currentPath) setNotice((n) => (n?.text === PICK_NOTE_NOTICE ? null : n));
  }, [currentPath]);
  // A save that found its note gone (moved or deleted elsewhere): {ns, path}.
  const [missingNote, setMissingNote] = useState(null);
  // What to do when someone else renames or moves the open note.
  const followMoveRef = useRef(() => {});
  // The open note answered "not found": find out where it went.
  const noteGoneRef = useRef(() => {});
  // The note (`ns/path`) already asked about, so that it is said once.
  const goneAskedRef = useRef(null);
  const missingNoteRef = useRef(null);
  missingNoteRef.current = missingNote;
  // The open note and when it was last known to be at that path.
  const seenRef = useRef({ key: null, at: 0 });
  // The editor's React key. It belongs to the note, not to its name: when the
  // open note is renamed, the same editor stays, with its caret and undo.
  // `n` goes up then, so no other note can ever get the key that stayed.
  const [renamed, setRenamed] = useState({ n: 0, at: null, key: null });
  const [updateAvailable, setUpdateAvailable] = useState(null); // {current, latest}
  // Click feedback for the "Refresh Now" button — without this, clicking
  // can feel like nothing happened because the new bundle download +
  // parse takes a few seconds and the button stays visually idle the
  // entire time, leading users to re-click or kill the tab.
  const [refreshing, setRefreshing] = useState(false);
  // Server-side update notice — surfaces a newer mdnest GitHub release.
  // Distinct from `updateAvailable` (that one means "your browser bundle is
  // older than the running server, refresh the tab"). dismissedReleaseVer
  // hides the badge after the user has acknowledged a specific version.
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);
  const [showFeatures, setShowFeatures] = useState(false);
  const [showApprovals, setShowApprovals] = useState(false);
  const [dismissedReleaseVer, setDismissedReleaseVer] = useState(() => localStorage.getItem('mdnest_dismissed_release_version') || '');
  const [wsStatus, setWsStatus] = useState('disconnected'); // 'connected' | 'connecting' | 'disconnected'

  // Shared editing (Yjs, sharedDoc.js). A plain markdown note opened in Live
  // with ENABLE_LIVE_COLLAB on is edited through one shared document per
  // note; one tab in the room saves it. Drawings, chats and Marp decks keep
  // the whole-file path. In Basic mode, alone, the old path runs; as soon as
  // someone else is in the note it switches to Live, because a textarea
  // saving its own copy would fight the room.
  const sharedEditingOn = !!appConfig?.sharedEditing;
  // The shared editing chunk, loaded once when shared editing is on: the
  // Live editor registers its collab plugin at creation. false: it failed.
  const [sharedMod, setSharedMod] = useState(null);
  const sharedModOk = sharedMod !== false;
  // The note is editable at once, every time: until its shared document is
  // bound it saves the normal way (autosave, merge on a refused save), and a
  // dropped connection goes back to that. Nothing waits for the websocket.
  const noteLoaded = content !== null;
  // sharedMod (above) is false when the shared editing chunk could not be
  // loaded: notes then simply edit the normal way.
  const sharedEligible = sharedEditingOn && sharedModOk && noteLoaded && !largeNote
    && isSharedEligible({ path: currentPath, isDrawing: isDrawingDoc, isChat: isChatDoc(content), isMarp: isMarpDoc(content) });
  const othersInNote = presenceUsers.some((u) => u.id !== userInfo?.id);
  const sharedForcesLive = sharedEligible && othersInNote && liveCrashedFor !== currentPath;
  const editorModeForNote = sharedForcesLive ? 'live' : editorModeChosen;
  const wantShared = sharedEligible && editorModeForNote === 'live' && liveCrashedFor !== currentPath;
  const [sharedSession, setSharedSession] = useState(null);
  const [sharedBound, setSharedBound] = useState(false);
  // Read by the save paths: while bound, the room's saver writes the note.
  const sharedBoundRef = useRef(false);

  // The connection dot: 'connected', or 'down' once the socket has been down
  // for LIVE_DOWN_AFTER_MS. null until the first answer.
  const [liveShown, setLiveShown] = useState(null);
  // The note (`ns/path`) whose shared editing ended for good: it is gone, or
  // this person may no longer write it. Named, so that it never makes the
  // next note read-only, not even for its first render.
  const [sharedDisabled, setSharedDisabled] = useState(null);
  const [roomShut, setRoomShut] = useState(null); // gone from the room's side, as ns/path
  const roomShutRef = useRef(null);
  roomShutRef.current = roomShut;
  const backSaidRef = useRef(null); // the note said to be back, so once
  // The note followed to another workspace: {key, at, to: {ns, path, etag}}.
  // Until it answers at its old path again, it is not edited here.
  const [leftFor, setLeftFor] = useState(null);
  const leftForRef = useRef(null);
  leftForRef.current = leftFor;
  const etagRef = useRef(null);
  // Echo gate: recognizes the file-changed echoes of this tab's own saves so
  // they never raise a self-conflict banner. The backend broadcasts BEFORE it
  // writes the PUT response, so the echo usually beats the response that
  // carries the new etag — the gate defers broadcasts that arrive while a
  // save is in flight and re-checks them once the save settles (issue #82).
  // A same-user write from another source (CLI/MCP) carries an etag this tab
  // never produced and still propagates. Pure module: echo-gate.js.
  const echoGate = useRef(createEchoGate()).current;
  const collabRef = useRef(null);
  const typingTimers = useRef({}); // {userId: timeoutId}
  const localTypingUntil = useRef(0); // timestamp — local user is "typing" until this time
  // The last text another user's live typing put on screen. Showing it is not
  // an edit of ours: it must not count as unsaved work (or a later save by
  // that user looks like a conflict), and it is never the base we save on.
  const remoteLiveRef = useRef(null);
  // Whether this tab holds edits of its own that are not saved yet.
  const hasLocalEdits = useCallback(() => {
    const cur = (contentRef.current || '').trim();
    if (cur === (savedContentRef.current || '').trim()) return false;
    return remoteLiveRef.current === null || cur !== remoteLiveRef.current.trim();
  }, []);
  const pollPathRef = useRef(null); // tracks current file for stale poll detection

  // Access taken away while a note is open (T-074). The note closes with one
  // line saying so, and from then on nothing typed in it is sent: no save, no
  // live text. accessLostRef holds the note ("ns\npath"); accessCheckRef is
  // the check in flight, which a queued save waits for before it writes.
  const accessLostRef = useRef(null);
  const accessCheckRef = useRef(null);
  const loseAccess = useCallback((ns, path) => {
    if (selectedNsRef.current !== ns || currentPathRef.current !== path) return;
    accessLostRef.current = `${ns}\n${path}`;
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    pendingSaveRef.current = null;
    saveSeqRef.current += 1; // a save already queued finds itself outdated and stops
    // What was not saved is not sent any more, and is offered to copy.
    unsaved.refuse(ns, path);
    contentRef.current = null;
    setCurrentPath(null); setContent(null); setSavedContent('');
    setHash(ns, null);
    setLastPath(ns, null);
    setNotice({ kind: 'error', text: `You no longer have access to ${ns}/${path}. An admin removed it, so the note was closed.` });
  }, [setLastPath, unsaved]);
  // Ask the server whether the open note can still be read. A 403 closes it.
  const checkOpenNoteAccess = useCallback(() => {
    const ns = selectedNsRef.current;
    const path = currentPathRef.current;
    if (!ns || !path) return Promise.resolve(true);
    const check = getNote(ns, path).then(() => true, (e) => {
      if (e?.status !== 403) return true;
      loseAccess(ns, path);
      return false;
    }).finally(() => { if (accessCheckRef.current === check) accessCheckRef.current = null; });
    accessCheckRef.current = check;
    return check;
  }, [loseAccess]);
  // Another note (or the same one, after access came back) starts clean.
  useEffect(() => {
    if (currentPath && accessLostRef.current !== `${selectedNs}\n${currentPath}`) accessLostRef.current = null;
  }, [selectedNs, currentPath]);
  const treeRefreshTimer = useRef(null); // debounce for tree-changed events
  // Its own timer: a rename sends both messages, and with one timer the tree's
  // cancelled the reload of what this person may do.
  const accessRefreshTimer = useRef(null);

  // Determine write access for a path. canWrite asks about the current namespace.
  const canWriteIn = useCallback((ns, path) => {
    if (!isMulti) return true;
    if (!userInfo) return false;
    // Superadmin bypasses everywhere; namespace-admin of the selected ns
    // bypasses for that ns. Beyond that, fall through to the explicit
    // grants — namespace admins also get an auto-grant on '/' so this
    // is belt+suspenders.
    if (userInfo.is_super_admin) return true;
    if (userInfo.role === 'admin' && ns && (userInfo.admin_namespaces || []).includes(ns)) return true;
    if (!userInfo.grants || !ns) return false;
    const checkPath = path ? '/' + path : '/';
    for (const g of userInfo.grants) {
      if (g.namespace !== ns) continue;
      if (g.permission !== 'write') continue;
      if (g.path === '/') return true;
      if (checkPath === g.path || checkPath.startsWith(g.path + '/')) return true;
    }
    return false;
  }, [isMulti, userInfo]);
  const canWrite = useCallback((path) => canWriteIn(selectedNs, path), [canWriteIn, selectedNs]);

  const canWriteCurrent = canWrite(currentPath);
  // Namespace backups follow the server's root-write check. Global management
  // alone gives a superadmin no note-content access.
  const canManagePages = !isMulti || (!!selectedNs && (
    (userInfo?.role === 'admin' && (userInfo.admin_namespaces || []).includes(selectedNs))
    || (userInfo?.grants || []).some((g) => g.namespace === selectedNs && g.path === '/' && g.permission === 'write')
  ));

  // Fetch app config on mount (before auth). If the server is in Firebase
  // mode, the embedded firebaseWebConfig lets us init the Firebase SDK
  // before the user clicks "Sign in with Google".
  useEffect(() => {
    fetchConfig()
      .then((cfg) => {
        setAppConfig(cfg);
        if (cfg?.userProvider === 'firebase' && cfg?.firebaseWebConfig) {
          // Loads the SDK; a failure shows on the sign-in button instead.
          initFirebase(cfg.firebaseWebConfig).catch(() => {});
        }
      })
      .catch(() => setAppConfig({ authMode: 'single' }));
  }, []);

  // --- Theme -----------------------------------------------------------
  // themePreference is what the USER chose ('auto' | 'dark' | 'light');
  // resolvedTheme is what is actually painted. They differ under 'auto'.
  // A theme picked on this page wins over the stored one, which may still be
  // on its way and was read before the pick.
  const [storedTheme, setStoredTheme] = useState('auto');
  const [pickedTheme, setPickedTheme] = useState(null);
  const themePreference = pickedTheme ?? storedTheme;
  const [prefersDark, setPrefersDark] = useState(() => osPrefersDark());

  // Follow the OS while the preference is 'auto'. Without this listener a
  // user who flips their system theme mid-session sits on the stale one until
  // a reload — which is exactly the case 'auto' exists to serve.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => setPrefersDark(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  // The stored preference lives on the server, so it can only be read once
  // there is a session. Until then the boot script's cached guess stands.
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  useEffect(() => {
    if (!authenticated) return;
    let cancelled = false;
    fetchPreferences().then((prefs) => {
      if (cancelled) return;
      if (isTheme(prefs?.theme)) setStoredTheme(prefs.theme);
      setPrefsLoaded(true);
    });
    return () => { cancelled = true; };
  }, [authenticated]);

  // Ready once nothing still on its way can change the answer (see below).
  // Until then the theme is the one on screen, so the switch offers the other.
  const themeReady = !!pickedTheme || (!!appConfig && (!authenticated || prefsLoaded));
  const resolvedTheme = themeReady ? resolveTheme({
    userPreference: themePreference,
    serverDefault: appConfig?.defaultTheme,
    prefersDark,
  }) : currentTheme();

  // Paint, and remember for the next first paint.
  //
  // The guard matters more than it looks. Until the answers arrive,
  // themePreference is a placeholder 'auto' and appConfig is null, so
  // resolveTheme returns whatever the OS says — which for a user whose stored
  // preference disagrees with their OS is the WRONG theme. Painting it would
  // overwrite the correct colour the boot script already put on screen and
  // reintroduce exactly the flash that script exists to prevent, only now
  // between two of our own paints. So wait for /api/config, and when there is
  // a session, for /api/preferences too.
  // A theme picked meanwhile is the answer, whatever the two say.
  useEffect(() => {
    if (!themeReady) return;
    applyTheme(resolvedTheme);
    cacheTheme(resolvedTheme);
  }, [themeReady, resolvedTheme]);

  // Apply immediately, persist in the background. A theme change must feel
  // instant; if the write fails the screen is still correct for this session
  // and the next load falls back to the stored value.
  const changeTheme = useCallback((next) => {
    if (!isTheme(next)) return;
    setPickedTheme(next);
    savePreferences({ theme: next }).catch(() => {});
  }, []);

  // --- Sticky board -------------------------------------------------------
  //
  // Loaded once per session, saved on a 500 ms debounce — the same shape as
  // the note autosave, and for the same reason: every keystroke in a card is
  // a board change, and a PUT per keystroke is absurd.
  //
  // stickyLatestRef holds what the timer will send. Reading it at fire time
  // rather than closing over the array means a burst of edits coalesces into
  // one PUT carrying the LAST state, not the state as of the first keystroke.
  const setLoadState = useCallback((v) => {
    stickiesLoadRef.current = v;
    setStickiesLoad(v);
  }, []);

  const updateStickiesRef = useRef(null);
  const loadStickies = useCallback(() => {
    setLoadState('loading');
    return fetchStickies()
      .then((cards) => {
        const board = normalizeBoard(cards);
        stickyLatestRef.current = board;
        stickySavedRef.current = board;
        setStickies(board);
        setLoadState('ready');
        // Typed just before the sign-in ended (signInEnd.js).
        const kept = takeStickies(account);
        if (kept.length) updateStickiesRef.current(putBackCards(board, kept));
      })
      .catch(() => setLoadState('error'));
  }, [setLoadState]);

  useEffect(() => {
    if (!authenticated) return;
    loadStickies();
  }, [authenticated, loadStickies]);

  const updateStickies = useCallback((next) => {
    // Belt and braces: the panel renders a retry pane rather than cards when
    // the load failed, so there is nothing to edit — but a save that could
    // fire here would overwrite a board we never managed to read.
    if (stickiesLoadRef.current !== 'ready') return;
    setStickies(next);
    stickyLatestRef.current = next;
    setStickySaveState('saving');
    if (stickySaveTimerRef.current) clearTimeout(stickySaveTimerRef.current);
    stickySaveTimerRef.current = setTimeout(() => {
      stickySaveTimerRef.current = null;
      const sending = stickyLatestRef.current;
      saveStickies(sending)
        .then(() => {
          stickySavedRef.current = sending;
          // Only clear the indicator if nothing was typed while this PUT was
          // in flight — otherwise "Saving…" would blink off while a newer
          // board is still unsaved.
          if (stickyLatestRef.current === sending) setStickySaveState('idle');
        })
        .catch(() => setStickySaveState('error'));
    }, 500);
  }, []);

  updateStickiesRef.current = updateStickies;

  // A pending board save must survive the tab closing. This is the one thing
  // in mdnest whose content exists nowhere else — no file, no git remote — so
  // losing the last 500 ms of typing has no recovery path. keepalive lets the
  // request outlive the page; a normal fetch here is cancelled on unload.
  useEffect(() => {
    const flush = () => {
      if (stickiesLoadRef.current !== 'ready') return;
      if (!stickySaveTimerRef.current) return;
      clearTimeout(stickySaveTimerRef.current);
      stickySaveTimerRef.current = null;
      const token = getToken();
      // Another account's sign-in would put this board over theirs.
      if (!token || accountChanged()) return;
      fetch('/api/stickies', {
        method: 'PUT',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ stickies: stickyLatestRef.current }),
      }).catch(() => {});
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  // The toolbar button flips between the two concrete themes. Choosing
  // 'auto' is available in Settings — a single button cannot express three
  // states without becoming a menu, and the common action is "not this one".
  const toggleTheme = useCallback(() => {
    changeTheme(resolvedTheme === 'dark' ? 'light' : 'dark');
  }, [changeTheme, resolvedTheme]);

  // Browser tab title: include the server alias so multiple mdnest tabs
  // (different servers) are visually distinguishable. Falls back to the
  // plain "mdnest" title when no SERVER_ALIAS is configured on the
  // server — same as the static <title> in index.html.
  // Agent approvals (experimental): polled on every view while the server
  // has them on, so the waiting count can sit in the tab title.
  // Unread mentions of you (T-080): the chats of this workspace polled at the
  // chat list's pace, whether or not the list is showing, so a mention shows
  // on the Chats buttons and in the tab title. Only a signed-in account can
  // be mentioned, so single mode has none.
  const [mentionChats, setMentionChats] = useState(null);
  const mentionScope = notesFirst && authenticated && isMulti && appConfig?.chat && selectedNs && userInfo?.username
    ? JSON.stringify([selectedNs, userInfo.username]) : null;
  useEffect(() => {
    setMentionChats(null);
    if (!mentionScope) return undefined;
    const [ns] = JSON.parse(mentionScope);
    let alive = true;
    // Only chats with a mention are kept, and the state changes only when
    // they do, so the poll does not re-render the app every time.
    const load = () => listChats(ns).then(all => {
      const list = all.filter(c => c.mentionedAt > 0).map(c => ({ ns: c.ns, path: c.path, mentionedAt: c.mentionedAt }));
      if (alive) setMentionChats(cur => (cur?.scope === mentionScope && JSON.stringify(cur.list) === JSON.stringify(list) ? cur : { scope: mentionScope, list }));
    }).catch(() => {});
    load();
    const id = setInterval(load, CHAT_LIST_POLL_MS);
    return () => { alive = false; clearInterval(id); };
  }, [mentionScope]);
  const mentions = useMemo(() => (mentionChats?.scope === mentionScope
    ? unreadMentions(mentionChats.list, userInfo?.username || null, room) : 0),
  // Opening a chat marks it seen in storage: room in the dependencies
  // recounts when it opens or closes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [mentionChats, mentionScope, userInfo?.username, room?.ns, room?.path]);
  const approvalsEnabled = !!appConfig?.agentApprovals && authenticated;
  const { approvals, notices, refresh: refreshApprovals, dismiss: dismissNotice, notifyState, enableNotifications } = useApprovals(approvalsEnabled);
  useEffect(() => {
    const alias = appConfig?.serverAlias;
    document.title = titleWithCount(alias ? `mdnest (${alias})` : 'mdnest', approvals.length + notices.length + mentions);
  }, [appConfig?.serverAlias, approvals.length, notices.length, mentions]);

  // The switchable features on this person's screen now (set further down,
  // where the views are known), and whether to explain a new layout.
  const featuresInUse = useRef({});
  const layoutTurnedOn = useRef(false);

  // followConfig takes a new /api/config answer into an open tab. `own`: this
  // tab flipped the switch, so nothing needs explaining.
  const appConfigRef = useRef(null);
  appConfigRef.current = appConfig;
  const followConfig = useCallback(async (cfg, own = false) => {
    let next = nextConfig(appConfigRef.current, cfg);
    if (next === appConfigRef.current) return;
    if (appConfigRef.current?.excalidraw && !next.excalidraw) {
      // The drawing canvas is about to close, and it drops what its debounce
      // still holds. Save that first, as opening another note does, then hand
      // over what was drawn while saving: the autosave takes it from there.
      try { await flushPendingSave(); } catch { /* the save reports itself */ }
      editorFlushRef.current?.();
      next = nextConfig(appConfigRef.current, cfg);
    }
    // An open deck asks for the shared slide themes again.
    if (!!appConfigRef.current?.marpThemes !== !!next.marpThemes) clearMarpThemeCache();
    if (!own) {
      const text = offNotice(appConfigRef.current, next, featuresInUse.current);
      if (text) setNotice({ kind: 'info', text });
      layoutTurnedOn.current = !appConfigRef.current?.notesFirst && !!next.notesFirst;
    }
    setAppConfig(next);
  }, [flushPendingSave]);
  useEffect(() => {
    if (notesFirst && layoutTurnedOn.current) {
      setNotice({ kind: 'info', text: 'The Notes First layout was turned on for this server. You can go back to the classic layout in Settings.' });
    }
    // Also when this person keeps the classic layout: nothing changed for them.
    layoutTurnedOn.current = false;
  }, [notesFirst, appConfig]);

  // Version check: poll /api/config every 60s, compare server version vs build version.
  // The same poll is how an open tab learns about a newer GitHub release and
  // about a feature a superadmin switched (Features screen): nextConfig keeps
  // the old object unless one of those changed, so an ordinary poll renders
  // nothing. The rest of the config cannot change while the server runs.
  useEffect(() => {
    const buildVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : null;
    if (!buildVersion) return;
    const check = async () => {
      try {
        const cfg = await fetchConfig();
        if (cfg.version && cfg.version !== buildVersion) {
          setUpdateAvailable({ current: buildVersion, latest: cfg.version });
        }
        await followConfig(cfg);
      } catch {}
    };
    const interval = setInterval(check, 60000);
    // Also check once after 5s (catches updates during active sessions)
    const initial = setTimeout(check, 5000);
    return () => { clearInterval(interval); clearTimeout(initial); };
  }, [followConfig]);

  // A feature turned off while its view is open: go back to the note. Chats
  // stays where it is and says so (ChatsOff), since the chat is not gone.
  useEffect(() => {
    if (!appConfig) return;
    if (!taskBoardEnabled && !boardUnsaved) setShowTaskBoard(false);
  }, [appConfig, taskBoardEnabled, boardUnsaved]);

  // After the Features screen read or flipped the switches: use the answer at
  // once. After a flip, ask for the config again for what comes with a feature
  // (the drawing libraries).
  const applySwitches = useCallback((features, flipped) => {
    followConfig(withSwitches(appConfigRef.current, features), true);
    if (!flipped) return;
    fetchConfig().then((cfg) => {
      if (cfg?.version) followConfig(withSwitches(cfg, features), true);
    }).catch(() => {});
  }, [followConfig]);

  // Handle a file-changed broadcast. Extracted from the collab switch so the
  // echo gate can replay deferred messages through the exact same logic once
  // an in-flight save settles. The gate makes the handler idempotent for our
  // own saves, as the backend broadcast assumes: acting on our own echo would
  // pop a spurious self-conflict banner while autosave is mid-flight
  // (isClean=false), and on the clean path re-fetch and reset the editor
  // selection (the cursor "jumps").
  // showOutside is defined further down; the file-changed handler reaches
  // it through this ref.
  const showOutsideRef = useRef(null);
  const handleFileChanged = useCallback((msg) => {
    if (echoGate.check(msg, etagRef.current) !== 'process') return;
    // Another user saved (or restored). Reload if this tab has no edits of
    // its own. Restores get a separate "info" banner instead of the yellow
    // conflict banner; same auto-reload-when-clean path otherwise.
    //
    // The new etag is adopted ONLY together with the text it belongs to. A
    // tab with unsaved edits keeps its old etag, so its next save is refused
    // (409) and the 409 path decides honestly. Taking the etag here let that
    // save overwrite the other person's work without a word.
    const isRestore = msg.reason === 'restored';
    if (!hasLocalEdits()) {
      setConflictBanner(null);
      const ns = selectedNsRef.current;
      const path = currentPathRef.current;
      if (ns && path) {
        // The base is what we had saved BEFORE asking: if a save of ours
        // lands while the request is out, the answer may be older than it,
        // and merging that would roll our own typing back. Skip it then;
        // our save was checked against the server's version anyway.
        const base = savedContentRef.current;
        const etagBefore = etagRef.current;
        getNote(ns, path).then(async ({ text, etag }) => {
          if (selectedNsRef.current !== ns || currentPathRef.current !== path) return;
          // Through the editor's own merge, like the note poll: "no local
          // edits" is judged from the app's copy, which the Live editor
          // reports late, so replacing the text outright dropped keystrokes
          // typed just after a save (live-never-blocks.spec.js (h)).
          const { mergeThreeWay } = await import('./sharedText.js');
          if (savedContentRef.current !== base || etagRef.current !== etagBefore) return;
          if (selectedNsRef.current === ns && currentPathRef.current === path) {
            savedContentRef.current = text;
            setSavedContent(text);
            remoteLiveRef.current = null;
            etagRef.current = etag;
            if (text !== base) showOutsideRef.current?.(base, text, mergeThreeWay);
            // Remount the drawing canvas so it shows the remote scene, not the
            // stale one it was mounted with.
            setDrawingReloadKey((k) => k + 1);
            if (isRestore) {
              // Show a brief info banner so the user knows their
              // content updated because of an explicit restore by
              // someone else, not a normal save.
              setRestoreBanner({ ns, path, username: msg.username, ref: msg.restoreFromRef });
            }
          }
        }).catch(() => {});
      }
    } else if (isRestore) {
      setRestoreBanner({ ns: selectedNsRef.current, path: currentPathRef.current, username: msg.username, ref: msg.restoreFromRef, etag: msg.etag });
    }
    // Otherwise this tab has unsaved typing: its pending autosave is refused
    // (the etag is old) and merges both versions (see doSave).
  }, []);

  // Initialize collab client
  useEffect(() => {
    if (!appConfig?.liveCollab) return;
    const client = new CollabClient((msg) => {
      const session = sharedRef.current && !sharedRef.current.closed ? sharedRef.current : null;
      if (typeof msg.type === 'string' && msg.type.startsWith('yjs-')) {
        if (session) session.onControl(msg);
        return;
      }
      // The room's document only while it is bound; otherwise the note is on
      // the normal path and handles these the normal way.
      const shared = session && session.bound ? session : null;
      switch (msg.type) {
        case 'presence':
          presenceHold.current.setAll(msg.users || []);
          applyPresence();
          break;
        case 'cursor':
          setRemoteCursors((prev) => ({ ...prev, [msg.userId]: { ...msg, type: 'cursor' } }));
          break;
        case 'selection':
          setRemoteCursors((prev) => ({ ...prev, [msg.userId]: { ...msg, type: 'selection' } }));
          break;
        case 'join':
          if (session) session.announce();
          break;
        case 'leave':
          if (session) session.forgetUser(msg.userId);
          setRemoteCursors((prev) => { const n = { ...prev }; delete n[msg.userId]; return n; });
          setTypingUsers((prev) => { const n = { ...prev }; delete n[msg.userId]; return n; });
          presenceHold.current.remove(msg.userId);
          applyPresence();
          break;
        case 'content':
          // The whole-document live text belongs to the old path; a shared
          // note's text arrives through the room.
          if (shared) break;
          // Mark user as typing
          setTypingUsers((prev) => ({ ...prev, [msg.userId]: msg.username }));
          // Clear typing after 2s of silence
          if (typingTimers.current[msg.userId]) clearTimeout(typingTimers.current[msg.userId]);
          typingTimers.current[msg.userId] = setTimeout(() => {
            setTypingUsers((prev) => { const n = { ...prev }; delete n[msg.userId]; return n; });
          }, 2000);
          // Apply remote content ONLY if local user is idle (no unsaved changes and not typing)
          if (Date.now() < localTypingUntil.current || hasLocalEdits()) {
            // Local user has edits — don't overwrite. They'll sync via save + file-changed.
            break;
          }
          // Shown, not saved: savedContent stays the text on disk, so the
          // next edit's base and the 409 check stay true.
          remoteLiveRef.current = msg.content;
          contentRef.current = msg.content;
          setContent(msg.content);
          break;
        case 'note-moved':
          followMoveRef.current(msg);
          break;
        case 'tree-changed':
          // Debounce tree refresh — multiple rapid tree-changed events
          // (e.g. bulk file operations) should only trigger one refresh
          if (treeRefreshTimer.current) clearTimeout(treeRefreshTimer.current);
          treeRefreshTimer.current = setTimeout(() => {
            if (selectedNsRef.current) refreshTree(selectedNsRef.current, { soft: true });
          }, 1000);
          break;
        case 'access-changed':
          // The open note first, at once: a save queued meanwhile waits for
          // this answer instead of sending text the person may no longer
          // be allowed to see.
          checkOpenNoteAccess();
          // Debounce — multiple grant changes in quick succession
          if (accessRefreshTimer.current) clearTimeout(accessRefreshTimer.current);
          accessRefreshTimer.current = setTimeout(async () => {
            fetchMe().then(setUserInfo).catch(() => {});
            const list = await loadNamespaces();
            const open = selectedNsRef.current;
            if (open && Array.isArray(list) && !list.includes(open)) {
              // The open namespace is gone from this person's list: its file
              // list goes too, to the next namespace they can open, or none.
              if (list.length && handleSelectNsRef.current) handleSelectNsRef.current(list[0]);
              else { setSelectedNs(null); setTree([]); setHash(null, null); }
              return;
            }
            if (open) refreshTree(open);
          }, 1000);
          break;
        case 'file-changed':
          if (shared) {
            // The room's saver merges outside changes; nobody reloads.
            shared.onFileChanged(msg);
            if (msg.reason === 'restored') setRestoreBanner({ ns: shared.ns, path: shared.path, username: msg.username, ref: msg.restoreFromRef });
            break;
          }
          handleFileChanged(msg);
          break;
      }
    }, setWsStatus);
    collabRef.current = client;
    // One socket for the visit. The note effect below moves it from note to
    // note; if the config (liveCollab) arrived after a note was already
    // open, as on a page load straight onto a note, that effect ran with no
    // client, so the open note is set here.
    if (selectedNsRef.current && currentPathRef.current) client.setNote(selectedNsRef.current, currentPathRef.current);
    client.connect();
    return () => { client.disconnect(); collabRef.current = null; setWsStatus('disconnected'); };
  }, [appConfig?.liveCollab]);

  // Connect/disconnect collab when note changes
  useEffect(() => {
    if (!collabRef.current || !selectedNs || !currentPath) {
      if (collabRef.current) collabRef.current.setNote(null, null);
      presenceHold.current.reset();
      setPresenceUsers([]);
      setRemoteCursors({});
      setConflictBanner(null);
      echoGate.reset();
      return;
    }
    // The same socket, moved to this note (no reconnect, no status change).
    collabRef.current.setNote(selectedNs, currentPath);
    remoteLiveRef.current = null;
    presenceHold.current.reset();
    setPresenceUsers([]);
    setRemoteCursors({});
    setTypingUsers({});
    setConflictBanner(null);
    // Broadcasts deferred during an in-flight save targeted the previous
    // note — drop them rather than replaying them against this one.
    echoGate.reset();
  }, [selectedNs, currentPath]);

  // What was known about the note that was open says nothing about this one.
  useEffect(() => {
    setRoomShut(null);
    setSharedDisabled(null);
    setLeftFor(null);
    setMissingNote(null);
    goneAskedRef.current = null; // opened again, it is asked about again
    backSaidRef.current = null;
  }, [selectedNs, currentPath]);

  // Start (or end) the shared editing session for the open note. The Yjs
  // code is a separate chunk, loaded only here, so an install without live
  // collab never downloads it.
  // No room for a note followed elsewhere: one asked for at the old path
  // would answer "gone" and leave the editor read-only after it is back.
  const sharedKey = wantShared && leftFor?.key !== `${selectedNs}/${currentPath}` ? `${selectedNs}\n${currentPath}` : null;
  const handleSharedEvent = useCallback((ev) => {
    // What this person typed and the room had not saved: there is no file to
    // save it to any more, so it is offered to them.
    const sharedNoteGone = () => {
      const ns = selectedNsRef.current;
      const path = currentPathRef.current;
      const work = sharedRef.current?.unsavedWork();
      if (!work) return;
      unsaved.put(ns, path, work);
      unsaved.failed(ns, path, { status: 404 });
    };
    switch (ev.type) {
      case 'bound':
        sharedBoundRef.current = true;
        setSharedBound(true);
        // The room writes the note from now on; whatever the normal path had
        // queued is in the room already (it was bound to the editor as is).
        if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
        pendingSaveRef.current = null;
        unsaved.drop(selectedNsRef.current, currentPathRef.current);
        break;
      case 'unsaved':
        setRoomUnsaved(ev.on);
        break;
      case 'unbound':
        // The connection went: save the normal way again, starting from what
        // the room last saved, with anything newer handed to the autosave.
        sharedBoundRef.current = false;
        setSharedBound(false);
        savedContentRef.current = ev.base;
        setSavedContent(ev.base);
        etagRef.current = ev.etag;
        contentRef.current = ev.text;
        setContent(ev.text);
        if (ev.text !== ev.base) contentChangeRef.current?.(ev.text);
        break;
      case 'saved':
        // Keep the old path's view of the file current, for a later switch
        // back to it (Basic alone, or shared editing ending).
        if (ev.etag) etagRef.current = ev.etag;
        break;
      case 'missing':
      case 'closed':
        sharedNoteGone();
        setRoomShut(`${selectedNsRef.current}/${currentPathRef.current}`);
        setSharedDisabled(`${selectedNsRef.current}/${currentPathRef.current}`);
        noteGoneRef.current(selectedNsRef.current, currentPathRef.current);
        break;
      case 'error': {
        setSharedDisabled(`${selectedNsRef.current}/${currentPathRef.current}`);
        if (ev.error === 'missing') {
          sharedNoteGone();
          setRoomShut(`${selectedNsRef.current}/${currentPathRef.current}`);
          noteGoneRef.current(selectedNsRef.current, currentPathRef.current);
          break;
        }
        setNotice({ kind: 'error', text: ev.message });
        break;
      }
      default:
    }
  }, []);
  // Load the shared editing chunk once, as soon as the server says shared
  // editing is on, so opening a note never waits for it.
  useEffect(() => {
    if (!sharedEditingOn || sharedMod !== null) return;
    loadWithRetry(() => import('./sharedDoc.js')).then(setSharedMod).catch((e) => {
      console.error('mdnest: could not load shared editing; notes save the normal way', e);
      setSharedMod(false);
    });
  }, [sharedEditingOn, sharedMod]);

  // Taken before the editor goes: once it is unmounted, nothing can turn the
  // room's document into the note's text any more. (Layout cleanups all run
  // before the first ordinary one, which is where the editor lets go.)
  const sharedWorkRef = useRef(null);
  useLayoutEffect(() => () => {
    sharedWorkRef.current = sharedRef.current?.unsavedWork() || null;
  }, [sharedKey, canWriteCurrent, sharedMod]);

  // The session for the open note starts at once. It joins the room when
  // the socket is in the note and binds to the editor as it is then; the
  // editor does not wait for it.
  useEffect(() => {
    if (!sharedKey || !collabRef.current || !sharedMod) return undefined;
    sharedBoundRef.current = false;
    setSharedBound(false);
    setSharedDisabled(null);
    setRoomShut(null);
    const me = userInfo ? (presenceUsersRef.current || []).find((u) => u.id === userInfo.id) : null;
    let session = null;
    session = new sharedMod.SharedSession({
      client: collabRef.current,
      ns: selectedNsRef.current,
      path: currentPathRef.current,
      canWrite: canWriteCurrent,
      user: { id: userInfo?.id, name: userInfo?.username || 'someone', color: me?.color || '#89b4fa' },
      // The file as the normal path holds it, at the moment of binding.
      prepare: () => ({ base: savedContentRef.current || '', etag: etagRef.current }),
      // A saver waiting to join saves what it has the normal way first.
      saveNow: () => { flushPendingSave().catch(() => {}); },
      onEvent: (ev) => { if (sharedRef.current === session) handleSharedEvent(ev); },
    });
    sharedRef.current = session;
    setSharedSession(session);
    const slow = setTimeout(() => {
      const why = session.whyUnbound();
      if (why) console.warn(`mdnest: shared editing has not started for this note (${why}); it saves the normal way meanwhile`);
    }, SHARED_SLOW_LOG_MS);
    return () => {
      clearTimeout(slow);
      // Navigation already flushed it (flushPendingSave). What is still not
      // in the file (that save failed, or this is a switch to Basic, which
      // flushes nothing) is saved the normal way.
      const s = session;
      const work = sharedWorkRef.current;
      sharedWorkRef.current = null;
      s.leave();
      s.flush().catch(() => {}).finally(() => s.destroy());
      if (sharedRef.current === s) sharedRef.current = null;
      sharedBoundRef.current = false;
      setSharedSession(null);
      setSharedBound(false);
      setRoomUnsaved(false);
      if (!work) return;
      if (selectedNsRef.current === s.ns && currentPathRef.current === s.path) {
        handleSharedEvent({ type: 'unbound', ...work });
      } else {
        unsaved.put(s.ns, s.path, work);
        unsaved.deliverLeft();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedKey, canWriteCurrent, sharedMod]);

  // The dot: grey only after the socket has been down for a while.
  useEffect(() => {
    if (wsStatus === 'connected') { setLiveShown('connected'); return undefined; }
    const t = setTimeout(() => setLiveShown('down'), LIVE_DOWN_AFTER_MS);
    return () => clearTimeout(t);
  }, [wsStatus]);

  // Our cursor colour comes from the presence list (the server picks it).
  useEffect(() => {
    if (!sharedSession || !userInfo) return;
    const me = presenceUsers.find((u) => u.id === userInfo.id);
    sharedSession.setUser({ id: userInfo.id, name: userInfo.username, color: me?.color || '#89b4fa' });
    sharedSession.setPeople(presenceUsers);
  }, [sharedSession, presenceUsers, userInfo]);

  // Editor reports in a shared note: only mirror the text for the preview,
  // outline and comments. Saving is the session's job.
  const handleSharedChange = useCallback((body) => {
    const s = sharedRef.current;
    if (!s) return;
    const full = s.withFrontMatter(body);
    contentRef.current = full;
    savedContentRef.current = full;
    setContent(full);
    setSavedContent(full);
  }, []);

  const loadNamespaces = useCallback(async () => {
    try {
      const { names: data, emptyReason } = await getNamespaceList();
      setNamespaces(data);
      setNamespacesEmptyReason(emptyReason);
      setNamespacesLoaded(true);
      return data;
    } catch (e) {
      console.error('Failed to load namespaces:', e);
      return [];
    }
  }, []);

  // Path index for resolving [[wikilinks]] against the current tree,
  // shared by the preview renderer and the Live editor click handler.
  const wikiIndex = useMemo(() => buildPathIndex(tree), [tree]);

  // `opts.broadcast` — set by handlers that represent a change THIS tab made
  // (create/delete/move/upload, git-sync, manual Refresh). It posts a
  // BroadcastChannel message so other same-browser tabs refresh their tree
  // instantly instead of waiting for the poll. Background refreshes (poll,
  // init, WebSocket, and the cross-tab listener below) omit it, so a received
  // broadcast never triggers another broadcast — no echo loop.
  //
  // `opts.soft` — skip the loading state. The sidebar renders a thin indicator
  // bar whenever `treeLoading` is set, which is right for a refresh the user
  // asked for but is pure visual noise on a timer. Anything automatic and
  // unprompted passes soft, so the tree just quietly gains the new file.
  const refreshTree = useCallback(async (ns, opts) => {
    const target = ns || selectedNs;
    if (!target) return;
    if (!opts?.soft) setTreeLoading(true);
    try {
      const data = await getTree(target);
      setTree(data.children || []);
      if (opts?.broadcast) broadcastTabMessage({ type: 'tree-changed', ns: target });
    } catch (e) {
      console.error('Failed to load file tree:', e);
    } finally {
      if (!opts?.soft) setTreeLoading(false);
    }
  }, [selectedNs]);

  // On auth, load namespaces (and user info in multi mode), restore from URL
  // The first screen is complete for this mode (single or multi: the answer
  // to that arrives after the first try). Until then the address is not
  // compared with the screen.
  const [readyFor, setReadyFor] = useState(null);
  const [loadedAt] = useState(() => readPlace().n);
  useEffect(() => {
    if (!authenticated) return;

    let current = true;
    const init = async () => {
      let me = null;
      // Fetch user info in multi mode
      if (isMulti) {
        me = await fetchMe().catch(() => null);
        setUserInfo(me);
      } else {
        // Single mode has no /api/me endpoint, but the JWT's `sub` claim is
        // MDNEST_USER from mdnest.conf — read it client-side so the sidebar
        // shows the configured name instead of the "User" fallback. The
        // single-mode user implicitly owns everything, so role flags match
        // a superadmin for UI-gating purposes.
        const username = decodeJwtSub(getToken());
        setUserInfo(
          username
            ? { username, role: 'admin', is_super_admin: true, admin_namespaces: [], grants: [] }
            : null
        );
      }

      const nsList = await loadNamespaces();
      const { stickies: hashStickies, board: hashBoard, chats: hashChats, chat: hashChat, heading: hashHeading, milestone: hashMilestone, admin: hashAdmin, ...hashNote } = parseHash();
      adoptPlace();
      // Reloaded on the Admin Panel: the notes under it are where it was
      // opened from. Anybody but an admin just gets their notes.
      const { ns: hashNs, path: hashPath } = hashAdmin ? parseRoute(here.prev?.url) : hashNote;
      const toAdmin = !!hashAdmin && isMulti && me?.id != null && (!!me.is_super_admin || me.admin_namespaces?.length > 0);
      if (toAdmin) {
        setAdminTab(hashAdmin);
        setShowAdminPanel(true);
      }
      if (here.pages) {
        keepPages.current = !!hashPath;
        setPagesViewOpen(true);
      }
      if (hashHeading) pendingHeadingRef.current = hashHeading;
      // Opened (or refreshed) on the chats view, possibly with one chat open.
      if (hashChats) {
        setChatsOpen(true);
        setOpenChat(hashChat || null);
      }
      // Opened (or refreshed) on the task board: reopen it over the same
      // namespace and note.
      if (hashBoard) setShowTaskBoard(true);
      if (hashBoard && typeof hashMilestone === 'string') setBoardMilestone(hashMilestone);
      // Opened straight onto the board. The namespace and last file are still
      // restored underneath, so closing the board lands somewhere sensible
      // rather than on an empty editor.
      if (hashStickies) setSidePanel('board');
      let targetNs = null;
      // A chat link names its chat's namespace; open that workspace so the
      // (namespace-scoped) chat list matches the chat on screen.
      const linkedNs = hashNs || (hashChats && hashChat ? hashChat.ns : null);

      // A link to a workspace this person cannot open: say so, and do not
      // reopen their last note there as if the link had worked.
      const badLink = !!linkedNs && !nsList.includes(linkedNs) && nsList.length > 0;
      if (linkedNs && nsList.includes(linkedNs)) {
        targetNs = linkedNs;
      } else if (nsList.length > 0) {
        targetNs = nsList[0];
      }
      if (badLink) {
        // Back pressed before the list was here: a step to skip, not a link.
        if (!(here.known && here.n < loadedAt)) setNotice({ kind: 'error', text: workspaceLinkError(linkedNs) });
        if (hashChats) { setChatsOpen(false); setOpenChat(null); }
        setSelectedNs(targetNs);
        if (!hashAdmin) setHash(targetNs, null);
        setInitialized(true);
        if (current) setReadyFor(isMulti);
        return;
      }

      if (targetNs) {
        setSelectedNs(targetNs);
        if (hashPath && hashNs === targetNs) {
          // URL hash wins over saved last-path (it's the explicit choice
          // when a user shares/bookmarks a URL).
          setCurrentPath(hashPath);
        } else {
          // No hash → restore the last file the user had open in this
          // namespace, if any. The note-loading effect below will fetch
          // its content and the file-prefs scroll restore kicks in via
          // restoreScrollPosition.
          const last = getLastPath(targetNs);
          if (last) {
            setCurrentPath(last);
            // Not while the board route is what brought us here — writing the
            // note hash would overwrite the very URL being restored.
            if (!hashStickies && !hashChats && !hashAdmin) setHash(targetNs, last);
          }
        }
      }
      setInitialized(true);
      if (current) setReadyFor(isMulti);
    };

    init();
    return () => { current = false; };
  }, [authenticated, loadNamespaces, isMulti, loadedAt]);

  // When namespace changes, load tree and open note from URL if needed
  useEffect(() => {
    if (!authenticated || !selectedNs || !initialized) return;

    refreshTree(selectedNs).then(() => {
      if (currentPath) {
        loadNote(selectedNs, currentPath).then(({ text, etag, shown }) => {
          setContent(shown);
          setSavedContent(text);
          etagRef.current = etag;
          // Scroll-restore the file the user had last open in this
          // namespace. The per-file prefs (mdnest_file_prefs:<ns>/<path>)
          // hold the scrollPct from when they were last reading.
          restoreScrollPosition(selectedNs, currentPath);
          noteLoadedRef.current?.(selectedNs, currentPath, text);
        }).catch((e) => {
          if (chatRedirectFor.current === `${selectedNs}/${currentPath}`) chatRedirectFor.current = null;
          setNotice({ kind: 'error', text: noteOpenError(e, selectedNs, currentPath) });
          // The saved/hash-pointed file is gone (deleted on disk, renamed
          // by another client). Clear so the user gets a clean slate, and
          // forget the stale last-path so the next ns switch doesn't try
          // it again.
          setCurrentPath(null);
          setContent(null);
          setSavedContent('');
          setHash(selectedNs, null);
          setLastPath(selectedNs, null);
        });
        if (commentsEnabled) {
          listComments(selectedNs, currentPath).then(setComments).catch(() => setComments([]));
        }
      }
    });
  }, [authenticated, selectedNs, initialized]);

  useEffect(() => { seenRef.current = { key: `${selectedNs}/${currentPath}`, at: Date.now() }; }, [selectedNs, currentPath]);

  // Check the open note for outside changes (the CLI, an agent, git-sync)
  // every few seconds. Without live collaboration this is the only way such a
  // change reaches the screen, and once a minute meant an agent's edit could
  // sit unseen for that long. The check sends the etag we hold, so an
  // unchanged note is a 304 with no body. Paused while the tab is hidden.
  useEffect(() => {
    if (!authenticated || !selectedNs || !currentPath) return;
    const myPollKey = `${selectedNs}/${currentPath}`;
    pollPathRef.current = myPollKey;

    const interval = setInterval(async () => {
      if (document.hidden) return;
      // A shared note's saver checks the file itself (file-changed, and on
      // every 409); reloading here would replace the room's text. But only
      // this check sees a rename made outside the app.
      const shared = sharedBoundRef.current;
      // What we had saved before asking (see handleFileChanged).
      const base = savedContentRef.current;
      const etagBefore = etagRef.current;
      const asked = Date.now();
      try {
        const got = await getNote(selectedNs, currentPath, { ifNoneMatch: etagBefore });

        // STALE CHECK: if user switched files while getNote was in flight, discard
        if (pollPathRef.current !== myPollKey) return;
        goneAskedRef.current = null; // it is there
        seenRef.current = { key: myPollKey, at: asked };
        // One "not found" can be passing (git-sync sets files aside for a moment).
        // Not once the note's room has shut: the editor stays read-only until
        // the note is opened again, so the banner stays.
        const version = got.notModified ? etagBefore : got.etag;
        const banner = missingNoteRef.current;
        const mine = banner && banner.ns === selectedNs && banner.path === currentPath;
        const away = leftForRef.current;
        if (away?.key === myPollKey) {
          // At its old path again (moved back): edit and save it here again.
          if (away.at < asked) {
            leftForRef.current = null;
            setLeftFor(null);
            setRoomShut(null);
            setMissingNote((m) => (m && m.ns === selectedNs && m.path === currentPath ? null : m));
            const { ns, path } = away.to;
            if (!unsaved.get(selectedNs, currentPath) && unsaved.get(ns, path)?.etag === version) unsaved.move(ns, path, selectedNs, currentPath);
            unsaved.back(selectedNs, currentPath, version);
          }
        } else if (roomShutRef.current !== myPollKey) {
          setMissingNote((m) => (m && !m.to && m.ns === selectedNs && m.path === currentPath ? null : m));
          if (!shared) unsaved.back(selectedNs, currentPath, version);
        } else if (mine ? !banner.back : backSaidRef.current !== myPollKey) {
          backSaidRef.current = myPollKey;
          setMissingNote({ ns: selectedNs, path: currentPath, back: true });
        }
        if (shared || got.notModified) return;
        // A save of ours landed while asking: the answer may be older.
        if (savedContentRef.current !== base || etagRef.current !== etagBefore) return;
        const { text: remote, etag } = got;
        if (remote === savedContentRef.current) { etagRef.current = etag; return; }

        if (!hasLocalEdits()) {
          const { mergeThreeWay } = await import('./sharedText.js');
          if (pollPathRef.current !== myPollKey) return;
          if (savedContentRef.current !== base || etagRef.current !== etagBefore) return;
          savedContentRef.current = remote;
          setSavedContent(remote);
          remoteLiveRef.current = null;
          etagRef.current = etag;
          // Through the editor's own merge: the Live editor may hold a
          // keystroke it has not reported yet, which a plain replace dropped.
          showOutside(base, remote, mergeThreeWay);
        }
        // With unsaved typing, leave it: the etag stays old, so the pending
        // autosave is refused (409) and merges both (see doSave). A banner
        // here used to be the end of it: the person's next saves were all
        // refused and their typing was lost on reload.
      } catch (e) {
        // Refused: access was taken away (without live collaboration this
        // check is how the page learns it). Anything else is transient.
        if (e?.status === 403 && pollPathRef.current === myPollKey) checkOpenNoteAccess();
        if (e?.status === 404 && pollPathRef.current === myPollKey) {
          // Still where the banner says it went? If not, ask again.
          const away = leftForRef.current;
          if (away?.key === myPollKey && missingNoteRef.current?.to) {
            try {
              const got = await getNote(away.to.ns, away.to.path, { ifNoneMatch: away.to.etag });
              if (got.etag) away.to.etag = got.etag;
              return;
            } catch (gone) {
              if (gone?.status !== 404 && gone?.status !== 403) return;
            }
            if (pollPathRef.current !== myPollKey || leftForRef.current !== away) return;
            missingNoteRef.current = { ns: selectedNs, path: currentPath };
            setMissingNote(missingNoteRef.current);
            goneAskedRef.current = null;
          }
          noteGoneRef.current(selectedNs, currentPath);
        }
      }
    }, NOTE_POLL_MS);
    return () => clearInterval(interval);
  }, [authenticated, selectedNs, currentPath]);

  // Soft auto-refresh of the tree, ALWAYS — including when the live-collab
  // websocket is connected. The policy (and why the websocket is deliberately
  // not part of it) lives in tree-refresh.js. `soft` keeps it invisible: no
  // spinner, no indicator bar, the tree just quietly gains the new file.
  useEffect(() => {
    if (!authenticated || !selectedNs) return;
    const interval = setInterval(() => {
      const ns = selectedNsRef.current;
      const hidden = typeof document !== 'undefined' && document.hidden;
      if (!shouldPollTree({ authenticated, namespace: ns, hidden })) return;
      refreshTree(ns, { soft: true }).catch(() => {});
    }, TREE_POLL_MS);
    return () => clearInterval(interval);
  }, [authenticated, selectedNs, refreshTree]);

  // Instant cross-tab sync: another tab of this browser broadcasts
  // `tree-changed` after a create/delete/move/upload or a git-sync (see
  // refreshTree's `broadcast` option). Refresh our tree right away so both tabs
  // agree without the 60s poll or a manual Refresh — the single-mode fix for
  // "added a file in one tab, the other didn't show it until I hit Refresh".
  // We pass an explicit ns (no broadcast flag), so reacting never re-broadcasts.
  useEffect(() => {
    if (!authenticated) return;
    return onTabMessage((msg) => {
      if (msg?.type !== 'tree-changed') return;
      if (msg.ns !== selectedNsRef.current) return;
      if (treeRefreshTimer.current) clearTimeout(treeRefreshTimer.current);
      treeRefreshTimer.current = setTimeout(() => {
        const ns = selectedNsRef.current;
        if (ns) refreshTree(ns, { soft: true }).catch(() => {});
      }, 250);
    });
  }, [authenticated, refreshTree]);

  // Refresh the tree the moment a backgrounded tab becomes visible again,
  // instead of waiting for the next poll tick (the poll skips hidden tabs).
  // Catches changes made while the tab was in the background — by another tab,
  // the CLI/MCP, or git-sync. Explicit ns → no broadcast.
  useEffect(() => {
    if (!authenticated) return;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const ns = selectedNsRef.current;
      if (ns) refreshTree(ns, { soft: true }).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [authenticated, refreshTree]);

  // Remember the panel, not the board: the board has a URL, and restoring it
  // from storage as well would let a stale flag fight the address bar.
  useEffect(() => {
    // A phone never shows the panel, so it does not change what is remembered
    // for a wide screen.
    if (isMobile || sidePanel === 'board' || sidePanel === 'discussion') return;
    localStorage.setItem('mdnest_stickies_open', sidePanel === 'closed' ? '0' : '1');
    if (sidePanel !== 'closed') localStorage.setItem('mdnest_side_panel_tab', sidePanel);
  }, [sidePanel, isMobile]);
  useEffect(() => {
    try {
      const v = serializeDockedChats(dockedChats);
      if (v) localStorage.setItem('mdnest_docked_chat', v);
      else localStorage.removeItem('mdnest_docked_chat');
    } catch { /* storage unavailable: the pin lasts until the tab closes */ }
  }, [dockedChats]);
  // Chat follows the main workspace: a full-screen chat from another
  // workspace closes when the workspace changes (its list is shown instead).
  useEffect(() => {
    setOpenChat((cur) => (cur && selectedNs && cur.ns !== selectedNs ? null : cur));
  }, [selectedNs]);

  // Set while a navigation that came FROM the address bar (back/forward, a
  // pasted link) is still loading its note. The URL already says what the
  // user asked for; writing it from state in the meantime would record the
  // half-finished state — e.g. the board switched on but the note not loaded
  // yet, which turned a pasted #!board/ns/note into #!board/ns.
  const hashNavPending = useRef(false);
  const [settled, setSettled] = useState(false);
  // The address of what is on screen while the page still loads.
  const loadingAt = useRef(null);
  // A heading to scroll to once the note on its way in has rendered: from a
  // copied heading link (#ns/note.md#Heading) or a [[note#Heading]] link.
  // While it is set it replaces the remembered scroll position.
  const pendingHeadingRef = useRef(null);
  const splitViewRef = useRef(null);
  const getSplitView = useCallback(() => splitViewRef.current, []);
  const getOutlineScroller = useCallback(() => outlineScroller(editorWrapperRef.current, previewWrapperRef.current), []);

  // Ask the browser to go to entry `n`. With `land` the app only takes note of
  // the entry when it gets there, because the screen is already right.
  // `ignore`: the address being left, whose own event may still be on its way.
  const steerTo = useCallback((n, by, { land = true, ignore = null } = {}) => {
    const step = { n, land, ignore };
    steering.current = step;
    window.history.go(by);
    // Should the browser not go, do not wait for it for ever.
    setTimeout(() => {
      if (steering.current !== step) return;
      steering.current = null;
      resync();
    }, 2000);
  }, []);

  // Keep the address in step with the screen, and decide whether a change is
  // a step of the Back button (place.js).
  useEffect(() => {
    if (!settled) {
      // Still loading. Moves made already are kept in the address, or the end
      // of the loading would undo them.
      if (!selectedNs || hashNavPending.current || opening.current || hashIsPending()) return;
      const url = formatRoute({ ns: selectedNs, path: currentPath, board: showTaskBoard, milestone: boardMilestone });
      const left = loadingAt.current;
      loadingAt.current = url;
      if (!moves) return;
      // The person's move is a step here too. Written over the only entry, it
      // left Back nowhere to go but out of mdnest. The entry being left may
      // have no address yet: give it the one that was on screen.
      if (moves !== handledMove.current && left && left !== url) {
        handledMove.current = moves;
        if (!here?.url) writeRoute(left);
        const from = here;
        here = { ...from, url, n: from.n + 1, prev: from };
        writePlace(here, { push: true });
        here.url = window.location.hash;
      } else if (here?.url !== url) writeRoute(url);
      return;
    }
    if (steering.current || hashNavPending.current || opening.current || hashIsPending()) return;
    const moved = moves !== handledMove.current;
    if (arriving.current && !moved) {
      if (selectedNs !== arriving.current.ns || (roomShown ? room.path : null) !== arriving.current.path) return;
    }
    arriving.current = null;
    let url;
    if (showAdminPanel && mayAdmin) url = formatRoute({ admin: adminTab });
    else if (sidePanel === 'board') url = formatRoute({ stickies: true });
    // Kept while Chats is off too: the screen says so, and the link still
    // names the chat when it is on again.
    else if (chatsOpen) url = formatRoute({ chats: true, chat: openChat });
    else if (selectedNs) {
      const onBoard = showTaskBoard && (taskBoardEnabled || boardUnsaved);
      url = formatRoute({ ns: selectedNs, path: currentPath, board: onBoard, milestone: onBoard ? boardMilestone : null });
    } else if (here?.url.startsWith('#!admin')) url = ''; // an admin with no workspace of their own
    else return;
    handledMove.current = moves;
    const overNote = !url.startsWith('#!') || showTaskBoard;
    const to = {
      url,
      room: overNote && roomShown ? room.path : null,
      pages: overNote && pagesViewShown,
      // On a phone these fill the screen, so Back closes them.
      screen: !isMobile ? null : showChangePassword ? 'settings' : showFeatures ? 'features' : agentsOpen ? 'agents' : null,
    };
    const from = here || readPlace();
    const step = stepFor(from, to, moved);
    if (step === 'back') {
      steerTo(from.n - 1, -1);
    } else if (step === 'none') {
      // The first entry of a visit: number it, or Back to it looks like a link.
      if (!readPlace().known) writePlace(from);
    } else {
      here = step === 'push' ? { ...to, n: from.n + 1, prev: from } : { ...to, n: from.n, prev: from.prev };
      writePlace(here, { push: step === 'push' });
      here.url = window.location.hash;
    }
  }, [settled, moves, resyncs, steerTo, selectedNs, currentPath, sidePanel, showTaskBoard, boardMilestone, boardUnsaved, taskBoardEnabled, chatsOpen, openChat, roomShown, room, pagesViewShown, isMobile, showChangePassword, showFeatures, agentsOpen, showAdminPanel, adminTab, mayAdmin]);

  // Follow the address: Back and Forward, a pasted link, a link clicked in a
  // note. popstate comes for all of them and hashchange for most; whichever is
  // second finds the place already handled.
  const followSeq = useRef(0);
  const followAddress = async () => {
    const at = readPlace();
    const steer = steering.current;
    if (steer) {
      if (at.known && at.n === steer.n) {
        steering.current = null;
        if (steer.land) { adoptPlace(at); resync(); return; }
      } else if (at.known || at.url === steer.ignore) return;
      else steering.current = null; // a new link was opened meanwhile
    } else if (here && at.known && at.n === here.n && samePlace(at, here)) return;

    const from = here || at;
    const by = at.known ? at.n - from.n : 1;
    // Something is open in front. Typed text stays, whatever was asked for.
    // Otherwise Back closes the top dialog and stays here; a link goes on.
    const leavesScreen = from.screen && !at.screen;
    const holds = topDialogHolds() || (boardUnsaved && showTaskBoard);
    if (by && (holds || (at.known && openDialogs() > (leavesScreen ? 1 : 0)))) {
      if (holds) setNotice({ kind: 'info', text: 'Save or cancel what you typed first.' });
      else closeTopDialog();
      steerTo(from.n, -by, { ignore: at.url });
      return;
    }

    const { ns, path, stickies, board, chats, chat, heading, milestone, admin } = parseRoute(at.url);
    const seq = (followSeq.current += 1);
    if (at.known) adoptPlace(at);
    else {
      // The browser added this entry. What is in front of the note stays.
      adoptPlace({ ...at, room: from.room, pages: from.pages, screen: from.screen, n: from.n + 1, prev: from });
      writePlace(here);
    }
    // The entry shows something that is gone, or that this person may not
    // open any more. Going back, look one further back; otherwise what is
    // open stays, and the entry becomes that.
    const skip = () => {
      if (by < 0 && at.n > 0) steerTo(at.n - 1, -1, { land: false });
      else resync();
    };
    const noWorkspace = (name) => !!name && namespacesRef.current.length > 0 && !namespacesRef.current.includes(name);

    if (admin) {
      if (mayAdmin) { setAdminTab(admin); setShowAdminPanel(true); }
      else if (at.known) skip();
      else resync();
      return;
    }
    const closePhoneScreen = () => {
      setShowAdminPanel(false);
      if (!at.known || !isMobile) return;
      setShowChangePassword(at.screen === 'settings');
      setShowFeatures(at.screen === 'features');
      setAgentsOpen(at.screen === 'agents');
    };
    if (stickies) {
      closePhoneScreen();
      setSidePanel('board');
      return; // the board route says nothing about which note is open
    }
    if (chats) {
      if (at.known && noWorkspace(chat?.ns)) { skip(); return; }
      closePhoneScreen();
      setShowTaskBoard(false);
      setChatsReturnTo('editor');
      setChatsOpen(true);
      // A chat in another workspace: the app follows the link there, since
      // chat always shows the workspace chosen in the main dropdown.
      if (chat && chat.ns !== selectedNs) {
        if (noWorkspace(chat.ns)) {
          setNotice({ kind: 'error', text: workspaceLinkError(chat.ns) });
          setOpenChat(null);
          return;
        }
        handleSelectNs(chat.ns);
      }
      setOpenChat(chat || null);
      return; // the chats route names a chat, not the note underneath
    }

    if (!at.known) {
      setShowAdminPanel(false);
      setChatsOpen(false);
      setSidePanel((v) => (v === 'board' ? 'closed' : v));
      setShowTaskBoard(board);
      setBoardMilestone(board && typeof milestone === 'string' ? milestone : null);
      if (ns !== selectedNs && noWorkspace(ns)) {
        setNotice({ kind: 'error', text: workspaceLinkError(ns) });
        setHash(selectedNs, currentPath);
        return;
      }
      if (ns && ns !== selectedNs) {
        setSelectedNs(ns);
      }
      if (heading) pendingHeadingRef.current = heading;
      noteFromAddress.current = path && ns ? `${ns}/${path}` : null;
      if (path && path === currentPath) showAddressNoteRef.current?.(ns, path);
      if (path === currentPath && heading) {
        scrollToPendingHeading();
        setHash(ns, path); // consumed: drop the heading from the address bar
      }
      if (path !== currentPath) {
        if (path && ns) {
          chatRedirectFor.current = `${ns}/${path}`;
          chatRedirectDock.current = false;
          hashNavPending.current = true;
          await openNoteDirect(ns, path);
          if (seq !== followSeq.current) return;
          hashNavPending.current = false;
          resync();
        } else {
          flushPendingSave();
          setCurrentPath(null);
          setContent(null);
          setSavedContent('');
        }
      }
      return;
    }

    // Back or Forward to a place in the workspaces. Everything it needs is
    // loaded first and shown at once, so a place that cannot be shown leaves
    // the screen, and the text in it, as they are.
    if (noWorkspace(ns)) { skip(); return; }
    const toNs = ns || selectedNs;
    const stale = () => seq !== followSeq.current;
    let chatPath = notesFirst ? at.room : null;
    noteFromAddress.current = null;
    const show = () => {
      closePhoneScreen();
      setChatsOpen(false);
      setQuote(null);
      setReturnRoom(null);
      autoBoard.current = false;
      setShowTaskBoard(board);
      setBoardMilestone(board && typeof milestone === 'string' ? milestone : null);
      keepPages.current = at.pages && path !== currentPath;
      setPagesViewOpen(at.pages);
      setSidebarVisible(isMobile && !path && !chatPath && !board && !at.pages);
      if (isMobile) setChatList(!!chatPath);
      if (toNs !== selectedNs) {
        arriving.current = { ns: toNs, path: chatPath };
        setSelectedNs(toNs);
      }
      setSidePanel((v) => (v === 'board' || v === 'discussion' ? 'closed' : v));
      // Another note under the same chat: beside it, or nothing seems to happen.
      const seeNote = !onePane && !!path && path !== currentPath && roomShown && room.path === chatPath;
      if (chatPath && toNs === selectedNs) showDiscussion({ ns: toNs, path: chatPath }, seeNote || undefined);
    };
    // Without what is switched off or gone, this entry can be the screen the
    // person is on already: then Back would seem to do nothing, so look one
    // further.
    const nothingNew = () => by < 0 && samePlace({
      url: formatRoute({ ns: toNs, path, board: board && taskBoardEnabled, milestone }),
      room: chatPath,
      pages: at.pages && pagesEnabled,
      screen: at.screen,
    }, from);
    hashNavPending.current = true;
    const refused = (e) => e?.name === 'PermissionError' || [400, 403, 404, 413].includes(e?.status);
    let failed = null;
    if (chatPath && !(roomShown && room.path === chatPath && toNs === selectedNs)) {
      try { await getChat(toNs, chatPath, Number.MAX_SAFE_INTEGER); }
      catch (e) {
        if (refused(e)) chatPath = null; // the chat is gone: the place without it
        else failed = e;
      }
      if (stale()) return;
    }
    if (!failed && nothingNew()) {
      hashNavPending.current = false;
      skip();
      return;
    }
    if (!failed && path && (path !== currentPath || toNs !== selectedNs)) {
      chatRedirectFor.current = null;
      failed = await openNoteDirect(toNs, path, { show, stale });
      if (stale()) return;
    } else if (!failed) {
      if (!path && currentPath) {
        await flushPendingSave();
        if (stale()) return;
        setCurrentPath(null);
        setContent(null);
        setSavedContent('');
      }
      show();
    }
    hashNavPending.current = false;
    if (failed && refused(failed)) skip();
    else if (failed) {
      // Not reachable now. Stay, and keep the step for the next try.
      if (failed !== 'declined') setNotice({ kind: 'error', text: noteOpenError(failed, toNs, path || chatPath) });
      steerTo(from.n, -by, { ignore: at.url });
    } else resync();
  };
  const followAddressRef = useRef(null);
  followAddressRef.current = followAddress;
  useEffect(() => {
    const follow = () => { followAddressRef.current(); };
    window.addEventListener('popstate', follow);
    window.addEventListener('hashchange', follow);
    return () => {
      window.removeEventListener('popstate', follow);
      window.removeEventListener('hashchange', follow);
    };
  }, []);

  // Find all scrollable elements in the editor/preview area
  const getScrollables = useCallback(() => {
    const els = [];
    if (editorWrapperRef.current) {
      const ta = editorWrapperRef.current.querySelector('.editor-textarea');
      if (ta) els.push(ta);
      const live = editorWrapperRef.current.querySelector('.live-editor-wrapper');
      if (live) els.push(live);
    }
    if (previewWrapperRef.current) {
      const pv = previewWrapperRef.current.querySelector('.preview-pane');
      if (pv) els.push(pv);
    }
    return els;
  }, []);

  // Save scroll position — debounced, persisted to localStorage via file prefs
  const saveScrollDebounce = useRef(null);
  const saveScrollPos = useCallback(() => {
    if (!selectedNs || !currentPath) return;
    if (saveScrollDebounce.current) clearTimeout(saveScrollDebounce.current);
    saveScrollDebounce.current = setTimeout(() => {
      const els = getScrollables();
      for (const el of els) {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll > 10) {
          const pct = el.scrollTop / maxScroll;
          scrollPositions.current[`${selectedNs}/${currentPath}`] = pct;
          setFilePrefs(selectedNs, currentPath, { scrollPct: pct });
          break; // save from the first scrollable element
        }
      }
    }, 200);
  }, [selectedNs, currentPath, getScrollables, setFilePrefs]);

  // Attach scroll listeners — re-attach when view/editor mode changes
  useEffect(() => {
    if (!selectedNs || !currentPath) return;
    const handler = () => saveScrollPos();
    let timer = setTimeout(() => {
      getScrollables().forEach((el) => {
        el.addEventListener('scroll', handler, { passive: true });
      });
    }, 300);
    return () => {
      clearTimeout(timer);
      getScrollables().forEach((el) => {
        el.removeEventListener('scroll', handler);
      });
    };
  }, [selectedNs, currentPath, viewMode, editorMode, getScrollables, saveScrollPos]);

  // Restore scroll position when opening a document
  // Scroll to pendingHeadingRef's heading once it has rendered (Preview and
  // the Live editor both draw real h1-h6). Gives up after a few seconds: a
  // heading that was renamed since the link was copied leaves the note at
  // its top rather than retrying forever.
  const scrollToPendingHeading = useCallback(() => {
    let attempts = 0;
    const tryScroll = () => {
      const want = pendingHeadingRef.current;
      if (!want) return;
      // Only a heading that is drawn: see findHeading's drawnOnly.
      const h = findHeading(splitViewRef.current, want, 0, true);
      if (h) {
        h.scrollIntoView({ block: 'start' });
        pendingHeadingRef.current = null;
      } else if (attempts++ < 40) {
        setTimeout(tryScroll, 100);
      } else {
        pendingHeadingRef.current = null;
      }
    };
    tryScroll();
  }, []);

  const restoreScrollPosition = useCallback((ns, path) => {
    // A heading link beats the remembered position.
    if (pendingHeadingRef.current) { scrollToPendingHeading(); return; }
    // Try in-memory first (fastest), then localStorage
    const key = `${ns}/${path}`;
    let pct = scrollPositions.current[key];
    if (pct == null) {
      const prefs = getFilePrefs(ns, path);
      pct = prefs?.scrollPct;
    }
    if (pct == null || pct === 0) return;

    let attempts = 0;
    const tryRestore = () => {
      const els = getScrollables();
      let restored = false;
      els.forEach((el) => {
        const maxScroll = el.scrollHeight - el.clientHeight;
        if (maxScroll > 10) {
          el.scrollTop = pct * maxScroll;
          restored = true;
        }
      });
      if (!restored && attempts < 15) {
        attempts++;
        setTimeout(tryRestore, 200);
      }
    };
    setTimeout(tryRestore, 200);
  }, [getScrollables, getFilePrefs, scrollToPendingHeading]);

  // `show`: called with the new note's state, to show what comes with it. With
  // it the caller handles a failure, which is returned; `stale` says that
  // something newer was asked for meanwhile.
  const openNoteDirect = useCallback(async (ns, path, { show = null, stale = () => false } = {}) => {
    // A large file: ask first (the tree carries sizes for the open namespace).
    // Reloading the note already open never asks again.
    if (ns === selectedNs && path !== currentPathRef.current) {
      const size = fileSizeIn(tree, path);
      if (isLargeSize(size) && !window.confirm(largeFileQuestion(path, size))) {
        if (show) return 'declined';
        setHash(ns, currentPathRef.current);
        return;
      }
    }
    opening.current += 1;
    // Board stays open across note navigation so the chosen view persists; the
    // board's own "open source note" action closes it explicitly.
    // Write out the file we're leaving before loading the next one — see
    // flushPendingSave. Must happen before getNote(), which replaces etagRef.
    try {
      await flushPendingSave();
      const { text, etag, shown } = await loadNote(ns, path);
      if (stale()) return;
      show?.();
      setCurrentPath(path);
      setContent(shown);
      setSavedContent(text);
      etagRef.current = etag;
      restoreScrollPosition(ns, path);
      if (commentsEnabled) {
        listComments(ns, path).then(setComments).catch(() => setComments([]));
      }
      noteLoadedRef.current?.(ns, path, text);
    } catch (e) {
      if (chatRedirectFor.current === `${ns}/${path}`) chatRedirectFor.current = null;
      if (show) return e;
      console.error('Failed to open note:', e);
      setNotice({ kind: 'error', text: noteOpenError(e, ns, path) });
      // Keep the address on what is actually open, not on the link that failed.
      setHash(ns === selectedNs ? ns : selectedNs, currentPathRef.current);
    } finally {
      opening.current -= 1;
      resync();
    }
  }, [restoreScrollPosition, commentsEnabled, flushPendingSave, loadNote, selectedNs, tree]);

  const handleSelectNsRef = useRef(null);
  const handleSelectNs = useCallback((ns) => {
    // Keep the task board open when switching workspace so the chosen view is
    // preserved — it re-scopes to the new namespace. Note navigation keeps it
    // open too (see openNote/openNoteDirect).
    // Flush before any state changes so the queued save still lands on the
    // file the user was actually editing.
    flushPendingSave();
    setSelectedNs(ns);
    // Restore the last file the user had open in the namespace they're
    // switching TO. If they've never opened anything there (or whatever
    // they had is gone), fall back to the previous behavior — empty
    // selection, no hash. The note-loading effect picks up the new
    // currentPath and fetches its content + comments + scroll position.
    const last = getLastPath(ns);
    if (last) {
      setCurrentPath(last);
      // Wipe stale content so the editor doesn't briefly show the
      // previous namespace's note before the new content arrives.
      setContent(null);
      setSavedContent('');
    } else {
      setCurrentPath(null);
      setContent(null);
      setSavedContent('');
    }
    setTree([]);
  }, [getLastPath, flushPendingSave]);
  handleSelectNsRef.current = handleSelectNs;

  // "Check again" / "Give me access" on the empty page: re-read the list and,
  // once something appears, open it the way a fresh load would. In multi mode
  // the caller's grants changed too, so refresh them for the editor's
  // read-only checks.
  const recheckNamespaces = useCallback(async () => {
    const names = await loadNamespaces();
    if (names.length > 0) {
      if (isMulti) fetchMe().then(setUserInfo).catch(() => {});
      handleSelectNs(names[0]);
    }
    return names;
  }, [loadNamespaces, handleSelectNs, isMulti]);

  // Back from the Admin Panel with no namespace open: read the list again. A
  // superadmin may have added the first namespace there, or given themselves
  // access, and the empty page still showed the answer from before (T-047).
  const adminPanelWasOpen = useRef(false);
  useEffect(() => {
    if (adminPanelWasOpen.current && !showAdminPanel && namespaces.length === 0) recheckNamespaces();
    adminPanelWasOpen.current = showAdminPanel;
  }, [showAdminPanel, namespaces.length, recheckNamespaces]);

  const openNoteNow = useCallback(async (path, heading, fromRoom = false, reportError = text => setNotice({ kind: 'error', text })) => {
    if (!selectedNs) return;
    pendingHeadingRef.current = heading || null;
    if (heading && path === currentPath) { scrollToPendingHeading(); return; }
    if (path !== currentPath) {
      const size = fileSizeIn(tree, path);
      if (isLargeSize(size) && !window.confirm(largeFileQuestion(path, size))) return;
    }
    // Board stays open across note navigation so the chosen view persists; the
    // board's own "open source note" action closes it explicitly.
    // Write out the previous file's pending edits instead of dropping them.
    // Must happen before getNote(), which replaces the shared etagRef.
    await flushPendingSave();
    // A link can be followed while a previous save is already in flight.
    // Keep the old editor on failure, and if typing resumes during the GET.
    const safeToLeave = () => {
      if (selectedNsRef.current !== selectedNs || currentPathRef.current !== currentPath) return false;
      if (pendingSaveRef.current || (!sharedBoundRef.current && contentRef.current != null && contentRef.current !== savedContentRef.current)) {
        reportError('Save your changes before opening the link.');
        return false;
      }
      return true;
    };
    if (fromRoom) {
      await saveChainRef.current;
      if (!safeToLeave()) return;
    }
    try {
      const { text, etag, shown } = await loadNote(selectedNs, path);
      if (fromRoom && !safeToLeave()) return;
      // A tree click on a chat should not replace the active document even
      // briefly. Opening its raw source from the room is still intentional.
      if (notesFirst && chatRedirectFor.current === `${selectedNs}/${path}` && isChatDoc(text)) {
        chatRedirectFrom.current = null;
        noteLoadedRef.current?.(selectedNs, path, text, true);
        return;
      }
      setCurrentPath(path);
      setContent(shown);
      setSavedContent(text);
      etagRef.current = etag;
      setConflictBanner(null);
      setSidebarVisible(false);
      restoreScrollPosition(selectedNs, path);
      // Record this as the last-opened file for the current namespace
      // so a future namespace switch can come back to it.
      setLastPath(selectedNs, path);
      // Load comments for this note (only when comments feature is enabled)
      if (commentsEnabled) {
        listComments(selectedNs, path).then(setComments).catch(() => setComments([]));
      }
      noteLoadedRef.current?.(selectedNs, path, text);
      return true;
    } catch (e) {
      if (chatRedirectFor.current === `${selectedNs}/${path}`) chatRedirectFor.current = null;
      if (e.name !== 'PermissionError') console.error('Failed to open note:', e);
      reportError(noteOpenError(e, selectedNs, path));
    }
  }, [selectedNs, currentPath, scrollToPendingHeading, restoreScrollPosition, commentsEnabled, setLastPath, flushPendingSave, loadNote, tree, notesFirst]);

  const openNote = useCallback(async (...args) => {
    move();
    opening.current += 1;
    try {
      return await openNoteNow(...args);
    } finally {
      opening.current -= 1;
      resync();
    }
  }, [openNoteNow]);

  // Stable identity on purpose: this is handed to every task card, which is
  // memoised. An inline arrow here would be a new function on every App
  // render, so every card would re-render and the memo would buy nothing.
  const showMilestone = useCallback((id) => { move(); setBoardMilestone(id); }, []);
  const openNoteFromBoard = useCallback((p) => {
    // Asked for the note itself: a task list must not bounce back to the board.
    autoViewFor.current = `${selectedNs}/${p}`;
    autoBoard.current = false;
    setShowTaskBoard(false);
    openNote(p);
  }, [openNote, selectedNs]);

  // Delete a chat = delete its note (the note IS the chat). Confirmed first,
  // naming the note, because it removes every message too. Clears whatever
  // still points at the note (the open file, the namespace's last-opened
  // memory, the tree) exactly like deleting the file from the tree does.
  // The chats view asks first, in its own warning popup (ChatView).
  const deleteChat = useCallback(async (ns, path) => {
    await deleteNote(ns, path);
    unsaved.drop(ns, path);
    if (ns === selectedNs && currentPath === path) { setCurrentPath(null); setContent(null); setSavedContent(''); }
    if (getLastPath(ns) === path) setLastPath(ns, null);
    if (ns === selectedNs) await refreshTree(undefined, { broadcast: true });
    // Close the room only if it is the chat that went: deleting another one
    // from the list's right-click menu must leave the open chat alone.
    setOpenChat((cur) => (cur && cur.ns === ns && cur.path === path ? null : cur));
    setDockedChats((m) => withoutChat(m, ns, path));
    setDiscussion(cur => cur?.ns === ns && cur.chat.path === path ? null : cur);
    return true;
  }, [selectedNs, currentPath, getLastPath, setLastPath, refreshTree]);

  // "Open the note behind this chat": leave the chats view and open the file,
  // switching namespace when the chat lives in another one.
  // Open a note that may live in another workspace. Switching workspace and
  // THEN loading raced the namespace effect, which reloads the OLD path in
  // the new workspace and, on a miss, clears the editor, so the note just
  // opened vanished. Like handleSelectNs: set workspace and path in one
  // batch and let that effect load it.
  const openNoteIn = useCallback((ns, p) => {
    move();
    if (ns === selectedNs) { openNoteDirect(ns, p); return; }
    flushPendingSave();
    setSelectedNs(ns);
    setCurrentPath(p);
    setContent(null);
    setSavedContent('');
    setLastPath(ns, p);
  }, [selectedNs, openNoteDirect, flushPendingSave, setLastPath]);
  const openNoteFromChat = useCallback((ns, p) => {
    setChatsOpen(false);
    openNoteIn(ns, p);
  }, [openNoteIn]);
  // Every way into chat mode goes through enterChats, so Back always knows
  // where it came from.
  // returnNote: the note to reopen on Back ({ns, path}), 'none' when the
  // only note underneath is the chat itself, or undefined to keep the
  // current one.
  const enterChats = useCallback((chat, returnNote) => {
    move();
    // The editor is about to be swapped out. Its pending edits (and a
    // drawing's 500ms debounce, which its unmount would cancel) must be
    // written now: a queued save is flushed on navigation, never dropped.
    flushPendingSave();
    // Comments belong to the note, which chat mode is hiding.
    setShowComments(false);
    setChatsReturnTo(showTaskBoard ? 'board' : 'editor');
    setChatsReturnNote(returnNote === undefined ? null : returnNote);
    setShowTaskBoard(false);
    // Chat shows the workspace chosen in the main dropdown; opening a chat
    // from another workspace (a link, a mention) switches to it.
    if (chat && chat.ns !== selectedNs) handleSelectNsRef.current?.(chat.ns);
    setOpenChat(chat || null);
    setChatsOpen(true);
  }, [showTaskBoard, selectedNs, flushPendingSave]);
  // Desktop files dropped on a tree folder (pages on only): HTML becomes a
  // page in that folder; anything else is left alone, as before. The drop's
  // entries are read here, synchronously, because a DataTransfer is emptied
  // once the event returns; the rest is in pagesDrop.js, loaded on first use.
  const publishFiles = useCallback((folder, dropped) => {
    const ns = selectedNs;
    loadWithRetry(() => import('./pagesDrop.js'))
      .then((mod) => mod.publishDrop({ ns, folder, dropped, tree, notice: setNotice, limits: { maxMB: appConfig?.pages?.maxMB || 20, maxFiles: appConfig?.pages?.maxFiles || 500 } }))
      .then(async (handle) => {
        if (!handle) return;
        await refreshTree(undefined, { broadcast: true });
        if (ns === selectedNs) openNote(handle);
      })
      .catch((e) => setNotice({ kind: 'error', text: e.message || 'Publishing failed' }));
  }, [selectedNs, appConfig, tree, refreshTree, openNote]);
  const handleDropFiles = useCallback((folder, dt) => {
    if (!pagesEnabled || !selectedNs) return;
    const entries = [];
    for (const item of Array.from(dt?.items || [])) {
      if (item.kind !== 'file') continue;
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry) entries.push(entry);
    }
    publishFiles(folder, { entries, files: Array.from(dt?.files || []) });
  }, [pagesEnabled, selectedNs, publishFiles]);
  // The Upload button of an empty Pages list. The page goes to the top of the
  // workspace, or next to the open note for people who may write only there.
  const noteFolder = currentPath?.includes('/') ? currentPath.slice(0, currentPath.lastIndexOf('/')) : '';
  const uploadFolder = canWrite('') ? '' : canWrite(noteFolder) ? noteFolder : null;
  const uploadPage = uploadFolder === null ? null : (file) => {
    if (/\.html?$/i.test(file.name)) publishFiles(uploadFolder, { entries: [], files: [file] });
    else setNotice({ kind: 'error', text: `${file.name} is not an HTML file. Choose a file that ends in .html.` });
  };

  const setPagesActive = useCallback((on, tab) => {
    move();
    setPagesViewTab(tab === 'unlinked' ? 'unlinked' : 'pages');
    if (on) {
      flushPendingSave(); // the editor is swapped out, as for chats and the board
      setChatsOpen(false);
      setShowTaskBoard(false);
    }
    setPagesViewOpen(on);
  }, [flushPendingSave]);
  useEffect(() => {
    if (chatsOpen || showTaskBoard) setPagesViewOpen(false);
  }, [chatsOpen, showTaskBoard]);
  // Opening a note by any route (tree, link, search, history) leaves the view.
  useEffect(() => {
    if (keepPages.current) { keepPages.current = false; return; }
    setPagesViewOpen(false);
  }, [currentPath]);
  // With pages on, load the pages chunk up front: its stylesheet also holds
  // the tree's page icon. With pages off it is never requested.
  useEffect(() => {
    if (pagesEnabled) loadWithRetry(() => import('./components/Pages.jsx')).catch(() => {});
  }, [pagesEnabled]);

  const leaveChats = useCallback(() => {
    move();
    setChatsOpen(false);
    if (chatsReturnTo === 'board') setShowTaskBoard(true);
    if (chatsReturnNote === 'none') {
      // Nothing to go back to but the chat's own raw markdown: land on an
      // empty editor instead.
      setCurrentPath(null); setContent(null); setSavedContent('');
    } else if (chatsReturnNote) {
      openNoteIn(chatsReturnNote.ns, chatsReturnNote.path);
    } else if (currentPath) {
      // Reload the note underneath: chat mode may have rewritten it (a post
      // to that very chat, or the open note turned into one), and editing a
      // stale copy would 409, or strip the chat tag if overwritten.
      openNoteDirect(selectedNs, currentPath);
    }
    setChatsReturnNote(null);
  }, [chatsReturnTo, chatsReturnNote, selectedNs, currentPath, openNoteIn, openNoteDirect]);
  const setChatsActive = useCallback((on) => {
    if (on) enterChats(null); else leaveChats();
  }, [enterChats, leaveChats]);

  // The side panel. A chat docks only when there is room for it next to a
  // usable editor (never on a phone); otherwise Chat stays full screen, and no
  // Pin button is offered. While full-screen chats are open the docked chat
  // is not shown, so the same chat is never mounted, and polled, twice.
  const chatCanDock = chatEnabled && !isMobile && canDockChat(viewportWidth, sidebarWidth);
  // On a phone the panel would cover the note, so one remembered from a wide
  // screen stays closed there (T-254). The outline has its own drawer below.
  const dockedPanel = isMobile ? 'closed' : sidePanel;
  const chatDocked = !notesFirst && dockedPanel === 'chat' && chatCanDock && !chatsOpen;
  featuresInUse.current = {
    chat: chatDocked || roomShown, // full-screen chats say it themselves
    notesFirst,
    taskBoard: showTaskBoard && !boardUnsaved, // a form with typed text says it itself
    marp: marpActive && !showTaskBoard && !chatsOpen,
    excalidraw: isDrawingDoc && !showTaskBoard && !chatsOpen,
  };
  // The Pages tab (HTML pages on): a compact list beside the note. A Pages
  // tab remembered from before pages were turned off shows Stickies.
  const pagesDocked = dockedPanel === 'pages' && pagesEnabled && !!selectedNs;
  // The Outline tab: the open note's headings. Only beside a note that shows
  // them, so it steps aside for the board, chats, pages, drawings and decks,
  // and comes back with the note.
  // A phone has no room beside the note: there it is a drawer from the ⋯ menu.
  const outlineAvailable = !!currentPath && !showTaskBoard && !chatsOpen && !pagesViewShown
    && !pageHandleActive && !excalidrawActive && !marpActive && (isMobile || canDockPages(viewportWidth, sidebarWidth));
  const outlineDocked = outlineAvailable && (isMobile ? phoneOutline === `${selectedNs}/${currentPath}` : dockedPanel === 'outline');
  const panelShown = dockedPanel === 'stickies' || chatDocked || dockedPanel === 'pages' || outlineDocked;
  const panelTabs = [outlineAvailable && 'outline', chatCanDock && !chatsOpen && 'chat', 'stickies', pagesEnabled && selectedNs && 'pages'].filter(Boolean);
  // Where the narrow Pages list fits beside the note (never on a phone).
  const pagesCanDock = !isMobile && canDockPages(viewportWidth, sidebarWidth);

  // The toolbar's Outline | Chats | Pages | Stickies group. Each opens the side panel on
  // its tab; where the panel cannot fit (a phone, a narrow window) it opens the
  // view full screen instead. The button for what is showing is pressed, and
  // clicking it again closes that. Opening any of them closes the comments,
  // which own the same edge.
  const panelButtons = [
    outlineAvailable && {
      id: 'outline',
      label: 'Outline',
      title: 'Headings of this note, in the side panel',
      active: outlineDocked,
      onClick: () => {
        if (isMobile) {
          openSidePanel('closed');
          setPhoneOutline(outlineDocked ? null : `${selectedNs}/${currentPath}`);
          return;
        }
        if (outlineDocked) { setSidePanel('closed'); return; }
        openSidePanel('outline');
      },
    },
    notesFirst && selectedNs ? {
      id: 'chats', label: 'Chats', title: mentions > 0 ? `Open chats. ${mentionsLabel(mentions)}` : 'Open chats',
      badge: mentions,
      active: chatList || roomShown,
      onClick: () => selectWorkspace(true),
    } : chatEnabled && {
      id: 'chats',
      label: 'Chats',
      title: chatsOpen ? 'Close chats' : chatCanDock ? 'Chats, in the side panel' : 'All chats',
      active: chatsOpen || chatDocked,
      onClick: () => {
        if (chatsOpen) { setChatsActive(false); return; }
        if (chatDocked) { setSidePanel('closed'); return; }
        if (!chatCanDock) { setChatsActive(true); return; }
        openSidePanel('chat');
      },
    },
    pagesEnabled && selectedNs && {
      id: 'pages',
      label: 'Pages',
      title: pagesViewShown ? 'Close the Pages view' : pagesCanDock ? 'HTML pages, in the side panel' : 'HTML pages in this workspace',
      active: pagesViewShown || pagesDocked,
      onClick: () => {
        if (pagesViewShown) { setPagesActive(false); return; }
        if (pagesDocked) { setSidePanel('closed'); return; }
        if (!pagesCanDock) { setPagesActive(true); return; }
        openSidePanel('pages');
      },
    },
    {
      id: 'stickies',
      label: 'Stickies',
      title: 'Stickies, your private notes on this server',
      active: dockedPanel === 'stickies' || sidePanel === 'board',
      onClick: () => {
        move();
        if (dockedPanel === 'stickies' || sidePanel === 'board') { setSidePanel('closed'); return; }
        // A phone has no side panel: the stickies open full screen.
        openSidePanel(isMobile ? 'board' : 'stickies');
      },
    },
  ].filter(Boolean);
  // One remembered width for the side panel whatever it shows (Chat, Stickies
  // or Pages), so switching views keeps the size the user picked. Only a chat
  // has a higher minimum (sidePanel.js). Stored under the key older versions
  // used for the docked chat.
  const panelView = chatDocked ? 'chat' : sidePanel === 'pages' ? 'pages' : 'stickies';
  const panelBounds = sidePanelBounds(viewportWidth, sidebarWidth, panelView);
  const panelWidth = sidePanelWidth(chatPanelWidth, viewportWidth, sidebarWidth, panelView);
  // Leave room to drag on smaller laptops, even with the session list open.
  const maxRoomWidth = sessionSpace - 320;
  const roomWidth = Math.min(maxRoomWidth, Math.max(320, chatPanelWidth ?? Math.round(sessionSpace * 0.48)));
  const openSidePanel = useCallback((tab) => {
    setShowComments(false); // comments own the same edge
    setSidePanel(tab);
  }, []);
  const resizePanel = (width) => {
    setChatPanelWidth(width);
    localStorage.setItem('mdnest_chat_panel_width', String(width));
  };
  // split: undefined opens the chat where the layout choice says; true puts
  // it beside for this once (a passage being discussed).
  const showDiscussion = useCallback((chat, split, restoreWork = null) => {
    if (chat && chat.ns !== selectedNsRef.current) return;
    split = split ?? layoutChoice.current;
    setBesideNote(split);
    // Changing a docked chat should leave Files in the sidebar when it
    // was chosen there or in the right pane's switcher.
    if (!split || !chat) setChatList(true);
    if (!split) setQuote(null);
    if (!chat) {
      setSidePanel('closed');
      setDiscussion(null);
      setSidebarVisible(true);
      return;
    }
    setDiscussion({ ns: chat.ns, chat, key: preferenceKey, restoreWork });
    setSidebarVisible(false);
    setReturnRoom(null);
    openSidePanel('discussion');
  }, [openSidePanel, preferenceKey]);

  // The address still identifies the note. Restore only the layout from
  // this tab's reload, never from a shared link or another account.
  const [priorRoom] = useState(() => {
    try {
      if (performance.getEntriesByType('navigation')[0]?.type === 'reload')
        return JSON.parse(sessionStorage.getItem('mdnest_room_reload'));
    } catch { /* Storage may be unavailable. */ }
    return null;
  });
  const restoredRoom = useRef(false);
  useEffect(() => {
    if (readyFor === null || readyFor !== isMulti || !appConfig) return;
    setSettled(true); // with what is restored here, in one go
    if (!notesFirst || !selectedNs || restoredRoom.current) return;
    restoredRoom.current = true;
    try { sessionStorage.removeItem('mdnest_room_reload'); } catch { /* private window */ }
    // The task board may be open underneath: a chat opened from the board
    // sits in front of it, and the address still names the board.
    if (priorRoom?.key !== preferenceKey || priorRoom.ns !== selectedNs ||
        priorRoom.hash !== location.hash || chatsOpen || pagesViewShown) return;
    showDiscussion({ ns: selectedNs, path: priorRoom.path }, undefined, priorRoom.work);
  }, [readyFor, isMulti, appConfig, notesFirst, selectedNs, preferenceKey, priorRoom, chatsOpen, pagesViewShown, showDiscussion]);
  openRoomRef.current = (ns, path) => showDiscussion({ ns, path });

  useEffect(() => { roomWasShown.current = roomShown; });
  // Each workspace remembers its last chat, for this account only.
  useEffect(() => {
    if (room?.path) saveLastChat(preferenceKey, room.ns, room.path);
  }, [preferenceKey, room?.ns, room?.path]);
  // Opened only when this account can still read it: a chat that is gone or
  // no longer readable opens nothing and says nothing.
  // After a link to a note of this workspace, the note stays in view.
  reopenChat.current = (ns, path, key, keepNote = false) => {
    if (keepNote && onePane) return;
    getChat(ns, path, Number.MAX_SAFE_INTEGER).then(() => {
      if (selectedNsRef.current !== ns || lastScope.current?.preferenceKey !== key) return;
      showDiscussion({ ns, path }, keepNote || undefined);
    }, () => saveLastChat(key, ns, null));
  };

  useEffect(() => {
    if (!roomShown || quote) return;
    function rememberRoom() {
      if (hashIsPending() || signingOut) return;
      const snapshot = workSnapshot.current?.();
      const discussion = {
        key: preferenceKey, ns: room.ns, path: room.path, hash: location.hash, split: splitRoom,
        work: snapshot ? { showLinks: snapshot.showLinks, scrollTop: snapshot.scrollTop } : null,
      };
      try { sessionStorage.setItem('mdnest_room_reload', JSON.stringify(discussion)); } catch { /* private window */ }
    }
    window.addEventListener('pagehide', rememberRoom);
    return () => window.removeEventListener('pagehide', rememberRoom);
  }, [roomShown, room, preferenceKey, splitRoom, quote]);

  // A pasted chat route and the tree's New chat action also use the one room.
  useEffect(() => {
    if (!notesFirst || !chatsOpen || !selectedNs || (openChat && openChat.ns !== selectedNs)) return;
    setChatsOpen(false);
    setQuote(null);
    setChatList(true);
    showDiscussion(openChat);
  }, [notesFirst, chatsOpen, selectedNs, openChat, showDiscussion]);

  // Pin: leave full-screen chats for where you came from, with this chat
  // docked beside it.
  const pinChat = useCallback((chat) => {
    leaveChats();
    setDockedChats((m) => withDockedChat(m, chat.ns, chat));
    openSidePanel('chat');
    pickChatMode('pinned');
  }, [leaveChats, openSidePanel, pickChatMode]);
  // Expand: the docked chat, full screen. The panel stays on its Chat tab,
  // hidden while chats are open, so Back returns to note + docked chat.
  const expandChat = useCallback((chat) => { pickChatMode('full'); enterChats(chat); }, [enterChats, pickChatMode]);
  // Picking a chat in the docked panel is choosing pinned mode too: a chat
  // docked through the panel's Chat tab never went through Pin.
  const selectDockedChat = useCallback((chat) => { setDockedChat(chat); if (chat) pickChatMode('pinned'); }, [setDockedChat, pickChatMode]);
  // The "is this note a chat?" decision, made where a note finishes loading
  // rather than in an effect on `content`: that effect stayed armed when the
  // click reloaded identical text (or the load failed), then fired on the
  // next keystroke.
  noteLoadedRef.current = (ns, path, text, keepNote = false) => {
    const want = chatRedirectFor.current;
    // Only the load of the note the redirect was armed for may use it up. An
    // earlier load of another note finishing after the click (the note that
    // was open, reloading) used to clear it, so the chat then opened as plain
    // text (seen under load in chat.spec.js).
    if (!want || want !== `${ns}/${path}`) return;
    chatRedirectFor.current = null;
    if (!isChatDoc(text)) showAddressNoteRef.current?.(ns, path);
    const from = chatRedirectFrom.current;
    chatRedirectFrom.current = null;
    const dock = chatRedirectDock.current;
    chatRedirectDock.current = false;
    if (!chatEnabled || !isChatDoc(text)) return;
    const back = from && !(from.ns === ns && from.path === path) ? from : 'none';
    if (notesFirst) {
      showDiscussion({ ns, path }, splitRoom && keepNote ? true : undefined);
      if (!keepNote) {
        setCurrentPath(null);
        setContent(null);
        setSavedContent('');
      }
      return;
    }
    if (dock && chatCanDock) {
      // Pinned mode stays pinned: the new chat takes the panel (opened if it
      // was closed) and the note that was open comes back underneath, as
      // after Pin. Where a chat cannot dock it opens full screen below.
      setDockedChats((m) => withDockedChat(m, ns, { ns, path }));
      openSidePanel('chat');
      pickChatMode('pinned');
      if (back === 'none') {
        setCurrentPath(null); setContent(null); setSavedContent('');
      } else {
        openNoteDirect(back.ns, back.path);
      }
      return;
    }
    enterChats({ ns, path }, back);
  };
  const chatsBackLabel = chatsReturnTo === 'board'
    ? 'Task board'
    : chatsReturnNote === 'none'
      ? 'notes'
      : (chatsReturnNote?.path || currentPath || '').split('/').pop() || 'notes';
  const setBoardActive = useCallback((on) => {
    if (on) {
      flushPendingSave(); // the editor is swapped out; see enterChats
      setChatsOpen(false);
    }
    setShowTaskBoard(on);
  }, [flushPendingSave]);

  // Decided once per opened note, so typing never flips the view. The view
  // picked on a task list is kept with the file, like a deck's.
  useEffect(() => {
    if (!selectedNs || !currentPath || content === null) return;
    const key = `${selectedNs}/${currentPath}`;
    if (autoViewFor.current === key) return;
    autoViewFor.current = key;
    if (chatsOpen) return;
    if (taskListActive) {
      if (showTaskBoard || getFilePrefs(selectedNs, currentPath)?.taskView === 'editor') return;
      autoBoard.current = true;
      setBoardActive(true);
    } else if (autoBoard.current) {
      autoBoard.current = false;
      setShowTaskBoard(false);
    }
  }, [selectedNs, currentPath, content, chatsOpen, taskListActive, showTaskBoard, getFilePrefs, setBoardActive]);

  const chooseBoardActive = useCallback((on) => {
    move();
    if (taskListActive) setFilePrefs(selectedNs, currentPath, { taskView: on ? 'board' : 'editor' });
    autoBoard.current = on && taskListActive;
    setBoardActive(on);
  }, [taskListActive, selectedNs, currentPath, setFilePrefs, setBoardActive]);


  const refreshComments = useCallback(() => {
    if (selectedNs && currentPath) {
      listComments(selectedNs, currentPath).then(setComments).catch(() => setComments([]));
    }
  }, [selectedNs, currentPath]);
  // After a reload the note can be open before the server says comments are on.
  useEffect(() => { if (commentsEnabled) refreshComments(); }, [commentsEnabled]);

  // Merge an outside change into this tab's edit and save it. `theirs` is the
  // note as the server holds it now ({ text, etag }). Retries if the note
  // moves again in between. Puts the merged text on screen; typing done since
  // the refused save started is merged on top and saved by its own debounce.
  // The merge code is in the shared-editing chunk, loaded on first use.
  const contentChangeRef = useRef(null);
  // The Live editor's outside-merge function, when a non-shared Live editor is
  // mounted (see registerOutsideMerge in LiveEditorCrepe.jsx).
  const outsideMergeRef = useRef(null);
  const registerOutsideMerge = useCallback((fn) => { outsideMergeRef.current = fn; }, []);
  // Show `theirs` (already saved, as the server holds it) in the editor over
  // `base`, keeping typing the app may not have heard about yet. Anything left
  // that differs from what is saved is handed to the normal autosave.
  const showOutside = useCallback((base, theirs, mergeThreeWay) => {
    const live = outsideMergeRef.current;
    const shown = live ? live(base, theirs, mergeThreeWay) : null;
    if (shown === null || shown === undefined) {
      const now = contentRef.current;
      if (now === base || now === theirs) {
        contentRef.current = theirs;
        setContent(theirs);
        return;
      }
      contentChangeRef.current?.(mergeThreeWay(base, now, theirs));
      return;
    }
    if (shown === theirs) {
      contentRef.current = theirs;
      setContent(theirs);
    } else {
      contentChangeRef.current?.(shown);
    }
  }, []);
  showOutsideRef.current = showOutside;
  const mergeAndSave = useCallback(async (ns, path, base, ours, theirs, typed) => {
    const { mergeThreeWay } = await import('./sharedText.js');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const report = {};
      const merged = mergeThreeWay(base, ours, theirs.text, report);
      try {
        const r = await saveNote(ns, path, merged, theirs.etag);
        unsaved.settle(ns, path, typed, merged, r.etag);
        if (selectedNsRef.current !== ns || currentPathRef.current !== path) return true;
        savedContentRef.current = merged;
        setSavedContent(merged);
        remoteLiveRef.current = null;
        if (r.etag) { etagRef.current = r.etag; echoGate.rememberOwnEtag(r.etag); }
        showOutside(ours, merged, mergeThreeWay);
        // Lines both sides changed are kept twice; say so, so the person
        // looks at them. A merge with no overlap needs no notice.
        if (report.conflicts > 0) setMergeNotice(true);
        return true;
      } catch (err) {
        if (err.status !== 409) throw err;
        theirs = await getNote(ns, path);
      }
    }
    return false;
  }, [showOutside]);

  const handleContentChange = useCallback((newContent) => {
    // Text that equals what is already saved is not an edit: no "typing"
    // signal to others, no save, no clearing of a real conflict notice. An
    // editor re-reporting a document it was handed used to land here and
    // broadcast as typing (others saw "X is typing" while X sat still).
    if (newContent === savedContentRef.current && newContent === contentRef.current) return;
    setContent(newContent);
    setConflictBanner(null);
    if (selectedNs && currentPath) {
      unsaved.put(selectedNs, currentPath, { base: savedContentRef.current, etag: etagRef.current, text: newContent });
    }

    // Mark local user as typing — blocks remote content from overwriting
    localTypingUntil.current = Date.now() + 1500;

    // Broadcast content to other users via WebSocket (live typing), never
    // for a note this person lost access to.
    if (accessLostRef.current === `${selectedNs}\n${currentPath}`) return;
    if (collabRef.current) collabRef.current.sendContent(newContent);

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    // The saved text this edit was made on (see doSave).
    const madeOn = savedContentRef.current;
    // Named so flushPendingSave() can run it immediately when the user
    // navigates away before the debounce elapses. It closes over the path,
    // namespace and content of the edit that scheduled it, so running it late
    // still writes to the right file.
    const doSave = async (seq) => {
      // savedContentRef and etagRef describe the OPEN note, and a save queued
      // behind a slow one can run after a switch. The text of a note that was
      // left is saved from the unsaved list, with its own version.
      const stillOpen = () => selectedNsRef.current === selectedNs && currentPathRef.current === currentPath;
      if (!stillOpen()) { unsaved.deliverLeft(); return; }
      if (seq !== saveSeqRef.current) return; // a newer save will write all of this
      // Access to the note is being checked, or is gone: wait, and write
      // nothing if it is gone.
      if (accessCheckRef.current && !(await accessCheckRef.current)) return;
      if (seq !== saveSeqRef.current) return;
      if (accessLostRef.current === `${selectedNs}\n${currentPath}`) return;
      // The note joined its room meanwhile: the room's saver writes it.
      if (sharedBoundRef.current) return;
      if (!currentPath || !selectedNs) return;
      // The server refused this note's text (gone, or no longer allowed).
      if (unsaved.get(selectedNs, currentPath)?.stuck) return;
      // `text` is in the file now, and this edit with it.
      const saved = (text, etag) => {
        unsaved.settle(selectedNs, currentPath, newContent, text, etag);
        if (!stillOpen()) return;
        // At once, not on the next render: the next edit records what it was
        // made on from this.
        savedContentRef.current = text;
        setSavedContent(text);
        if (etag) { etagRef.current = etag; echoGate.rememberOwnEtag(etag); }
      };
      const slow = setTimeout(() => unsaved.late(selectedNs, currentPath), SLOW_SAVE_MS);
      const saveToken = echoGate.beginSave();
      try {
        // This edit was made on `madeOn`. If the saved text moved since (an
        // outside change was merged in while this save waited behind another),
        // writing the edit as it is would put the old text back over the
        // merged-in change, with a fresh etag, so nothing would refuse it.
        // Rebase the edit onto the saved text first.
        let content = newContent;
        if (savedContentRef.current !== madeOn) {
          const mergeThreeWay = await unsaved.loadMerge();
          content = mergeThreeWay(madeOn, newContent, savedContentRef.current);
        }
        if (content === savedContentRef.current) { // nothing new to write
          unsaved.settle(selectedNs, currentPath, newContent, content, etagRef.current);
          return;
        }
        // What this edit was made on top of: the text we last saved or were
        // handed (a load, a remote save), or someone's live typing we were
        // showing when we started to type (shown, never saved as ours).
        const base = savedContentRef.current;
        const shownRemote = remoteLiveRef.current;
        // Safety against destructive autosave: never write empty content
        // when we know the file had content when we loaded it. This is the
        // path that, pre-v3.6.1, allowed Milkdown's undo-to-empty to land
        // on disk via the debounced auto-PUT and erase the user's work.
        // The deliberate clear-this-file path uses clearNote() (allow-empty=1)
        // and bypasses this guard. The backend has the same check as a
        // last line of defense in case this ever fails to fire.
        if (content === '' && (base || '') !== '') {
          console.warn('mdnest: autosave skipped — refusing to overwrite non-empty note with empty content. Use the explicit clear action to deliberately empty a file.');
          unsaved.settle(selectedNs, currentPath, newContent, base, etagRef.current);
          return;
        }
        try {
          const result = await saveNote(selectedNs, currentPath, content, etagRef.current);
          saved(content, result.etag);
        } catch (e) {
          if (e.status !== 409) throw e;
          // Confirm it is a real conflict before saying so: if the server
          // already holds exactly this text, adopt its etag and move on.
          const latest = await getNote(selectedNs, currentPath);
          if (latest.text === content) {
            saved(content, latest.etag);
          } else if (latest.text === base || (shownRemote !== null && latest.text === shownRemote)) {
            // The server holds exactly what this edit was built on (we had
            // already seen that text, e.g. through someone's live typing,
            // only its etag was newer). Nothing of theirs is lost by
            // writing ours on top, so save again with the current etag.
            const retry = await saveNote(selectedNs, currentPath, content, latest.etag);
            saved(content, retry.etag);
          } else if (sharedBoundRef.current) {
            // Bound to the room while this save was out: the room's saver
            // merges the file, merging here too would apply it twice.
          } else if (!await mergeAndSave(selectedNs, currentPath, base, content, latest, newContent)) {
            // Someone else changed the note since this edit's base: the
            // CLI, an agent, another tab. mergeAndSave saves their change
            // and this typing together, so neither is lost; lines both
            // sides changed differently keep both (sharedText.mergeThreeWay).
            // Here the note kept changing under it.
            if (stillOpen()) setConflictBanner({ username: 'another user', etag: latest.etag });
            throw e;
          }
        }
      } catch (e) {
        console.error('Auto-save failed:', e);
        // Tried again until it works, unless the server refused it: then the
        // text stays, and is offered (see unsaved.js).
        unsaved.failed(selectedNs, currentPath, e);
        if (!stillOpen()) return;
        if (e.status === 404) {
          // Moved or deleted elsewhere. The PUT does not re-create the note
          // at its old path; say so, and keep the text on screen to copy.
          goneAskedRef.current = null; // said again: this text was not saved
          noteGoneRef.current(selectedNs, currentPath);
        } else if (e.name === 'PermissionError') {
          // Its text is not sent again. Closes the note if it cannot be read either.
          checkOpenNoteAccess();
        } else if (!unsaved.get(selectedNs, currentPath)?.stuck && !pendingSaveRef.current) {
          pendingSaveRef.current = runSave;
        }
      } finally {
        clearTimeout(slow);
        // Re-check any broadcast that arrived while the save was in flight —
        // our own echo is now recognizable, a real remote change still lands.
        // (A no-op if the user switched notes mid-save: the token's epoch
        // is closed and endSave returns nothing.)
        echoGate.endSave(saveToken).forEach(handleFileChanged);
      }
    };
    const runSave = () => {
      pendingSaveRef.current = null;
      saveTimerRef.current = null;
      const seq = ++saveSeqRef.current;
      const job = saveChainRef.current.then(() => doSave(seq));
      saveChainRef.current = job.catch(() => {});
      return job;
    };
    pendingSaveRef.current = runSave;
    saveTimerRef.current = setTimeout(runSave, 800);
  }, [currentPath, selectedNs, mergeAndSave]);
  contentChangeRef.current = handleContentChange;

  unsavedHooks.current = {
    // A note whose text has not loaded yet is not being edited.
    isOpen: (ns, path) => selectedNsRef.current === ns && currentPathRef.current === path && contentRef.current !== null,
    retryOpen: () => {
      if (saveTimerRef.current || sharedBoundRef.current) return; // a save is due anyway
      if (pendingSaveRef.current) { pendingSaveRef.current().catch(() => {}); return; }
      const note = contentRef.current === null ? null : unsaved.get(selectedNsRef.current, currentPathRef.current);
      if (note && !note.stuck) contentChangeRef.current?.(note.text);
    },
    onConflict: (note) => setNotice({
      kind: 'info',
      text: `Someone else also changed ${note.path.split('/').pop()}. Where you both changed the same line, both versions are in the note to check.`,
    }),
  };
  // A note was left, or came back with text of ours that is not saved.
  const contentLoaded = content !== null;
  useEffect(() => {
    unsaved.deliverLeft();
    if (contentLoaded && unsaved.get(selectedNs, currentPath)) unsavedHooks.current.retryOpen();
  }, [unsaved, selectedNs, currentPath, contentLoaded]);
  useEffect(() => {
    const online = () => unsaved.retryNow();
    const anyUnsaved = () => {
      if (editorFlushRef.current) editorFlushRef.current();
      return unsaved.size > 0 || !!sharedRef.current?.unsavedWork();
    };
    // Closing or reloading with text that is not in the file: save it now,
    // and ask. When the person stays, it was saved or is being retried.
    let kept = false;
    const beforeUnload = (e) => {
      if (signingOut || kept || !anyUnsaved()) return;
      flushPendingSave().catch(() => {});
      e.preventDefault();
      e.returnValue = '';
    };
    // Some browsers (on phones) never ask, so also try to save on the way
    // out. A shared note's saver does this itself.
    const pageHide = () => {
      // The sign-in form reloads too, with the text waiting to be taken.
      if (signingOut || !authenticated) return;
      keepText(account, everything());
      keepStickies(account, unsavedStickies());
      for (const n of unsaved.all()) if (!n.stuck) saveNoteOnLeave(n.ns, n.path, n.text, n.etag);
    };
    // null: the board was never read, so what is already kept stays.
    const unsavedStickies = () => (stickiesLoadRef.current === 'ready'
      ? unsavedCards(stickySavedRef.current, stickyLatestRef.current) : null);
    // Everything not saved, also what is only in a shared note's room here.
    const everything = () => {
      if (editorFlushRef.current) editorFlushRef.current();
      const s = sharedRef.current;
      const work = s?.unsavedWork();
      return work ? [...unsaved.all(), { ns: s.ns, path: s.path, ...work }] : unsaved.all();
    };
    onSignInEnd(() => {
      keepStickies(account, unsavedStickies());
      kept = keepText(account, everything());
      if (!kept) setSignInOver(true);
      return kept;
    });
    // Back from the browser's page cache: the text is on screen again.
    const pageShow = (e) => { if (e.persisted) forgetText(); };
    window.addEventListener('pageshow', pageShow);
    window.addEventListener('online', online);
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', pageHide);
    return () => {
      onSignInEnd(null);
      window.removeEventListener('pageshow', pageShow);
      window.removeEventListener('online', online);
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', pageHide);
    };
  }, [unsaved, flushPendingSave, account, authenticated]);
  useEffect(() => {
    if (!authenticated) return undefined;
    onAccountChanged(() => {
      // What was typed last is handed over first. Then the live connection
      // goes, so a shared note's unsaved text comes back to this page too.
      if (editorFlushRef.current) editorFlushRef.current();
      if (collabRef.current) collabRef.current.disconnect();
      setShowAdminPanel(false); // it would cover the banner
      setOtherAccount(decodeJwtSub(localStorage.getItem('mdnest_token')) || 'someone else');
    });
    const check = () => { accountChanged(); };
    check();
    window.addEventListener('storage', check);
    window.addEventListener('focus', check);
    return () => {
      onAccountChanged(null);
      window.removeEventListener('storage', check);
      window.removeEventListener('focus', check);
    };
  }, [authenticated]);
  const handleLogout = useCallback(async () => {
    // Not longer than a moment: with no network the answer is known at once.
    await Promise.race([flushPendingSave().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    if ((unsaved.size > 0 || sharedRef.current?.unsavedWork())
      && !window.confirm('Some of your text is not saved yet. Sign out and lose it?')) return;
    logout();
  }, [unsaved, flushPendingSave]);


  // Send cursor position to collab
  const handleCursorChange = useCallback((line, ch) => {
    if (collabRef.current) collabRef.current.sendCursor(line, ch);
  }, []);

  const handleSelectionChange = useCallback((fromLine, fromCh, toLine, toCh) => {
    if (collabRef.current) collabRef.current.sendSelection(fromLine, fromCh, toLine, toCh);
  }, []);

  const handleCheckboxToggle = useCallback(async (lineIndex, colIndex) => {
    if (content === null) return;
    const lines = content.split('\n');
    const line = lines[lineIndex];
    if (!line) return;
    // colIndex provided → toggle the bracket pair starting at that
    // column. Used for in-cell checkboxes (no list-item prefix).
    if (typeof colIndex === 'number') {
      const segment = line.substr(colIndex, 3);
      if (segment === '[ ]') {
        lines[lineIndex] = line.substr(0, colIndex) + '[x]' + line.substr(colIndex + 3);
      } else if (segment === '[x]' || segment === '[X]') {
        lines[lineIndex] = line.substr(0, colIndex) + '[ ]' + line.substr(colIndex + 3);
      } else {
        return;
      }
    } else if (line.includes('- [ ]')) {
      lines[lineIndex] = line.replace('- [ ]', '- [x]');
    } else if (line.includes('- [x]')) {
      lines[lineIndex] = line.replace('- [x]', '- [ ]');
    } else {
      return;
    }
    const newContent = lines.join('\n');
    if (!sharedBoundRef.current) {
      // An edit like any other: checked against the server's version, and
      // tried again when it fails.
      contentChangeRef.current?.(newContent);
      return;
    }
    setContent(newContent);
    setSavedContent(newContent);
    if (currentPath && selectedNs) {
      const saveToken = echoGate.beginSave();
      try {
        const result = await saveNote(selectedNs, currentPath, newContent);
        if (result.etag) { etagRef.current = result.etag; echoGate.rememberOwnEtag(result.etag); }
      } catch (e) {
        console.error('Checkbox save failed:', e);
        // The room still has it unticked: show that, and say why.
        setContent(content);
        setSavedContent(content);
        setNotice({ kind: 'error', text: 'The checkbox could not be saved. Try again.' });
      } finally {
        echoGate.endSave(saveToken).forEach(handleFileChanged);
      }
    }
  }, [content, currentPath, selectedNs]);

  const handleNoteSelectionMenu = useCallback((e) => {
    if ((!notesFirst && !appConfig?.agents?.enabled) || !chatEnabled || !currentPath || !selectedNs) return;
    const surface = editorWrapperRef.current?.contains(e.target) ? editorWrapperRef.current : previewWrapperRef.current?.contains(e.target) ? previewWrapperRef.current : null;
    if (!surface) return;
    const passage = readPassage(surface, e.target);
    if (!passage) return;
    e.preventDefault(); e.stopPropagation();
    setCtxMenu({ visible: true, x: e.clientX, y: e.clientY, target: { type: 'note-selection', ns: selectedNs, path: currentPath, ...passage } });
  }, [notesFirst, appConfig?.agents?.enabled, chatEnabled, currentPath, selectedNs]);

  const handleContextMenu = useCallback((x, y, target) => {
    setCtxMenu({ visible: true, x, y, target });
  }, []);

  const handleCloseContextMenu = useCallback(() => {
    setCtxMenu((prev) => ({ ...prev, visible: false }));
  }, []);

  // Where the sidebar buttons create: the folder the user last clicked, else
  // the open note's folder, else the namespace root. People who may not write
  // there get a folder they may write in; null hides the buttons.
  const createFolderPath = createFolderFor({
    wanted: (pickedFolder ?? noteFolder).replace(/\/$/, ''),
    ns: selectedNs, grants: userInfo?.grants, tree, canWrite,
  });
  const canCreate = createFolderPath !== null;

  const getTargetDir = useCallback((target) => {
    // No explicit target means the sidebar buttons (the context menu always
    // passes the node it was opened on).
    if (!target) return createFolderPath ? createFolderPath + '/' : '';
    if (target.type === 'folder') {
      const p = target.path || target.name;
      return p.replace(/\/$/, '') + '/';
    }
    const parts = (target.path || '').split('/');
    parts.pop();
    return parts.length > 0 ? parts.join('/') + '/' : '';
  }, [createFolderPath]);

  // + Note, + Drawing, + Tasks, + Folder and "New chat" all ask for a name in
  // the same dialog, which says where the item goes.
  const askNewItem = useCallback((item, target) => {
    if (!selectedNs) return;
    setNameDialog({ item, ns: selectedNs, dir: getTargetDir(target) });
  }, [selectedNs, getTargetDir]);

  // Throwing keeps the dialog open, with the reason next to the box.
  const createItem = useCallback(async ({ item, ns, dir }, typed) => {
    const path = newItemPath(item, dir, typed);
    const { what } = NEW_ITEMS[item];
    // The server refuses a taken note name (409), but answers "created" for a
    // folder that is there and turns a note that is there into a chat, so
    // those two are looked up here first.
    const node = nodeAt((await getTree(ns)).children, path);
    if (node) throw new Error(takenMessage(what, typed, node));
    try {
      if (item === 'folder') await createFolder(ns, path);
      else if (item === 'chat') await convertToChat(ns, path, typed);
      else await createNote(ns, path);
    } catch (e) {
      throw e.status === 409 ? new Error(takenMessage(what, typed)) : e;
    }
    await refreshTree(undefined, { broadcast: true });
    if (item === 'folder') revealInTree(path); // a closed parent folder would hide what was just made
    if (item === 'chat') enterChats({ ns, path });
    const opened = item !== 'chat' && item !== 'folder' && await openNote(path);
    setNameDialog(null);
    if (item === 'note' && opened) {
      // An empty note is there to be typed in: leave Preview for it, without
      // changing the view the person chose for their other notes.
      setMobileView('editor');
      setViewMode((mode) => (mode === 'preview' ? 'editor' : mode));
      focusNewNote(() => editorWrapperRef.current);
    }
  }, [refreshTree, enterChats, openNote, revealInTree]);

  const renameItem = useCallback(async ({ ns, target }, typed) => {
    const oldName = target.path.split('/').pop();
    const newName = renamedTo(oldName, typed, target.type === 'folder' || target.type === 'directory');
    if (newName === oldName) { setNameDialog(null); return; }
    const newPath = target.path.slice(0, target.path.length - oldName.length) + newName;
    // Write out typing that is still queued: saved after the rename it would
    // go to the old name.
    await flushPendingSave();
    try {
      await moveItem(ns, target.path, newPath);
    } catch (e) {
      if (e.message === 'access denied') throw new Error('You cannot rename this. It needs Can edit on the folder above it.');
      if (e.status !== 409) throw e;
      throw new Error(takenMessage(nodeAt(tree, target.path)?.type === 'folder' ? 'folder' : 'note', typed, nodeAt(tree, newPath)));
    }
    unsaved.move(ns, target.path, ns, newPath);
    moveCommentDrafts(ns, target.path, ns, newPath);
    if (currentPath === target.path) {
      setCurrentPath(newPath);
      setHash(ns, newPath);
    } else if (currentPath && currentPath.startsWith(target.path + '/')) {
      const updated = newPath + currentPath.substring(target.path.length);
      setCurrentPath(updated);
      setHash(ns, updated);
    }
    // Update last-path pointer so it follows the rename.
    const lastForNs = getLastPath(ns);
    if (lastForNs === target.path) {
      setLastPath(ns, newPath);
    } else if (lastForNs && lastForNs.startsWith(target.path + '/')) {
      setLastPath(ns, newPath + lastForNs.substring(target.path.length));
    }
    await refreshTree(undefined, { broadcast: true });
    setNameDialog(null);
  }, [currentPath, tree, flushPendingSave, refreshTree, getLastPath, setLastPath, unsaved]);

  // The text of the open note that is still only in this tab after a flush
  // (the save failed), or null.
  // Or typed in a note since left, where the save has not worked yet.
  const unsavedHere = (path) => unsaved.get(selectedNsRef.current, path)?.text
    ?? (path === currentPathRef.current && hasLocalEdits() ? contentRef.current : null);

  const deleteItem = useCallback(async ({ ns, path, folder }) => {
    await deleteNote(ns, path);
    unsaved.drop(ns, path);
    const inside = (p) => !!p && (p === path || (folder && p.startsWith(path + '/')));
    if (inside(currentPath)) { setCurrentPath(null); setContent(null); setSavedContent(''); }
    // Forget it as the namespace's last-opened note, so a namespace switch
    // does not try to reopen it.
    if (inside(getLastPath(ns))) setLastPath(ns, null);
    await refreshTree(undefined, { broadcast: true });
    setDeleteDialog(null);
  }, [currentPath, getLastPath, setLastPath, refreshTree, unsaved]);

  // A new Marp deck goes through a dialog (theme, styles, outline, preview).
  const doCreateSlides = useCallback((target) => {
    if (!selectedNs) return;
    setNewDeck({ ns: selectedNs, dir: getTargetDir(target) });
  }, [selectedNs, getTargetDir]);

  useEffect(() => {
    if (!notice || (notice.kind !== 'ok' && notice.kind !== 'info') || notice.action) return undefined;
    const t = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  // Download a file, or a folder as a zip. fetch + Blob rather than a bare
  // link, so a 413/429 shows its real reason and the download can be
  // cancelled (which also frees the server's slot).
  const runDownload = useCallback(async (ns, target) => {
    if (!ns || !target?.path) return;
    const isFolder = target.type === 'folder' || target.type === 'directory';
    const label = (target.name || baseName(target.path)) + (isFolder ? '.zip' : '');
    const ctrl = new AbortController();
    setNotice({ kind: 'running', text: `Downloading ${label}…`, cancel: () => ctrl.abort() });
    try {
      const r = await downloadItem(ns, target.path, ctrl.signal);
      if (!r.ok) {
        setNotice({ kind: 'error', text: describeRefusal(r.status, r.body, { action: 'download' }) });
        return;
      }
      // Re-typed as a plain download: the object URL lives on mdnest's origin,
      // and a server type such as text/html must not make it a page.
      const url = URL.createObjectURL(new Blob([r.blob], { type: 'application/octet-stream' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = filenameFromDisposition(r.disposition, label);
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoke once the save has been handed to the browser; the short delay
      // is for engines that start reading the URL asynchronously.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(null);
    } catch (e) {
      if (e.name === 'AbortError') setNotice({ kind: 'info', text: 'Download cancelled.' });
      else setNotice({ kind: 'error', text: `Download failed: ${e.message}` });
    }
  }, []);

  // "Copy file contents": the note's text on the clipboard, without its
  // note-ID marker, so it pastes anywhere and "Paste text as note" in any mdnest makes
  // a new note from it. Plain-HTTP installs
  // have no async Clipboard API, so the hidden-textarea route is the fallback;
  // if the browser refuses both (the fetch above used up the click's
  // activation), the notice offers a button that copies synchronously.
  const copyFileContents = useCallback(async (ns, target) => {
    let text;
    try {
      ({ text } = await getNote(ns, target.path));
    } catch (e) {
      setNotice({ kind: 'error', text: `Could not read the note: ${e.message}` });
      return;
    }
    const name = target.name || baseName(target.path);
    const content = stripNoteMarker(text);
    const bytes = utf8Bytes(content);
    if (bytes > CLIPBOARD_MAX_BYTES) {
      setNotice({
        kind: 'error',
        text: `This note is ${formatBytes(bytes)}, over the ${formatBytes(CLIPBOARD_MAX_BYTES)} clipboard limit. Download it instead.`,
        action: { label: 'Download', run: () => runDownload(ns, target) },
      });
      return;
    }
    const links = localLinks(text);
    const done = `Copied the contents of "${name}". To make a note of it in another mdnest, right-click a folder there and choose Paste text as note.`
      + (links.length ? ` ${links.length} linked file${links.length === 1 ? '' : 's'} on this server will not be copied.` : '');
    let ok = false;
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(content); ok = true; } catch { /* fall back */ }
    }
    if (!ok) ok = copyPlainText(content);
    if (ok) {
      setNotice({ kind: 'ok', text: done });
    } else {
      setNotice({
        kind: 'info',
        text: `"${name}" is ready to copy.`,
        action: {
          label: 'Copy',
          run: () => setNotice(copyPlainText(content) ? { kind: 'ok', text: done } : { kind: 'error', text: 'The browser blocked the clipboard.' }),
        },
      });
    }
  }, [runDownload]);

  const handleContextAction = useCallback(async (action, target) => {
    switch (action) {
      case 'open-chat-source':
        if (!target?.isChat || !selectedNs) return;
        chatRedirectFor.current = null;
        chatRedirectFrom.current = null;
        chatRedirectDock.current = false;
        if (await openNote(target.path, null, true)) {
          setShowTaskBoard(false);
          setPagesViewOpen(false);
          setReturnRoom(null);
        }
        break;
      case 'copy-selection':
        try { if (await copyPlainText(target.selection) === false) throw new Error('Could not copy the selection.'); }
        catch (e) { setNotice({ kind: 'error', text: e.message }); }
        break;
      case 'discuss':
        setQuote({ ns: target.ns, path: target.path, text: target.selection });
        setSidePanel('closed');
        setShowComments(false);
        setChatList(true);
        setSidebarVisible(true);
        break;
      case 'comment-selection':
        setSidePanel('closed');
        setPendingCommentSelection({ anchorText: target.selection, rangeStart: target.rangeStart, rangeEnd: target.rangeEnd });
        setShowComments(true);
        break;
      case 'ask-agent': setQuote(null); setAskSelection(target); break;
      case 'new-note': askNewItem('note', target); break;
      case 'new-drawing': askNewItem('drawing', target); break;
      case 'new-slides': doCreateSlides(target); break;
      case 'new-folder': askNewItem('folder', target); break;
      case 'task-board':
        // The board over this folder (the namespace root: the whole workspace).
        setBoardFolder({ path: target?.path || '', n: Date.now() });
        setBoardActive(true);
        break;
      case 'delete-file':
      case 'delete-folder': {
        if (!target || !selectedNs) return;
        setDeleteDialog({ ns: selectedNs, path: target.path, folder: action === 'delete-folder' });
        break;
      }
      case 'deleted-notes':
        if (selectedNs) setDeletedNotes({ ns: selectedNs, folder: target?.path || '' });
        break;
      case 'history': {
        if (!target || !selectedNs) return;
        // Open the file first if it's not already open — the modal
        // restores into whatever's currently in the editor, and we
        // want that to be this file.
        if (currentPath !== target.path) {
          await openNote(target.path);
        }
        setHistoryModal({ ns: selectedNs, path: target.path });
        break;
      }
      case 'authors': {
        if (!target || !selectedNs) return;
        setAttributionModal({ ns: selectedNs, path: target.path });
        break;
      }
      case 'move':
      case 'copy-to': {
        if (!target || !selectedNs) return;
        // Write out pending edits first: a move may take the open note to
        // another namespace, and a copy should carry what is on screen.
        await flushPendingSave();
        // The MoveToModal handles the destination picking, the dry run, the
        // API call and the validity filtering itself. We just open it with
        // the target and follow the result.
        setMoveModal({ ns: selectedNs, target, mode: action === 'copy-to' ? 'copy' : 'move' });
        break;
      }
      case 'download': {
        if (!target || !selectedNs) return;
        await flushPendingSave();
        runDownload(selectedNs, target);
        break;
      }
      case 'copy-clipboard': {
        if (!target || !selectedNs) return;
        await flushPendingSave();
        copyFileContents(selectedNs, target);
        break;
      }
      case 'copy': {
        if (!selectedNs || !target?.path) return;
        setCopiedItem({ ns: selectedNs, path: target.path });
        setNotice({ kind: 'ok', text: 'Copied ' + baseName(target.path) + '. Choose Paste here in a folder.' });
        break;
      }
      case 'paste-here': {
        const folder = target?.path || '';
        if (!canWrite(folder) || !canPasteItem(copiedItem, selectedNs, folder)) return;
        await flushPendingSave();
        setMoveModal({ mode: 'copy', ns: copiedItem.ns, target: copiedItem, destination: { ns: selectedNs, folder } });
        break;
      }
      case 'paste-text': {
        if (!selectedNs) return;
        setPasteModal({ ns: selectedNs, folder: target?.path || '' });
        break;
      }
      case 'new-chat': askNewItem('chat', target || { path: '' }); break;
      case 'copy-link': {
        if (!target?.path || !selectedNs) break;
        const link = noteLink(window.location.origin + window.location.pathname, selectedNs, target.path);
        setNotice(copyPlainText(link)
          ? { kind: 'ok', text: `Copied the browser link to "${target.name || target.path.split('/').pop()}".` }
          : { kind: 'error', text: 'The browser blocked the clipboard.' });
        break;
      }
      case 'copy-path': {
        if (target && selectedNs) copyPlainText(mdnestUri(appConfig?.serverAlias, selectedNs, target.path));
        break;
      }
      case 'manage-access': {
        if (selectedNs) {
          const folderPath = target?.path ? '/' + target.path : '/';
          setShareTarget({ namespace: selectedNs, path: folderPath });
        }
        break;
      }
      case 'rename': {
        if (!target || !selectedNs) return;
        setNameDialog({ ns: selectedNs, target });
        break;
      }
    }
  }, [selectedNs, currentPath, askNewItem, doCreateSlides, flushPendingSave, runDownload, copyFileContents, setBoardActive, copiedItem, canWrite, openNote]);

  const handleTreeDrop = useCallback(async (fromPath, toFolderPath) => {
    if (!selectedNs) return;
    const fileName = fromPath.split('/').pop();
    const newPath = toFolderPath ? toFolderPath + '/' + fileName : fileName;
    if (fromPath === newPath) return;
    try {
      await moveItem(selectedNs, fromPath, newPath);
      unsaved.move(selectedNs, fromPath, selectedNs, newPath);
      moveCommentDrafts(selectedNs, fromPath, selectedNs, newPath);
      if (currentPath === fromPath) {
        setCurrentPath(newPath);
        setHash(selectedNs, newPath);
      } else if (currentPath && currentPath.startsWith(fromPath + '/')) {
        const updated = newPath + currentPath.substring(fromPath.length);
        setCurrentPath(updated);
        setHash(selectedNs, updated);
      }
      // Update last-path pointer if it tracked the moved file/folder.
      const lastForNs = getLastPath(selectedNs);
      if (lastForNs === fromPath) {
        setLastPath(selectedNs, newPath);
      } else if (lastForNs && lastForNs.startsWith(fromPath + '/')) {
        setLastPath(selectedNs, newPath + lastForNs.substring(fromPath.length));
      }
      await refreshTree(undefined, { broadcast: true });
    } catch (e) {
      alert('Failed to move: ' + e.message);
    }
  }, [selectedNs, currentPath, refreshTree, getLastPath, setLastPath]);

  // Scroll sync: editor scroll → preview scroll (proportional)
  useEffect(() => {
    if (viewMode !== 'split') return;
    const findScrollable = (wrapper) => {
      if (!wrapper) return null;
      // Find the actual scrollable element inside the wrapper
      const textarea = wrapper.querySelector('.editor-textarea');
      if (textarea) return textarea;
      const liveContent = wrapper.querySelector('.live-editor-wrapper');
      if (liveContent) return liveContent;
      return wrapper;
    };

    const editorEl = findScrollable(editorWrapperRef.current);
    const previewPane = previewWrapperRef.current?.querySelector('.preview-pane');
    if (!editorEl || !previewPane) return;

    const syncEditorToPreview = () => {
      if (scrollSyncRef.current) return;
      scrollSyncRef.current = true;
      const pct = editorEl.scrollTop / (editorEl.scrollHeight - editorEl.clientHeight || 1);
      previewPane.scrollTop = pct * (previewPane.scrollHeight - previewPane.clientHeight);
      requestAnimationFrame(() => { scrollSyncRef.current = false; });
    };

    const syncPreviewToEditor = () => {
      if (scrollSyncRef.current) return;
      scrollSyncRef.current = true;
      const pct = previewPane.scrollTop / (previewPane.scrollHeight - previewPane.clientHeight || 1);
      editorEl.scrollTop = pct * (editorEl.scrollHeight - editorEl.clientHeight);
      requestAnimationFrame(() => { scrollSyncRef.current = false; });
    };

    editorEl.addEventListener('scroll', syncEditorToPreview);
    previewPane.addEventListener('scroll', syncPreviewToEditor);
    return () => {
      editorEl.removeEventListener('scroll', syncEditorToPreview);
      previewPane.removeEventListener('scroll', syncPreviewToEditor);
    };
  }, [viewMode, currentPath, editorMode]);

  // Marp split-view sync: the deck is paginated, not scrollable, so the
  // scrollTop mirror above doesn't apply. Instead, track the editor's scroll
  // ratio and hand it to MarpDeck, which maps it to the matching slide. The
  // update is rAF-throttled and deduped so a large App tree isn't re-rendered
  // on every scroll frame; only meaningful movement flows through.
  useEffect(() => {
    if (isMobile || viewMode !== 'split' || !marpActive) return undefined;
    const findScrollable = (wrapper) => {
      if (!wrapper) return null;
      const textarea = wrapper.querySelector('.editor-textarea');
      if (textarea) return textarea;
      const liveContent = wrapper.querySelector('.live-editor-wrapper');
      if (liveContent) return liveContent;
      return wrapper;
    };
    const editorEl = findScrollable(editorWrapperRef.current);
    if (!editorEl) return undefined;
    let raf = 0;
    // A scroll right after the caret moved is the textarea keeping the caret
    // in view (typing, arrow keys), not the user looking elsewhere, so it
    // must not take the deck away from the caret's slide.
    // -Infinity, not 0: performance.now() starts at page load, so 0 would
    // swallow any scroll in the first 400 ms after opening a deck.
    let caretAt = -Infinity;
    const update = () => {
      raf = 0;
      if (performance.now() - caretAt < 400) return;
      const max = editorEl.scrollHeight - editorEl.clientHeight;
      const pct = max > 0 ? editorEl.scrollTop / max : 0;
      setMarpScrollPct((prev) => (Math.abs(prev - pct) < 0.005 ? prev : pct));
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(update); };
    editorEl.addEventListener('scroll', onScroll, { passive: true });
    update(); // seed the initial slide from the current scroll position
    // The caret: the plain-text editor is a textarea (Marp decks are always
    // edited in Basic), so the line is a count of newlines before it.
    const isTextarea = editorEl.tagName === 'TEXTAREA';
    let caretRaf = 0;
    const readCaret = () => {
      caretRaf = 0;
      const text = editorEl.value;
      const end = editorEl.selectionStart;
      let line = 0;
      for (let i = text.indexOf('\n'); i !== -1 && i < end; i = text.indexOf('\n', i + 1)) line++;
      setMarpCaret({ line, at: performance.now() });
    };
    // One update per frame however many of these one keystroke fires.
    const onCaret = () => {
      caretAt = performance.now();
      if (!caretRaf) caretRaf = requestAnimationFrame(readCaret);
    };
    // Only what a person does. No 'select': the app restores a note's
    // selection when it opens, and that fires one, which would read as the
    // user moving the caret and swallow their first scroll.
    const caretEvents = ['keyup', 'mouseup', 'input'];
    if (isTextarea) for (const ev of caretEvents) editorEl.addEventListener(ev, onCaret);
    return () => {
      editorEl.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
      if (isTextarea) for (const ev of caretEvents) editorEl.removeEventListener(ev, onCaret);
      if (caretRaf) cancelAnimationFrame(caretRaf);
    };
  }, [viewMode, isMobile, marpActive, currentPath, editorMode]);

  const handleRefresh = useCallback(async () => {
    if (!authenticated || !selectedNs) return;
    // When the board overlay is up, Refresh should reload its tasks — bump the
    // nonce the board watches (the note/tree refresh below doesn't touch it).
    if (showTaskBoard) setBoardRefreshNonce((n) => n + 1);
    // broadcast: this is the Sidebar's manual Refresh AND the git-sync button
    // (both call onRefreshTree), so tell other tabs to refresh too.
    await refreshTree(selectedNs, { broadcast: true });
    if (currentPath) {
      try {
        await flushPendingSave();
        const { text, etag, shown } = await loadNote(selectedNs, currentPath);
        if (selectedNsRef.current !== selectedNs || currentPathRef.current !== currentPath) return;
        setContent(shown);
        setSavedContent(text);
        etagRef.current = etag;
        setConflictBanner(null);
      } catch (e) {
        // Note may have been deleted
      }
    }
  }, [authenticated, selectedNs, currentPath, refreshTree, showTaskBoard, flushPendingSave, loadNote]);

  // Reload note content (used by conflict banner)
  const handleReloadNote = useCallback(async () => {
    if (!selectedNs || !currentPath) return;
    try {
      const { text, etag } = await getNote(selectedNs, currentPath);
      dropUnsaved(selectedNs, currentPath);
      setContent(text);
      setSavedContent(text);
      remoteLiveRef.current = null;
      etagRef.current = etag;
      setDrawingReloadKey((k) => k + 1);
      setConflictBanner(null);
    } catch (e) {
      console.error('Failed to reload:', e);
    }
  }, [selectedNs, currentPath, dropUnsaved]);

  const handleToolbarRename = useCallback(() => {
    if (!currentPath || !selectedNs) return;
    const name = currentPath.split('/').pop();
    handleContextAction('rename', { path: currentPath, name });
  }, [currentPath, selectedNs, handleContextAction]);

  const handleToolbarDelete = useCallback(() => {
    if (!currentPath || !selectedNs) return;
    const name = currentPath.split('/').pop();
    handleContextAction('delete-file', { path: currentPath, name });
  }, [currentPath, selectedNs, handleContextAction]);

  // The room gets one function for its whole life. Its message list is
  // memoized on it, so a new one per render re-rendered every message (parsed
  // and sanitized again) on each keystroke in the note beside it. The function
  // it calls, openLinkedNote, is set on the ref further down.
  //
  // NO HOOK BELOW THIS LINE. The returns that follow (sign-in, the admin
  // panel) leave the component early, and a hook after them runs on some
  // renders and not on others. React then throws away the whole app: v4.8.20
  // opened a blank page for "Manage users & access" this way.
  const openLinkedNoteRef = useRef(null);
  const openLinkedNoteStable = useCallback((...args) => openLinkedNoteRef.current?.(...args), []);

  if (!authenticated) {
    const notice = signInNotice();
    // Render the Firebase flow only once the backend config has loaded so
    // we know which login component to mount. While appConfig is still
    // null, show a minimal splash to avoid flashing the wrong form.
    if (!appConfig) return <div className="login-screen"><div className="login-box"><h1>mdnest</h1></div></div>;

    // Hidden dev-login route — only when the operator manually visits
    // /?login=dev AND the backend has INSECURE_DEV_LOGIN=true. The
    // default flow below is unchanged (still strict SSO).
    const params = new URLSearchParams(window.location.search);
    if (params.get('login') === 'dev' && appConfig.devLoginEnabled) {
      return <LoginDev onLogin={() => window.location.reload()} notice={notice} />;
    }

    if (appConfig.userProvider === 'firebase') {
      return <LoginFirebase onLogin={() => window.location.reload()} notice={notice} />;
    }
    if (appConfig.userProvider === 'sso') {
      return <LoginSSO providerLabel={appConfig.ssoProvider} errorCode={ssoError} notice={notice} />;
    }
    return <Login onLogin={() => window.location.reload()} serverAlias={appConfig.serverAlias} notice={notice} />;
  }

  if (showAdminPanel && mayAdmin) {
    return <AdminPanel
      onClose={() => { move(); setShowAdminPanel(false); }}
      initialTab={adminTab}
      onTab={setAdminTab}
      namespaces={namespaces}
      isSuperAdmin={isSuperAdmin}
      adminNamespaces={adminNamespaces}
      userProvider={appConfig?.userProvider || 'local'}
      grantMaxDepth={appConfig?.grantMaxDepth || 0}
      marpThemesEnabled={!!appConfig?.marpThemes}
    />;
  }

  const openNoteKey = `${selectedNs}/${currentPath}`;
  const followedAway = leftFor?.key === openNoteKey;
  // Text typed now would never be saved.
  const held = followedAway || roomShut === openNoteKey;
  const editorKey = renamed.at === openNoteKey ? renamed.key : `${openNoteKey}#${renamed.n}`;
  // Someone renamed or moved the open note, and the server says this person
  // may open it at the new place (it says nothing otherwise).
  followMoveRef.current = ({ ns, path, toNs, toPath, username }) => {
    if (ns !== selectedNsRef.current || path !== currentPathRef.current || movedHere(ns, path)) return;
    // Access given on the item moved with it. The list of it is loaded again
    // in a second; until then the note must not turn read-only mid-sentence.
    if (isMulti && toNs === ns && canWrite(path)) {
      setUserInfo((me) => me && { ...me, grants: [...(me.grants || []), { namespace: ns, path: `/${toPath}`, permission: 'write' }] });
    }
    // Everything typed so far, from the editor and from the room.
    if (editorFlushRef.current) editorFlushRef.current();
    if (sharedRef.current) {
      sharedRef.current.release();
      sharedRef.current = null;
    }
    // The old path takes no more saves; the text goes along.
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    pendingSaveRef.current = null;
    unsaved.move(ns, path, toNs, toPath);
    moveCommentDrafts(ns, path, toNs, toPath);
    const by = username === userInfo?.username ? '' : username;
    if (toNs !== ns) {
      // Another workspace: the person decides whether to go there.
      // Read-only for being elsewhere from here on, whatever its room said.
      sharedBoundRef.current = false;
      setSharedBound(false);
      setSharedDisabled(null);
      setRoomShut(null);
      leftForRef.current = { key: `${ns}/${path}`, at: Date.now(), to: { ns: toNs, path: toPath, etag: etagRef.current } };
      setLeftFor(leftForRef.current);
      goneAskedRef.current = `${ns}/${path}`; // known: not to be asked
      setMissingNote({ ns, path, to: { ns: toNs, path: toPath }, by });
      return;
    }
    setRenamed((r) => ({ n: r.n + 1, at: `${toNs}/${toPath}`, key: editorKey }));
    setCurrentPath(toPath);
    setLastPath(toNs, toPath);
    setNotice({ kind: 'info', text: movedText(path, toPath, by) });
  };
  noteGoneRef.current = async (ns, path) => {
    const key = `${ns}/${path}`;
    const stillOpen = () => selectedNsRef.current === ns && currentPathRef.current === path;
    if (!stillOpen() || movedHere(ns, path) || goneAskedRef.current === key) return;
    goneAskedRef.current = key;
    const seen = seenRef.current;
    const to = seen.key === key
      ? await whereNoteWent(ns, path, etagRef.current, Date.now() - seen.at).catch(() => null)
      : null;
    if (!stillOpen()) return;
    // "Cannot tell" does not replace a new place this page was already told.
    if (!to) { setMissingNote((m) => (m?.to && m.ns === ns && m.path === path ? m : { ns, path })); return; }
    // For another workspace the person decides, so it is offered once.
    if (to.ns === ns) goneAskedRef.current = null;
    setMissingNote(null);
    followMoveRef.current({ ns, path, toNs: to.ns, toPath: to.path, username: to.by });
  };
  const unsavedView = unsaved.view(selectedNs, currentPath, roomUnsaved,
    !!missingNote && missingNote.ns === selectedNs && missingNote.path === currentPath);
  // Every note that is not saved, for the one Copy text button.
  const unsavedText = () => {
    const s = sharedRef.current;
    const work = s?.unsavedWork();
    const notes = work ? [...unsaved.all(), { path: s.path, text: work.text }] : unsaved.all();
    return notes.length === 1 ? notes[0].text : notes.map((n) => `${n.path}\n\n${n.text}`).join('\n\n');
  };
  const hasUnsaved = unsaved.size > 0 || !!sharedRef.current?.unsavedWork();
  const copyUnsaved = (text) => setNotice(copyPlainText(text)
    ? { kind: 'ok', text: 'Your text is on the clipboard.' }
    : { kind: 'error', text: 'The browser blocked the clipboard.' });

  const passageActions = [
    notesFirst && { action: 'discuss', label: 'Discuss', icon: 'chat', id: 'nf-selection-discuss' },
    appConfig?.agents?.enabled && { action: 'ask-agent', label: notesFirst ? 'Ask privately' : 'Ask an agent...', icon: 'chat', id: 'nf-private' },
    notesFirst && commentsEnabled && { action: 'comment-selection', label: 'Comment', icon: 'chat', id: 'nf-comment' },
  ].filter(Boolean);

  const openAdminPanel = () => { move(); setAdminTab('people'); setShowAdminPanel(true); };
  const openSettings = () => { move(); setShowChangePassword(true); };
  const openFeatures = () => { move(); setShowFeatures(true); };
  const closeRoom = () => {
    move();
    setSidePanel('closed');
    setQuote(null);
    const backToList = !currentPath || (isMobile && chatList && !quote);
    setChatList(backToList);
    setSidebarVisible(backToList);
  };
  // fromTab: the sidebar's Files | Chats tabs. The toolbar's Chats button
  // brings the chat back the same way and leaves the sidebar as it is.
  function selectWorkspace(chats, fromTab = false) {
    move();
    // The chat sat beside the note until Stickies, Outline or Pages took the
    // panel, or was closed. Chats brings it back beside the note.
    if (chats && !isMobile && room && !roomShown && !quote && besideNote && canSplit) {
      showDiscussion({ ns: room.ns, path: room.path }, true, discussion?.restoreWork ?? null);
      if (fromTab) setChatList(true);
      return;
    }
    setChatList(chats);
    if (chats) {
      if (isMobile) setSidebarVisible(true);
      else if (splitRoom) return;
      else if (room && !quote) showDiscussion({ ns: room.ns, path: room.path });
      else if (!quote) openSidePanel('closed');
    } else {
      setQuote(null);
      if (roomShown && canChooseLayout) chooseLayout(true);
      else if (roomShown) setSidePanel('closed');
    }
  }
  // One-pane screens unmount the room while reading a note. Keep just
  // enough state for an explicit return, scoped to this room and account.
  const hideRoom = () => {
    setReturnRoom({ work: workSnapshot.current?.() });
    setSidePanel('closed');
    setSidebarVisible(false);
    setChatList(false);
    setQuote(null);
  };
  const returnToNote = () => { move(); hideRoom(); };
  // Beside the chat on a wide screen, for this once: the layout choice is not
  // changed. Instead of the chat on a narrow one, with Back to chat in the bar.
  showAddressNoteRef.current = (ns, path) => {
    if (noteFromAddress.current !== `${ns}/${path}`) return;
    noteFromAddress.current = null;
    if (!roomShown || splitRoom) return;
    if (onePane) hideRoom(); // no move(): the browser added the step
    else setBesideNote(true);
  };
  const openLinkedNote = async (ns, path, reportError) => {
    if (ns !== selectedNs) {
      setNotice({ kind: 'error', text: 'Open this link from its own workspace.' });
      return;
    }
    if (path !== currentPath && !await openNote(path, null, true, reportError)) return;
    move();
    setShowTaskBoard(false);
    setPagesViewOpen(false);
    setSidebarVisible(false);
    if (!roomShown) setChatList(false);
    else if (!onePane) {
      setChatList(false);
      chooseLayout(true);
    } else returnToNote();
  };
  openLinkedNoteRef.current = openLinkedNote;
  const workspaceChat = (list) => (
    <ChunkErrorBoundary label="chats" resetKey={selectedNs} onDismiss={list ? () => setChatList(false) : closeRoom}>
      <Suspense fallback={<div className="editor-loading">Loading chats...</div>}>
        <ChatView key={preferenceKey + selectedNs} notesFirst docked listOnly={list} roomOnly={!list}
          ns={selectedNs} namespaces={namespaces} account={isMulti ? userInfo?.username : null}
          serverAlias={appConfig.serverAlias} agentsEnabled={!!appConfig.agents?.enabled}
          onOpenAgents={appConfig.agents?.enabled ? openAgents : null}
          isMobile={isMobile} openChat={roomShown ? room : null}
          canSwitchChat={!list && splitRoom}
          currentNote={splitRoom && besideWhat === 'note' ? currentPath : null} restoreWork={discussion?.restoreWork} workSnapshot={workSnapshot}
          onSelectChat={chat => { move(); showDiscussion(chat, chat && quote ? true : undefined); }}
          chatHome={list && homeShown ? chatHome : null}
          listRefresh={list ? chatListRefresh : null}
          roomControls={!list && {
            refreshChatList,
            returnToNote: currentPath && !splitRoom && !showTaskBoard && !pagesViewShown && returnToNote,
            notePath: currentPath,
            theme: resolvedTheme, toggleTheme,
            layout: canChooseLayout && (
              <button className="chat-btn nf-layout" data-testid={splitRoom ? 'chat-expand' : 'nf-split'}
                aria-label={splitRoom ? 'Expand chat' : 'Beside ' + besideWhat}
                title={splitRoom ? 'Show only the chat, with the chat list on the left'
                  : besideWhat === 'board' ? 'Show chat beside the task board'
                  : besideWhat === 'pages' ? 'Show chat beside Pages'
                  : currentPath ? 'Show chat beside ' + currentPath : 'Pick a note to place the chat beside it'}
                onClick={() => {
                  setChatList(splitRoom);
                  chooseLayout(!splitRoom);
                  if (!canSplit) {
                    setSidebarVisible(true);
                    setNotice({ kind: 'ok', text: PICK_NOTE_NOTICE });
                  }
                }}>
                {splitRoom ? EXPAND_ICON : PIN_SIDE_ICON}
                <span>{splitRoom ? 'Expand chat' : 'Beside ' + besideWhat}</span>
              </button>
            ),
          }}
          quote={quote?.ns === selectedNs && quote.path === currentPath ? quote : null}
          onClearQuote={() => { setQuote(null); if (!roomShown) setChatList(false); }} onOpenNote={openLinkedNoteStable} onDeleteChat={deleteChat}
          onClose={list ? () => { setSidebarVisible(false); setChatList(false); setQuote(null); } : closeRoom} />
      </Suspense>
    </ChunkErrorBoundary>
  );

  return (
    <div className={`app${notesFirst ? ' notes-first' : ''}${!notesFirst && chatsOpen && chatEnabled ? ' app--chats' : ''}`}>
      {agentsOpen && appConfig?.agents?.enabled && selectedNs && <ChunkErrorBoundary label="agents" resetKey={selectedNs} onDismiss={closeAgents}><Suspense fallback={<div className="agent-dialog-loading" role="status">Loading agents...</div>}><Agents key={selectedNs} ns={selectedNs} serverAlias={appConfig?.serverAlias} onClose={closeAgents} onSaved={refreshTree} /></Suspense></ChunkErrorBoundary>}
      {askSelection && appConfig?.agents?.enabled && chatEnabled && <ChunkErrorBoundary label="ask an agent" resetKey={`${askSelection.ns}/${askSelection.path}`} onDismiss={() => setAskSelection(null)}><Suspense fallback={<div className="agent-dialog-loading" role="status">Loading agents...</div>}><AskSelection notesFirst={notesFirst} {...askSelection} onClose={() => setAskSelection(null)} onBeforeAsk={flushPendingSave} onAsked={(chat) => { move(); setAskSelection(null); refreshTree(); if (notesFirst) showDiscussion(chat); else if (chatCanDock) pinChat(chat); else expandChat(chat); }} /></Suspense></ChunkErrorBoundary>}
      {appConfig?.devLoginEnabled && (
        // Small fixed-position warning pill — visible on every
        // authenticated screen but unobtrusive. Hover for the full
        // explanation. Loud enough that a stray production deploy with
        // this flag is impossible to miss; small enough to ignore once
        // you've registered it.
        <div className="dev-login-pill" role="status" aria-label="Dev login backdoor enabled">
          <span className="dev-login-pill-icon" aria-hidden="true">⚠</span>
          <span className="dev-login-pill-label">DEV LOGIN</span>
          <span className="dev-login-pill-tooltip">
            <strong>INSECURE_DEV_LOGIN is enabled.</strong>
            Anyone reaching this server can impersonate any user via{' '}
            <code>/?login=dev</code>. Disable in <code>mdnest.conf</code> before
            sharing this URL.
          </span>
        </div>
      )}
      {notesFirst && currentPath && !showTaskBoard && !pagesViewShown && !pageHandleActive && !askSelection && !quote && !chatInFront && (
        <NoteActions key={selectedNs + '/' + currentPath} editor={editorWrapperRef} preview={previewWrapperRef}
          actions={passageActions} onChoose={(action, passage) => handleContextAction(action, { ...passage, ns: selectedNs, path: currentPath })} />
      )}
      <Sidebar
        workspaceNav={notesFirst && selectedNs ? {
          chats: chatList,
          select: chats => selectWorkspace(chats, true),
          list: chatList && (!isMobile || sidebarVisible) ? workspaceChat(true) : null,
          agents: appConfig.agents?.enabled ? openAgents : null,
          mentions,
        } : null}
        tree={tree}
        treeLoading={treeLoading}
        // Opening a file hands the create-target back to that file's folder,
        // so it tracks where you actually are rather than the last folder
        // you happened to expand.
        onSelect={(p) => { setReturnRoom(null); setPickedFolder(null); setChatsOpen(false); setPagesViewOpen(false); chatRedirectFor.current = `${selectedNs}/${p}`; chatRedirectDock.current = chatDocked || chatMode === 'pinned'; chatRedirectFrom.current = currentPath ? { ns: selectedNs, path: currentPath } : null; openNote(p); }}
        currentPath={currentPath}
        namespaces={namespaces}
        selectedNs={selectedNs}
        onSelectNs={(ns) => { move(); handleSelectNs(ns); }}
        onContextMenu={handleContextMenu}
        onDrop={canWrite('') ? handleTreeDrop : null}
        visible={sidebarVisible}
        onClose={() => { setSidebarVisible(false); if (!roomShown) setQuote(null); }}
        userInfo={userInfo}
        onLogout={handleLogout}
        onAdminPanel={isAdmin && isMulti ? openAdminPanel : null}
        onNewNote={canCreate ? () => askNewItem('note', null) : null}
        onNewTaskList={taskBoardEnabled && canCreate ? () => askNewItem('tasks', null) : null}
        onNewDrawing={excalidrawEnabled && canCreate ? () => askNewItem('drawing', null) : null}
        onNewSlides={marpEnabled && canCreate ? () => doCreateSlides(null) : null}
        createFolderPath={createFolderPath}
        pickedFolder={pickedFolder}
        onPickFolder={pickFolder}
        onNewFolder={canCreate ? () => askNewItem('folder', null) : null}
        onRefreshTree={handleRefresh}
        onBeforeSync={flushPendingSave}
        isAdmin={isAdmin}
        serverVersion={appConfig?.version}
        serverCommit={appConfig?.commit}
        serverBuildTime={appConfig?.buildTime}
        updateAvailableVersion={
          appConfig?.latestRelease &&
          isVersionNewer(appConfig.latestRelease.version, appConfig.version) &&
          appConfig.latestRelease.version !== dismissedReleaseVer
            ? appConfig.latestRelease.version
            : null
        }
        onShowReleaseNotes={() => setShowReleaseNotes(true)}
        onShowFeatures={openFeatures}
        onSettings={openSettings}
        revealNonce={revealNonce}
        revealPath={revealPath}
        // On a phone the stylesheet sizes the drawer; the dragged desktop width
        // squeezed it and pushed the last header button out of reach.
        width={isMobile ? undefined : sidebarWidth}
        onResize={setSidebarWidth}
        pageHandles={pagesEnabled}
        onDropFiles={pagesEnabled ? handleDropFiles : null}
      />
      {homeShown && <main className="nf-home" ref={setChatHome}><ThemeSwitch theme={resolvedTheme} onToggle={toggleTheme} /></main>}
      {splitRoom && <div id="nf-draft-preview" />}
      <div
        className="main"
        hidden={chatInFront}
        style={
          isMobile ? undefined
            : commentsEnabled && showComments && currentPath ? { marginRight: commentWidth }
            : panelShown ? { marginRight: panelWidth }
            : undefined
        }
      >
        <Toolbar
          backToRoom={notesFirst && returnRoom && room && !roomShown && <button className="bar-btn nf-back" data-testid="nf-back" title={returnRoom.work ? 'Back to Work' : 'Back to chat'} aria-label={returnRoom.work ? 'Back to Work' : 'Back to chat'} onClick={() => { move(); showDiscussion({ ...room, openAgents: false }, undefined, returnRoom.work); }}><span aria-hidden="true">←</span><span className="nf-back-label">Back to {returnRoom.work ? 'Work' : 'chat'}</span></button>}
          notesFirst={notesFirst}
          isPhone={isMobile}
          previewActions={currentPath && !showTaskBoard && !pagesViewShown && !pageHandleActive && !excalidrawActive && !marpActive && !largeNote
            && (isMobile ? mobileView === 'preview' : viewMode !== 'editor') ? previewActions : null}
          // A page has its own bar (title, author, date): the toolbar stops
          // naming the note underneath it and offers nothing that acts on it.
          pageActive={pageHandleActive}
          pagesActive={pagesViewShown}
          currentPath={pagesViewShown ? null : currentPath}
          onManageUsers={isAdmin && isMulti ? openAdminPanel : null}
          theme={resolvedTheme}
          onToggleTheme={toggleTheme}
          onToggleSidebar={() => setSidebarVisible((v) => !v)}
          onRevealInTree={() => { setChatList(false); revealInTree(); }}
          onChangePassword={openSettings}
          onShowFeatures={openFeatures}
          // The dialog says so when this server keeps no versions.
          onHistory={currentPath && !pagesViewShown ? () => setHistoryModal({ ns: selectedNs, path: currentPath }) : null}
          onRename={canWriteCurrent && canWrite(noteFolder) && !pagesViewShown ? handleToolbarRename : null}
          onDelete={canWriteCurrent && !pagesViewShown ? handleToolbarDelete : null}
          viewMode={viewMode}
          onViewModeChange={pageHandleActive || pagesViewShown ? null : (mode) => {
            chooseViewMode(mode);
            // Restore editor mode from user preference when switching to editor-only
            if (mode === 'editor') {
              const saved = localStorage.getItem('mdnest_editor_mode') || 'live';
              setEditorMode(saved);
            }
            if (selectedNs && currentPath) {
              restoreScrollPosition(selectedNs, currentPath);
            }
          }}
          editorMode={editorModeForNote}
          marpLocked={!!liveLockReason}
          mobileView={mobileView}
          onMobileViewChange={isMobile && currentPath && !excalidrawActive && !showTaskBoard && !chatsOpen ? (v) => { setMobileView(v); localStorage.setItem('mdnest_mobile_view', v); } : null}
          liveLockReason={liveLockReason}
          basicLockReason={sharedForcesLive ? 'Others are editing this note: it stays in Live so everyone edits the same text' : null}
          onSetBoardActive={taskBoardEnabled && selectedNs ? chooseBoardActive : null}
          onSetChatsActive={chatEnabled && !notesFirst ? setChatsActive : null}
          chatsBackLabel={chatsBackLabel}
          approvalCount={approvalsEnabled ? approvals.length + notices.length : 0}
          onShowApprovals={() => setShowApprovals(true)}
          presence={appConfig?.liveCollab && presenceUsers.length > 1
            ? <PresenceBar users={presenceUsers} currentUserId={userInfo?.id} typingUsers={typingUsers} />
            : null}
          chatsActive={chatsOpen && chatEnabled}
          drawingDoc={isDrawingDoc}
          drawingSource={drawingSource}
          onDrawingSourceChange={setDrawingSource}
          boardActive={showTaskBoard}
          onEditorModeChange={pageHandleActive || pagesViewShown ? null : (mode) => {
            // Locked to Basic: ignore attempts to switch to the Live editor.
            if (liveLockReason && mode === 'live') return;
            move();
            setShowTaskBoard(false);
            setChatsOpen(false);
            if (mode === 'basic' && liveCaretRef.current) {
              editorFlushRef.current?.();
              basicCaretRef.current = liveCaretRef.current();
            }
            setEditorMode(mode);
            localStorage.setItem('mdnest_editor_mode', mode);
            // User explicitly opted back into Live for this file — clear
            // the post-crash banner so we don't leave a stale notice up.
            if (mode === 'live') setLiveCrashedFor(null);
            if (!basicCaretRef.current && selectedNs && currentPath) {
              restoreScrollPosition(selectedNs, currentPath);
            }
          }}
          onRefresh={handleRefresh}
          saveStatus={signInOver || (otherAccount && hasUnsaved) ? 'Not saved' : unsavedView.label}
          commentCount={commentsEnabled ? comments.filter(c => !c.parentId && !c.resolved).length : 0}
          panelButtons={panelButtons}
          onOpenAgents={appConfig?.agents?.enabled && selectedNs ? openAgents : null}
          agentsNamespace={appConfig?.agents?.enabled ? selectedNs : null}
          onToggleComments={!commentsEnabled ? null : () => {
            // A plain toggle: the panel is usable in any view mode (including
            // preview-only, e.g. reviewing Marp slides). Selection-anchored
            // comments and highlights still require the Live editor, but
            // general comments work everywhere, so we no longer force the
            // user out of their current view.
            setShowComments((v) => {
              if (!v) setSidePanel('closed');
              return !v;
            });
          }}
          wsStatus={appConfig?.liveCollab ? liveShown : null}
        />
        {updateAvailable && (
          <div className="update-banner">
            New version available: <strong>v{updateAvailable.current}</strong> → <strong>v{updateAvailable.latest}</strong>
            <button
              onClick={() => {
                // Immediate visual feedback — the new build is heavy
                // (Crepe + Vue + CodeMirror + KaTeX ≈ 340 KB gzipped) and
                // a slow connection / low-memory device can spend several
                // seconds parsing it. Without the disabled + "Refreshing…"
                // state the tab looks frozen and users hit-and-kill it.
                setRefreshing(true);
                // Modern browsers ignore the deprecated `true` arg; call
                // the standard no-arg form.
                window.location.reload();
              }}
              disabled={refreshing}
            >
              {refreshing ? 'Refreshing…' : 'Refresh Now'}
            </button>
          </div>
        )}
        {signInOver && (
          <div className="conflict-banner" role="alert" data-testid="signin-over-banner">
            Your sign-in has expired, and this browser could not keep your unsaved text. Copy it before you sign in again.
            <button onClick={() => copyUnsaved(unsavedText())}>Copy text</button>
            <button onClick={() => { apiLogout(); }}>Sign in</button>
          </div>
        )}
        {otherAccount && (
          <div className="conflict-banner" role="alert" data-testid="other-account-banner">
            This browser is now signed in as {otherAccount}, from another tab. This page has stopped, and nothing you type here is saved.
            {hasUnsaved && ' Copy your text before you reload.'}
            {hasUnsaved && <button onClick={() => copyUnsaved(unsavedText())}>Copy text</button>}
            <button onClick={() => window.location.reload()}>Reload</button>
          </div>
        )}
        {unsavedView.stuck && (
          <div className="conflict-banner" role="alert" data-testid="unsaved-banner">
            Your last changes to {unsavedView.stuck.path.split('/').pop()} were not saved: {stuckReason(unsavedView.stuck.stuck)}.
            <button onClick={() => copyUnsaved(unsavedView.stuck.text)}>Copy text</button>
            <button onClick={() => dropUnsaved(unsavedView.stuck.ns, unsavedView.stuck.path)}>Discard</button>
          </div>
        )}
        {conflictBanner && (
          <div className="conflict-banner floating-notice" role="alert">
            This file was modified by {conflictBanner.username}. Your changes may conflict.
            <button onClick={() => copyUnsaved(content || '')}>Copy text</button>
            <button onClick={handleReloadNote}>Reload</button>
            <button onClick={() => setConflictBanner(null)}>Dismiss</button>
          </div>
        )}
        {mergeNotice && (
          <div className="merge-notice floating-notice" role="status">
            Someone else changed this note while you were typing. Their change and yours are both kept; where you both changed the same line, both versions are there to check.
            <button onClick={() => setMergeNotice(false)}>Dismiss</button>
          </div>
        )}
        {missingNote && missingNote.ns === selectedNs && missingNote.path === currentPath && (
          <div className="conflict-banner" data-testid="missing-note-banner">
            {missingNote.to
              ? `This note is now in ${missingNote.to.ns}: ${missingNote.to.path}${missingNote.by ? `, moved by ${missingNote.by}` : ''}.`
              : missingNote.back ? 'This note is back. Open it again to keep editing.'
                : 'This note is no longer here: it was moved, renamed or deleted, and the server cannot tell where it went. Look for it in the file list.'}
            {unsaved.get(selectedNs, currentPath) && ' Your latest edits were not saved.'}
            {missingNote.to && <button onClick={() => { const { ns, path } = missingNote.to; setMissingNote(null); openNoteIn(ns, path); }}>Open it there</button>}
            <button onClick={() => copyUnsaved(unsaved.get(selectedNs, currentPath)?.text ?? (content || ''))}>Copy text</button>
            {!followedAway && <button onClick={() => setMissingNote(null)}>Dismiss</button>}
          </div>
        )}
        {restoreBanner && restoreBanner.ns === selectedNs && restoreBanner.path === currentPath && (
          <div className="restore-banner floating-notice" role="status">
            {restoreBanner.username} restored {restoreBanner.path.split('/').pop()} to an earlier version
            {restoreBanner.ref ? ` (${restoreBanner.ref.slice(0, 7)})` : ''}.
            {restoreBanner.etag ? ' Your unsaved changes are kept until you reload.' : ' Content has been updated.'}
            {restoreBanner.etag && <button onClick={handleReloadNote}>Reload</button>}
            <button onClick={() => setRestoreBanner(null)}>Dismiss</button>
          </div>
        )}
        {liveCrashedFor && liveCrashedFor === currentPath && (
          <div className="restore-banner">
            Live editor failed to load this file — switched to Basic mode so you can keep working.
            You can try Live again from the toolbar; the crash is usually content-specific.
            <button onClick={() => setLiveCrashedFor(null)}>Dismiss</button>
          </div>
        )}
        <div className="split-view" ref={splitViewRef}>
          {currentPath && !chatsOpen && !showTaskBoard && !pageHandleActive && !pagesViewShown && (
            <HeadingLinks rootRef={splitViewRef} ns={selectedNs} path={currentPath} />
          )}
          {pagesViewShown ? (
            <ChunkErrorBoundary label="pages" resetKey={selectedNs} onDismiss={() => setPagesViewOpen(false)} dismissLabel="Close pages">
            <Suspense fallback={<div className="editor-loading">Loading pages...</div>}>
              <PagesView
                key={`${selectedNs}:${pagesViewTab}`}
                ns={selectedNs}
                inGit={!!appConfig?.pages?.inGit}
                refreshKey={tree}
                initialTab={pagesViewTab}
                onClose={() => { move(); setPagesViewOpen(false); }}
                backLabel={currentPath ? currentPath.split('/').pop() : 'the editor'}
                onOpen={(p) => { setPagesViewOpen(false); setPickedFolder(null); openNote(p); }}
                onReveal={(p) => revealInTree(p)}
                onUpload={uploadPage}
              />
            </Suspense>
            </ChunkErrorBoundary>
          ) : pageHandleActive ? (
            <ChunkErrorBoundary label="the page" resetKey={`${selectedNs}/${currentPath}`}>
            <Suspense fallback={<div className="editor-loading">Loading page...</div>}>
              <PageView ns={selectedNs} path={currentPath} pageId={(/^page:\s*(\S+)/m.exec(content || '') || [])[1] || ''} />
            </Suspense>
            </ChunkErrorBoundary>
          ) : !notesFirst && chatsOpen && chatEnabled ? (
            <ChunkErrorBoundary
              label="chats"
              resetKey="chats"
              onDismiss={() => setChatsOpen(false)}
              dismissLabel="Close chats"
            >
            <Suspense fallback={<div className="editor-loading">Loading chats...</div>}>
              <ChatView
                ns={selectedNs}
                namespaces={namespaces}
                onSelectNs={null}
                account={isMulti ? userInfo?.username : null}
                serverAlias={appConfig?.serverAlias}
                agentsEnabled={!!appConfig?.agents?.enabled}
                onOpenAgents={appConfig?.agents?.enabled ? openAgents : null}
                isMobile={isMobile}
                openChat={openChat}
                onSelectChat={(chat) => { move(); setOpenChat(chat); }}
                onOpenNote={openNoteFromChat}
                onDeleteChat={deleteChat}
                onClose={leaveChats}
                roomAction={chatCanDock && openChat ? {
                  title: `Pin to side panel, next to ${chatsBackLabel}`,
                  label: 'Pin to side panel',
                  testId: 'chat-pin-side',
                  icon: PIN_SIDE_ICON,
                  onClick: () => pinChat(openChat),
                } : null}
              />
            </Suspense>
            </ChunkErrorBoundary>
          ) : chatsOpen && appConfig && !chatEnabled ? (
            <div className="feature-off" role="status" data-testid="chats-off">
              <strong>Chats is turned off on this server.</strong>
              <span>
                Nothing was deleted: {openChat ? 'this chat is' : 'your chats are'} kept and will be back here when Chats is on again.
                {' '}{isMulti ? 'A superadmin' : 'You'} can turn it on from the Features screen.
              </span>
              <button className="modal-btn" onClick={leaveChats}>Back to notes</button>
            </div>
          ) : showTaskBoard && (taskBoardEnabled || boardUnsaved) && selectedNs ? (
            <ChunkErrorBoundary
              label="the task board"
              resetKey={selectedNs}
              onDismiss={() => setShowTaskBoard(false)}
              dismissLabel="Close board"
            >
            <Suspense fallback={<div className="editor-loading">Loading task board...</div>}>
              <TaskBoard
                ns={selectedNs}
                canWriteIn={canWriteIn}
                writableFolder={createFolderPath}
                currentPath={currentPath}
                currentUser={userInfo?.username}
                refreshSignal={boardRefreshNonce}
                onOpenNote={openNoteFromBoard}
                onClose={() => { move(); setShowTaskBoard(false); setBoardMilestone(null); }}
                focusNote={taskListActive ? currentPath : null}
                focusFolder={boardFolder}
                milestoneRoute={boardMilestone}
                onMilestoneRoute={showMilestone}
                onOpenWorkspaceMilestone={(n, id) => { move(); handleSelectNs(n); setBoardMilestone(id); }}
                boardOff={!taskBoardEnabled}
                onUnsaved={setBoardUnsaved}
              />
            </Suspense>
            </ChunkErrorBoundary>
          ) : currentPath ? (
            excalidrawActive ? (
              <div className="excalidraw-wrapper">
                {content === null ? (
                  <div className="editor-loading">Loading drawing…</div>
                ) : (
                  <ChunkErrorBoundary
                    label="the drawing editor"
                    resetKey={`${selectedNs}/${currentPath}`}
                  >
                  <Suspense fallback={<div className="editor-loading">Loading drawing editor…</div>}>
                    <ExcalidrawEditor
                      key={`${selectedNs}/${currentPath}#${drawingReloadKey}`}
                      content={content}
                      docPath={`${selectedNs}/${currentPath}#${drawingReloadKey}`}
                      onChange={canWriteCurrent && !held ? handleContentChange : null}
                      readOnly={!canWriteCurrent || held}
                      libraries={appConfig?.excalidrawLibraries}
                      registerFlush={registerEditorFlush}
                    />
                  </Suspense>
                  </ChunkErrorBoundary>
                )}
              </div>
            ) : (
            <>
              {/* The phone's Edit/Preview switch lives in the toolbar now, as
                  the third option of Basic | Live | Preview. */}
              {/* A shared note keeps its editor mounted (hidden) in preview:
                  the editor is what turns the shared document into markdown,
                  so without it this tab could not save for the room. */}
              {((isMobile ? mobileView === 'editor' : viewMode !== 'preview') || (wantShared && editorModeForNote === 'live')) && (
                <div
                  ref={editorWrapperRef}
                  onContextMenuCapture={handleNoteSelectionMenu}
                  className={`editor-wrapper${mobileView === 'editor' ? ' mobile-active' : ''}`}
                  // For tests and support: whether this note is in its room.
                  data-shared={wantShared ? (sharedBound ? 'bound' : 'apart') : undefined}
                  style={!(isMobile ? mobileView === 'editor' : viewMode !== 'preview')
                    ? { display: 'none' }
                    : (!isMobile && viewMode === 'split' ? { flex: `0 0 ${splitRatio}%` } : undefined)}
                >
                  {content === null ? (
                    <div className="editor-loading">Loading note…</div>
                  ) : editorModeForNote === 'live' && wantShared && !sharedMod ? (
                    <div className="editor-loading">Loading live editor...</div>
                  ) : editorModeForNote === 'live' ? (
                    <EditorErrorBoundary
                      resetKey={`${selectedNs}/${currentPath}`}
                      onError={() => {
                        // Live editor blew up on this file (Milkdown
                        // parse, plugin init, node-view crash, etc.).
                        // Auto-fallback to Basic so the user can still
                        // edit, persist that choice, and remember the
                        // path so the banner can name it.
                        setLiveCrashedFor(currentPath);
                        setEditorMode('basic');
                        try { localStorage.setItem('mdnest_editor_mode', 'basic'); } catch { /* ignore */ }
                      }}
                    >
                      <Suspense fallback={<div className="editor-loading">Loading live editor...</div>}>
                        {/* key forces a fresh editor instance per note, so the
                            undo stack is per-note (no cross-note Cmd+Z) and never
                            contains the moment-the-prop-was-empty (because we only
                            mount once content is a real string). */}
                        <LiveEditor
                            key={wantShared ? `${editorKey}#shared` : editorKey}
                            content={content}
                            collabPlugin={wantShared && sharedMod ? sharedMod.collabPlugin : null}
                            shared={sharedSession}
                            sharedBound={sharedBound}
                            onChange={sharedBound ? handleSharedChange : (canWriteCurrent ? handleContentChange : null)}
                            registerOutsideMerge={registerOutsideMerge}
                            liveCaretRef={liveCaretRef}
                            registerFlush={registerEditorFlush}
                            // Editable at once: before the room is bound the
                            // note saves the normal way. Read-only only
                            // without write permission.
                            readOnly={!canWriteCurrent || held || (sharedSession && sharedDisabled === openNoteKey)}
                            ns={selectedNs}
                            currentPath={currentPath}
                            comments={commentsEnabled ? comments : []}
                            onComment={notesFirst || !commentsEnabled ? null : (sel) => {
                              setPendingCommentSelection(sel);
                              setShowComments(true);
                            }}
                            onGoToReady={(fn) => { goToCommentRef.current = fn; }}
                            onWikiLink={openNote}
                            wikiIndex={wikiIndex}
                            onHighlightClick={!commentsEnabled ? null : (commentId) => {
                              setShowComments(true);
                              if (notesFirst) setSidePanel('closed');
                              setHighlightedCommentId(commentId);
                              if (viewMode === 'preview') chooseViewMode('editor');
                            }}
                          />
                      </Suspense>
                    </EditorErrorBoundary>
                  ) : (
                    <Editor
                      basicCaretRef={basicCaretRef}
                      key={editorKey}
                      content={content}
                      onChange={canWriteCurrent ? handleContentChange : null}
                      currentPath={currentPath}
                      ns={selectedNs}
                      readOnly={!canWriteCurrent || held}
                      onCursorChange={appConfig?.liveCollab ? handleCursorChange : null}
                      onSelectionChange={appConfig?.liveCollab ? handleSelectionChange : null}
                      remoteCursors={appConfig?.liveCollab ? remoteCursors : null}
                    />
                  )}
                </div>
              )}
              {viewMode === 'split' && (
                <div
                  className="split-divider"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    const container = e.target.parentElement;
                    const onMove = (ev) => {
                      const rect = container.getBoundingClientRect();
                      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
                      setSplitRatio(Math.min(80, Math.max(20, pct)));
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
              {(isMobile ? mobileView === 'preview' : viewMode !== 'editor') && (
                <div
                  ref={previewWrapperRef}
                  onContextMenuCapture={handleNoteSelectionMenu}
                  className={`preview-wrapper${mobileView === 'preview' ? ' mobile-active' : ''}`}
                  style={!isMobile && viewMode === 'split' ? { flex: `0 0 ${100 - splitRatio}%` } : undefined}
                >
                  {marpEnabled && isMarpDoc(content) ? (
                    <ChunkErrorBoundary label="the slide renderer" resetKey={`${selectedNs}/${currentPath}`}>
                      <Suspense fallback={<div className="editor-loading">Loading slides…</div>}>
                        <MarpDeck content={content || ''} title={currentPath} scrollPct={viewMode === 'split' && !isMobile ? marpScrollPct : undefined} caret={viewMode === 'split' && !isMobile ? marpCaret : undefined} />
                      </Suspense>
                    </ChunkErrorBoundary>
                  ) : largeNote ? (
                    <div className="empty-state" data-testid="large-note-preview-off">
                      <p>The preview is off for large files. The file is open as plain text in the editor.</p>
                    </div>
                  ) : (
                    <Preview actionsRef={notesFirst ? previewActions : undefined} content={content || ''} currentPath={currentPath} ns={selectedNs} onCheckboxToggle={canWriteCurrent && !held ? handleCheckboxToggle : null} pathIndex={wikiIndex} onWikiLink={openNote} />
                  )}
                </div>
              )}
            </>
            )
          ) : (
            <div className="empty-state">
              {namespaces.length === 0 ? (namespacesLoaded &&
                <EmptyNamespaces
                  reason={namespacesEmptyReason}
                  isAdmin={isAdmin}
                  isMulti={isMulti}
                  userId={userInfo?.id}
                  onRecheck={recheckNamespaces}
                  onManageAccess={mayAdmin ? openAdminPanel : null}
                />
              ) : (
                <div className="empty-start">
                  <p>{canCreate ? 'Select a note or create one to get started.' : 'Select a note to get started.'}</p>
                  <div className="modal-actions">
                    {isMobile && <button type="button" className="modal-btn" onClick={() => setSidebarVisible(true)}>Show notes</button>}
                    {canCreate && <button type="button" className="modal-btn-primary" disabled={!selectedNs} onClick={() => askNewItem('note', null)}>New note</button>}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {showChangePassword && (
        <Settings
          notesFirst={notesFirst}
          onNotesFirst={preferenceKey ? enabled => {
            setPreference({ key: preferenceKey, enabled });
            localStorage.setItem(preferenceKey, enabled ? '1' : '0');
            const url = new URL(location.href);
            url.searchParams.delete('notesFirst');
            history.replaceState(history.state, '', url);
            setSidePanel('closed');
          } : null}
          onClose={() => { move(); setShowChangePassword(false); }}
          userProvider={appConfig?.userProvider}
          themePreference={themePreference}
          resolvedTheme={resolvedTheme}
          onChangeTheme={changeTheme}
          serverDefaultTheme={appConfig?.defaultTheme}
          serverVersion={appConfig?.version}
          canRestart={isSuperAdmin}
          pages={appConfig?.pages}
          agents={appConfig?.agents}
          serverAlias={appConfig?.serverAlias}
          namespace={selectedNs}
          canManagePages={canManagePages}
          onPagesRestored={refreshTree}
        />
      )}
      {shareTarget && (
        <ShareDialog
          namespace={shareTarget.namespace}
          path={shareTarget.path}
          isSuperAdmin={isSuperAdmin}
          onClose={() => setShareTarget(null)}
        />
      )}
      {historyModal && (
        <HistoryModal
          ns={historyModal.ns}
          path={historyModal.path}
          flush={flushPendingSave}
          unsavedHere={() => unsavedHere(historyModal.path)}
          canWrite={canWriteCurrent}
          otherUserNames={(presenceUsers || []).filter(u => u.id !== userInfo?.id).map(u => u.username)}
          onClose={() => setHistoryModal(null)}
          onRestored={(text) => {
            // Restore went through saveNote → backend wrote the file →
            // backend broadcast file-changed back to us. The collab
            // handler (case 'file-changed' above) will refresh content
            // and etag. We also update local state immediately so the
            // editor reflects the restored content without waiting for
            // the round-trip through the websocket.
            dropUnsaved(historyModal.ns, historyModal.path);
            setContent(text);
            setSavedContent(text);
            setHistoryModal(null);
          }}
        />
      )}
      {attributionModal && (
        <AttributionModal
          ns={attributionModal.ns}
          path={attributionModal.path}
          onClose={() => setAttributionModal(null)}
        />
      )}
      {newDeck && (
        <NewDeckModal
          namespace={newDeck.ns}
          dir={newDeck.dir}
          onClose={() => setNewDeck(null)}
          onCreated={async (path) => {
            setNewDeck(null);
            await refreshTree(undefined, { broadcast: true });
            openNote(path);
          }}
        />
      )}
      {nameDialog && (nameDialog.target ? (
        <NameDialog
          title="Rename"
          where={nameDialog.ns + ':/' + nameDialog.target.path.split('/').slice(0, -1).join('/')}
          initial={nameDialog.target.path.split('/').pop()}
          confirmLabel="Rename"
          onSubmit={(name) => renameItem(nameDialog, name)}
          onClose={() => setNameDialog(null)}
        />
      ) : (
        <NameDialog
          title={NEW_ITEMS[nameDialog.item].title}
          what={NEW_ITEMS[nameDialog.item].what}
          where={nameDialog.ns + ':/' + nameDialog.dir}
          placeholder={NEW_ITEMS[nameDialog.item].placeholder}
          confirmLabel={NEW_ITEMS[nameDialog.item].confirm}
          onSubmit={(name) => createItem(nameDialog, name)}
          onClose={() => setNameDialog(null)}
        />
      ))}
      {deleteDialog && (
        <ConfirmDialog
          title={deleteDialog.folder ? 'Delete this folder?' : 'Delete this note?'}
          load={async () => {
            await flushPendingSave();
            return deleteDialog.folder
              ? folderDeleteFacts(deleteDialog.ns, deleteDialog.path)
              : noteDeleteFacts(deleteDialog.ns, deleteDialog.path, unsavedHere(deleteDialog.path));
          }}
          confirmLabel="Delete"
          lostLabel="Delete for good"
          busyLabel="Deleting…"
          danger
          onConfirm={() => deleteItem(deleteDialog)}
          onClose={() => setDeleteDialog(null)}
        />
      )}
      {deletedNotes && (
        <DeletedNotesModal
          ns={deletedNotes.ns}
          folder={deletedNotes.folder}
          canWrite={canWrite}
          onClose={() => setDeletedNotes(null)}
          onRestored={async (path) => {
            // Still on screen as a note that is gone: let go of it, so that it
            // opens as any note does, not as the read-only leftover.
            if (path === currentPath) { setMissingNote(null); setCurrentPath(null); setContent(null); setSavedContent(''); }
            await refreshTree(undefined, { broadcast: true });
            await openNote(path);
            setDeletedNotes(null);
          }}
        />
      )}
      {moveModal && (
        <MoveToModal
          mode={moveModal.mode}
          namespace={moveModal.ns}
          source={moveModal.target}
          destination={moveModal.destination}
          onClose={() => setMoveModal(null)}
          onDone={async ({ mode, fromNs, fromPath, ns, path }) => {
            setMoveModal(null);
            if (mode === 'copy') {
              if (ns === selectedNs) await refreshTree(undefined, { broadcast: true });
              setNotice({ kind: 'ok', text: `Copied to ${ns === fromNs ? '' : ns + ':'}${path}` });
              return;
            }
            unsaved.move(fromNs, fromPath, ns, path);
            moveCommentDrafts(fromNs, fromPath, ns, path);
            // A move: follow anything that pointed at the old place — the open
            // note, and each namespace's remembered last note.
            const follow = (p) => (p === fromPath ? path : (p && p.startsWith(fromPath + '/') ? path + p.substring(fromPath.length) : null));
            const lastFrom = getLastPath(fromNs);
            const lastMoved = follow(lastFrom);
            const openMoved = fromNs === selectedNs ? follow(currentPath) : null;
            if (ns === fromNs) {
              if (lastMoved) setLastPath(fromNs, lastMoved);
              await refreshTree(undefined, { broadcast: true });
              if (openMoved) {
                setCurrentPath(openMoved);
                setHash(selectedNs, openMoved);
              }
              return;
            }
            if (lastMoved) setLastPath(fromNs, null);
            if (openMoved) {
              // The open note now lives in another namespace: go with it.
              setLastPath(ns, openMoved);
              handleSelectNs(ns);
            } else {
              await refreshTree(undefined, { broadcast: true });
            }
            setNotice({ kind: 'ok', text: `Moved to ${ns}:${path}` });
          }}
        />
      )}
      {pasteModal && (
        <PasteModal
          namespace={pasteModal.ns}
          folder={pasteModal.folder}
          onClose={() => setPasteModal(null)}
          onPasted={async (path) => {
            setPasteModal(null);
            await refreshTree(undefined, { broadcast: true });
            openNote(path);
          }}
        />
      )}
      {accessNotice && (!notice || notice.kind === 'ok' || notice.kind === 'info') ? (
        <div className="download-bar info" role="status" data-testid="access-notice">
          <span>{accessNotice.text}</span>
          {accessNotice.action && <button onClick={accessNotice.action.run}>{accessNotice.action.label}</button>}
          <button onClick={() => setAccessNotice(null)} aria-label="Dismiss">✕</button>
        </div>
      ) : notice && (
        <div className={`download-bar ${notice.kind}`} role="status" data-testid="notice-bar">
          <span>{notice.text}</span>
          {notice.cancel && <button onClick={() => { notice.cancel(); }}>Cancel</button>}
          {notice.action && <button onClick={() => notice.action.run()}>{notice.action.label}</button>}
          {notice.kind !== 'running' && <button onClick={() => setNotice(null)} aria-label="Dismiss">✕</button>}
        </div>
      )}
      <ContextMenu
        visible={ctxMenu.visible}
        x={ctxMenu.x}
        y={ctxMenu.y}
        target={ctxMenu.target}
        copiedItem={copiedItem}
        title={ctxMenu.target?.type === 'note-selection' ? 'Selected text' : undefined}
        groups={ctxMenu.target?.type === 'note-selection' ? [[{ action: 'copy-selection', label: 'Copy selection', icon: 'copy' }, ...passageActions]] : undefined}
        onAction={handleContextAction}
        onClose={handleCloseContextMenu}
        canWrite={canWrite}
        isAdmin={isAdmin && isMulti}
        multi={isMulti}
        selectedNs={selectedNs}
        excalidraw={excalidrawEnabled}
        marp={marpEnabled}
        chat={chatEnabled}
        taskBoard={taskBoardEnabled}
      />
      {showApprovals && approvalsEnabled && (
        <ApprovalsPanel
          approvals={approvals}
          notices={notices}
          onDismiss={dismissNotice}
          onClose={() => setShowApprovals(false)}
          onRefresh={refreshApprovals}
          notifyState={notifyState}
          onEnableNotifications={enableNotifications}
        />
      )}
      {showFeatures && (
        <ChunkErrorBoundary label="the Features screen" onDismiss={() => setShowFeatures(false)}>
          <Suspense fallback={null}>
            <FeaturesScreen config={appConfig} canSwitch={isSuperAdmin} onSwitched={applySwitches} onClose={() => { move(); setShowFeatures(false); }} />
          </Suspense>
        </ChunkErrorBoundary>
      )}
      {showReleaseNotes && appConfig?.latestRelease && (
        <ReleaseNotesModal
          release={appConfig.latestRelease}
          runningVersion={appConfig.version}
          onClose={() => setShowReleaseNotes(false)}
          onDismiss={() => {
            const v = appConfig.latestRelease.version;
            localStorage.setItem('mdnest_dismissed_release_version', v);
            setDismissedReleaseVer(v);
            setShowReleaseNotes(false);
          }}
        />
      )}
      {roomShown && (
        <aside className={`nf-room ${splitRoom ? 'nf-split' : isMobile ? 'nf-full' : 'nf-focus'}`}
          style={splitRoom ? { width: roomWidth } : undefined} aria-label="Discussion">
          {splitRoom && <PanelResizeHandle width={roomWidth} minWidth={320}
            maxWidth={maxRoomWidth} onWidthChange={resizePanel} />}
          {workspaceChat(false)}
        </aside>
      )}
      {panelShown && (
        <StickiesPanel
          stickies={stickies}
          onChange={updateStickies}
          onClose={() => { setSidePanel('closed'); setPhoneOutline(null); }}
          onExpand={() => { move(); setSidePanel('board'); }}
          saveState={stickySaveState}
          loadState={stickiesLoad}
          onRetry={loadStickies}
          tab={chatDocked ? 'chat' : pagesDocked ? 'pages' : outlineDocked ? 'outline' : 'stickies'}
          tabs={panelTabs}
          onTab={panelTabs.length > 1 ? setSidePanel : null}
          outline={outlineDocked && (
            <OutlinePanel
              getContainer={getSplitView}
              getScroller={getOutlineScroller}
              onPick={isMobile ? () => setPhoneOutline(null) : undefined}
              refreshKey={`${selectedNs}/${currentPath}|${viewMode}|${editorModeForNote}`}
            />
          )}
          onExpandTab={(t) => {
            // The full view shows the same list: the panel would repeat it.
            if (t === 'pages') { setSidePanel('closed'); setPagesActive(true); }
            else if (dockedChat) expandChat(dockedChat);
            else setChatsActive(true);
          }}
          expandChatInPanel={!dockedChat}
          pages={pagesDocked && (
            <ChunkErrorBoundary label="pages" resetKey={`panel-${selectedNs}`} onDismiss={() => setSidePanel('stickies')} dismissLabel="Show stickies">
            <Suspense fallback={<div className="editor-loading">Loading pages...</div>}>
              <PagesPanel
                key={selectedNs}
                ns={selectedNs}
                inGit={!!appConfig?.pages?.inGit}
                currentPath={pageHandleActive ? currentPath : null}
                refreshKey={tree}
                onOpen={(p) => { setPagesViewOpen(false); setPickedFolder(null); openNote(p); }}
                onReveal={(p) => revealInTree(p)}
                onUpload={uploadPage}
                onFullView={(t) => { setSidePanel('closed'); setPagesActive(true, t); }}
              />
            </Suspense>
            </ChunkErrorBoundary>
          )}
          {...(isMobile ? {} : {
            width: panelWidth,
            minWidth: panelBounds.min,
            maxWidth: panelBounds.max,
            onWidthChange: resizePanel,
          })}
          chat={chatDocked && (
            <ChunkErrorBoundary
              label="chats"
              resetKey="docked-chat"
              onDismiss={() => setSidePanel('stickies')}
              dismissLabel="Show stickies"
            >
            <Suspense fallback={<div className="editor-loading">Loading chats...</div>}>
              <ChatView
                docked
                ns={selectedNs}
                namespaces={namespaces}
                onSelectNs={null}
                account={isMulti ? userInfo?.username : null}
                serverAlias={appConfig?.serverAlias}
                agentsEnabled={!!appConfig?.agents?.enabled}
                onOpenAgents={appConfig?.agents?.enabled ? openAgents : null}
                isMobile={false}
                openChat={dockedChat}
                onSelectChat={selectDockedChat}
                onOpenNote={openNoteIn}
                onDeleteChat={deleteChat}
                onClose={null}
                roomAction={dockedChat ? {
                  title: 'Expand to full screen',
                  testId: 'chat-expand',
                  icon: EXPAND_ICON,
                  onClick: () => expandChat(dockedChat),
                } : null}
              />
            </Suspense>
            </ChunkErrorBoundary>
          )}
        />
      )}
      {sidePanel === 'board' && (
        <StickiesBoard
          stickies={stickies}
          onChange={updateStickies}
          onCollapse={() => { move(); setSidePanel(isMobile ? 'closed' : 'stickies'); }}
          onClose={() => { move(); setSidePanel('closed'); }}
          saveState={stickySaveState}
          loadState={stickiesLoad}
          onRetry={loadStickies}
          isMobile={isMobile}
        />
      )}
      {commentsEnabled && showComments && currentPath && (
        <CommentSidebar
          comments={comments}
          ns={selectedNs}
          currentPath={currentPath}
          onRefresh={refreshComments}
          onClose={() => { setShowComments(false); setPendingCommentSelection(null); }}
          account={account}
          userInfo={userInfo}
          pendingSelection={pendingCommentSelection}
          onSelectionConsumed={() => setPendingCommentSelection(null)}
          onGoTo={(c) => { if (goToCommentRef.current) goToCommentRef.current(c); }}
          highlightedId={highlightedCommentId}
          onHighlightConsumed={() => setHighlightedCommentId(null)}
          width={!isMobile ? commentWidth : undefined}
          onWidthChange={!isMobile ? (w) => { setCommentWidth(w); localStorage.setItem('mdnest_comment_width', String(w)); } : undefined}
        />
      )}
    </div>
  );
}

// isVersionNewer returns true when `a` is a strictly higher semver than `b`.
// Both are bare versions like "3.8.1" (no leading "v"). Missing numeric
// components default to 0 ("3.8" == "3.8.0"). A pre-release suffix
// ("3.11.3-dev", "3.11.3-rc.1") sorts BELOW the same plain release
// ("3.11.3" > "3.11.3-dev"), per semver — so develop's `-dev` builds are
// "ahead of" the last release (no false update banner) but correctly see the
// final release as newer once it ships.
function isVersionNewer(a, b) {
  if (!a || !b) return false;
  const split = (v) => {
    const [rel, pre = ''] = String(v).split('-', 2);
    return { nums: rel.split('.').map((n) => Number(n) || 0), pre };
  };
  const A = split(a), B = split(b);
  for (let i = 0; i < Math.max(A.nums.length, B.nums.length); i++) {
    const x = A.nums[i] || 0, y = B.nums[i] || 0;
    if (x !== y) return x > y;
  }
  if (A.pre === B.pre) return false;     // identical (incl. both plain releases)
  if (!A.pre) return true;               // a is a release, b is a pre-release
  if (!B.pre) return false;              // a is a pre-release, b is a release
  return A.pre > B.pre;                  // both pre-release → lexical
}

export default App;
