import { useState, useEffect, useCallback, useMemo, useRef, useDeferredValue } from 'react';
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  rectIntersection,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { getTasks, patchTask, saveBoard, createTask, getNamespaceUsers, getAllTasks, deleteTask } from '../api';
import { sortTasks, SORT_MODES } from '../task-sort.js';
import { matchesTaskFilters, isOverdue } from '../taskFilters';
import { buildRelationLookup, resolveTask } from '../relations';
import { laneAt, edgeScrollStep } from '../boardLanes';
import { pageGroups, LIST_PAGE } from '../listPage';
import { cardKey, relocateTask, withStableIds } from './cardKey';
import TaskCard from './TaskCard';
import BoardColumn from './BoardColumn';
import BoardColumnsEditor from './BoardColumnsEditor';
import TaskEditor from './TaskEditor';
import MilestonesView from './MilestonesView';
import { milestoneLabel, sortMilestones } from '../milestones';
import { effectiveScope as scopeIn, scopeTasks, workspaceGroups, sameTask } from '../taskScope';
import { newTaskNote } from '../createTarget.js';
import './TaskBoard.css';
import { CloseButton, useEscapeToClose } from './DialogClose.jsx';

// Drop target = the column lane under the pointer (see boardLanes.js), so a
// release below a short column's cards or on the collapsed Done strip still
// lands. Both inputs are read live: column boxes from the DOM rather than
// dnd-kit's cached droppableRects, and the pointer from the browser's own
// events rather than dnd-kit's coordinates — dnd-kit folds the board's scroll
// into its drag offset, so once the board scrolls sideways mid-drag either
// cached value sends the card to the neighbouring column. There are only a
// handful of columns, so measuring them per move is cheap. Outside every lane
// (a gap, the filter bar) fall back to dnd-kit's overlap rule, which is what
// the board always used.
function makeLaneCollision(livePointer) {
  return (args) => {
    const live = args.droppableContainers.map((c) => [c.id, c.node.current?.getBoundingClientRect()]);
    const id = laneAt(livePointer.current || args.pointerCoordinates, live);
    const hit = id != null && args.droppableContainers.find((c) => c.id === id);
    if (hit) return [{ id, data: { droppableContainer: hit, value: 0 } }];
    return rectIntersection(args);
  };
}

