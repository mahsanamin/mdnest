import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getTree, request } from '../api.js';
import { roomSources } from '../chat.js';
import { NO_GRAMMAR_ASSIST } from '../noGrammarAssist.js';
import AgentDenIcon from './AgentDenIcon.jsx';

async function post({ ns, path }, body) {
  const endpoint = body.action ? 'chat/decision' : 'agents/guide';
  const response = await request(`/${endpoint}?${new URLSearchParams({ ns, path })}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const result = await response.json();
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

function SourcePicker({ chat, paths, setPaths, tree, limit = 16 }) {
  return <>
    <label>Sources
      <select className="chat-input" value="" disabled={paths.length >= limit} onChange={e => setPaths([...paths, e.target.value])}>
        <option value="" disabled>Add a note…</option>
        {tree.data?.notes.filter(p => p !== chat.path && !paths.includes(p)).map(p => <option key={p}>{p}</option>)}
      </select>
    </label>
    <LoadStatus result={tree} />
    {paths.map(path => <div key={path}>{path}{' '}
      <button className="chat-btn" aria-label={`Remove ${path}`} onClick={() => setPaths(paths.filter(p => p !== path))}>×</button>
    </div>)}
  </>;
}

// Use the same room-scoped catalogue as the composer. Choosing someone
// only prepares a question. Sending still requires an explicit click.
export function RoomAgentChoices({ chat, onChoose }) {
  const result = useLoad(() => post(chat, {}), [chat.ns, chat.path]);
  return <>
    <p className="chat-agent-hint">Choose a read-only agent. Review your question and sources before sending.</p>
    <LoadStatus result={result} />
    {result.data && !result.data.agents?.length && <p className="chat-agent-hint">No read-only agent is available for this room.</p>}
    {result.data?.agents?.map(agent => (
      <div key={agent.id} className="chat-den-agent">
        <strong>@{agent.name}</strong>
        <button type="button" className="chat-btn" onClick={() => onChoose(agent)}>Ask {agent.name}</button>
      </div>
    ))}
  </>;
}

function GuidePicker({ chat, paths, setPaths, selected, onSelect, requestedAgent, onAgentReady }) {
  const result = useLoad(() => post(chat, {}), []);
  const tree = useLoad(() => getTree(chat.ns).then(treeChoices), []);
  useEffect(() => {
    if (!result.data || !requestedAgent) return;
    onSelect(result.data.agents?.find(agent => agent.id === requestedAgent.id) || null);
    onAgentReady(null);
  }, [requestedAgent, onAgentReady, result.data, onSelect]);
  return <>
    <strong>Available for this room</strong>
    <LoadStatus result={result} />
    {result.data && !result.data.agents?.length && <span>No agent is available. Cancel to reply to people instead.</span>}
    {result.data?.agents?.map(agent => <label key={agent.id} className="nf-guide">
      <input type="radio" name="guide" checked={selected?.id === agent.id} onChange={() => onSelect(agent)} />
      <span><b>{agent.name}</b> · Read only<br />{agent.scope}<br />Runner · {agent.runner}</span>
    </label>)}
    <SourcePicker limit={6} {...{ chat, paths, setPaths, tree }} />
    <div className="nf-info">Asking sends recent messages and approved sources to the configured model. The question and answer appear in this room.</div>
  </>;
}

export function RoomComposer({ chat, agentsEnabled, requestedAgent, onAgentReady, draft, setDraft, onPosted, onEdit }) {
  const [asking, setAsking] = useState(false);
  const [selected, select] = useState(null);
  const [paths, setPaths] = useState([]);
  const { busy, error, submit, clear } = useSubmit();
  const input = useRef(null);
  useEffect(() => {
    if (!requestedAgent || busy) return;
    setAsking(true);
    select(null);
    input.current?.focus();
  }, [requestedAgent, busy]);
  function toggleAsk() {
    clear();
    select(null);
    onAgentReady?.(null);
    setAsking(!asking);
  }
  const send = () => submit(() => post(chat, asking
    ? { id: selected.id, text: draft, sources: paths.map(path => ({ ns: chat.ns, path })) }
    : { action: 'message', text: draft }), () => {
      setDraft('');
      setAsking(false);
      select(null);
      setPaths([]);
      onPosted();
    });
  return <fieldset className="nf-card" disabled={busy}>
    {asking && <GuidePicker {...{ chat, paths, setPaths, selected, requestedAgent, onAgentReady }} onSelect={select} />}
    <textarea {...NO_GRAMMAR_ASSIST} ref={input} aria-label="Message" value={draft} placeholder={asking ? 'Ask a question or request a revision' : `Reply to ${chat.title || chat.path}`}
      onChange={e => setDraft(e.target.value)} onKeyDown={e => {
        if (!asking && e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (draft.trim()) send();
        }
      }} />
    {busy && <span role="status">{asking ? 'Waiting for the agent…' : 'Sending…'}</span>}
    {error && <div className="chat-error" role="alert">{error}</div>}
    <div className="nf-buttons">
      {asking ? <>
        <button className="chat-btn" onClick={toggleAsk}>Cancel</button>
        <button className="chat-btn chat-btn-primary" data-testid="nf-guide-send" disabled={!selected || !draft.trim()} onClick={send}>Ask {selected?.name || 'agent'}</button>
      </> : <>
        <button className="chat-btn chat-btn-primary" data-testid="nf-message" disabled={!draft.trim()} onClick={send}>Reply to team</button>
        {agentsEnabled && <button className="chat-btn" data-testid="nf-ask" onClick={toggleAsk}><AgentDenIcon size={16} /> Ask an agent</button>}
        <button className="chat-btn" onClick={() => onEdit(draft)}>New draft</button>
      </>}
    </div>
  </fieldset>;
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
      <header><strong>{saved ? saved.path : 'Room draft'}</strong><span>{saved ? 'Saved' : 'Only in this chat'}</span></header>
      <article>
        {renderPreview(text)}
        {paths.length > 0 && <><h2>Sources</h2><ul>{paths.map(path => <li key={path}>{path}</li>)}</ul></>}
      </article>
    </section>, preview)}
    <h3>{saved ? 'Note created' : review ? 'Review save' : draft ? 'New Markdown note' : 'Room draft'}</h3>
    {saved ? <>
      <div className="nf-info" role="status">Saved in {chat.ns}. Link not posted.</div>
      <button className="chat-btn" onClick={() => onOpenNote(chat.ns, saved.path)}>{saved.path}</button>
      <p>Share the link with {chat.title || chat.path}? The conversation stays out of the note.</p>
    </> : !draft ? <>
      <textarea autoFocus {...NO_GRAMMAR_ASSIST} aria-label="Markdown draft" value={text} onChange={e => setText(e.target.value)} />
      <SourcePicker {...{ chat, paths, setPaths, tree }} />
      <div className="nf-info">Everyone in this room will see this revision and its sources. No file will be created yet.</div>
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
          : <button className="chat-btn chat-btn-primary" data-testid="nf-draft" disabled={!text.trim()} onClick={record}>Post draft to room</button>}
      </>}
    </div>
  </fieldset>;
}
