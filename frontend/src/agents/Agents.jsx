import { useEffect, useRef, useState } from 'react';
import { copyPlainText } from '../mermaid-text.js';
import { mentionsName } from '../chat.js';
import { listAgents, saveAgent } from './agentsApi.js';
import { agentNote, manualPrompt } from './agents.js';
import { mascots, mascotStates } from './mascotCatalog.js';
import { sanitizeSvg } from '../sanitize.js';
import './Agents.css';

export { listAgents };

const mascotChoices = mascots.map((m) => m.id);
export function Mascot({ id = 'owl', state = 'idle', size = 32 }) {
  const mascot = mascots.find((m) => m.id === id) || mascots[0];
  const shownState = mascotStates.includes(state) ? state : 'idle';
  return <span className={`agent-mascot agent-state-${shownState}`} style={{ width: size, height: size }} role="img" aria-label={`${mascot.name} agent, ${shownState}`} dangerouslySetInnerHTML={{ __html: sanitizeSvg(mascot.render(shownState)) }} />;
}

export function AgentCalls({ message, agents, chat, serverAlias }) {
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  const targets = agents.filter((a) => a.handle.toLowerCase() !== message.author.toLowerCase() && mentionsName(message.text, a.handle));
  if (!targets.length || agents.some((a) => a.handle.toLowerCase() === message.author.toLowerCase())) return null;
  const copy = async (a) => {
    try {
      const result = await copyPlainText(manualPrompt(a, serverAlias, chat.ns, chat.path, message.text));
      if (result === false) throw new Error('Could not copy the prompt.');
      setCopied(a.handle); setError('');
    } catch (e) { setError(e.message); }
  };
  return <div className="agent-call-list">{targets.map((a) => (
    <div className="agent-call" key={a.handle}>
      <Mascot id={a.mascot} state={!a.runnable ? 'could-not-answer' : 'idle'} />
      <div className="agent-call-body"><strong>@{a.handle}</strong>
        {a.mode === 'manual' && a.runnable ? <><span>Copy this prompt into your AI session to get one reply.</span><button className="chat-btn" onClick={() => copy(a)}>{copied === a.handle ? 'Copied' : 'Copy prompt'}</button></> : <span>{a.whyNot || 'Waiting for a reply'}</span>}
      </div>
    </div>
  ))}{error && <p role="alert">{error}</p>}</div>;
}

const emptyAgent = { handle: '', title: '', mascot: 'owl', mode: 'manual', cli: 'claude', model: '', knowledge: '', canWrite: false, prompt: '', memory: '' };

