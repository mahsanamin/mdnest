import { useEffect, useMemo, useRef, useState } from 'react';
import { copyPlainText } from '../mermaid-text.js';
import { listAgents, saveAgent, askAgent, askSelection, selectionAudience, startAgentTest, readAgentTest, openAskChat } from './agentsApi.js';
import { getTree } from '../api.js';
import { agentNote, manualPrompt, agentCallView, agentTargets, agentStatusLine, knowledgeFolders, knowledgeOptions, splitKnowledge, joinKnowledge, addKnowledge, knowledgeWarning, searchesNotes, noteCount, plainReason, questionFor, CLAUDE_MODELS, claudeModelProblem, claudeModelWarning, serveCommand } from './agents.js';
import { mascots, mascotStates } from './mascots/index.js';
import { JOB_PRESETS, applyJob, jobById } from '../chatRoles.js';
import { sanitizeSvg } from '../sanitize.js';
import AgentDenIcon from '../components/AgentDenIcon.jsx';
import CodeBlock from '../components/CodeBlock.jsx';
import { useOpenDialog } from '../components/DialogClose.jsx';
import './Agents.css';

export { listAgents, askAgent };
export { hideManualNotice, agentTargets } from './agents.js';

const mascotChoices = mascots.map((m) => m.id);
export function Mascot({ id = 'owl', state = 'idle', size = 32 }) {
  const mascot = mascots.find((m) => m.id === id) || mascots[0];
  const shownState = mascotStates.includes(state) ? state : 'idle';
  return <span className={`agent-mascot agent-state-${shownState}`} style={{ width: size, height: size }} role="img" aria-label={`${mascot.name} agent, ${shownState}`} dangerouslySetInnerHTML={{ __html: sanitizeSvg(mascot.render(shownState)) }} />;
}

export function AgentCalls({ message, agents, calls = [], chat, serverAlias, crew = false, askOwner = '' }) {
  const [copied, setCopied] = useState('');
  const [error, setError] = useState('');
  // An agent's own reply never gets cards: its hand-off is a server call,
  // shown on the reply's own calls if this client started it.
  const fromAgent = agents.some((a) => a.handle.toLowerCase() === message.author.toLowerCase());
  // In an ask-chat a question needs no @name, so there the call itself says
  // that the agent was asked.
  const asked = (a) => a.handle.toLowerCase() === askOwner.toLowerCase() && calls.some((c) => c.messageId === message.id && c.handle.toLowerCase() === a.handle.toLowerCase());
  const named = fromAgent || message.author === 'System' ? [] : agentTargets(agents, message.text, askOwner).filter((a) => a.handle.toLowerCase() !== message.author.toLowerCase());
  const targets = named.length || fromAgent || message.author === 'System' ? named : agents.filter(asked);
  // A Manual reply id exists only for the person who asked. Other readers
  // see the one-line waiting note in the chat, not a second no-ID card.
  const visible = targets.filter((a) => {
    if (a.mode !== 'manual') return true;
    const call = calls.find((c) => c.messageId === message.id && c.handle.toLowerCase() === a.handle.toLowerCase());
    return !call || call.state !== 'manual' || !!call.id;
  });
  if (crew || !visible.length) return null;
  const copy = async (a, call) => {
    try {
      const result = await copyPlainText(manualPrompt(a, serverAlias, chat.ns, chat.path, message.text, call?.id || ''));
      if (result === false) throw new Error('Could not copy the prompt.');
      setCopied(a.handle); setError('');
    } catch (e) { setError(e.message); }
  };
  return <div className="agent-call-list">{visible.map((a) => {
    const call = calls.find((c) => c.messageId === message.id && c.handle.toLowerCase() === a.handle.toLowerCase());
    const view = agentCallView(a, call);
    const manual = a.mode === 'manual' && a.runnable && (!call || (call.state === 'manual' && !!call.id));
    return <div className="agent-call" key={a.handle} data-state={view.state}>
      <Mascot id={a.mascot} state={manual ? 'idle' : view.state} />
      <div className="agent-call-body"><strong>@{a.handle}</strong>
        {manual ? <><span role="status">{a.handle} needs you to copy its prompt. Paste it into your Claude or Codex session to get one reply.</span><button className="agents-btn" onClick={() => copy(a, call)}>{copied === a.handle ? 'Copied' : 'Copy prompt'}</button></> : <span role="status">{view.label}</span>}
      </div>
    </div>;
  })}{error && <p role="alert">{error}</p>}</div>;
}

