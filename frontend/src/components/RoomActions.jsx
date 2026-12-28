import { useMemo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getTree, request, saveChatWork, changeChatQueue } from '../api.js';
import { sessionWork } from '../sessionWork.js';
import Popup from './Popup.jsx';
import { completeMention, formatChatTime, mentionQuery, mentionsName, queueMarks, roomSources, workingLine } from '../chat.js';
import { NO_GRAMMAR_ASSIST } from '../noGrammarAssist.js';
import AgentDenIcon from './AgentDenIcon.jsx';

async function post({ ns, path }, body) {
  const endpoint = body.action ? 'chat/decision' : 'agents/guide';
  const response = await request(`/${endpoint}?${new URLSearchParams({ ns, path })}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  // A proxy error or a route that is gone answers without JSON.
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.error) throw new Error(result.error || 'Request failed. Try again.');
  return result;
}

// Drop a pending preview or agent catalogue when the selection changes.
function useLoad(load, deps) {
  const [state, set] = useState({});
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let live = true;
    set({});
    load().then(data => { if (live) set({ data }); })
      .catch(error => { if (live) set({ error: error.message }); });
    return () => { live = false; };
  }, [...deps, attempt]);
  return { ...state, retry: () => retry(n => n + 1) };
}

function LoadStatus({ result }) {
  if (result.data) return null;
  return result.error ? <div role="alert" className="chat-error">{result.error}{' '}
    <button className="chat-btn" onClick={result.retry}>Retry</button></div> : <span role="status">Checking…</span>;
}

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const live = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  async function submit(run, done) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await run();
      if (live.current) done(result);
    } catch (e) {
      if (live.current) setError(e.message);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return { busy, error, submit, clear: () => setError('') };
}

export function Discussion({ chat, quote, onCancel, onPosted }) {
  const [text, setText] = useState('');
  const preview = useLoad(() => post(chat, { action: 'preview', source: quote }), []);
  const { busy, error, submit } = useSubmit();
  const send = () => submit(() => post(chat, {
    action: 'discuss', source: quote, token: preview.data.token, text,
  }), () => { onCancel(); onPosted(); });
  return <div className="nf-card" data-testid="nf-quote">
    <strong>Share with {chat.title || chat.path}</strong>
    <LoadStatus result={preview} />
    {preview.data && <span>{preview.data.audience}</span>}
    <blockquote><b>{quote.ns}/{quote.path}</b>{quote.text}</blockquote>
    <textarea {...NO_GRAMMAR_ASSIST} aria-label="Question" placeholder="Ask about this passage" value={text}
      disabled={busy} onChange={e => setText(e.target.value)} />
    {error && <div role="alert" className="chat-error">{error} <button className="chat-btn" disabled={busy} onClick={preview.retry}>Check again</button></div>}
    <div className="nf-buttons">
      <button className="chat-btn" disabled={busy} onClick={onCancel}>Cancel</button>
      <button className="chat-btn chat-btn-primary" data-testid="nf-discuss" disabled={busy || !preview.data?.token || !text.trim()} onClick={send}>Send to team</button>
    </div>
  </div>;
}

function treeChoices(root) {
  const folders = [''], notes = [];
  function visit(node) {
    for (const item of node.children || []) {
      if (item.type === 'folder' || item.type === 'directory') {
        folders.push(item.path);
        visit(item);
      } else if (/\.md$/i.test(item.path)) notes.push(item.path);
    }
  }
  visit(root);
  return { folders, notes };
}

function SourcePicker({ chat, paths, setPaths, tree, busy, limit = 16 }) {
  return <>
    <label>Sources
      <select className="chat-input" value="" disabled={busy || paths.length >= limit} onChange={e => setPaths([...paths, e.target.value])}>
        <option value="" disabled>Add a note…</option>
        {tree.data?.notes.filter(p => p !== chat.path && !paths.includes(p)).map(p => <option key={p}>{p}</option>)}
      </select>
    </label>
    <LoadStatus result={tree} />
    {paths.map(path => <div key={path}>{path}{' '}
      <button className="chat-btn" disabled={busy} aria-label={`Remove ${path}`} onClick={() => setPaths(paths.filter(p => p !== path))}>×</button>
    </div>)}
  </>;
}

// Only the room-authorized catalogue can turn a mention into a model call.
function GuideMenu({ chat, onPick, onClose, input, onOpenDen }) {
  const result = useLoad(() => post(chat, {}), [chat.ns, chat.path]);
  const [index, setIndex] = useState(0);
  const options = result.data?.agents || [];
  const active = options[index] || options[0];
  const menu = useRef(null);
  // With no agent to offer, say where one comes from: Agent Den for people
  // who may create one there, an admin for everyone else.
  const empty = !!result.data && !options.length;
  const den = useLoad(() => (empty && onOpenDen ? request(`/agents?ns=${encodeURIComponent(chat.ns)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)) : Promise.resolve(null)), [empty, chat.ns]);
  useEffect(() => {
    menu.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  useEffect(() => {
    const el = input.current;
    const key = e => {
      if (e.isComposing || e.shiftKey) return;
      if (e.key === 'Escape') onClose();
      else if (e.key === 'Enter') { if (active) onPick(active); }
      else if (options.length && ['ArrowDown', 'ArrowUp'].includes(e.key)) {
        setIndex((index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    el.addEventListener('keydown', key);
    return () => el.removeEventListener('keydown', key);
  });
  return <div className="nf-mentions">
    <header><strong>Workspace agents</strong><button type="button" className="chat-btn" onClick={onClose}>Cancel</button></header>
    <LoadStatus result={result} />
    {empty && <span className="nf-guide-empty">No workspace agents are available in this chat.{' '}
      {den.data?.canManage
        ? <>Create one in <button type="button" className="chat-link-btn" onClick={() => { onClose(); onOpenDen(); }}>Agent Den</button>.</>
        : den.data || !onOpenDen ? 'Ask a workspace admin to create one in Agent Den.' : null}
    </span>}
    <div role="listbox" id="nf-guides" aria-label="Workspace agents" ref={menu}>
      {options.map(a => <button type="button" role="option" aria-selected={active === a} key={a.id} onClick={() => onPick(a)}>
        <AgentDenIcon /><span><b>@{a.name}</b><small>{a.scope} · {a.runner} · Read only</small></span>
      </button>)}
    </div>
  </div>;
}

function GuideSources({ chat, paths, setPaths, selected, busy }) {
  const tree = useLoad(() => getTree(chat.ns).then(treeChoices), [chat.ns]);
  return <>
    <strong>@{selected.name} · Read only</strong>
    <SourcePicker limit={6} {...{ chat, paths, setPaths, tree, busy }} />
    <div className="nf-info">Asking sends recent messages and approved sources to the configured model. Everyone in this chat can see the question and answer.</div>
  </>;
}

export function NoteIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h6" />
  </svg>;
}

export function RoomComposer({ chat, onOpenDen, writers = [], readersOpen = false, agentsEnabled, mentionNames = [], sessions = {}, workspaceAgents = [], draft, setDraft, onPosted, onEdit }) {
  const [guideOpen, setGuideOpen] = useState(false);
  const [selected, select] = useState(null);
  const [paths, setPaths] = useState([]);
  const { busy, error, submit, clear } = useSubmit();
  const input = useRef(null);
  // A typed @ is plain chat text. Only the Ask button loads the model catalogue.
  const [caret, setCaret] = useState(null);
  const [index, setIndex] = useState(0);
  const query = caret === null || selected || guideOpen ? null : mentionQuery(draft, caret);
  const names = query === null ? [] : mentionNames.filter(n => n.toLowerCase().startsWith(query.toLowerCase())).slice(0, 6);
  const active = names[index] || names[0];
  const mentionedAgent = useMemo(() => draft.includes('@')
    && workspaceAgents.find(a => mentionsName(draft, a.handle, false)), [workspaceAgents, draft]);
  const completedCaret = useRef(null);
  const list = useRef(null);
  // Restore the insertion point before the next keystroke, even mid-sentence.
  useLayoutEffect(() => {
    if (completedCaret.current === null) return;
    input.current.setSelectionRange(completedCaret.current, completedCaret.current);
    completedCaret.current = null;
  }, [draft]);
  useLayoutEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  function track(el) {
    setCaret(el.selectionStart === el.selectionEnd ? el.selectionStart : null);
    setIndex(0);
  }
  function complete(name) {
    const result = completeMention(draft, caret, name);
    completedCaret.current = result.caret;
    setDraft(result.text);
    setCaret(null);
    input.current.focus();
  }
  function reset() {
    clear();
    select(null);
    setGuideOpen(false);
    setCaret(null);
    setPaths([]);
  }
  function cancel() {
    reset();
    input.current?.focus();
  }
  function pick(agent) {
    setGuideOpen(false);
    select(agent);
    input.current.focus();
  }
  // The box is never disabled while a message is on its way: a disabled box
  // loses the cursor, and the next message typed is lost. What is typed
  // meanwhile stays. The cursor goes back to the box here, after the Send
  // button, and not when the answer comes: by then it may be in the note.
  const send = () => {
    if (busy) return;
    input.current.focus();
    submit(() => post(chat, selected
      ? { id: selected.id, text: draft, sources: paths.map(path => ({ ns: chat.ns, path })) }
      : { action: 'message', text: draft }), () => {
      setDraft(now => (now.startsWith(draft) ? now.slice(draft.length) : now));
      reset();
      onPosted();
    });
  };
  return <fieldset className="nf-card nf-composer">
    {guideOpen && <GuideMenu chat={chat} input={input} onPick={pick} onClose={cancel} onOpenDen={onOpenDen} />}
    {selected && <GuideSources {...{ chat, paths, setPaths, selected, busy }} />}
    {active && <div className="chat-suggest" ref={list} role="listbox" id="nf-names" aria-label="Mention someone">
      {names.map((name, i) => {
        const kind = Object.hasOwn(sessions, name) ? 'Session'
          : workspaceAgents.some(a => a.handle === name) ? 'Workspace' : name === 'all' ? 'Everyone'
          : writers.includes(name) ? 'In chat' : readersOpen ? 'In workspace' : 'Member';
        return <button type="button" tabIndex={-1} key={name} id={'nf-name-' + i} role="option"
          className="chat-suggest-item" aria-selected={name === active}
          onMouseDown={e => e.preventDefault()} onClick={() => complete(name)}>
          @{name} <small>{kind}</small>
        </button>;
      })}
      {readersOpen && names.some(n => !writers.includes(n) && !Object.hasOwn(sessions, n) && n !== 'all' && !workspaceAgents.some(a => a.handle === n))
        && <span className="chat-suggest-note">Someone without access to this chat will not see the mention.</span>}
      <span className="chat-suggest-hint">Tab to complete</span>
    </div>}
    <textarea {...NO_GRAMMAR_ASSIST} ref={input} rows={1} aria-label="Message" value={draft}
      aria-controls={guideOpen ? 'nf-guides' : active ? 'nf-names' : undefined} aria-autocomplete="list"
      aria-activedescendant={active ? 'nf-name-' + names.indexOf(active) : undefined}
      placeholder={selected ? 'Ask a question or request a revision' : 'Message or @mention someone'}
      onChange={e => { setDraft(e.target.value); track(e.target); }}
      onSelect={e => {
        // A delayed selection event after Escape must not reopen the list.
        if (caret !== null && (e.target.selectionStart !== caret || e.target.selectionEnd !== caret)) track(e.target);
      }} onBlur={() => setCaret(null)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || selected || guideOpen) return;
        if (active && (e.key === 'Tab' || e.key === 'Enter')) {
          e.preventDefault();
          complete(active);
        } else if (active && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
          e.preventDefault();
          setIndex((names.indexOf(active) + (e.key === 'ArrowDown' ? 1 : -1) + names.length) % names.length);
        } else if (active && e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setCaret(null);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          if (draft.trim()) send();
        }
      }} />
    {mentionedAgent && !guideOpen && !selected && !active && <small className="nf-info">
      Send posts to the chat. Use Ask agent for a reply from {mentionedAgent.handle}.
    </small>}
    {busy && <span role="status">{selected ? 'Waiting for the agent…' : 'Sending…'}</span>}
    {error && <div className="chat-error" role="alert">{error}</div>}
    <div className="nf-buttons">
      {selected ? <>
        <button className="chat-btn" disabled={busy} onClick={cancel}>Cancel</button>
        <button className="chat-btn chat-btn-primary" data-testid="nf-guide-send" disabled={busy || !draft.trim()} onClick={send}>Ask {selected.name}</button>
      </> : <>
        <button className="chat-btn chat-btn-primary" data-testid="nf-message" disabled={busy || !draft.trim() || guideOpen} onClick={send}>Send</button>
        {agentsEnabled && <button className="chat-btn" data-testid="nf-ask" disabled={busy} aria-label="Ask an agent" aria-expanded={guideOpen}
          onClick={() => {
            if (guideOpen) return cancel();
            clear();
            setGuideOpen(true);
            input.current.focus();
          }}><AgentDenIcon size={16} />Ask agent</button>}
        <button className="chat-btn" disabled={busy} title="Write text together in this chat, then save it as a note" onClick={() => onEdit(draft)}><NoteIcon />New draft</button>
      </>}
    </div>
  </fieldset>;
}

// Work: what came out of the chat and what it starts from, in a popup over it.
// It stays mounted while closed, so the tab, the scroll position and the typed
// text are kept.
const WORK_TABS = [['now', 'Now'], ['queue', 'Queue'], ['outcomes', 'Outcomes'], ['inputs', 'Inputs']];
const WORK_EMPTY = {
  outcomes: ['No outcomes yet', 'Finished results belong here: a decision, a file or a link. A message that starts with “Work outcome:” is listed too.'],
  inputs: ['No inputs yet', 'Notes and links the work starts from belong here. Post one in the chat and it is listed.'],
};

// One saved text of Work (the goal, or where things stand) with its editor.
// The unfinished edit lives in SessionWork, so closing Work does not lose it.
function WorkText({ chat, set, value, was, name, placeholder, hint, max, rows, canEdit, edit, onEdit, onSaved, refresh, children }) {
  const { busy, error, submit, clear } = useSubmit();
  const editing = edit != null;
  const save = text => submit(async () => {
    try {
      return await saveChatWork(chat.ns, chat.path, set, text, edit.stale ? was : edit.was);
    } catch (e) {
      if (e.status !== 409) throw e;
      // Somebody saved another text meanwhile. Show it; saving again replaces it.
      await refresh();
      onEdit({ ...edit, stale: true });
      return null;
    }
  }, work => { if (work) { onSaved(work); onEdit(null); } });
  if (!editing) return <>
    {value ? <p className="nf-work-text">{value}</p> : <p className="nf-work-hint">{hint}</p>}
    {children}
    {canEdit && <button className="chat-btn" onClick={() => onEdit({ text: value, was })}>{value ? 'Edit' : 'Write'} {name}</button>}
  </>;
  return <form className="nf-work-edit" onSubmit={e => { e.preventDefault(); save(edit.text.trim()); }}>
    {edit.stale && <div className="nf-work-stale" role="alert">
      <b>Somebody changed this while you were writing. It now says:</b>
      <p className="nf-work-text">{value || '(nothing)'}</p>
      <button type="button" className="chat-btn" onClick={() => onEdit(null)}>Keep theirs</button>
    </div>}
    <textarea {...NO_GRAMMAR_ASSIST} className="chat-input" aria-label={name[0].toUpperCase() + name.slice(1)} autoFocus rows={rows} maxLength={max}
      placeholder={placeholder} value={edit.text} disabled={busy}
      onChange={e => onEdit({ ...edit, text: e.target.value })} />
    {error && <div className="chat-error" role="alert">{error}</div>}
    <div className="nf-buttons">
      <button type="button" className="chat-btn" disabled={busy} onClick={() => { clear(); onEdit(null); }}>Cancel</button>
      <button className="chat-btn chat-btn-primary" disabled={busy || edit.text.trim() === value}>{edit.stale ? 'Replace it' : 'Save'}</button>
    </div>
  </form>;
}

// The mark under a message that is, or was, in an agent's queue.
export function QueueMark({ queue, id }) {
  const { waiting, taken } = queueMarks(queue, id);
  if (!waiting.length && !taken.length) return null;
  return <div className="nf-queue-mark" data-testid="nf-queue-mark">
    {waiting.map(name => <span key={'w' + name}>In {name}’s queue</span>)}
    {taken.map(t => <span key={'t' + t.for}>{t.for}{t.via && ` (via ${t.via})`} took this up</span>)}
  </div>;
}

function QueueList({ chat, queue, messages, canEdit, onChanged, onMessage }) {
  const { busy, error, submit } = useSubmit();
  const change = (...args) => submit(() => changeChatQueue(chat.ns, chat.path, ...args), onChanged);
  const waiting = queue?.waiting || [];
  // An agent that left may still have messages nobody took up.
  const names = [...new Set([...(queue?.agents || []), ...waiting.map(item => item.for)])];
  if (!names.length) return <div className="nf-work-empty"><strong>Nothing is waiting</strong>
    <span>A message that names an agent waits here until the agent takes it up. This works for agents that joined with “mdnest chat join”.</span></div>;
  return <>
    {error && <div className="chat-error" role="alert">{error}</div>}
    {names.map(name => {
      const items = waiting.filter(item => item.for === name)
        .map(item => messages.find(m => m.id === item.id)).filter(Boolean);
      return <section key={name} aria-label={`Queue of ${name}`}>
        <h4>For {name}</h4>
        {!items.length && <p className="nf-work-hint">Nothing is waiting.</p>}
        {items.map(m => <article key={m.id}>
          <p className="nf-queue-text">{m.text}</p>
          <small>{m.author} · {formatChatTime(m.time)}</small>
          <div className="nf-buttons">
            <button className="chat-btn" onClick={() => onMessage(m.n)}>View message</button>
            {canEdit && <button className="chat-btn" disabled={busy} title="The message stays in the chat"
              onClick={() => change('unqueue', name, m.id)}>Remove</button>}
          </div>
        </article>)}
        {canEdit && queue.agents.includes(name) && <button className="chat-link-btn" disabled={busy}
          title={`Use this when ${name} is gone. New messages wait again when it joins again.`} onClick={() => change('leave', name)}>Stop queueing for {name}</button>}
      </section>;
    })}
  </>;
}

export function SessionWork({ work, onWork, refresh, working, account, canEdit, chat, messages, canPost, onPosted, onOpenNote, onJump, onClose, open, returnTo, currentNote, restore, workSnapshot }) {
  const { outcomes, links, drafts } = useMemo(() => sessionWork(messages, chat.ns), [messages, chat.ns]);
  const [tab, setTab] = useState(restore?.tab || 'now');
  const [text, setText] = useState(restore?.text || '');
  const [edits, setEdits] = useState(restore?.edits || {});
  const [openError, setOpenError] = useState('');
  const list = useRef(null);
  const scrolled = useRef(restore?.scrollTop || 0);
  // Taken when the chat leaves the screen, also with Work closed: what was
  // typed in it must be there again.
  useImperativeHandle(workSnapshot, () => () => ({ open, tab, text, edits, scrollTop: scrolled.current }), [open, tab, text, edits]);
  useLayoutEffect(() => {
    if (open) list.current.scrollTop = scrolled.current;
  }, [open]);
  const { busy, error, submit } = useSubmit();
  if (!open) return null;

  const pickTab = next => { scrolled.current = 0; list.current.scrollTop = 0; setTab(next); };
  async function visit(path) {
    setOpenError('');
    if (await onOpenNote(chat.ns, path, setOpenError)) onClose();
  }
  const inputs = tab === 'inputs';
  const outcomesTab = tab === 'outcomes';
  const items = inputs ? links : outcomesTab ? outcomes : [];
  const counts = { queue: work.queue?.waiting.length || 0, outcomes: outcomes.length, inputs: links.length };
  const people = workingLine(working, account, '')?.title;
  const texts = set => ({ chat, set, canEdit, refresh, onSaved: onWork,
    edit: edits[set], onEdit: edit => setEdits(all => ({ ...all, [set]: edit })) });
  const record = value => submit(() => post(chat, { action: 'message', text: value }), () => {
    if (value.startsWith('Work outcome:')) setText('');
    onPosted();
  });
  function discard(item) {
    if (window.confirm('Post a discard in this chat? The original message will stay visible.')) {
      record('Work discarded: ' + (item.href || (item.path ? '[[' + item.path + ']]' : item.title)));
    }
  }
  return <Popup title="Work" className="nf-work" onClose={onClose} returnTo={returnTo}>
    <section className="nf-work-goal" aria-label="Goal">
      <h3>Goal</h3>
      <WorkText {...texts('goal')} value={work.goal || ''} name="goal" max={300} rows={2}
        placeholder="One or two sentences" hint="What this chat is for, in one or two sentences." />
    </section>
    <nav aria-label="Work views">
      {WORK_TABS.map(([key, name]) => <button key={key} aria-pressed={tab === key} onClick={() => pickTab(key)}>
        {name}{key in counts && <> <b>{counts[key]}</b></>}</button>)}
    </nav>
    {openError && <div className="nf-link-error" role="alert">
      <span>{openError}</span>
      <button className="chat-btn" aria-label="Dismiss error" onClick={() => setOpenError('')}>×</button>
    </div>}
    <div ref={list} className={inputs ? 'nf-work-items nf-references' : 'nf-work-items'}
      onScroll={e => { scrolled.current = e.currentTarget.scrollTop; }}>
      {tab === 'now' && <>
        <section aria-label="Where things stand">
          <h4>Where things stand</h4>
          <WorkText {...texts('now')} value={work.now?.text || ''} was={work.now?.at || ''} name="where things stand" max={2000} rows={7}
            placeholder="What is decided, what is being done, what is blocked"
            hint="A few sentences belong here: what is decided, what is being done and what is blocked.">
            {work.now && <small>{[work.now.by, work.now.at && formatChatTime(work.now.at),
              work.now.since === 1 ? '1 message since' : work.now.since + ' messages since'].filter(Boolean).join(' · ')}</small>}
          </WorkText>
        </section>
        <section aria-label="Agents"><h4>What agents are doing</h4>
          <p className={people ? 'nf-work-text' : 'nf-work-hint'}>{people || 'No agent is in this chat right now.'}</p></section>
      </>}
      {tab === 'queue' && <QueueList chat={chat} queue={work.queue} messages={messages} canEdit={canEdit} onChanged={onWork} onMessage={onJump} />}
      {(inputs || outcomesTab) && !items.length && <div className="nf-work-empty"><strong>{WORK_EMPTY[tab][0]}</strong><p>{WORK_EMPTY[tab][1]}</p></div>}
      {items.map(item => <article key={item.key}>
        {inputs && item.path ? <NoteIcon /> : <small>{item.host || (item.path ? 'Note' : 'Outcome')}</small>}
        {item.href ? <a href={item.href} target="_blank" rel="noopener noreferrer">{item.title} ↗</a>
          : item.path ? <button className="nf-work-note" aria-current={item.path === currentNote ? 'page' : undefined}
            onClick={() => visit(item.path)}>{item.path}</button>
          : <strong>{item.title}</strong>}
        <footer><button onClick={() => onJump(item.n)}>View message · {item.author}</button>
          {!inputs && canPost && <button disabled={busy} onClick={() => discard(item)}>Discard</button>}</footer>
      </article>)}
      {outcomesTab && !!drafts.length && <section><h4>Drafts</h4>
        {drafts.map(d => <button className="nf-work-note" key={d.n} onClick={() => onJump(d.n)}>{d.title}</button>)}
      </section>}
    </div>
    {error && <div className="chat-error" role="alert">{error}</div>}
    {outcomesTab && canPost && <form onSubmit={e => {
      e.preventDefault();
      if (text.trim()) record('Work outcome: ' + text.trim());
    }}>
      <label>Share an outcome<input className="chat-input" {...NO_GRAMMAR_ASSIST} value={text} disabled={busy}
        placeholder="Result, URL or [[note.md]]" onChange={e => setText(e.target.value)} /></label>
      <button className="chat-btn chat-btn-primary" disabled={!text.trim() || busy}>Post outcome</button>
    </form>}
  </Popup>;
}

// Each forward step consumes only the preceding server receipt. Editing the
// content discards the draft receipt, changing the target discards review.
// After creation the only remaining write is posting the saved link.
export function DecisionEditor({ chat, initial, onClose, onPosted, onOpenNote, renderPreview }) {
  const tree = useLoad(() => getTree(chat.ns).then(treeChoices), []);
  // The server appends a source list to posted revisions. Split it back
  // out for editing, without deleting a user-authored Sources section.
  const [text, setText] = useState(() => initial.meta?.decisionDraft
    ? initial.text.replace(/\n\n## Sources\n(?:\n- \[\[[^\n]+\]\])+$/, '')
    : initial.text);
  const [paths, setPaths] = useState(() => roomSources(initial.text, chat.ns));
  const [folder, setFolder] = useState('');
  const [name, setName] = useState('');
  const [draft, setDraft] = useState(null);
  const [review, setReview] = useState(null);
  const [saved, setSaved] = useState(null);
  const { busy, submit, error, clear } = useSubmit();
  const filename = name.trim().replace(/\.md$/i, '');
  const destination = (folder ? folder + '/' : '') + filename + '.md';
  const content = { text, sources: paths.map(path => ({ ns: chat.ns, path })) };
  const record = () => submit(() => post(chat, { action: 'draft', ...content }), result => {
    setDraft(result);
    onPosted();
  });
  const check = () => submit(() => post(chat, { action: 'review', ...content, destination, token: draft.token }), setReview);
  const save = () => submit(() => post(chat, { action: 'save', ...content, destination, token: review.token }), setSaved);
  const share = () => submit(() => post(chat, { action: 'share', destination: saved.path, token: saved.token }), () => {
    onPosted();
    onClose();
  });
  const preview = draft && renderPreview && document.getElementById('nf-draft-preview');
  return <fieldset className="nf-card nf-decision" disabled={busy}>
    {preview && createPortal(<section aria-label="Decision preview">
      <header><strong>{saved ? saved.path : 'Chat draft'}</strong><span>{saved ? 'Saved' : 'Only in this chat'}</span></header>
      <article>
        {renderPreview(text)}
        {paths.length > 0 && <><h2>Sources</h2><ul>{paths.map(path => <li key={path}>{path}</li>)}</ul></>}
      </article>
    </section>, preview)}
    <h3>{saved ? 'Note created' : review ? 'Review save' : draft ? 'New Markdown note' : 'Chat draft'}</h3>
    {!saved && !review && !draft && <p className="nf-draft-help">A draft is text you write together in this chat. Post it here so others can read and revise it, and save it as a note when it is ready.</p>}
    {saved ? <>
      <div className="nf-info" role="status">Saved in {chat.ns}. Link not posted.</div>
      <button className="chat-btn" onClick={() => onOpenNote(chat.ns, saved.path)}>{saved.path}</button>
      <p>Share the link with {chat.title || chat.path}? The chat's messages stay out of the note.</p>
    </> : !draft ? <>
      <textarea autoFocus {...NO_GRAMMAR_ASSIST} aria-label="Markdown draft" value={text} onChange={e => setText(e.target.value)} />
      <SourcePicker {...{ chat, paths, setPaths, tree }} />
      <div className="nf-info">Everyone in this chat will see this draft and its sources. No file is created yet.</div>
    </> : <>
      {review ? <div className="nf-info">
        <strong>{chat.ns}/{destination}</strong><br />Readers · {review.audience}
        <p>Only this draft and its sources will be saved.</p>
      </div> : <>
        <label>Destination folder
          <select className="chat-input" value={folder} onChange={e => setFolder(e.target.value)}>
            {tree.data?.folders.map(p => <option key={p} value={p}>{chat.ns}/{p}</option>)}
          </select>
        </label>
        <LoadStatus result={tree} />
        <label>File name
          <input className="chat-input" aria-label="File name" value={name} placeholder="Decision.md" onChange={e => setName(e.target.value)} />
        </label>
      </>}
      <strong>Sources</strong>
      {paths.length ? paths.map(path => <span key={path}>{path}</span>) : 'None'}
      {preview ? <details><summary>View Markdown</summary><pre>{text}</pre></details>
        : <><strong>Markdown</strong><pre>{text}</pre></>}
    </>}
    {error && <div className="chat-error" role="alert">{error}</div>}
    {busy && <span role="status">Working…</span>}
    <div className="nf-buttons">
      {saved ? <>
        <button className="chat-btn" onClick={onClose}>Skip</button>
        <button className="chat-btn chat-btn-primary" data-testid="nf-share" onClick={share}>{error ? 'Retry sharing' : 'Share link'}</button>
      </> : <>
        <button className="chat-btn" onClick={onClose}>Cancel</button>
        {draft && <button className="chat-btn" onClick={() => {
          clear();
          if (review) setReview(null); else setDraft(null);
        }}>{review ? 'Back' : 'Edit draft'}</button>}
        {review ? <button className="chat-btn chat-btn-primary" data-testid="nf-save" onClick={save}>{error ? 'Retry save' : 'Create note'}</button>
          : draft ? <button className="chat-btn chat-btn-primary" data-testid="nf-review" disabled={!tree.data || !filename || /[/\\]/.test(filename)} onClick={check}>Review save</button>
          : <button className="chat-btn chat-btn-primary" data-testid="nf-draft" disabled={!text.trim()} onClick={record}>Post draft to chat</button>}
      </>}
    </div>
  </fieldset>;
}