export default function Agents({ ns, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const dialog = useRef(null);
  const load = async () => { setError(''); try { setData(await listAgents(ns)); } catch (e) { setError(e.message); } };
  useEffect(() => { let active = true; listAgents(ns).then((v) => { if (active) setData(v); }).catch((e) => { if (active) setError(e.message); }); return () => { active = false; }; }, [ns]);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => previous?.focus?.();
  }, []);
  const close = () => { if (!form || window.confirm('Discard the unsaved agent form?')) onClose(); };
  const keyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'Tab') {
      const controls = [...dialog.current.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter((n) => !n.disabled);
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
  };
  const edit = async (a) => {
    setBusy(true); setError(''); setSaved('');
    try { setForm({ ...a }); } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  const field = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError(''); setSaved('');
    try {
      const p = form.path || `Agents/${form.handle}.md`;
      await saveAgent(ns, p, agentNote(form), form.etag);
      setForm(null); setSaved('Agent saved.'); await load(); onSaved?.();
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  return <div className="agents-backdrop"><section className="agents-dialog" role="dialog" aria-modal="true" aria-labelledby="agents-title" tabIndex={-1} ref={dialog} onKeyDown={keyDown}>
    <header><div><h2 id="agents-title">Agents</h2><span>{ns}</span></div><button className="chat-btn" onClick={close}>Close</button></header>
    {error && <p className="agents-error" role="alert">{error}</p>}
    {saved && <p role="status">{saved}</p>}
    {!data && !error && <p role="status">Loading agents...</p>}
    {form ? <form onSubmit={save}>
      <h3>{form.path ? `Edit @${form.handle}` : 'Create an agent'}</h3>
      <p className="agents-warning">Everyone who can use this agent can see its prompt and memory. Don't put secrets here.</p>
      <div className="agents-fields">
        <label>Handle<input value={form.handle} onChange={(e) => field('handle', e.target.value)} required pattern="[a-zA-Z0-9][a-zA-Z0-9-]{1,31}" maxLength={32} autoComplete="off" /></label>
        <label>Title<input value={form.title} onChange={(e) => field('title', e.target.value)} maxLength={160} /></label>
        <label>Run mode<select value={form.mode} onChange={(e) => field('mode', e.target.value)}><option value="manual">Manual (copy a prompt)</option><option value="login">Login (host runner)</option><option value="openrouter">OpenRouter</option><option value="">Off</option>{!['manual','login','openrouter',''].includes(form.mode) && <option value={form.mode}>{form.mode} (unknown)</option>}</select></label>
        {form.mode === 'login' && <label>CLI<select value={form.cli} onChange={(e) => field('cli', e.target.value)}><option value="claude">Claude</option><option value="codex">Codex</option></select></label>}
        {form.mode === 'openrouter' && <label>Model<input value={form.model} onChange={(e) => field('model', e.target.value)} placeholder="A model from the install's allowlist" /></label>}
        <label>Knowledge folder<input value={form.knowledge} onChange={(e) => field('knowledge', e.target.value)} placeholder="Empty means the whole workspace" /><small>Only notes the caller can read will be used.</small></label>
      </div>
      <fieldset><legend>Mascot</legend><div className="agents-mascots">{mascotChoices.map((id) => <button type="button" key={id} aria-label={id} aria-pressed={form.mascot === id} title={id} onClick={() => field('mascot', id)}><Mascot id={id} size={32} /></button>)}</div><Mascot id={form.mascot} size={96} /></fieldset>
      <label>Prompt<textarea rows={8} value={form.prompt} onChange={(e) => field('prompt', e.target.value)} /></label>
      <label>Memory<textarea rows={4} value={form.memory} onChange={(e) => field('memory', e.target.value)} maxLength={8192} /></label>
      <label className="agents-checkbox"><input type="checkbox" checked={form.canWrite} onChange={(e) => field('canWrite', e.target.checked)} />Allow creating and editing notes inside the knowledge folder. Never allow delete.</label>
      <footer><button className="chat-btn" type="button" disabled={busy} onClick={() => { if (window.confirm('Discard the unsaved agent form?')) setForm(null); }}>Cancel</button><button className="chat-btn agents-primary" disabled={busy}>{busy ? 'Saving...' : 'Save agent'}</button></footer>
    </form> : <>
      <p>Call an agent by mentioning its handle in a chat. It uses the caller's access.</p>
      <div className="agents-actions"><button className="chat-btn" onClick={load} disabled={busy}>Refresh</button>{data?.canManage && <button className="chat-btn agents-primary" disabled={busy} onClick={() => { setForm({ ...emptyAgent }); setSaved(''); }}>Create agent</button>}</div>
      {data?.agents.length === 0 && <p>No agents in this workspace.{data.canManage ? ' Create one to get started.' : ' Ask a workspace admin to create one.'}</p>}
      <div className="agents-list">{data?.agents.map((a) => <article key={a.path}><Mascot id={a.mascot} size={48} /><div><h3>{a.title}</h3><span>@{a.handle} · {a.mode || 'off'}</span><p>{a.runnable ? (a.mode === 'manual' ? 'Ready to copy a prompt' : 'Ready') : a.whyNot}</p></div>{data.canManage && <button className="chat-btn" disabled={busy} onClick={() => edit(a)} aria-label={`Edit ${a.handle}`}>Edit</button>}</article>)}</div>
    </>}
  </section></div>;
}