// Under "This chat is only for X": opens the other agent's own ask-chat with the
// question typed here. It fills the message box and sends nothing.
export function AskElsewhere({ message, messages, agents, chat, onOpen }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const names = message.author === 'System' && Array.isArray(message.meta?.agentElsewhere) ? message.meta.agentElsewhere : [];
  const others = agents.filter((a) => names.some((n) => String(n).toLowerCase() === a.handle.toLowerCase()));
  if (!others.length || !onOpen) return null;
  const open = async (a) => {
    setBusy(a.handle); setError('');
    try {
      const asked = messages.find((m) => m.id === message.reply_to);
      onOpen(await openAskChat(chat.ns, chat.path, a.handle), questionFor(asked?.text, agents));
    } catch (e) { setError(e.message); setBusy(''); }
  };
  return <div className="agent-elsewhere">{others.map((a) => <button key={a.handle} type="button" className="chat-btn" disabled={!!busy} onClick={() => open(a)}>{busy === a.handle ? 'Opening...' : `Ask ${a.handle} in its own chat`}</button>)}
    {error && <p role="alert">{error}</p>}</div>;
}

function TrustedRunner({ runner }) {
  return runner?.trusted === true ? <p className="agents-warning" data-testid="trusted-runner"><strong>Trusted runner</strong>: runs with this machine's full user access; only turn this on where everyone who can use the agents is trusted.</p> : null;
}

function ForwardedCredentials({ runner }) {
  const allowed = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'];
  const names = Array.isArray(runner?.forwardedEnv) ? runner.forwardedEnv.filter((name) => allowed.includes(name)) : [];
  return names.length ? <p className="agents-warning">A connected Claude runner uses these credentials from its environment: <code>{names.join(', ')}</code>. Values are not shared.</p> : null;
}

function CommandLine({ command }) {
  const [said, setSaid] = useState('Copy command');
  const copy = async () => { try { setSaid(await copyPlainText(command) === false ? 'Could not copy' : 'Copied'); } catch { setSaid('Could not copy'); } };
  return <p className="agent-runner-command"><code>{command}</code><button type="button" className="agents-btn" onClick={copy}>{said}</button></p>;
}

// Login: Claude's short names, or any other name. OpenRouter: the install's list.
function ModelField({ form, models, onChange }) {
  const claude = form.mode === 'login';
  const value = form.model || '';
  const known = claude ? CLAUDE_MODELS : models;
  const problem = claude ? claudeModelProblem(form) : '';
  const [other, setOther] = useState(claude && !!value && !known.includes(value) && !problem);
  const bad = !other && !!value && !known.includes(value);
  const hint = other || bad ? (problem || (claude ? claudeModelWarning(form) : "This model is not on the server's list. Pick another.")) : '';
  return <div className="agents-field"><span aria-hidden="true">Model</span>
    <select aria-label="Model" value={other ? '//other' : value} aria-describedby={hint ? 'agents-model-hint' : undefined}
      onChange={(e) => { const picked = e.target.value; setOther(picked === '//other'); onChange(picked === '//other' ? '' : picked); }}>
      <option value="">{claude ? "Default (the CLI's own model)" : models.length ? 'Choose a model' : 'No models are set up on this server'}</option>
      {bad && <option value={value}>{value} (not valid)</option>}
      {known.map((m) => <option key={m} value={m}>{m}</option>)}
      {claude && <option value="//other">Other...</option>}
    </select>
    {other && <input aria-label="Full model name" required maxLength={100} value={value} autoComplete="off" placeholder="For example claude-opus-5-5" aria-describedby={hint ? 'agents-model-hint' : undefined} onChange={(e) => onChange(e.target.value)} />}
    {hint && <small id="agents-model-hint" className="agents-model-hint" role="status">{hint}</small>}
  </div>;
}