// TaskBoard is a namespace-level overlay presenting every markdown task-list
// item in the namespace, either as a flat list (with checkbox toggling) or as
// a kanban board (drag a card between columns). Both views project the same
// data — the notes themselves — so a change in one is reflected in the other.
// focusFolder ({ path, n }) comes from the tree: a folder path shows that
// folder's tasks, '' the whole workspace; `n` makes a repeated pick count.
// canWriteIn(ns, path) says what this person may change. A task is a line in a
// note, so everything about a task asks for THAT note; only the board settings
// and the milestones, one file for the workspace, need the whole workspace.
// writableFolder is where the app would make a new note for them (null: nowhere).
export default function TaskBoard({ ns, canWriteIn, writableFolder = null, onOpenNote, onClose, currentPath, currentUser, refreshSignal, focusNote = null, focusFolder = null, milestoneRoute = null, onMilestoneRoute, onOpenWorkspaceMilestone, boardOff = false, onUnsaved }) {
  const [board, setBoard] = useState(null);
  // Each workspace's own board, on the all-workspaces view (milestones by workspace).
  const [boards, setBoards] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState(() => (typeof milestoneRoute === 'string' ? 'milestones' : localStorage.getItem('mdnest_taskboard_mode') || 'board'));
  const [editingColumns, setEditingColumns] = useState(false);
  const [activeTask, setActiveTask] = useState(null);
  // Mirror of activeTask for the auto-refresh effect, so a background poll can
  // bail out mid-drag without re-subscribing on every drag.
  const activeTaskRef = useRef(null);
  useEffect(() => { activeTaskRef.current = activeTask; }, [activeTask]);
  const [scope, setScope] = useState(() => (focusNote ? 'note' : localStorage.getItem('mdnest_taskboard_scope') || 'workspace'));
  // A task list opened on the board shows its own tasks.
  useEffect(() => { if (focusNote) setScope('note'); }, [focusNote]);
  // The folder picked in the tree; the Folder scope shows it and what is below it.
  const [folder, setFolder] = useState(() => focusFolder?.path || '');
  useEffect(() => {
    if (!focusFolder) return;
    setFolder(focusFolder.path || '');
    const s = focusFolder.path ? 'folder' : 'workspace';
    setScope(s);
    localStorage.setItem('mdnest_taskboard_scope', s);
  }, [focusFolder]);
  // A new workspace has other folders.
  const nsRef = useRef(ns);
  useEffect(() => {
    if (nsRef.current === ns) return;
    nsRef.current = ns;
    setFolder('');
  }, [ns]);
  // Default 'note' deliberately: the board has always shown tasks in the order
  // they appear in your notes, and most boards are small enough that paging
  // never applies. See task-sort.js.
  const [sortMode, setSortMode] = useState(() => localStorage.getItem('mdnest_taskboard_sort') || 'note');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorTask, setEditorTask] = useState(null);
  // Namespace members, to populate the assignee picker. Empty in single mode
  // (endpoint absent) — the editor then falls back to a free-choice list.
  const [nsUsers, setNsUsers] = useState([]);

  // Client-side filters over the loaded tasks. They apply to every scope
  // (workspace / this note) and both views (list / kanban) — filtering happens
  // before the tasks are grouped into columns or notes.
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState([]); // selected tags (OR)
  const [assigneeFilter, setAssigneeFilter] = useState(''); // '' | '@me' | '@unassigned' | <username>
  const [priorityFilter, setPriorityFilter] = useState(''); // '' | high | medium | low
  const [relationFilter, setRelationFilter] = useState(''); // '' | any | depends-on | blocked-by | related-to
  const [dueFilter, setDueFilter] = useState(''); // '' | overdue | today | week | month | has | none
  const [milestoneFilter, setMilestoneFilter] = useState(''); // '' | '@none' | <milestone id>
  // The milestone page on show in the Milestones mode ('' = all milestones); kept in the URL by App.
  const [selectedMilestone, setSelectedMilestone] = useState(milestoneRoute || '');
  useEffect(() => {
    if (typeof milestoneRoute === 'string') {
      setMode('milestones');
      setSelectedMilestone(milestoneRoute);
    } else {
      // Back from the milestones: the view that was there before.
      setMode((m) => (m === 'milestones' ? localStorage.getItem('mdnest_taskboard_mode') || 'board' : m));
    }
  }, [milestoneRoute]);
  // Done tasks are hidden by default so the views focus on active work; a
  // toggle brings them back. (Kanban's Done column is also collapsed by default.)
  const [showDone, setShowDone] = useState(false);
  // The filter bar folds behind a single toggle — expanded on wide screens,
  // collapsed on mobile where horizontal room is scarce.
  const [filtersOpen, setFiltersOpen] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return true;
    return !window.matchMedia('(max-width: 640px)').matches;
  });
  // The header action buttons fold into a ⋯ menu on mobile (see CSS).
  const [actionsOpen, setActionsOpen] = useState(false);

  // The note-scoped view only makes sense with a note open, the folder one with
  // a folder picked; the global view spans every workspace and ignores the
  // current note/namespace for reads. Every mode follows the scope, Milestones
  // included: on a folder or a note it counts the tasks there.
  const effectiveScope = scopeIn(scope, { currentPath, folder });
  const isGlobal = effectiveScope === 'global';
  const canWrite = canWriteIn(ns, '');
  const mayWrite = useCallback((task) => canWriteIn(task.namespace || ns, task.path), [canWriteIn, ns]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } })
  );

  // reload refetches the board. `silent` skips the loading/error UI so a
  // background auto-refresh doesn't flash the spinner or clobber the view.
  const fetchTasks = useCallback((force) => (isGlobal
    ? getAllTasks(force)
    : getTasks(ns, effectiveScope === 'note' ? currentPath : undefined, force)
  ), [ns, effectiveScope, isGlobal, currentPath]);

  // `afterDrop` is the quiet refresh that follows a card move: it is dropped
  // if another drag has started by the time it resolves, because replacing
  // the task list mid-drag re-keys the dragged card and cancels the drag.
  const reload = useCallback(async (opts = {}) => {
    if (!ns && !isGlobal) return;
    if (!opts.silent) setLoading(true);
    if (!opts.silent) setError(null);
    try {
      const data = await fetchTasks(opts.force);
      if (opts.afterDrop && activeTaskRef.current) return;
      setBoard(data.board);
      setBoards(data.boards || null);
      setTasks((cur) => withStableIds(cur, data.tasks || []));
      // A quiet post-drop refresh must not wipe the message a failed move set.
      if (!opts.afterDrop) setError(null);
    } catch (e) {
      if (!opts.silent) setError(e.message || 'Failed to load tasks');
    } finally {
      if (!opts.silent) setLoading(false);
    }
  }, [ns, isGlobal, fetchTasks]);

  useEffect(() => { reload(); }, [reload]);

  // Auto-refresh: keep the board current without a manual refresh. Poll every
  // 20s and refetch the moment the tab regains focus. Both are silent (no
  // spinner), so an in-progress drag or scroll isn't disrupted.
  useEffect(() => {
    const POLL_MS = 20000;
    const silentReload = () => {
      if (activeTaskRef.current) return; // don't disrupt an in-progress drag
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        reload({ silent: true });
      }
    };
    const id = setInterval(silentReload, POLL_MS);
    const onVisible = () => {
      if (activeTaskRef.current) return;
      if (document.visibilityState === 'visible') reload({ silent: true });
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  // Load the namespace's members once per namespace for the assignee picker.
  useEffect(() => {
    let cancelled = false;
    if (!ns) { setNsUsers([]); return undefined; }
    getNamespaceUsers(ns)
      .then((u) => { if (!cancelled) setNsUsers(Array.isArray(u) ? u : []); })
      .catch(() => { if (!cancelled) setNsUsers([]); });
    return () => { cancelled = true; };
  }, [ns]);

  // Toolbar Refresh: reload the board on demand. Skip the initial value so we
  // don't double-load on mount (the effect above already does the first load).
  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) { firstRefresh.current = false; return; }
    reload();
    // Only react to the external refresh signal, not to reload's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const setModePersist = useCallback((m) => {
    setMode(m);
    // The Milestones mode lives in the URL, not in the remembered view.
    if (m !== 'milestones') localStorage.setItem('mdnest_taskboard_mode', m);
    if (onMilestoneRoute) onMilestoneRoute(m === 'milestones' ? '' : null);
    if (m === 'milestones') setSelectedMilestone('');
  }, [onMilestoneRoute]);
  const selectMilestone = useCallback((id) => {
    setSelectedMilestone(id);
    if (onMilestoneRoute) onMilestoneRoute(id);
  }, [onMilestoneRoute]);

  const setScopePersist = useCallback((s) => {
    setScope(s);
    localStorage.setItem('mdnest_taskboard_scope', s);
  }, []);

  // A milestone card of the all-workspaces view opens its page in its own
  // workspace, where its tasks can be followed and edited.
  const openWorkspaceMilestone = useCallback((targetNs, id) => {
    setScopePersist('workspace');
    if (targetNs !== ns && onOpenWorkspaceMilestone) onOpenWorkspaceMilestone(targetNs, id);
    else selectMilestone(id);
  }, [ns, onOpenWorkspaceMilestone, selectMilestone, setScopePersist]);

  // "All workspaces" scans every workspace you can read, which on a large
  // install is the one action here that can take a noticeable moment. Warn
  // before doing it rather than appearing to hang — but let people who know
  // what it costs turn the warning off for good.
  const [confirmGlobal, setConfirmGlobal] = useState(false);
  useEscapeToClose(() => setConfirmGlobal(false), { enabled: confirmGlobal });
  const [dontWarnAgain, setDontWarnAgain] = useState(false);
  const GLOBAL_WARN_KEY = 'mdnest_taskboard_skip_global_warning';
  const chooseGlobalScope = useCallback(() => {
    let skip = false;
    try { skip = localStorage.getItem(GLOBAL_WARN_KEY) === '1'; } catch { /* private mode */ }
    if (skip) { setScopePersist('global'); return; }
    setDontWarnAgain(false);
    setConfirmGlobal(true);
  }, [setScopePersist]);
  const acceptGlobalScope = useCallback(() => {
    if (dontWarnAgain) {
      try { localStorage.setItem(GLOBAL_WARN_KEY, '1'); } catch { /* private mode */ }
    }
    setConfirmGlobal(false);
    setScopePersist('global');
  }, [dontWarnAgain, setScopePersist]);

  // Per-column collapse state, persisted per namespace. null = not yet
  // initialised, so the Done column can be collapsed by default on first show.
  const collapseKey = `mdnest_taskboard_collapsed_${ns}`;
  const [collapsedCols, setCollapsedCols] = useState(() => {
    try {
      const raw = localStorage.getItem(collapseKey);
      return raw ? new Set(JSON.parse(raw)) : null;
    } catch { return null; }
  });
  const toggleCollapse = useCallback((id) => {
    setCollapsedCols((prev) => {
      const next = new Set(prev || []);
      if (next.has(id)) next.delete(id); else next.add(id);
      localStorage.setItem(collapseKey, JSON.stringify([...next]));
      return next;
    });
  }, [collapseKey]);

  // Optimistically replace a task in local state after a successful mutation,
  // keyed by its (still-current) source location.
  const applyUpdated = useCallback((prevKey, updated) => {
    // Keep the card's identity: the server's copy carries no uid.
    setTasks((cur) => cur.map((t) => (cardKey(t) === prevKey ? { ...updated, uid: t.uid } : t)));
  }, []);

  const handleToggle = useCallback(async (task) => {
    const key = cardKey(task);
    try {
      const updated = await patchTask(task.namespace || ns, task.path, {
        line: task.line,
        raw: task.raw,
        checked: !task.checked,
      });
      applyUpdated(key, updated);
    } catch (e) {
      if (e.status === 409) { await reload(); return; }
      setError(e.message);
    }
  }, [ns, applyUpdated, reload]);

  // Toggle a sub-task (step): flip its checkbox line. Optimistic, reconciled
  // from the step ack the backend returns (keeps the step's raw line fresh).
  const handleToggleStep = useCallback(async (task, step) => {
    const key = cardKey(task);
    setTasks((cur) => cur.map((t) => (cardKey(t) === key
      ? { ...t, steps: t.steps.map((s) => (s.line === step.line ? { ...s, checked: !s.checked } : s)) }
      : t)));
    try {
      const res = await patchTask(task.namespace || ns, task.path, { line: step.line, raw: step.raw, checked: !step.checked });
      if (res && res.step) {
        setTasks((cur) => cur.map((t) => (cardKey(t) === key
          ? { ...t, steps: t.steps.map((s) => (s.line === step.line ? { ...s, checked: res.checked, raw: res.raw } : s)) }
          : t)));
      } else {
        await reload();
      }
    } catch (e) {
      if (e.status === 409) { await reload(); return; }
      await reload();
      setError(e.message);
    }
  }, [ns, reload]);

  const openEdit = useCallback((task) => { setEditorTask(task); setEditorOpen(true); }, []);
  const openCreate = useCallback(() => { setEditorTask(null); setEditorOpen(true); }, []);

  // Delete a task: optimistic removal, resync from the server on any error.
  const handleDelete = useCallback(async (task) => {
    const key = cardKey(task);
    setTasks((cur) => cur.filter((t) => cardKey(t) !== key));
    try {
      await deleteTask(task.namespace || ns, task.path, task.line, task.raw);
    } catch (e) {
      setError(e.message);
      await reload();
    }
  }, [ns, reload]);

  // Where the task just created went, with a link to the note: that note can be
  // new, or outside the folder the board shows.
  const [savedIn, setSavedIn] = useState(null);
  useEffect(() => {
    if (!savedIn) return undefined;
    const t = setTimeout(() => setSavedIn(null), 10_000);
    return () => clearTimeout(t);
  }, [savedIn]);
  useEffect(() => { setSavedIn(null); }, [ns]);

  // Create (append) or replace a whole task from the editor's spec.
  const handleEditorSave = useCallback(async (spec, note) => {
    try {
      if (editorTask) {
        await patchTask(editorTask.namespace || ns, editorTask.path, { line: editorTask.line, raw: editorTask.raw, replace: spec });
      } else {
        const made = await createTask(ns, { note: note || undefined, ...spec });
        setSavedIn({ path: made?.path || note });
      }
      setEditorOpen(false);
      await reload();
    } catch (e) {
      if (e.status === 409) { setEditorOpen(false); await reload(); return; }
      // Surface the message in the editor (e.g. blocked close) by rethrowing.
      throw e;
    }
  }, [ns, editorTask, reload]);

  // The task shown in full next to a milestone page, found again in every load
  // so it follows saves and background refreshes, and closes by itself when the
  // task is gone. It is found by its first line (relocateTask), never by its
  // line number alone: a task added above it in the same note shifts it down,
  // and the old line then holds ANOTHER task, which passes the server's stale
  // check, so a save there wrote the form over that other task. `prevRaw` is
  // the first line before our own save, so the panel stays on the task until
  // the reload brings the saved line in.
  const [detailAt, setDetailAt] = useState(null);
  const detailTask = useMemo(() => {
    if (!detailAt) return null;
    return relocateTask(tasks, detailAt)
      || (detailAt.prevRaw != null ? relocateTask(tasks, { ...detailAt, raw: detailAt.prevRaw }) : null);
  }, [tasks, detailAt]);
  // Keep the location current, so the nearest copy of an identical line wins.
  useEffect(() => {
    if (!detailTask || !detailAt) return;
    const settled = detailTask.raw === detailAt.raw;
    if (detailTask.line !== detailAt.line || (settled && detailAt.prevRaw != null)) {
      setDetailAt((d) => (d ? { ...d, line: detailTask.line, prevRaw: settled ? null : d.prevRaw } : d));
    }
  }, [detailTask, detailAt]);
  const detailSeq = useRef(0);
  const openDetail = useCallback((task) => {
    setDetailAt((cur) => (cur && sameTask(detailTask, task) ? null
      : { namespace: task.namespace, path: task.path, line: task.line, raw: task.raw, prevRaw: null, seq: ++detailSeq.current }));
  }, [detailTask]);
  // Another milestone, another mode or another workspace: nothing to follow.
  useEffect(() => { setDetailAt(null); }, [selectedMilestone, mode, ns, effectiveScope]);
  const handleDetailSave = useCallback(async (spec) => {
    const t = detailTask;
    if (!t) return;
    let saved;
    try {
      saved = await patchTask(t.namespace || ns, t.path, { line: t.line, raw: t.raw, replace: spec });
    } catch (e) {
      if (e.status === 409) {
        await reload({ silent: true, force: true });
        throw new Error('This task changed in its note in the meantime. It is reloaded; check it and save again.');
      }
      throw e;
    }
    // The server answers with the task as saved: follow its new first line.
    if (saved && typeof saved.raw === 'string') {
      setDetailAt((d) => (d ? { ...d, line: saved.line || d.line, raw: saved.raw, prevRaw: t.raw } : d));
    }
    await reload({ silent: true });
  }, [ns, detailTask, reload]);

  const handleDragStart = useCallback((event) => {
    setActiveTask(event.active?.data?.current?.task || null);
  }, []);

  // Our own edge auto-scroll (dnd-kit's is off — see edgeScrollStep). While a
  // drag is live the real pointer is tracked from window pointer events, and a
  // frame loop nudges the board when it sits in the edge zone, so holding a
  // card at the edge keeps scrolling toward the off-screen columns.
  const boardRef = useRef(null);
  const livePointer = useRef(null);
  const moveQueue = useRef(Promise.resolve());
  const pendingMoves = useRef(0);
  const laneCollision = useMemo(() => makeLaneCollision(livePointer), []);
  const handleDragStartTracked = useCallback((event) => {
    const e = event.activatorEvent;
    livePointer.current = e && typeof e.clientX === 'number' ? { x: e.clientX, y: e.clientY } : null;
    handleDragStart(event);
  }, [handleDragStart]);
  useEffect(() => {
    if (!activeTask) { livePointer.current = null; return undefined; }
    const onMove = (e) => { livePointer.current = { x: e.clientX, y: e.clientY }; };
    window.addEventListener('pointermove', onMove, true);
    let raf = 0;
    const tick = () => {
      const el = boardRef.current;
      if (el && livePointer.current) {
        const step = edgeScrollStep(livePointer.current.x, el.getBoundingClientRect());
        if (step) el.scrollLeft += step;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      cancelAnimationFrame(raf);
    };
  }, [activeTask]);

  const handleDragEnd = useCallback(async (event) => {
    // Decide the target from where the pointer IS on release, over the columns
    // as they are laid out NOW. dnd-kit only re-evaluates `over` on pointer
    // moves, so after the edge scroll slides the board under a still pointer
    // its `over` names the column that USED to be there.
    const board = boardRef.current;
    const lanes = board
      ? [...board.querySelectorAll('.tb-column[data-column-id]')].map((el) => [el.dataset.columnId, el.getBoundingClientRect()])
      : [];
    const toColumn = laneAt(livePointer.current, lanes) ?? event.over?.id;
    setActiveTask(null);
    const { active } = event;
    const task = active.data?.current?.task;
    if (toColumn == null || !task || task.column === toColumn || !mayWrite(task)) return;
    const key = cardKey(task);
    // Optimistic move so the card lands instantly.
    setTasks((cur) => cur.map((t) => (cardKey(t) === key ? { ...t, column: toColumn } : t)));
    const move = (t) => patchTask(t.namespace || ns, t.path, { line: t.line, raw: t.raw, toColumn });
    // Saves run one at a time, in drop order. Each move rewrites its note, so
    // a save that overlaps the previous one can read the note mid-change and
    // miss again even after retrying. The card has already landed on screen,
    // so queueing costs nothing visible.
    pendingMoves.current += 1;
    moveQueue.current = moveQueue.current.then(async () => {
      try {
        let updated;
        try {
          updated = await move(task);
        } catch (e) {
          if (e.status !== 409) throw e;
          // The note moved under the board. Usually that's the board's own
          // previous drop: a move writes a `status:` line under the task, so
          // every task below it in the same note shifts down one line and the
          // server (rightly) refuses a line number it no longer recognises.
          // Refetch quietly, find the same task, and try once more — the old
          // path did a full reload here, which flashed "Loading tasks…" and
          // threw the move away.
          const data = await fetchTasks(true);
          const fresh = relocateTask(data.tasks || [], task);
          if (!fresh) throw e;
          updated = await move(fresh);
        }
        applyUpdated(key, updated);
      } catch (e) {
        // Revert the optimistic move without the loading flash, and say so —
        // a move that silently snaps back reads as "drag is broken".
        await reload({ silent: true, force: true });
        setError(e.status === 409
          ? 'That task changed in its note before the move was saved. The board is refreshed; drag it again.'
          : e.message);
      } finally {
        pendingMoves.current -= 1;
        // Line numbers below each moved task are stale now; once the last
        // queued move is saved, refresh quietly so the next drag starts from
        // the note as it is.
        if (pendingMoves.current === 0) reload({ silent: true, force: true, afterDrop: true });
      }
    });
  }, [ns, mayWrite, applyUpdated, reload, fetchTasks]);

  const columns = board?.columns || [];

  // What the views show. The folder scope is cut from the workspace's tasks;
  // relations still resolve against every loaded task (a dependency can live
  // outside the folder).
  const scopedTasks = useMemo(() => scopeTasks(tasks, effectiveScope, folder), [tasks, effectiveScope, folder]);
  // The note the New task form starts with; null when they may write nowhere.
  const newNote = useMemo(() => (isGlobal ? null : newTaskNote({
    notes: [effectiveScope === 'note' && currentPath, board?.defaultNote],
    folder: effectiveScope === 'folder' ? folder : '',
    folders: [effectiveScope === 'folder' ? folder : null, writableFolder],
    taskNotes: [currentPath, ...tasks.map((t) => t.path)],
    canWrite: (path) => canWriteIn(ns, path),
  })), [isGlobal, effectiveScope, currentPath, board, folder, writableFolder, tasks, canWriteIn, ns]);
  // Column ids that count as "done" — used to hide finished tasks by default.
  const doneColumnIds = useMemo(
    () => columns.filter((c) => c.done || c.id === 'done').map((c) => c.id),
    [columns],
  );

  // Distinct tags and assignees present in the loaded tasks, for the filter UI.
  // Tags carried only by done tasks are omitted while done tasks are hidden, so
  // the tag list doesn't advertise labels you can't currently see.
  const allTags = useMemo(() => {
    const s = new Set();
    // Tags carried only by done tasks are dropped from the filter (unless the
    // user opts into showing done), regardless of the current view.
    for (const t of scopedTasks) {
      if (!showDone && doneColumnIds.includes(t.column)) continue;
      for (const tag of (t.tags || [])) s.add(tag);
    }
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [scopedTasks, showDone, doneColumnIds]);
  const assigneeChoices = useMemo(() => {
    const s = new Set();
    for (const t of scopedTasks) if (t.assignee) s.add(t.assignee);
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [scopedTasks]);
  const priorityChoices = useMemo(() => {
    const s = new Set();
    for (const t of scopedTasks) if (t.priority) s.add(String(t.priority));
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [scopedTasks]);
  // Relation filtering only makes sense once tasks carry relation metadata
  // (depends-on / blocked-by / related-to); the control stays hidden otherwise.
  const hasAnyRelations = useMemo(
    () => tasks.some((t) => (t.dependsOn?.length || t.blockedBy?.length || t.relatedTo?.length)),
    [tasks],
  );

  // Distinct task titles (for relation pickers) + a title→task index so cards
  // can resolve a relation reference to its current status (best-effort, by
  // title; first match wins across the loaded set).
  const taskTitles = useMemo(() => {
    const s = new Set();
    for (const t of tasks) if (t.text) s.add(t.text);
    return [...s].sort((a, b) => a.localeCompare(b));
  }, [tasks]);

  // Relations are stored by stable ref; resolve by ref first, then fall back to
  // title so notes written before the switch still light up.
  const relationLookup = useMemo(
    () => buildRelationLookup(tasks.map((t) => ({ ref: t.ref, title: t.text, task: t }))),
    [tasks],
  );
  // Identity-stable on purpose. The lookup itself is rebuilt whenever `tasks`
  // changes — it has to be, it resolves against them — but this function is
  // handed to every (memoised) card, so tying its identity to the lookup meant
  // that ticking one checkbox re-rendered every card on the board. Reading the
  // latest lookup through a ref keeps the behaviour current while the identity
  // stays put.
  const relationLookupRef = useRef(relationLookup);
  relationLookupRef.current = relationLookup;
  const resolveRelation = useCallback((value) => resolveTask(relationLookupRef.current, value), []);
  // Blocked = waits on an open task (depends-on / blocked-by), as on the cards.
  const isBlocked = useCallback((t) => [...(t.dependsOn || []), ...(t.blockedBy || [])].some((ref) => {
    const r = resolveTask(relationLookupRef.current, ref);
    return r && !r.checked;
  }), []);
  // {ref, title} pairs so the relations editor can search/pick a task by its
  // stable ref or its title, then store the ref (comma-free, rename-proof).
  const taskRefs = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const t of tasks) {
      if (t.ref && t.text && !seen.has(t.ref)) { seen.add(t.ref); out.push({ ref: t.ref, title: t.text }); }
    }
    return out.sort((a, b) => a.ref.localeCompare(b.ref));
  }, [tasks]);

  const toggleTag = useCallback((tag) => {
    setTagFilter((cur) => (cur.includes(tag) ? cur.filter((t) => t !== tag) : [...cur, tag]));
  }, []);

  // Milestones come with the board (.mdnest/board.json); a task names one by id.
  const milestones = useMemo(() => board?.milestones || [], [board]);
  const showMilestoneFilter = milestones.length > 0 || scopedTasks.some((t) => t.milestone);
  // Identity-stable for the memoised cards, like resolveRelation above.
  const milestonesRef = useRef(milestones);
  milestonesRef.current = milestones;
  const milestoneTitle = useCallback((id) => milestoneLabel(milestonesRef.current, id), []);

  const activeFilterCount =
    (search.trim() !== '' ? 1 : 0) +
    (tagFilter.length > 0 ? 1 : 0) +
    (assigneeFilter !== '' ? 1 : 0) +
    (priorityFilter !== '' ? 1 : 0) +
    (relationFilter !== '' ? 1 : 0) +
    (dueFilter !== '' ? 1 : 0) +
    (milestoneFilter !== '' ? 1 : 0) +
    (showDone && mode === 'list' ? 1 : 0);
  const filtersActive = activeFilterCount > 0;
  const clearFilters = useCallback(() => {
    setSearch(''); setTagFilter([]); setAssigneeFilter(''); setPriorityFilter(''); setRelationFilter(''); setDueFilter(''); setMilestoneFilter(''); setShowDone(false);
  }, []);

  // Hiding done tasks only applies to the flat list — the kanban board keeps
  // them in the (collapsed-by-default) Done column so a card dragged there
  // doesn't silently vanish.
  const effectiveShowDone = mode === 'board' ? true : showDone;

  // Tasks after filters — every downstream view derives from this.
  // Filtering scans every task in the namespace, and a big project has tens of
  // thousands. Driving it straight off `search` re-ran the scan and re-rendered
  // every card on each keystroke — measured at ~456ms per key with ~12k tasks,
  // which makes the box feel broken. The input stays controlled by `search` so
  // typing is instant; the expensive pass follows the deferred value, so React
  // can drop superseded work while you are still typing.
  const deferredSearch = useDeferredValue(search);
  const filteredTasks = useMemo(
    () => scopedTasks.filter((t) => matchesTaskFilters(t, {
      search: deferredSearch, tags: tagFilter, assignee: assigneeFilter, priority: priorityFilter,
      relation: relationFilter, due: dueFilter, milestone: milestoneFilter, showDone: effectiveShowDone, doneColumns: doneColumnIds, currentUser,
    })),
    [scopedTasks, deferredSearch, tagFilter, assigneeFilter, priorityFilter, relationFilter, dueFilter, milestoneFilter, effectiveShowDone, doneColumnIds, currentUser],
  );

  // First time a board is shown (no stored collapse state), collapse the Done
  // column by default — it's usually the least-consulted.
  useEffect(() => {
    if (collapsedCols !== null || columns.length === 0) return;
    const done = new Set(columns.filter((c) => c.done || c.id === 'done').map((c) => c.id));
    setCollapsedCols(done);
    localStorage.setItem(collapseKey, JSON.stringify([...done]));
  }, [columns, collapsedCols, collapseKey]);

  // Ordering matters more than it looks: a column paints a page at a time, so
  // the sort decides which cards are on the first page.
  const orderedTasks = useMemo(() => sortTasks(filteredTasks, sortMode), [filteredTasks, sortMode]);

  const tasksByColumn = useMemo(() => {
    const map = {};
    for (const c of columns) map[c.id] = [];
    for (const t of orderedTasks) {
      (map[t.column] || (map[t.column] = [])).push(t);
    }
    return map;
  }, [columns, orderedTasks]);

  const tasksByNote = useMemo(() => {
    const groups = new Map();
    for (const t of orderedTasks) {
      // Global view can hold the same note path in two namespaces, so key the
      // group by namespace + path and label it with the namespace.
      const key = t.namespace ? `${t.namespace}\u0000${t.path}` : t.path;
      if (!groups.has(key)) groups.set(key, { ns: t.namespace || '', path: t.path, items: [] });
      groups.get(key).items.push(t);
    }
    return [...groups.values()].sort((a, b) => (a.ns + a.path).localeCompare(b.ns + b.path));
  }, [orderedTasks]);

  // The List view paints a page at a time, like the Kanban columns (see
  // listPage.js). Back to one page when the workspace or scope changes.
  const [listShown, setListShown] = useState(LIST_PAGE);
  useEffect(() => { setListShown(LIST_PAGE); }, [ns, effectiveScope, folder]);
  const listPage = useMemo(() => pageGroups(tasksByNote, listShown), [tasksByNote, listShown]);

  return (
    <div className="tb-panel" role="region" aria-label="Task board">
      <div className="tb-header">
        <div className="tb-header-left">
          {/* The way out, first thing in the header.
              The board replaces the editor pane, and onClose existed but was
              never rendered — so once you were on the board the only exit was
              the toolbar's Basic/Live pair, which says nothing about the board
              and reads as an editor setting. Naming the note you came from
              makes it obvious what the button does and where it lands. */}
          {onClose && (
            <button type="button" className="tb-back" onClick={onClose}
              title={currentPath ? `Back to ${currentPath}` : 'Close the board'}>
              <span aria-hidden="true">&#8592;</span>
              {currentPath
                ? <span className="tb-back-label">{currentPath.split('/').pop()}</span>
                : <span className="tb-back-label">Close board</span>}
            </button>
          )}
          <div className="tb-mode-toggle">
            <button className={mode === 'list' ? 'active' : ''} onClick={() => setModePersist('list')}>List</button>
            <button className={mode === 'board' ? 'active' : ''} onClick={() => setModePersist('board')}>Kanban</button>
            <button className={mode === 'milestones' ? 'active' : ''} onClick={() => setModePersist('milestones')}>Milestones</button>
          </div>
          <div className="tb-mode-toggle tb-scope-toggle">
            <button className={effectiveScope === 'workspace' ? 'active' : ''} onClick={() => setScopePersist('workspace')} title="All notes in this workspace">Workspace</button>
            {folder && (
              <button className={`tb-scope-folder${effectiveScope === 'folder' ? ' active' : ''}`} onClick={() => setScopePersist('folder')}
                title={`Notes in ${folder} and its sub-folders`}>📁 {folder.split('/').pop()}</button>
            )}
            {currentPath && (
              <button className={effectiveScope === 'note' ? 'active' : ''} onClick={() => setScopePersist('note')} title="Only the current note">This note</button>
            )}
            <button className={effectiveScope === 'global' ? 'active' : ''} onClick={chooseGlobalScope} title="Tasks across every workspace you can access">All workspaces</button>
          </div>
        </div>
        <div className="tb-header-right">
          <button
            type="button"
            className="tb-actions-toggle"
            onClick={() => setActionsOpen((v) => !v)}
            aria-expanded={actionsOpen}
            aria-label="Board options"
            title="Board options"
          >
            {/* Sliders, not ⋯: on a phone the app bar already has a ⋯ menu
                right above this one, and two identical glyphs read as one. */}
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>
          </button>
          <div className={`tb-actions${actionsOpen ? ' open' : ''}`}>
            {newNote && (
              <button className="tb-btn" onClick={() => { setActionsOpen(false); openCreate(); }} title="New task">+ New task</button>
            )}
            <button className="tb-btn" onClick={() => { setActionsOpen(false); reload({ force: true }); }} title="Re-scan every note now">&#8635;<span className="tb-btn-label"> Rescan</span></button>
            {canWrite && !isGlobal && (
              <button className="tb-btn" onClick={() => { setActionsOpen(false); setEditingColumns(true); }} title="Columns and the default note for new tasks">Board settings</button>
            )}
          </div>
        </div>
      </div>

      {!loading && scopedTasks.length > 0 && mode !== 'milestones' && (
        <div className={`tb-filters${filtersOpen ? ' open' : ''}`}>
          <button
            type="button"
            className="tb-filters-toggle"
            onClick={() => setFiltersOpen((v) => !v)}
            aria-expanded={filtersOpen}
            title={filtersOpen ? 'Hide filters' : 'Show filters'}
          >
            {filtersOpen ? '\u25BE' : '\u25B8'} Filters{!filtersOpen && activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </button>
          {filtersOpen && (
            <div className="tb-filters-body">
              <input
                className="tb-filter-search"
                value={search}
                placeholder="Filter by text…"
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                className="tb-filter-assignee"
                value={assigneeFilter}
                onChange={(e) => setAssigneeFilter(e.target.value)}
                title="Filter by assignee"
              >
                <option value="">All assignees</option>
                {currentUser && <option value="@me">Me ({currentUser})</option>}
                <option value="@unassigned">Unassigned</option>
                {assigneeChoices.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
              {priorityChoices.length > 0 && (
                <select
                  className="tb-filter-priority"
                  value={priorityFilter}
                  onChange={(e) => setPriorityFilter(e.target.value)}
                  title="Filter by priority"
                >
                  <option value="">Any priority</option>
                  {priorityChoices.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              )}
              {hasAnyRelations && (
                <select
                  className="tb-filter-priority"
                  value={relationFilter}
                  onChange={(e) => setRelationFilter(e.target.value)}
                  title="Filter by relations"
                >
                  <option value="">Any relations</option>
                  <option value="any">Has relations</option>
                  <option value="depends-on">Has depends-on</option>
                  <option value="blocked-by">Has blocked-by</option>
                  <option value="related-to">Has related-to</option>
                </select>
              )}
              <select
                className="tb-filter-priority"
                value={dueFilter}
                onChange={(e) => setDueFilter(e.target.value)}
                title="Filter by due date"
              >
                <option value="">Any due date</option>
                <option value="overdue">Overdue</option>
                <option value="today">Due today</option>
                <option value="week">Due in 7 days</option>
                <option value="month">Due in 30 days</option>
                <option value="has">Has a due date</option>
                <option value="none">No due date</option>
              </select>
              {showMilestoneFilter && (
                <select
                  className="tb-filter-priority tb-filter-milestone"
                  value={milestoneFilter}
                  onChange={(e) => setMilestoneFilter(e.target.value)}
                  title="Filter by milestone"
                  aria-label="Milestone"
                >
                  <option value="">Any milestone</option>
                  <option value="@none">No milestone</option>
                  {sortMilestones(milestones).map((m) => (
                    <option key={m.id} value={m.id}>{m.closed ? `${m.title} (closed)` : m.title}</option>
                  ))}
                  {milestoneFilter && milestoneFilter !== '@none' && !milestones.some((m) => m.id === milestoneFilter) && (
                    <option value={milestoneFilter}>{milestoneFilter}</option>
                  )}
                </select>
              )}
              <select
                className="tb-filter-priority tb-filter-sort"
                value={sortMode}
                onChange={(e) => {
                  setSortMode(e.target.value);
                  try { localStorage.setItem('mdnest_taskboard_sort', e.target.value); } catch { /* private mode */ }
                }}
                title="Card order. On a large board this decides which cards are on the first page of a column."
                aria-label="Sort order"
              >
                {SORT_MODES.map((m) => (
                  <option key={m.id} value={m.id}>{`Sort: ${m.label}`}</option>
                ))}
              </select>
              <label className="tb-filter-showdone" title="Include tasks in Done columns (list view)">
                <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} disabled={mode === 'board'} />
                Show done
              </label>
              {allTags.length > 0 && (
                <div className="tb-filter-tags">
                  {allTags.map((tag) => (
                    <button
                      key={tag}
                      type="button"
                      className={`tb-filter-tag${tagFilter.includes(tag) ? ' active' : ''}`}
                      onClick={() => toggleTag(tag)}
                      title={`Filter by tag: ${tag}`}
                    >
                      {tag}
                    </button>
                  ))}
                </div>
              )}
              {filtersActive && (
                <button type="button" className="tb-filter-clear" onClick={clearFilters}>Clear</button>
              )}
            </div>
          )}
        </div>
      )}

      {error && <div className="tb-error">{error}</div>}
      <div role="status">
        {savedIn && (
          <div className="tb-saved">
            Task saved in <button type="button" className="tb-link-btn" onClick={() => onOpenNote(savedIn.path)}>{savedIn.path}</button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="tb-loading">Loading tasks…</div>
      ) : error && !board ? (
        // Nothing was loaded, so "no tasks" would be a guess: the error says it.
        null
      ) : mode === 'milestones' ? (
        <div className={`tb-ms-split${detailTask ? ' with-detail' : ''}`}>
          <MilestonesView
            milestones={milestones}
            tasks={scopedTasks}
            columns={columns}
            doneColumns={doneColumnIds}
            isBlocked={isBlocked}
            canWrite={canWrite}
            selected={selectedMilestone}
            onSelect={selectMilestone}
            onSave={async (next) => {
              const saved = await saveBoard(ns, { ...board, milestones: next });
              setBoard(saved);
            }}
            onShowOnBoard={(id) => { setMilestoneFilter(id); setFiltersOpen(true); setModePersist('board'); }}
            onOpenTask={openDetail}
            isSelectedTask={(t) => sameTask(t, detailTask)}
            onOpenNote={onOpenNote}
            scope={effectiveScope}
            scopeHint={effectiveScope === 'folder' ? `Counting the tasks in 📁 ${folder}` : effectiveScope === 'note' ? `Counting the tasks in ${currentPath}` : ''}
            groups={isGlobal ? workspaceGroups(boards, tasks) : null}
            onOpenWorkspaceMilestone={openWorkspaceMilestone}
            boardOff={boardOff}
            onUnsaved={onUnsaved}
          />
          {detailTask && (
            <div className="tb-ms-detail">
              <TaskEditor
                // Per opening, not per line: a line shift must not reset the form.
                key={detailAt.seq}
                inline
                readOnly={!mayWrite(detailTask)}
                board={board}
                task={detailTask}
                defaultNote={detailTask.path}
                defaultColumn={detailTask.column}
                currentUser={currentUser}
                users={nsUsers}
                tagSuggestions={allTags}
                taskTitles={taskTitles}
                taskRefs={taskRefs}
                onSave={handleDetailSave}
                onCancel={() => setDetailAt(null)}
                onOpenNote={onOpenNote}
                boardOff={boardOff}
                onUnsaved={onUnsaved}
              />
            </div>
          )}
        </div>
      ) : scopedTasks.length === 0 && effectiveScope === 'note' ? (
        <div className="tb-empty">
          No tasks in this note yet.
          {canWriteIn(ns, currentPath) && <> <button type="button" className="tb-link-btn" onClick={openCreate}>Add the first task</button></>}
        </div>
      ) : scopedTasks.length === 0 && effectiveScope === 'folder' ? (
        <div className="tb-empty">No tasks in 📁 {folder} or its sub-folders.</div>
      ) : scopedTasks.length === 0 ? (
        <div className="tb-empty">
          No tasks yet.{newNote && <> Press <strong>+ New task</strong>, or type <code>- [ ]</code> in a note.</>}
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="tb-empty">No tasks match the current filters. <button type="button" className="tb-link-btn" onClick={clearFilters}>Clear filters</button></div>
      ) : mode === 'board' ? (
        <DndContext
          sensors={sensors}
          collisionDetection={laneCollision}
          // dnd-kit's auto-scroll paired the board with the SOURCE column's
          // box, so the moment the pointer left the starting column it counted
          // as "at the edge" and slid the board sideways — the card then
          // landed in whichever column moved under the pointer. Replaced by
          // the edge scroll above, which measures the board itself.
          autoScroll={false}
          onDragStart={handleDragStartTracked}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveTask(null)}
        >
          <div className="tb-board" ref={boardRef}>
            {columns.map((col) => (
              <BoardColumn
                key={col.id}
                column={col}
                tasks={tasksByColumn[col.id] || []}
                mayWrite={mayWrite}
                onOpen={onOpenNote}
                onToggleStep={handleToggleStep}
                onEdit={openEdit}
                resolve={resolveRelation}
                milestoneTitle={milestoneTitle}
                onDelete={handleDelete}
                collapsed={!!collapsedCols && collapsedCols.has(col.id)}
                onToggleCollapse={() => toggleCollapse(col.id)}
              />
            ))}
          </div>
          <DragOverlay>
            {activeTask ? (
              <div className="tb-card dragging-overlay">
                <div className="tb-card-text">{activeTask.text || '(empty)'}</div>
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      ) : (
        <div className="tb-list">
          {listPage.shown.map(({ ns: groupNs, path: notePath, items }) => (
            <div className="tb-list-group" key={`${groupNs}\u0000${notePath}`}>
              {isGlobal ? (
                <div className="tb-list-note tb-list-note-static" title={`${groupNs}/${notePath}`}>
                  <span className="tb-ns">🗂 {groupNs}</span> {notePath}
                </div>
              ) : (
                <button className="tb-list-note" onClick={() => onOpenNote(notePath)} title={`Open ${notePath}`}>
                  {notePath}
                </button>
              )}
              <ul className="tb-list-items">
                {items.map((t) => (
                  <li key={cardKey(t)} className={t.checked ? 'checked' : ''}>
                    <label>
                      <input
                        type="checkbox"
                        checked={t.checked}
                        disabled={!mayWrite(t)}
                        onChange={() => handleToggle(t)}
                      />
                      <span className="tb-list-text">{t.text || <em>(empty)</em>}</span>
                    </label>
                    <span className="tb-list-meta">
                      {t.due && <span className={`tb-due${isOverdue(t) ? ' overdue' : ''}`} title="Due date">📅 {t.due}{isOverdue(t) ? ' overdue' : ''}</span>}
                      {t.assignee && <span className="tb-chip" title="Assignee">👤 {t.assignee}</span>}
                      <span className="tb-chip" title="Column">{columns.find((c) => c.id === t.column)?.title || t.column}</span>
                    </span>
                    {mayWrite(t) && (
                      <span className="tb-list-actions">
                        <button type="button" className="tb-list-btn" onClick={() => openEdit(t)} title="Edit task" aria-label="Edit task">✎</button>
                        <button type="button" className="tb-list-btn danger" title="Delete task" aria-label="Delete task"
                          onClick={() => { if (confirm(`Delete task “${t.text || '(empty)'}”? This removes it from ${t.path}.`)) handleDelete(t); }}>🗑</button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {listPage.hidden > 0 && (
            <button type="button" className="tb-column-more" onClick={() => setListShown((n) => n + LIST_PAGE)}>
              Show {Math.min(LIST_PAGE, listPage.hidden)} more
              <span> · {listPage.hidden} hidden</span>
            </button>
          )}
        </div>
      )}

      {confirmGlobal && (
        <div className="tb-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="tb-global-title">
          <div className="tb-modal">
            <CloseButton corner onClick={() => setConfirmGlobal(false)} />
            <h3 id="tb-global-title">Search every workspace?</h3>
            <p className="tb-modal-body">
              This reads every note in every workspace you have access to. On a
              large install it can take a few seconds the first time — after
              that it is fast until your notes change.
            </p>
            <label className="tb-modal-check">
              <input
                type="checkbox"
                checked={dontWarnAgain}
                onChange={(e) => setDontWarnAgain(e.target.checked)}
              />
              <span>Don&rsquo;t show this again</span>
            </label>
            <div className="tb-modal-actions">
              <button type="button" className="tb-btn" onClick={() => setConfirmGlobal(false)}>Cancel</button>
              <button type="button" className="tb-btn primary" onClick={acceptGlobalScope}>Search all workspaces</button>
            </div>
          </div>
        </div>
      )}

      {editingColumns && (
        <BoardColumnsEditor
          board={board}
          boardOff={boardOff}
          onUnsaved={onUnsaved}
          onCancel={() => setEditingColumns(false)}
          onSave={async (next) => {
            // A failure is shown in the window (BoardColumnsEditor), not here:
            // the board's own message is behind it.
            const saved = await saveBoard(ns, next);
            setBoard(saved);
            setEditingColumns(false);
            await reload();
          }}
        />
      )}
      {editorOpen && (
        <TaskEditor
          board={board}
          task={editorTask}
          defaultNote={editorTask ? editorTask.path : newNote}
          defaultColumn={editorTask ? editorTask.column : ''}
          notePaths={[...new Set(tasks.map((t) => t.path))].filter((path) => canWriteIn(ns, path))}
          currentUser={currentUser}
          users={nsUsers}
          tagSuggestions={allTags}
          taskTitles={taskTitles}
          taskRefs={taskRefs}
          onSave={handleEditorSave}
          boardOff={boardOff}
          onUnsaved={onUnsaved}
          onCancel={() => setEditorOpen(false)}
        />
      )}
    </div>
  );
}