// Asks the saved agent one fixed question and shows what came back. It starts
// a normal call, so it waits like any question does.
function AgentTest({ ns, agent, disabled = false, onDone }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const run = async () => {
    setBusy(true); setResult(null);
    let out;
    try {
      out = await startAgentTest(ns, agent.handle);
      while (active.current && !['completed', 'failed'].includes(out.state)) {
        await new Promise((resolve) => { setTimeout(resolve, 1000); });
        if (active.current) out = await readAgentTest(ns, out.id);
      }
    } catch (e) { out = { state: 'failed', reason: e.message }; }
    if (!active.current) return;
    setResult(out); setBusy(false); onDone?.();
  };
  const seconds = Number(result?.seconds) || 0;
  return <div className="agent-test">
    <button type="button" className="agents-btn" disabled={busy || disabled} onClick={run} aria-label={`Test ${agent.handle}`}>{busy ? 'Testing...' : 'Test'}</button>
    {disabled && !busy && <small>Save first. Test uses the saved agent.</small>}
    <div role="status">
      {busy && <small>Asking a short question. This can take a minute.</small>}
      {result?.state === 'completed' && <><strong>Answered in {seconds} s</strong><p className="agent-test-answer">{result.answer}</p></>}
      {result?.state === 'failed' && <p className="agent-status-error">Test failed{seconds ? ` after ${seconds} s` : ''}: {plainReason(result.reason)}</p>}
    </div>
  </div>;
}
const canTest = (agent) => agent?.mode === 'login' || agent?.mode === 'openrouter';

function AgentState({ agent }) {
  return <><p className="agent-status" data-state={agent.runnable ? (agent.status?.state || 'ready') : 'unavailable'}>{agentStatusLine(agent)}</p>
    {agent.runnable && agent.status?.lastError && <p className="agent-status-error">Last error: {plainReason(agent.status.lastError)}</p>}</>;
}

export function AgentsSettings({ ns, serverAlias }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!ns) return;
    let active = true;
    const load = () => listAgents(ns).then((value) => { if (active) { setData(value); setError(''); } }).catch((e) => { if (active) setError(e.message); });
    load(); const timer = setInterval(load, 15000);
    return () => { active = false; clearInterval(timer); };
  }, [ns]);
  if (!ns) return <p className="settings-description">Select a workspace to see its runner.</p>;
  const [serve, install] = ['serve', 'install-service'].map((verb) => serveCommand(ns, serverAlias, data?.runner?.trusted === true, verb));
  const connected = !!data?.runner?.connected;
  const ready = connected && data.runner.clis?.length > 0;
  const status = !data ? 'Checking runner...'
    : ready ? `Connected. Ready: ${data.runner.clis.join(', ')}.`
    : connected ? 'Connected, but no signed-in supported CLI is ready.'
    : 'No runner connected for this workspace.';
  if (data && !data.canManage) {
    // A normal user only needs to know whether agents can answer here.
    return <section className="agents-runner-settings">
      <h3>Agents in this workspace</h3>
      <p role="status">{ready ? 'Agents can answer in this workspace.' : 'Agents cannot answer in this workspace yet.'}</p>
      {!ready && <p className="settings-description">A workspace admin connects the runner that lets agents answer. Ask them if you need it.</p>}
      <TrustedRunner runner={data.runner} />
      {error && <p role="alert">{error}</p>}
    </section>;
  }
  return <section className="agents-runner-settings">
    <h3>Login runner</h3>
    <ForwardedCredentials runner={data?.runner} /><TrustedRunner runner={data?.runner} />
    <p role="status">{status}</p>
    {error && <p role="alert">{error}</p>}
    <div className="settings-steps">
      <div className="settings-step"><span className="step-num">1</span><span>On the machine that will run agents, install Node 22 or newer and sign in to the Claude CLI. The account the runner uses needs read access to the chat and its knowledge notes; invite it to private chats.</span></div>
      <div className="settings-step"><span className="step-num">2</span><span>Try it in your terminal. It runs until you stop it:</span></div>
    </div>
    <CodeBlock code={serve} />
    <div className="settings-steps">
      <div className="settings-step"><span className="step-num">3</span><span>To keep it running, install it as a service (macOS launchd or Linux systemd, for your user):</span></div>
    </div>
    <CodeBlock code={install} />
    <p className="settings-description">Every call starts in a fresh working folder and has a five-minute limit. By default Claude uses a temporary HOME and can only search and read a temporary copy of the notes. Codex is unavailable without an explicitly trusted runner. Trusted mode uses the operator's real HOME, normal sign-in, tools, sandbox and approvals.</p>
  </section>;
}

export function AskSelection({ ns, path, selection, heading, onBeforeAsk, onAsked, onClose, notesFirst = false }) {
  const [data, setData] = useState(null);
  const [handle, setHandle] = useState('');
  const [question, setQuestion] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef(null);
  const [audience, setAudience] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!notesFirst || !handle) return;
    let active = true;
    setAudience(null);
    setError('');
    selectionAudience(ns, path, handle).then((accounts) => {
      if (active) setAudience({ ns, path, handle, accounts });
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [ns, path, handle, notesFirst, attempt]);
  const accounts = audience && audience.ns === ns && audience.path === path && audience.handle === handle ? audience.accounts : null;
  useEffect(() => {
    let active = true;
    listAgents(ns).then((value) => { if (active) { setData(value); setHandle(value.agents.find((a) => a.runnable)?.handle || ''); } }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [ns]);
  useEffect(() => { const previous = document.activeElement; dialog.current?.focus(); return () => previous?.focus?.(); }, []);
  useOpenDialog(onClose, { enabled: !busy, keep: () => !!question.trim() }); // for the browser's Back
  const keyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); if (!busy) onClose(); }
    if (e.key === 'Tab') {
      const controls = [...dialog.current.querySelectorAll('button, select, textarea')].filter((n) => !n.disabled);
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
  };
  const ask = async (e) => {
    e.preventDefault(); setBusy(true); setError('');
    try {
      if (notesFirst && !accounts) return;
      await onBeforeAsk();
      const result = await askSelection(ns, path, handle, selection, heading || '', question, notesFirst ? accounts : undefined);
      onAsked(result.chat);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  return <div className="agents-backdrop"><section className="agents-dialog" role="dialog" aria-modal="true" aria-labelledby="ask-selection-title" tabIndex={-1} ref={dialog} onKeyDown={keyDown}>
    <header><h2 id="ask-selection-title">{notesFirst ? 'Ask privately' : 'Ask an agent'}</h2><button className="agents-btn" disabled={busy} onClick={onClose}>Close</button></header>
    <p className="agent-selection-source">{path}{heading ? ` (${heading})` : ''}</p>
    <pre className="agent-selection-quote">{selection}</pre>
    {notesFirst ? <>
      <p>This sends the passage and your question to your private chat with this agent. No shared discussion is copied.</p>
      {handle && <p role="status">{accounts ? (accounts.length ? `Runner accounts with access: ${accounts.map((u) => u.username).join(', ')}` : 'Only your account has access to this chat.') : !error && 'Checking access...'}</p>}
      {error && handle && <button type="button" className="agents-btn" onClick={() => setAttempt((i) => i + 1)}>Check access again</button>}
    </> : <p>This opens your private ask-chat for this agent. A new Login chat also includes the connected runner accounts so they can answer. The selected text is shared in that chat.</p>}
    {error && <p className="agents-error" role="alert">{error}</p>}
    {!data && !error && <p role="status">Loading agents...</p>}
    {data && <form onSubmit={ask}>
      <label>Agent<select value={handle} required disabled={busy} onChange={(e) => setHandle(e.target.value)}><option value="" disabled>Choose an agent</option>{data.agents.map((a) => <option key={a.handle} value={a.handle} disabled={!a.runnable}>@{a.handle} ({a.mode || 'off'}){a.runnable ? '' : `: ${plainReason(a.whyNot)}`}</option>)}</select></label>
      {!data.agents.some((a) => a.runnable) && <p>No agents are ready. Ask a workspace admin to enable one or connect its runner.</p>}
      <label>Question<textarea rows={4} required maxLength={8192} value={question} disabled={busy} onChange={(e) => setQuestion(e.target.value)} /></label>
      <footer><button type="button" className="agents-btn" disabled={busy} onClick={onClose}>Cancel</button><button className="agents-btn agents-primary" disabled={busy || !handle || !question.trim() || (notesFirst && !accounts)}>{busy ? 'Asking...' : 'Ask'}</button></footer>
    </form>}
  </section></div>;
}

const emptyAgent = { handle: '', title: '', mascot: 'owl', mode: 'manual', cli: 'claude', model: '', knowledge: '', canWrite: false, prompt: '', memory: '', job: '' };

// Knowledge folder picker: picked folders as removable chips, and a combobox
// over the workspace's folders (the tree the admin can read) that adds another.
function KnowledgePicker({ ns, value, onChange, searches }) {
  const [folders, setFolders] = useState(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const [said, setSaid] = useState('');
  const listRef = useRef(null), inputRef = useRef(null);
  useEffect(() => {
    let live = true;
    setFolders(null); setFailed(false);
    getTree(ns).then((t) => { if (live) setFolders(knowledgeFolders(t)); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [ns]);
  const picked = useMemo(() => splitKnowledge(value), [value]);
  const options = useMemo(() => knowledgeOptions(folders || [], query, picked), [folders, query, picked]);
  useEffect(() => { listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' }); }, [active, open]);
  // Nothing is active until an arrow key or typing, so Enter on a list that
  // just opened never picks a folder by accident.
  const show = () => { if (!open) { setOpen(true); setActive(-1); } };
  const hide = () => { setOpen(false); setQuery(''); };
  const pick = (folder) => {
    const next = addKnowledge(picked, folder.value);
    if (next.picked !== picked) onChange(joinKnowledge(next.picked));
    setSaid(next.note); hide();
  };
  const remove = (folder) => {
    onChange(joinKnowledge(picked.filter((p) => p !== folder))); setSaid('');
    inputRef.current?.focus(); hide();
  };
  const keyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); show();
      setActive((i) => Math.min(options.length - 1, Math.max(0, open ? i + (e.key === 'ArrowDown' ? 1 : -1) : 0)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && options[active]) pick(options[active]); else show();
    } else if (e.key === 'Escape' && open) {
      e.preventDefault(); e.stopPropagation(); hide();
    }
  };
  const missing = (folder) => folders !== null && !folders.some((f) => f.value === folder);
  const note = failed ? 'Could not load the folders.'
    : folders === null ? 'Loading folders...'
    : folders.length === 0 ? 'This workspace has no folders yet. Put its notes in a folder first: an agent only reads from folders.'
    : options.length === 0 ? (query.trim() ? `No folder matches "${query.trim()}".` : 'Every folder is picked.') : '';
  const warning = folders ? knowledgeWarning(folders, picked, searches) : '';
  return <div className="agents-knowledge">
    {picked.length > 0 && <ul className="agents-knowledge-picked" aria-label="Picked folders">
      {picked.map((p) => <li key={p} data-missing={missing(p)}><span>{p}{missing(p) && ' (missing)'}</span><button type="button" aria-label={`Remove ${p}`} onClick={() => remove(p)}>×</button></li>)}
    </ul>}
    <div className="agents-knowledge-search">
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M7 12A5 5 0 1 0 7 2a5 5 0 0 0 0 10zM10.8 10.8 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      <input ref={inputRef} role="combobox" aria-label="Knowledge folders" aria-expanded={open} aria-controls="agents-knowledge-list" aria-autocomplete="list"
        aria-activedescendant={open && options[active] ? `agents-knowledge-${active}` : undefined}
        aria-describedby="agents-knowledge-help" value={query} placeholder={`Search folders in ${ns}`} autoComplete="off"
        onFocus={show} onClick={show} onBlur={hide}
        onChange={(e) => { setQuery(e.target.value); setActive(0); setSaid(''); setOpen(true); }} onKeyDown={keyDown} />
      {open && <ul id="agents-knowledge-list" role="listbox" aria-label="Folders" ref={listRef} className="agents-knowledge-list">
        {options.map((o, i) => <li key={o.value} id={`agents-knowledge-${i}`} role="option" aria-selected={false} data-active={i === active}
          onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setActive(i)}><span>{o.value}</span> <small>{noteCount(o.notes)}</small></li>)}
        {note && <li role="presentation" className="agents-knowledge-empty">{note}</li>}
      </ul>}
    </div>
    {said && <small role="status">{said}</small>}
    {picked.some(missing) && <small className="agents-knowledge-warning" role="status">A missing folder is skipped. Remove it, or keep it if it will come back.</small>}
    {warning && <small className="agents-knowledge-warning" role="status" data-testid="agents-knowledge-size">{warning}</small>}
  </div>;
}

// The same job presets as the chat's Agents panel (chatRoles.js). Picking one
// fills the job text and records the preset, which is how a Coordinator is
// marked (it then receives @all in chats).
function JobPresets({ form, setForm }) {
  return <fieldset className="agents-job-presets"><legend>Start from a job</legend>
    <div className="agents-job-list" role="radiogroup" aria-label="Start from a job">
      {JOB_PRESETS.map((j) => <button type="button" key={j.id} role="radio" aria-checked={form.job === j.id} title={j.description}
        className={`agents-btn${form.job === j.id ? ' active' : ''}`}
        onClick={() => setForm((f) => {
          const next = applyJob({ name: '', job: f.prompt, prevId: f.job }, f.job === j.id ? '' : j.id);
          return { ...f, prompt: next.job, job: f.job === j.id ? '' : j.id };
        })}>{j.label}</button>)}
    </div>
    {form.job && <p className="agents-job-desc">{jobById(form.job)?.description}</p>}
  </fieldset>;
}

const editable = (a) => ({ ...a, knowledge: joinKnowledge(splitKnowledge(a.knowledge)) });

export default function Agents({ ns, serverAlias, onClose, onSaved }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState(null);
  const [original, setOriginal] = useState(''); // the form's note as last loaded or saved
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const dialog = useRef(null);
  const load = async () => { setError(''); try { setData(await listAgents(ns)); } catch (e) { setError(e.message); } };
  useEffect(() => { let active = true; listAgents(ns).then((v) => { if (active) setData(v); }).catch((e) => { if (active) setError(e.message); }); 
    // A runner that connects, or a model that was refused, shows without a reload.
    const timer = setInterval(() => listAgents(ns).then((v) => { if (active) setData(v); }).catch(() => {}), 15000);
    return () => { active = false; clearInterval(timer); }; }, [ns]);
  useEffect(() => {
    const previous = document.activeElement;
    dialog.current?.focus();
    return () => previous?.focus?.();
  }, []);
  // Switching views replaces the triggering button. Keep Escape and Tab inside the dialog.
  const editing = !!form;
  useEffect(() => {
    dialog.current?.focus();
    if (dialog.current) dialog.current.scrollTop = 0;
  }, [editing]);
  const dirty = !!form && agentNote(form) !== original;
  const open = (next) => { setForm(next); setOriginal(next ? agentNote(next) : ''); };
  const close = () => { if (!dirty || window.confirm('Discard the unsaved agent form?')) onClose(); };
  useOpenDialog(onClose, { keep: () => dirty }); // for the browser's Back
  const keyDown = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    if (e.key === 'Tab') {
      const controls = [...dialog.current.querySelectorAll('button, input, select, textarea, [tabindex="0"]')].filter((n) => !n.disabled);
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
  };
  const edit = (a) => { setError(''); setSaved(''); open(editable(a)); };
  const field = (key, value) => setForm((f) => ({ ...f, [key]: value }));
  const save = async (e) => {
    e.preventDefault(); setBusy(true); setError(''); setSaved('');
    try {
      const p = form.path || `Agents/${form.handle}.md`;
      await saveAgent(ns, p, agentNote(form), form.etag);
      setSaved('Agent saved.'); onSaved?.();
      // Stay in the editor: below Save it says whether the agent can answer.
      const next = await listAgents(ns);
      setData(next);
      const now = next.agents.find((a) => a.path === p);
      open(now ? editable(now) : null);
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  };
  // Each mode has its own models, so a mode change starts from its default.
  const setMode = (mode) => setForm((f) => { const was = data?.agents.find((a) => a.path === f.path); return { ...f, mode, model: was?.mode === mode ? was.model : '' }; });
  const current = form?.path ? data?.agents.find((a) => a.path === form.path) : null;
  const codex = form?.cli === 'codex';
  const needsRunner = form?.mode === 'login' && data && (!data.runner?.connected || (codex && !data.runner.trusted));
  return <div className="agents-backdrop"><section className="agents-dialog den-dialog" role="dialog" aria-modal="true" aria-labelledby="agents-title" tabIndex={-1} ref={dialog} onKeyDown={keyDown}>
    <header><div className="den-mark"><AgentDenIcon size={29} /></div><div className="den-heading"><h2 id="agents-title">Agent Den</h2><span className="agents-ns" data-testid="agents-namespace">Agents in {ns}</span></div><button className="agents-btn den-close" aria-label="Close" onClick={close}>×</button></header>
    {error && <p className="agents-error" role="alert">{error}</p>}
    {saved && !form && <p role="status">{saved}</p>}
    {!data && !error && <p role="status">Loading agents...</p>}
    {form ? <form onSubmit={save}>
      <h3>{form.path ? `Edit @${form.handle}` : 'Create an agent'}</h3>
      <p className="agents-warning">Everyone who can use this agent can see its job and memory. Don't put secrets here.</p>
      <div className="agents-fields">
        <label>Handle<input value={form.handle} onChange={(e) => field('handle', e.target.value)} required pattern="[a-zA-Z0-9][a-zA-Z0-9-]{1,31}" maxLength={32} autoComplete="off" /></label>
        <label>Title<input value={form.title} onChange={(e) => field('title', e.target.value)} maxLength={160} /></label>
        <label>Run mode<select value={form.mode} onChange={(e) => setMode(e.target.value)}><option value="manual">Manual (copy a prompt)</option><option value="login">Login (host runner)</option><option value="openrouter">OpenRouter</option><option value="">Off</option>{!['manual','login','openrouter',''].includes(form.mode) && <option value={form.mode}>{form.mode} (unknown)</option>}</select></label>
        {form.mode === 'login' && <label>CLI<select value={form.cli} onChange={(e) => field('cli', e.target.value)}><option value="claude">Claude</option><option value="codex">Codex</option></select></label>}
        {(form.mode === 'openrouter' || searchesNotes(form)) && <ModelField key={`${form.path}|${form.mode}`} form={form} models={data?.models || []} onChange={(v) => field('model', v)} />}
        <div className="agents-field"><span>Knowledge folders</span><KnowledgePicker ns={ns} value={form.knowledge} searches={searchesNotes(form)} onChange={(v) => field('knowledge', v)} /><small id="agents-knowledge-help">The folders in this workspace the agent reads notes from, up to 5. It only uses notes the person asking can read.</small></div>
      </div>
      <fieldset className="den-mascots"><legend>Mascot</legend><div className="agents-mascots">{mascotChoices.map((id) => <button type="button" key={id} aria-label={id} aria-pressed={form.mascot === id} title={id} onClick={() => field('mascot', id)}><Mascot id={id} size={32} /></button>)}</div><Mascot id={form.mascot} size={96} /></fieldset>
      <JobPresets form={form} setForm={setForm} />
      <label>Job<textarea rows={8} value={form.prompt} onChange={(e) => field('prompt', e.target.value)} /></label>
      <label>Memory<textarea rows={4} value={form.memory} onChange={(e) => field('memory', e.target.value)} maxLength={8192} /></label>
      <label className="agents-checkbox"><input type="checkbox" checked={form.canWrite} onChange={(e) => field('canWrite', e.target.checked)} />Allow creating and editing notes inside the knowledge folders. Never allow delete.</label>
      <footer><button className="agents-btn" type="button" disabled={busy} onClick={() => { if (!dirty || window.confirm('Discard the unsaved agent form?')) { open(null); setError(''); setSaved(''); } }}>{dirty || !form.path ? 'Cancel' : 'Back to agents'}</button>{!form.knowledge && <span id="agents-save-why" role="status">Pick at least one knowledge folder to save.</span>}<button className="agents-btn agents-primary" aria-describedby={form.knowledge ? undefined : 'agents-save-why'} disabled={busy || !form.knowledge}>{busy ? 'Saving...' : 'Save agent'}</button></footer>
      {saved && !dirty && <p role="status">{saved}</p>}
      {(current || needsRunner) && <section className="agents-state" aria-label="Agent state" data-testid="agent-state">
        {current && <AgentState agent={current} />}
        {needsRunner && <><p>A Login agent needs a runner. Run this on a machine with a signed-in {codex ? 'Codex' : 'Claude'} CLI:</p><CommandLine command={serveCommand(ns, serverAlias, codex)} /></>}
        {current && canTest(current) && <AgentTest key={current.etag} ns={ns} agent={current} disabled={dirty} onDone={load} />}
      </section>}
    </form> : <>
      <p className="den-intro">Use <b>@</b> in a chat to ask an available agent. It can only read notes you can access.</p>
      <ForwardedCredentials runner={data?.runner} /><TrustedRunner runner={data?.runner} />
      <div className="agents-actions">
        <strong>Workspace agents{data && <span> {data.agents.length}</span>}</strong>
        <button className="agents-btn" onClick={load} disabled={busy}>Refresh</button>{data?.canManage && <button className="agents-btn agents-primary" disabled={busy} onClick={() => { open({ ...emptyAgent }); setSaved(''); }}>Create agent</button>}</div>
      {data?.agents.length === 0 && <div className="den-empty"><Mascot id="owl" size={64} /><p>No agents in this workspace.{data.canManage ? ' Create one to get started.' : ' Ask a workspace admin to create one.'}</p></div>}
      <div className="agents-list">
        {data?.agents.map(a => <article key={a.path}>
          <Mascot id={a.mascot} size={52} />
          <div>
            <h3>{a.title || a.handle}</h3>
            <span className="den-handle">@{a.handle}</span> <small>{a.mode || 'off'}</small>
            <AgentState agent={a} />
            {data.canManage && canTest(a) && <AgentTest key={a.etag} ns={ns} agent={a} onDone={load} />}
          </div>
          {data.canManage && <button className="agents-btn" disabled={busy} onClick={() => edit(a)} aria-label={`Edit ${a.handle}`}>Edit</button>}
        </article>)}
      </div>
    </>}
  </section></div>;
}
