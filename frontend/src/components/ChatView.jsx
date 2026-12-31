import { createPortal } from 'react-dom';
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Marked } from 'marked';
import { listChats, getChat, postChatMessage, convertToChat, listChatGifs, getToken, fetchPreferencesStrict, savePreferences, getChatMembers, addChatMember, removeChatMember, getNamespaceUsers, saveChatAgentRole, setChatColor, getTree, changeChatQueue } from '../api.js';
import { buildPathIndex, resolveWikiLink } from '../wikilink.js';
import { resolveImgSrc } from '../img-src.js';
import { sanitizeHtml } from '../sanitize.js';
import { loadWithRetry } from '../lazyWithRetry.js';
import {
  CHAT_POLL_MS, CHAT_LIST_POLL_MS, DEFAULT_CHAT_FOLDER, chatPathFor, colorForAuthor,
  isOwnMessage, groupMessages, mergeMessages, workingLine, contextLabel, contextTitle, CONTEXT_HIGH, formatChatTime, agentInstructions, shortAgentPrompt, plainPreview,
  highlightMentions, mentionsName, mentionsSomeone, participants, mentionQuery, completeMention,
  avatarFor, reactions, gifMarkdown, expandGifRefs, initialOf,
  pinKey, parsePins, togglePin, chatsForTab, MAX_CHAT_PINS_LENGTH,
  roomSources, roomLink, roleFor, chatDeleteConsequences, loadDraft, saveDraft, rememberScroll, recallScroll, chatLinkRenderer, chatWikiLinks, readSeen, writeSeen, queueChoices,
} from '../chat.js';
import { copyPlainText } from '../mermaid-text.js';
import { mdnestUri } from '../mdnestUri.js';
import { JOB_PRESETS, SOFTWARE_TEAM, applyJob, jobLine } from '../chatRoles.js';
import { MAX_JOB, changeSavedAgents, loadSavedAgents, newAgentId, parseSavedAgents, saveAgent } from '../savedAgents.js';
import SavedAgents from './SavedAgents.jsx';
import { chatMenuGroups, chatRoomMenuGroups } from '../contextMenuItems.js';
import ContextMenu from './ContextMenu.jsx';
import ApprovalCard from './ApprovalCard.jsx';
import AgentDenIcon from './AgentDenIcon.jsx';
import { approvalIdIn, withoutApprovalMarker } from '../approvals.js';
import { DecisionEditor, Discussion, NoteIcon, QueueMark, RoomComposer, SessionWork } from './RoomActions.jsx';
import './ChatView.css';
import { NO_GRAMMAR_ASSIST } from '../noGrammarAssist.js';

// The chats view: every chat channel on the left, the open conversation on
// the right. A chat is just a note (`mdnest-chat: true`), so everything shown
// here is also readable — and appendable — as that note, by people and agents.
//
// Updates are polled rather than pushed: live-collab is off by default and
// multi-mode only, and a chat has to work on every install.

const md = new Marked({ gfm: true, breaks: true }).use({ renderer: chatLinkRenderer }, chatWikiLinks);
// @mentions are wrapped in a span before rendering (highlightMentions skips
// code); sanitizeHtml keeps the span's class and data-mention by design.
// Images are namespace-relative (![nod](ChatGifs/nod.svg)), resolved with the
// same rule as Preview (img-src.js): relative paths go through /api/files
// with the session token, and absolute URLs pass through so the token never
// reaches a foreign host.
const fileBase = (ns) => `/api/files/${encodeURIComponent(ns)}/`;
const fileUrl = (ns, p) => resolveImgSrc(p, fileBase(ns), getToken());
// A listed image's URL: built-ins come from their own public route (an
// absolute path, which resolveImgSrc leaves alone, so no token is attached).
const gifUrl = (ns, g) => (g.scope === 'builtin' ? g.path : fileUrl(ns, g.path));
function renderMessage(text, ns, gifs) {
  const withGifs = expandGifRefs(text || '', gifs, (g) => gifUrl(ns, g));
  const html = sanitizeHtml(md.parse(highlightMentions(withGifs)));
  const hasImg = !!ns && html.includes('<img');
  const hasCode = html.includes('<pre');
  if (!hasImg && !hasCode) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  if (hasImg) {
    tpl.content.querySelectorAll('img').forEach((img) => {
      img.setAttribute('src', fileUrl(ns, img.getAttribute('src') || ''));
      img.setAttribute('loading', 'lazy');
    });
  }
  // A Copy button on each code block, like the preview's. Added after
  // sanitizing, as fixed markup; the click is handled on the message list
  // (copyCodeFrom), since this HTML is a string with no handlers of its own.
  tpl.content.querySelectorAll('pre').forEach((pre) => {
    if (!pre.querySelector('code')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy-btn';
    btn.title = 'Copy code';
    btn.textContent = 'Copy';
    pre.appendChild(btn);
  });
  return tpl.innerHTML;
}

// copyCodeFrom handles a click on a code block's Copy button in a message.
// Returns true when the click was one.
function copyCodeFrom(target) {
  const btn = target instanceof Element ? target.closest('.code-copy-btn') : null;
  const code = btn?.closest('pre')?.querySelector('code');
  if (!btn || !code) return false;
  if (copyPlainText(code.textContent)) {
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  }
  return true;
}

// Render a read-only snapshot. Never load embeds or follow links from an
// unreviewed draft as a side effect of showing the save confirmation.
function renderDecisionPreview(text) {
  const template = document.createElement('template');
  template.innerHTML = sanitizeHtml(md.parse(text));
  template.content.querySelectorAll('img, video, audio, iframe, object, svg, source').forEach(node => {
    node.replaceWith(document.createTextNode(node.getAttribute('alt') || '[media]'));
  });
  template.content.querySelectorAll('a').forEach(node => node.removeAttribute('href'));
  return <Html className="nf-markdown" html={template.innerHTML} />;
}

// Rendered message HTML. React 19 compares dangerouslySetInnerHTML by object
// identity, so a plain div rewrote every message's innerHTML whenever the list
// re-rendered, even with the same text. That recreated each image, which
// reloaded, collapsed and pushed the last message out of view on every poll.
// memo on the string keeps the DOM untouched unless the HTML really changed.
const Html = memo(function Html({ className, html }) {
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
});

// Keep the current value when a poll returns the same thing, so state that
// feeds the message list does not change identity (and rebuild it) every 3s.
const sameOr = (next) => (cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next);

const AS_KEY = 'mdnest_chat_as';

// Whether `account` is the only one who can open this chat (T-203). Asked
// again with each new message, when the tab is shown again and after a change
// in Members (`revision`), because a "yes" that is out of date is a promise
// the chat does not keep. An open chat, or a list that cannot be read, is "no".
function useOnlyYou({ ns, path, account, messages, revision }) {
  const visible = useVisible();
  const [alone, setAlone] = useState(null); // the ns/path it holds for
  useEffect(() => {
    if (!account || !visible) return undefined;
    let live = true;
    (async () => {
      const info = await getChatMembers(ns, path).catch(() => null);
      const only = !!info?.private && info.members?.length === 1 && info.members[0].username === account;
      if (live) setAlone(only ? `${ns}/${path}` : null);
    })();
    return () => { live = false; };
  }, [ns, path, account, messages, revision, visible]);
  return !!account && alone === `${ns}/${path}`;
}

function useVisible() {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

// The chat just made with + New: its room puts the caret in the message box
// once, so the first message can be typed at once (T-087).
let focusComposerFor = null;

function NewChatForm({ inviteOnly, ns, account, canPrivate, onCreated, onCancel }) {
  const [title, setTitle] = useState('');
  // Private by default where it exists (multi mode): a new chat is for the
  // people you invite, not everyone who can read the workspace.
  const [isPrivate, setIsPrivate] = useState(true);
  const [folder, setFolder] = useState(DEFAULT_CHAT_FOLDER);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // The people to invite, picked here so a private chat starts with them
  // instead of being created and then filled in through Members.
  const [users, setUsers] = useState(null);
  const [picked, setPicked] = useState(() => new Set());
  const [who, setWho] = useState('');
  const path = chatPathFor(title, folder);

  useEffect(() => {
    if (!canPrivate || !ns) return undefined;
    let alive = true;
    setUsers(null);
    setPicked(new Set());
    getNamespaceUsers(ns)
      .then((u) => { if (alive) setUsers((u || []).filter((x) => x.username !== account)); })
      .catch(() => { if (alive) setUsers([]); });
    return () => { alive = false; };
  }, [ns, canPrivate, account]);

  const toggle = (id) => setPicked((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const shown = (users || []).filter((u) => !who.trim() || u.username.toLowerCase().includes(who.trim().toLowerCase()));

  const submit = async (e) => {
    e.preventDefault();
    if (!title.trim() || !ns) return;
    setBusy(true);
    setError('');
    try {
      await convertToChat(ns, path, title.trim(), canPrivate && (inviteOnly || isPrivate), [...picked]);
      focusComposerFor = `${ns}/${path}`;
      onCreated({ ns, path, private: canPrivate && (inviteOnly || isPrivate) });
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <form className="chat-new" onSubmit={submit}>
      <input
        autoFocus
        className="chat-input"
        placeholder="Chat name"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        maxLength={60}
      />
      <div className="chat-new-row">
        <input
          className="chat-input"
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          aria-label="Folder"
          placeholder="Folder"
        />
      </div>
      <div className="chat-new-path" title="The note this chat is stored in">{ns}/{path}</div>
      {canPrivate && (
        <label className="chat-new-private">
          <input type="checkbox" disabled={inviteOnly} checked={inviteOnly || isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} data-testid="chat-new-private" />
          Only people I invite
        </label>
      )}
      {canPrivate && (inviteOnly || isPrivate) && (
        <div className="chat-new-invite" data-testid="chat-new-invite">
          {users === null && <div className="chat-new-invite-note">Loading people…</div>}
          {users && users.length === 0 && (
            <div className="chat-new-invite-note">Nobody else has access to {ns} yet. You can add people later from Members.</div>
          )}
          {users && users.length > 0 && (
            <>
              <div className="chat-new-invite-note">
                {picked.size ? `${picked.size} invited, plus you` : 'Invite people (you can add more later)'}
              </div>
              {users.length > 6 && (
                <input className="chat-input" placeholder="Find someone" value={who}
                  onChange={(e) => setWho(e.target.value)} aria-label="Find someone to invite" />
              )}
              <ul className="chat-new-invite-list">
                {shown.map((u) => (
                  <li key={u.id}>
                    <label>
                      <input type="checkbox" checked={picked.has(u.id)} onChange={() => toggle(u.id)}
                        data-testid="chat-new-invite-user" />
                      {u.username}
                    </label>
                  </li>
                ))}
                {shown.length === 0 && <li className="chat-new-invite-note">No one matches.</li>}
              </ul>
            </>
          )}
        </div>
      )}
      {error && <div className="chat-error">{error}</div>}
      <div className="chat-new-row">
        <button type="button" className="chat-btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="chat-btn chat-btn-primary" disabled={busy || !title.trim() || !ns}>
          {busy ? 'Creating…' : 'Create chat'}
        </button>
      </div>
    </form>
  );
}

const PinIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9 4h6l-1 6 3 3H7l3-3z" /><path d="M12 13v7" />
  </svg>
);

// Pinned | All. Pinned shows only the chats you pinned, in pin order.
function ChatTabs({ tab, onTab, pinnedCount, allCount }) {
  return (
    <div className="chat-tabs" role="tablist">
      {[['pinned', `Pinned${pinnedCount ? ` ${pinnedCount}` : ''}`], ['all', `All ${allCount}`]].map(([id, label]) => (
        <button key={id} role="tab" aria-selected={tab === id} className={`chat-tab${tab === id ? ' active' : ''}`}
          onClick={() => onTab(id)} data-testid={`chat-tab-${id}`}>{label}</button>
      ))}
    </div>
  );
}

function ChatList({ picker, scope, chats, loading, error, openChat, onSelect, filter, onFilter, onMenu, pins, onTogglePin, tab }) {
  const f = filter.trim().toLowerCase();
  const inTab = chatsForTab(chats, pins || [], tab);
  const shown = f
    ? inTab.filter((c) => `${c.title} ${c.path}`.toLowerCase().includes(f))
    : inTab;
  // In the picker a row is title plus last message. The file path is added
  // only where two chats share a title, since then it is what tells them apart.
  const titleCount = new Map();
  if (picker) for (const c of chats) titleCount.set(c.title, (titleCount.get(c.title) || 0) + 1);
  if (error) return <div className="chat-empty chat-error">{error}</div>;
  // No chats: the hint sits where the list would start, with no filter for
  // nothing above it (it used to land at the bottom, under an empty list).
  const none = !picker && !loading && chats.length === 0;
  return (
    <>
      {none && (
        <div className="chat-empty chat-empty-start">
          {scope !== undefined ? <>No chats here yet. Start one with <b>+ New</b>.</> : <>No chats in this workspace yet. Create one with <b>+ New</b>, or right-click a folder and choose <b>New chat</b>.</>}
        </div>
      )}
      {!none && (scope !== undefined || inTab.length > 6) && (
        <input className="chat-input chat-filter" aria-label="Filter chats" placeholder="Filter chats" value={filter} onChange={(e) => onFilter(e.target.value)} />
      )}
      <ul className="chat-list-items">
        {shown.map((c) => {
          const active = openChat && openChat.ns === c.ns && openChat.path === c.path;
          const unread = active ? 0 : Math.max(0, c.count - readSeen(c.ns, c.path, scope));
          const pinned = !!pins && pins.includes(pinKey(c.ns, c.path));
          return (
            <li key={`${c.ns}/${c.path}`} className={`chat-list-row${pinned ? ' pinned' : ''}`}>
              {/* A sibling of the row's button, not inside it: a button
                  cannot hold another button. Hidden until hover, except on a
                  pinned chat, where it shows the pin is on. */}
              {pins && (
                <button
                  className={`chat-pin${pinned ? ' on' : ''}`}
                  onClick={() => onTogglePin(c)}
                  title={pinned ? 'Unpin' : 'Pin to the Pinned tab'}
                  aria-label={pinned ? `Unpin ${c.title}` : `Pin ${c.title}`}
                  aria-pressed={pinned}
                  data-testid="chat-pin"
                ><PinIcon /></button>
              )}
              <button
                className={`chat-list-item${active ? ' active' : ''}`}
                onClick={() => onSelect({ ns: c.ns, path: c.path, ...(scope !== undefined && { private: c.private }) })}
                onContextMenu={onMenu ? (e) => { e.preventDefault(); onMenu(e.clientX, e.clientY, c); } : undefined}
              >
                <span className="chat-list-top">
                  <span className="chat-list-title">
                    {c.private && <span className="chat-list-lock" title="Private: only invited people can open it" aria-label="Private"><LockIcon /></span>}
                    {c.title}
                  </span>
                  {c.askAgent && <span className="chat-list-ask" title={`Only ${c.askAgent} answers in this chat`}>Agent chat</span>}
                  {c.lastTime && <span className="chat-list-time">{formatChatTime(c.lastTime)}</span>}
                </span>
                <span className="chat-list-bottom">
                  <span className="chat-list-preview">
                    {c.lastText ? <><b>{c.lastAuthor}:</b> {plainPreview(c.lastText)}</> : <i>No messages yet</i>}
                  </span>
                  {unread > 0 && <span className="chat-unread" aria-label={`${unread} unread`}>{unread}</span>}
                </span>
                {(!picker || titleCount.get(c.title) > 1) && <span className="chat-list-path">{c.path}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {!loading && !error && chats.length > 0 && tab === 'pinned' && inTab.length === 0 && (
        <div className="chat-empty">
          Nothing pinned yet. Hover a chat in <b>All</b> and click the pin to keep it here.
        </div>
      )}
      {picker && !loading && shown.length === 0 && <div className="chat-empty">No matching chats</div>}
    </>
  );
}

// Only load the picker when opened. A docked room does not poll a second
// copy of the sidebar, and the message editor stays mounted while choosing.
function ChatSwitcher({ chat, scope, onSelect, title, focusTitle }) {
  const root = useRef(null);
  const trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    let closed = false;
    root.current.querySelector('input')?.focus();
    listChats(chat.ns).then(list => {
      if (!closed) setItems(list);
    }).catch(() => { if (!closed) setError('Could not load chats. Close and try again.'); });
    const outside = event => { if (!root.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      closed = true;
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open, chat.ns]);

  return <div className="nf-switch" ref={root} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      trigger.current.focus();
    }
  }}>
    <h2 tabIndex={-1} ref={focusTitle}>
      <button type="button" ref={trigger} aria-label={`${title}, Switch chat`} title={`Switch chat · ${chat.ns}/${chat.path}`}
        aria-expanded={open} onClick={() => {
          setFilter(''); setError(''); setItems(null); setOpen(!open);
        }}>
        <span>{title}</span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
    </h2>
    {open && <section className="nf-chat-picker" aria-label="Choose a chat">
      {!items && !error && <div role="status">Loading chats…</div>}
      <ChatList picker chats={items || []} loading={!items} error={error} openChat={chat} scope={scope}
        tab="all" filter={filter} onFilter={setFilter} onSelect={next => {
          setOpen(false);
          if (next.path !== chat.path) onSelect(next);
          else trigger.current.focus();
        }} />
    </section>}
  </div>;
}

const LockIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" />
  </svg>
);

// Who can read and post in this chat. An open chat is readable by everyone
// with access to the workspace; inviting someone (or "Make private") limits it
// to the people listed. Any member can add or remove anyone, and the server
// refuses removing the last one. The list itself is enforced on the server for
// every way of reaching the note, not just this view.
function ChatMembers({ chat, account, onClose, onChanged }) {
  const [state, setState] = useState(null); // { private, members }
  const [users, setUsers] = useState([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    setState(null);
    setError('');
    getChatMembers(chat.ns, chat.path)
      .then((s) => { if (alive) setState(s); })
      .catch((e) => { if (alive) setError(e.message); });
    getNamespaceUsers(chat.ns)
      .then((u) => { if (alive) setUsers(u || []); })
      .catch(() => { if (alive) setUsers([]); });
    return () => { alive = false; };
  }, [chat.ns, chat.path]);

  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      const next = await fn();
      setState(next);
      setPick('');
      onChanged?.(next);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const memberIds = new Set((state?.members || []).map((m) => m.id));
  const candidates = users.filter((u) => !memberIds.has(u.id) && u.username !== account);

  return (
    <div className="chat-agent chat-members" data-testid="chat-members">
      <div className="chat-agent-head">
        <strong>{state?.private ? 'Private chat' : 'Members'}</strong>
        <button className="chat-btn chat-btn-icon chat-agent-close" onClick={onClose} title="Close" aria-label="Close">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      {!state && !error && <p>Loading…</p>}
      {state && !state.private && (
        <p>
          Everyone with access to <b>{chat.ns}</b> can read and post here. A workspace admin can make
          it private, and then only the people listed can open it. Anyone can create a new private
          chat with <b>+ New</b>.
        </p>
      )}
      {state && state.private && (
        <>
          <p>Only these people can open this chat. Anyone you add can read the whole history.</p>
          <ul className="chat-members-list">
            {state.members.map((m) => (
              <li key={m.id}>
                <span>{m.username}{m.username === account ? ' (you)' : ''}</span>
                <button
                  className="chat-btn chat-btn-icon"
                  disabled={busy || state.members.length === 1}
                  onClick={() => run(() => removeChatMember(chat.ns, chat.path, m.id))}
                  title={state.members.length === 1 ? 'The last member cannot be removed' : (m.username === account ? 'Leave this chat' : `Remove ${m.username}`)}
                  aria-label={m.username === account ? 'Leave this chat' : `Remove ${m.username}`}
                  data-testid="chat-member-remove"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
                </button>
              </li>
            ))}
          </ul>
          <p className="chat-members-note">
            Membership limits who can open the chat here. A copy of the notes in a connected git
            remote is not covered by it.
          </p>
        </>
      )}
      {state && (
        <div className="chat-new-row">
          <select className="chat-input" value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Person to invite" data-testid="chat-member-pick">
            <option value="">{candidates.length ? 'Invite someone…' : 'Nobody else to invite'}</option>
            {candidates.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
          </select>
          <button className="chat-btn chat-btn-primary" disabled={busy || !pick}
            onClick={() => run(() => addChatMember(chat.ns, chat.path, Number(pick)))} data-testid="chat-member-add">
            Add
          </button>
          {!state.private && (
            <button className="chat-btn" disabled={busy} onClick={() => run(() => addChatMember(chat.ns, chat.path))} data-testid="chat-make-private">
              Make private
            </button>
          )}
        </div>
      )}
      {error && <div className="chat-error">{error}</div>}
    </div>
  );
}

// A popup over the chat view. Members and Agents open in one, from
// the chat's header or from a right-click on the chat in the list, so neither
// pushes the conversation down. Esc or a click outside closes it.
const closeIcon = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>;

function ChatDialog({ label, wide, onClose, children }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !e.defaultPrevented) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="chat-dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`chat-dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

// The warning before a chat is deleted. Deleting one ends the conversation
// for everyone in it, people and agents, so it says exactly that and asks
// once more. The server refuses anyone but the owner or an admin, and its
// reason is shown here if it does.
function ChatDeleteConfirm({ chat, onCancel, onConfirm }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="chat-agent chat-delete-confirm" data-testid="chat-delete-confirm">
      <div className="chat-agent-head">
        <strong>Delete this chat for everyone?</strong>
        <button className="chat-btn chat-btn-icon chat-agent-close" onClick={onCancel} title="Close (Esc)" aria-label="Close">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
        </button>
      </div>
      <p className="chat-delete-name"><b>{chat.title || chat.path}</b> <span>{chat.ns}/{chat.path}</span></p>
      <ul className="chat-delete-list">
        {chatDeleteConsequences(chat.count).map((line) => <li key={line}>{line}</li>)}
      </ul>
      {error && <div className="chat-error">{error}</div>}
      <div className="chat-agent-foot chat-delete-foot">
        <button className="chat-btn" onClick={onCancel} autoFocus>Cancel</button>
        <button
          className="chat-btn chat-btn-danger"
          disabled={busy}
          data-testid="chat-delete-confirm-button"
          onClick={async () => {
            setBusy(true);
            setError('');
            try { await onConfirm(); } catch (e) { setError(e.message); setBusy(false); }
          }}
        >{busy ? 'Deleting…' : 'Delete chat'}</button>
      </div>
    </div>
  );
}

// The chat's Agents panel. Two parts:
//   In this chat   every agent taking part: workspace agents that have
//                  answered or been mentioned here, and sessions with a saved
//                  job. Each with its status and its job in one line.
//   Add an agent   a Workspace agent from the Agent Den (runs on its own, so
//                  adding one just @mentions it), or Your session: a Claude or
//                  Codex session the person already has open, joined with a
//                  short prompt and `mdnest chat join`.
// It reads the saved jobs itself, so it also works for a chat opened from the
// list's right-click menu without opening it first.
export const WORKSPACE_AGENT_HELP = 'Lives in this namespace and answers when mentioned.';
export const YOUR_SESSION_HELP = 'Bring your open Claude or Codex session into this chat.';
const WORKSPACE_AGENT_DETAILS = 'A Workspace agent lives in the namespace (Agent Den). mdnest runs it, anyone can @mention it, an admin manages it, it stays.';
const YOUR_SESSION_DETAILS = 'Your session runs on your machine with your access, so it is right when the work needs your local files (code, a repo). It leaves when the work is done.';

function agentStatusLabel(a, mentioned) {
  if (!a.runnable) return String(a.whyNot || 'Unavailable').replace(/`/g, '');
  if (a.mode === 'manual') return mentioned ? 'Needs a pasted prompt' : 'Ready (copy a prompt)';
  if (a.status?.state === 'busy') return a.status.answering ? `Busy: ${a.status.answering}` : 'Busy';
  return 'Ready';
}

// What the agents in this chat are doing, on one quiet line above the message
// box, in both layouts. It is always there (empty when nobody is present) so
// the conversation never jumps when an agent comes or goes. It keeps its own
// clock: a poll that brings nothing new does not redraw the chat.
export function ChatPresence({ working, account, postingAs }) {
  const [, tick] = useState(0);
  const some = working.length > 0;
  useEffect(() => {
    if (!some) return undefined;
    const id = setInterval(() => tick((n) => n + 1), 15_000);
    return () => clearInterval(id);
  }, [some]);
  const line = workingLine(working, account, postingAs);
  return (
    <div className="chat-working" role="status" aria-live="polite" title={line?.title || ''} data-testid="chat-working">
      {line && <>
        {line.moving
          ? <span className="chat-moving-dots" aria-hidden="true"><i /><i /><i /></span>
          : <span className={line.active ? 'chat-active-dot' : 'chat-listening-dot'} aria-hidden="true" />}
        <span className="chat-working-text">{line.text}</span>
      </>}
    </div>
  );
}

export function ChatAgentPanel({ chat, serverAlias, onClose, workspaceAgents = null, agentsEnabled = false, onMention, onOpenDen, AgentMascot = null, decisionRoom }) {
  // A direct URL or a tree click can bypass the list that carries privacy.
  const [isPrivate, setPrivate] = useState(chat.private);
  useEffect(() => {
    if (!decisionRoom || !chat.checkMembership) return;
    let live = true;
    getChatMembers(chat.ns, chat.path).then(info => {
      if (live && info) setPrivate(info.private);
    }).catch(() => {}); // Keep the flag supplied by the list if unavailable.
    return () => { live = false; };
  }, [decisionRoom, chat.checkMembership, chat.ns, chat.path]);
  const [roles, setRoles] = useState({}); // each session's saved job, by name (kept in the note)
  const [prompts, setPrompts] = useState({});
  const [messages, setMessages] = useState([]);
  const [den, setDen] = useState(workspaceAgents); // [] when Agents is off, otherwise the latest catalogue
  const [MascotForAgent, setMascot] = useState(() => AgentMascot); // lazy agents chunk, only when enabled
  const [adding, setAdding] = useState('');
  const [infoOpen, setInfoOpen] = useState(''); // '' | 'workspace' | 'session'
  const [agentName, setAgentName] = useState('');
  const hue = agentName && chat.colors ? chat.colors.get(agentName) ?? unusedHue(agentName, new Set(chat.colors.values())) : null;
  const [agentJob, setAgentJob] = useState('');
  const [jobId, setJobId] = useState(''); // a preset id, or '' for none
  const [fullPrompt, setFullPrompt] = useState(false);
  // "Edit job" is open while there is no preset; picking one folds it to a
  // one-line summary. The person can always open it again, and it stays open.
  const [jobOpen, setJobOpen] = useState(!decisionRoom);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  // The person's own agents (Notes First). savedId is the one in the form.
  const [saved, setSaved] = useState(() => parseSavedAgents(''));
  const [savedReady, setSavedReady] = useState(false);
  const [savedId, setSavedId] = useState('');
  const savedQueue = useRef(Promise.resolve());
  const nameRef = useRef(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!decisionRoom) return;
    let live = true;
    loadSavedAgents().then((list) => { if (live) { setSaved(list); setSavedReady(true); } })
      .catch((e) => { if (live) setError(e.message); }); // the built-in ones still work
    return () => { live = false; };
  }, [decisionRoom]);
  // Shown at once, saved one after the other: several taps on an arrow must not
  // overtake each other.
  const changeSaved = (change) => {
    const run = savedQueue.current = savedQueue.current.then(async () => {
      try {
        const list = await changeSavedAgents(change);
        if (mounted.current && run === savedQueue.current) { setSaved(list); setError(''); }
        return true;
      } catch (e) {
        const list = await loadSavedAgents().catch(() => null);
        if (mounted.current) { if (list) setSaved(list); setError(e.message); }
        return false;
      }
    });
    setSaved((list) => { try { return change(list); } catch { return list; } }); // the save reports it
    return run;
  };
  const fillSession = (agent) => {
    setAdding('session'); setError(''); setWaitingAfter(null);
    setAgentName(agent?.name || ''); setAgentJob(agent?.job || ''); setSavedId(agent?.own ? agent.id : ''); setJobId(''); setJobOpen(!agent);
  };
  const generation = useRef(0);
  const loadChat = useCallback(async () => {
    const current = ++generation.current;
    try {
      // The panel needs the conversation to identify participants. An after
      // cursor at MAX_SAFE_INTEGER returns no messages at all.
      const r = await getChat(chat.ns, chat.path, 0);
      if (mounted.current && current === generation.current) { setRoles(r.agents || {}); setPrompts(r.prompts || {}); setMessages(r.messages || []); }
    } catch (e) { if (mounted.current && current === generation.current) setError(e.message); }
  }, [chat.ns, chat.path]);
  useEffect(() => {
    mounted.current = true;
    loadChat();
    const timer = setInterval(loadChat, CHAT_POLL_MS);
    return () => { mounted.current = false; generation.current++; clearInterval(timer); };
  }, [loadChat]);
  useEffect(() => {
    if (!agentsEnabled) { setDen([]); return undefined; }
    if (workspaceAgents?.length && AgentMascot) { setDen(workspaceAgents); setMascot(() => AgentMascot); return undefined; }
    // Opened from the chat list (no room loaded), or before ChatRoom's lazy
    // agents chunk landed: fetch the catalogue and Mascot through that same
    // chunk. Never reached when Agents is off.
    let active = true;
    loadWithRetry(() => import('../agents/Agents.jsx'))
      .then(async (ui) => { const v = await ui.listAgents(chat.ns); if (active) { setDen(v.agents || []); setMascot(() => ui.Mascot); } })
      .catch(() => { if (active) setDen([]); });
    return () => { active = false; };
  }, [agentsEnabled, workspaceAgents, AgentMascot, chat.ns]);
  useEffect(() => {
    // Status changes while this panel is open (busy -> ready, queued count,
    // last answer/error). The room's snapshot is not enough. Off mode does
    // not import or request any workspace-agent code.
    if (!agentsEnabled) return undefined;
    let active = true;
    const refresh = () => loadWithRetry(() => import('../agents/agentsApi.js'))
      .then((api) => api.listAgents(chat.ns))
      .then((v) => { if (active) setDen(v.agents || []); })
      .catch(() => {});
    const timer = setInterval(refresh, 15000);
    return () => { active = false; clearInterval(timer); };
  }, [agentsEnabled, chat.ns]);
  const saveJob = async (name, job) => {
    setSaving(true); setError('');
    try { await saveChatAgentRole(chat.ns, chat.path, name, job); await loadChat(); return true; }
    catch (e) { setError(e.message); return false; }
    finally { setSaving(false); }
  };
  const editSession = (name) => { setAdding('session'); setAgentName(name); setAgentJob(prompts[name] ?? roles[name] ?? ''); setSavedId(''); setJobId(''); setJobOpen(true); setTimeout(() => nameRef.current?.focus(), 0); };

  // Who takes part: workspace agents that posted or were directly mentioned
  // here, then sessions with a saved job (and not a workspace agent of the
  // same name). The latest event wins: the question's @mention comes before
  // the reply, and a new question after an old reply needs a new paste.
  // An ask-chat has one agent, named or not, and no way to add another.
  const askAgent = agentsEnabled ? chat.askAgent || '' : '';
  const denAgents = decisionRoom ? [] : (den || []).filter((a) => !askAgent || a.handle.toLowerCase() === askAgent.toLowerCase());
  const denByName = new Map(denAgents.map((a) => [a.handle.toLowerCase(), a]));
  const here = [];
  const seen = new Set();
  for (const a of denAgents) {
    const key = a.handle.toLowerCase();
    const lastPosted = messages.findLastIndex((m) => m.author?.toLowerCase() === key && m.meta?.globalAgent && m.meta?.agentMode);
    const lastMention = decisionRoom ? -1 : messages.findLastIndex((m) => m.author?.toLowerCase() !== key && (askAgent ? m.author !== 'System' : mentionsName(m.text, a.handle) && !/(^|[^\w@])@(all|everyone)\b/i.test(m.text || '')));
    if (!askAgent && lastPosted < 0 && lastMention < 0) continue;
    seen.add(key);
    here.push({ kind: 'workspace', name: a.handle, agent: a, mentioned: lastMention > lastPosted });
  }
  for (const [name, job] of Object.entries(askAgent ? {} : roles)) {
    if (seen.has(name.toLowerCase()) || denByName.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    here.push({ kind: 'session', name, job });
  }
  const notHere = denAgents.filter((a) => !seen.has(a.handle.toLowerCase()));
  const prompt = fullPrompt
    ? agentInstructions(serverAlias, chat.ns, chat.path, agentName || 'AGENT_NAME', agentJob, !!decisionRoom)
    : shortAgentPrompt(serverAlias, chat.ns, chat.path, agentName || 'AGENT_NAME', agentJob);
  const [waitingAfter, setWaitingAfter] = useState(null);
  const responded = waitingAfter !== null && messages.some(m => m.n > waitingAfter && m.author === agentName);
  useEffect(() => { setCopied(false); setWaitingAfter(null); }, [prompt]);
  const presetButton = (j) => (
    <button key={j.id} type="button" role="radio" aria-checked={jobId === j.id}
      className={`chat-role${jobId === j.id ? ' active' : ''}`} title={j.description}
      onClick={() => {
        const nextId = jobId === j.id ? '' : j.id;
        const next = applyJob({ name: agentName, job: agentJob, prevId: jobId }, nextId);
        setAgentName(next.name); setAgentJob(next.job); setJobId(nextId); setJobOpen(!nextId);
      }}>{j.label}</button>
  );

  const presets = <>
    <div className="chat-agent-step">Start from a job, or skip it</div>
    <div className="chat-agent-roles" role="radiogroup" aria-label="Start from a job" data-testid="chat-job-presets">
      {JOB_PRESETS.map(presetButton)}
    </div>
    <div className="chat-agent-hint">Software team</div>
    <div className="chat-agent-roles" role="radiogroup" aria-label="Software team job">
      {SOFTWARE_TEAM.map(presetButton)}
    </div>
  </>;
  const agentList = (
    <section className="chat-agents-here" data-testid="chat-agents-here" aria-label="In this chat">
      <div className="chat-agent-step">{decisionRoom ? 'Saved jobs in this chat' : 'In this chat'}</div>
      {here.length === 0 && <p className="chat-agent-hint">{!askAgent ? 'No agents here yet. Add one below.' : den === null ? 'Loading the agent...' : `${askAgent} is not in this workspace any more.`}</p>}
      {here.map((p) => (
        <div key={p.name} className="chat-agent-saved-row chat-agent-here-row" data-testid="chat-agent-row" data-name={p.name}>
          {p.kind === 'workspace' && MascotForAgent && <MascotForAgent id={p.agent.mascot} size={decisionRoom ? 28 : 20} />}
          <strong style={{ color: chat.colors?.has(p.name) ? nameColor(chat.colors.get(p.name)) : `var(${colorForAuthor(p.name)})` }}>{p.name}</strong>
          <span className="chat-agent-saved-role">{jobLine(p.kind === 'workspace' ? p.agent.prompt : p.job)}</span>
          <span className="chat-agent-kind">{p.kind === 'workspace' ? 'Workspace agent' : 'Your session'}</span>
          {p.kind === 'workspace' && <span className="chat-agent-state">{agentStatusLabel(p.agent, p.mentioned)}</span>}
          {p.kind === 'session' && (
            <>
              <button type="button" className="chat-btn" aria-label={`Edit ${p.name}'s job`} onClick={() => editSession(p.name)}>Edit job</button>
              <button type="button" className="chat-btn chat-btn-icon" disabled={saving} onClick={() => saveJob(p.name, '')}
                title={`Remove ${p.name}'s job`} aria-label={`Remove ${p.name}'s job`}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>
              </button>
            </>
          )}
        </div>
      ))}
    </section>
  );

  return (
    <div className={decisionRoom ? "chat-agent nf-connect" : "chat-agent"} data-testid="chat-agent">
      <div className="chat-agent-head">
        <strong>{decisionRoom ? 'Add agent' : 'Agents'}</strong>
        <button className="chat-btn chat-btn-icon chat-agent-close" onClick={onClose} title="Close (Esc)" aria-label="Close">{closeIcon}</button>
      </div>
      {decisionRoom ? <p className="chat-agent-sub">Copy the prompt into Claude or Codex to join <b>{chat.title || chat.path}</b>.</p>
        : <p className="chat-agent-sub">In <b>{chat.title || chat.path}</b>. {adding === 'session' ? 'Bring your own session into this chat.' : askAgent && chat.askDirect ? `Type a question and ${askAgent} answers. No @name needed.` : <>Mention an agent with <code>@name</code> to ask it something.</>}</p>}
      {adding === 'session' && <button type="button" className="chat-btn chat-agent-back" onClick={() => setAdding('')}><span aria-hidden="true">← </span>Back to agents</button>}
      {isPrivate && !askAgent && (
        <p className="chat-agent-private" data-testid="chat-agent-private">
          This chat is private. Run <code>mdnest whoami</code> in the agent session to check that it is signed in as a member.
        </p>
      )}

      {decisionRoom && !askAgent && adding !== 'session' && <SavedAgents agents={saved} ready={savedReady} onUse={fillSession} onNew={() => fillSession(null)} onChange={changeSaved} />}
      {adding !== 'session' && (!decisionRoom || here.length > 0) && agentList}

      {askAgent && <p className="chat-agent-hint" data-testid="chat-agent-only">This chat is only for {askAgent}, so no other agent can be added. Mention other agents in an ordinary chat.</p>}
      {!decisionRoom && adding !== 'session' && !askAgent && <section className="chat-agents-add" aria-label="Add an agent">
        <div className="chat-agent-step">Add an agent</div>
        <div className="chat-agent-kind-choice">
          <div className="chat-agent-kind-card" data-testid="chat-add-workspace">
            <strong>Workspace agent</strong>
            <p className="chat-agent-hint">{WORKSPACE_AGENT_HELP} <button type="button" className="chat-agent-info" data-testid="agent-kind-info" aria-label="About workspace agents" aria-expanded={infoOpen === 'workspace'} onClick={() => setInfoOpen(infoOpen === 'workspace' ? '' : 'workspace')}>?</button></p>
            {infoOpen === 'workspace' && <p className="chat-agent-hint chat-agent-info-text">{WORKSPACE_AGENT_DETAILS}</p>}
            {den === null && <p className="chat-agent-hint">Loading the Agent Den...</p>}
            {den && den.length === 0 && <p className="chat-agent-hint">No workspace agents here. An admin can add them in the Agent Den.</p>}
            {den && den.length > 0 && notHere.length === 0 && <p className="chat-agent-hint">All workspace agents are here. <button type="button" className="chat-agent-den-link" data-testid="open-agent-den" onClick={onOpenDen} disabled={!onOpenDen}>Manage them in the Agent Den</button></p>}
            {notHere.map((a) => (
              <div key={a.handle} className="chat-den-agent" data-testid="chat-den-agent" data-name={a.handle}>
                <span className="chat-den-agent-name">@{a.handle}</span>
                <span className="chat-agent-hint">{a.runnable ? jobLine(a.prompt) : String(a.whyNot || '').replace(/`/g, '')}</span>
                <button type="button" className="chat-btn" disabled={!a.runnable || !onMention} onClick={() => { onMention?.(a.handle); onClose?.(); }}
                  title={onMention ? `Put @${a.handle} in the message box` : undefined}>Mention</button>
              </div>
            ))}
          </div>
          <div className="chat-agent-kind-card">
            <strong>Your session</strong>
            <p className="chat-agent-hint">{YOUR_SESSION_HELP} <button type="button" className="chat-agent-info" data-testid="agent-kind-info" aria-label="About your session" aria-expanded={infoOpen === 'session'} onClick={() => setInfoOpen(infoOpen === 'session' ? '' : 'session')}>?</button></p>
            {infoOpen === 'session' && <p className="chat-agent-hint chat-agent-info-text">{YOUR_SESSION_DETAILS}</p>}
            <button type="button" className="chat-btn" onClick={() => setAdding('session')}>Your session</button>
          </div>
        </div>
      </section>}

      {adding === 'session' && (
        <section className="chat-agent-session" aria-label="Your session">
          {!decisionRoom && presets}
          {decisionRoom && <span className="chat-agent-step">Agent name</span>}
          <div className="chat-agent-name-wrap">
            {hue !== null && <i aria-hidden="true" style={{ background: nameColor(hue) }} />}
            <input
              className="chat-input chat-agent-name"
              ref={nameRef}
              autoFocus={decisionRoom}
              placeholder={decisionRoom ? 'e.g. Reviewer' : 'Name, e.g. codxu'}
              value={agentName}
              onChange={(e) => setAgentName(e.target.value.replace(/[^\w.-]/g, ''))}
              maxLength={40}
              aria-label="Agent name"
            />
          </div>
          {jobId && <p className="chat-agent-hint chat-agent-job-line">{jobLine(agentJob)}</p>}
          <details className="chat-agent-job" open={jobOpen} onToggle={(e) => setJobOpen(e.currentTarget.open)}>
            <summary>{decisionRoom ? 'Job (optional)' : 'Edit job'}</summary>
            <textarea
              {...NO_GRAMMAR_ASSIST}
              className="chat-input chat-agent-intent"
              placeholder="What should this session do here? e.g. Review the API pull requests and flag anything touching auth."
              value={agentJob}
              onChange={(e) => setAgentJob(e.target.value)}
              maxLength={MAX_JOB}
              rows={3}
              aria-label="Job"
            />
          </details>
          {(!decisionRoom || jobOpen) && <button type="button" className="chat-btn" disabled={saving || !agentName || !agentJob.trim()}
            onClick={() => saveJob(agentName, agentJob)}>{saving ? 'Saving...' : decisionRoom ? 'Save job in this chat' : 'Save job'}</button>}
          {decisionRoom && savedReady && agentName && agentJob.trim() && !saved.some((a) => a.name === agentName && a.job === agentJob) && <button type="button" className="chat-btn"
            onClick={() => { const id = savedId || newAgentId(); changeSaved(saveAgent({ id, name: agentName, job: agentJob })).then((ok) => { if (ok) setSavedId(id); }); }}>{savedId ? 'Save changes to my agents' : 'Save to my agents'}</button>}
          <div className="chat-agent-step">{decisionRoom ? 'Join prompt' : 'Paste this into your Claude or Codex session'}</div>
          <pre data-testid="chat-agent-prompt">{decisionRoom && !agentName ? 'Enter a name to generate the prompt.' : prompt}</pre>
          <button type="button" className="chat-btn chat-agent-full" onClick={() => setFullPrompt((v) => !v)} aria-pressed={fullPrompt}>
            {fullPrompt ? 'Show short prompt' : 'Show full instructions'}
          </button>
          {!fullPrompt && <p className="chat-agent-hint">If your CLI lacks <code>mdnest chat join</code>, use the full instructions.</p>}
          <div className="chat-agent-foot">
            {decisionRoom ? <span role="status">{responded ? `${agentName} posted in this chat.`
              : waitingAfter !== null ? `Waiting for ${agentName} to post. Paste the prompt in Claude or Codex.`
              : agentJob.trim() ? 'Copying also saves this job.' : ''}</span>
              : <span className="chat-agent-mcp">MCP clients: <code>read_chat</code>, <code>post_chat</code>, <code>wait_chat</code>.</span>}
            <button
              className="chat-btn chat-btn-primary"
              disabled={decisionRoom && !agentName}
              onClick={() => {
                const done = copyPlainText(prompt);
                const copyByHand = () => { if (!done) setError('Select the prompt above and copy it manually.'); };
                if (done) {
                  setError('');
                  if (hue !== null) chat.chooseColor(agentName, hue);
                  if (decisionRoom) setWaitingAfter(messages.at(-1)?.n ?? 0);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }
                // The job is also saved, so the server can keep reminding the
                // session after its context fills up. That holds when the
                // browser refused to copy and the prompt is copied by hand.
                if (agentName && agentJob.trim()) saveJob(agentName, agentJob).then((saved) => { if (saved) copyByHand(); });
                else copyByHand();
              }}
            >{copied ? 'Copied!' : 'Copy prompt'}</button>
          </div>
        </section>
      )}
      {error && <div className="chat-error">{error}</div>}
    </div>
  );
}

// Name colors are a personal display preference. A workspace keeps its
// assignments even if the first person in a conversation changes.
function chatInitials(name) {
  const parts = (name || '').trim().split(/[\s._-]+/).filter(Boolean);
  if (!parts.length) return initialOf(name);
  const first = Array.from(parts[0])[0];
  const last = parts.length > 1 ? Array.from(parts.at(-1))[0] : '';
  return (first + last).toUpperCase();
}

function readHues(key) {
  try {
    const entries = JSON.parse(localStorage.getItem(key) || '[]');
    return new Map(entries.filter(([name, hue]) =>
      typeof name === 'string' && Number.isFinite(hue) && hue >= 0 && hue < 360));
  } catch { return new Map(); }
}

// The name determines the preferred hue. When it clashes, the result
// depends on which names this browser has already seen.
function unusedHue(name, taken) {
  let start = 0;
  for (const ch of name) start = (Math.imul(start, 31) + ch.codePointAt(0)) >>> 0;
  const preferred = (start * 137.508) % 360;
  if (!taken.size) return preferred;
  const ordered = [...taken].sort((a, b) => a - b);
  if (ordered.every(other => {
    const distance = Math.abs(preferred - other);
    return Math.min(distance, 360 - distance) >= 24;
  })) return preferred;
  // Split the widest available arc, including the gap across zero.
  let best = 0;
  let hue = preferred;
  for (const [i, angle] of ordered.entries()) {
    const gap = (ordered[i + 1] ?? ordered[0] + 360) - angle;
    if (gap > best) {
      best = gap;
      hue = (angle + gap / 2) % 360;
    }
  }
  return hue;
}

function colorOptions(colors) {
  const taken = new Set(colors.values());
  return Array.from({ length: 12 }, (_, index) => {
    const hue = unusedHue(String(index), taken);
    taken.add(hue);
    return hue;
  }).sort((a, b) => a - b);
}

// shared: the colors the server handed out for the names in this chat, the
// same for everyone. They win over what this browser picked; the browser only
// picks for names the server has not colored (an agent that has not posted, or
// an older server).
function useNameColors(enabled, account, ns, messages, agents, shared) {
  const key = 'mdnest_name_colors:' + JSON.stringify([account, ns]);
  const [saved, setSaved] = useState(() => enabled ? readHues(key) : new Map());
  function persist(next) {
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* memory only */ }
  }
  // What this browser picks is kept apart from the server's colors: a shared
  // hue written into storage would travel to other tabs and fight a newer one.
  const local = useMemo(() => {
    if (!enabled) return saved;
    const missing = participants(messages, agents).filter(name => name && !saved.has(name) && !(shared && Object.hasOwn(shared, name))).sort();
    if (!missing.length) return saved;
    const next = new Map(saved);
    const taken = new Set([...saved.values(), ...Object.values(shared || {})]);
    for (const name of missing) {
      const hue = unusedHue(name, taken);
      taken.add(hue);
      next.set(name, hue);
    }
    return next;
  }, [enabled, saved, messages, agents, shared]);
  const colors = useMemo(() => {
    if (!enabled || !shared) return local;
    const all = new Map(local);
    // Same range check as the hues read from local storage.
    for (const [name, hue] of Object.entries(shared)) if (Number.isFinite(hue) && hue >= 0 && hue < 360) all.set(name, hue);
    return all;
  }, [enabled, local, shared]);
  useEffect(() => {
    if (!enabled) return;
    const sync = e => { if (e.key === key) setSaved(readHues(key)); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [enabled, key]);
  useEffect(() => {
    if (local !== saved) persist(local);
  }, [local, saved, key]);
  function choose(name, hue) {
    const latest = readHues(key);
    const base = latest.size ? latest : local;
    if ([...base.values()].includes(hue)) return;
    persist(new Map(base).set(name, hue));
  }
  return [colors, choose];
}

const nameColor = hue => `oklch(var(--chat-name-lightness) 0.115 ${hue})`;

function ColorPicker({ name, colors, shared, onChoose, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal?.();
    return () => el.close?.();
  }, []);
  return <dialog ref={dialog} className="nf-color-picker" aria-label={`Color for ${name}`} onCancel={onClose}>
    <div className="chat-agent-head"><strong style={{ color: nameColor(colors.get(name)) }}>Color for {name}</strong>
      <button className="chat-btn" onClick={onClose} aria-label="Close color picker">{closeIcon}</button>
    </div>
    <p>{shared ? 'Choose an unused color. Everyone in this workspace sees it.' : 'Choose an unused color for this workspace. Saved in this browser.'}</p>
    <div className="nf-color-options">
      {colorOptions(colors).map(hue =>
        <button key={hue} type="button" style={{ color: nameColor(hue) }}
          aria-label={`Use hue ${Math.round(hue)} degrees`} onClick={() => onChoose(name, hue)} />)}
    </div>
  </dialog>;
}

function ChatRoom({ onOpenDen, currentNote, restoreWork, workSnapshot, notesFirst, roomControls, isMobile, quote, onClearQuote, chat, account, serverAlias, agentsEnabled, onOpenNote, onOpenChat, onBack, onActivity, onDialog, onGone, onUnavailable, action, membersRevision }) {
  const [agentUI, setAgentUI] = useState(null);
  const [globalAgents, setGlobalAgents] = useState([]);
  const [agentCalls, setAgentCalls] = useState([]);
  useEffect(() => {
    if (!agentsEnabled) { setAgentUI(null); setGlobalAgents([]); return; }
    let active = true;
    let refresh;
    loadWithRetry(() => import('../agents/Agents.jsx')).then((ui) => {
      if (!active) return;
      setAgentUI(ui);
      refresh = setInterval(() => ui.listAgents(chat.ns).then((v) => { if (active) setGlobalAgents(v.agents); }).catch(() => {}), 15000);
      return ui.listAgents(chat.ns).then((v) => { if (active) setGlobalAgents(v.agents); });
    }).catch((e) => { if (active) setError(e.message); });
    return () => { active = false; clearInterval(refresh); };
  }, [agentsEnabled, chat.ns]);
  const globalAgent = (name) => typeof name === 'string' ? globalAgents.find((a) => a.handle.toLowerCase() === name.toLowerCase()) : undefined;
  const [doc, setDoc] = useState(null); // { title, description, you, owner, canDelete }
  // Set when the chat disappears under you: 'deleted' (404: deleted or
  // moved) or 'removed' (403: taken off a private chat's member list). The
  // view stops polling and says so, instead of repeating an error. 'off':
  // Chats was switched off on this server. The chat is still there, so the
  // view keeps asking and goes on by itself when Chats is on again.
  const [gone, setGone] = useState(null);
  // mdnest's right-click menu in the room: { x, y, n (message) | null, selection }.
  const [roomMenu, setRoomMenu] = useState(null);
  const goneFrom = (e) => (e?.featureOff ? 'off' : e?.status === 404 ? 'deleted' : e?.status === 403 ? 'removed' : null);
  const [working, setWorking] = useState([]); // who said they are busy, from the server
  const [work, setWork] = useState({}); // the chat's goal and where it stands
  const [contexts, setContexts] = useState({}); // each agent's last /context report, by name
  const askAgent = agentsEnabled ? doc?.askAgent || '' : ''; // the one agent of an ask-chat
  const askDirect = !!askAgent && doc.askPrivate; // your own ask-chat: no @name needed
  const [agents, setAgents] = useState({}); // each agent's saved role, by name (kept in the note)
  const [messages, setMessages] = useState([]);
  const onlyYou = useOnlyYou({ ns: chat.ns, path: chat.path, account, messages: messages.length, revision: membersRevision });
  const [error, setError] = useState('');
  // Kept per chat, so opening another chat and coming back keeps what was typed.
  const scope = notesFirst ? account || null : undefined;
  // Unsent text is per person wherever there are accounts, also in the classic
  // view, so nobody else signing in on this browser is shown it (T-159).
  // `account` is null in single-user mode, and undefined where there are
  // accounts but this page does not know whose it is (chat.js: false).
  const draftScope = account === undefined ? false : notesFirst ? scope : account || undefined;
  const [editing, edit] = useState(null);
  const [sharedColors, setSharedColors] = useState(null);
  const [colorNames, setColorNames] = useState([]); // shared names you may recolor
  const canRecolor = (name) => !sharedColors || !Object.hasOwn(sharedColors, name) || colorNames.includes(name);
  const [colors, chooseLocalColor] = useNameColors(notesFirst, account, chat.ns, messages, agents, sharedColors);
  // A name the server colors is changed on the server, so everyone sees it.
  // The server says no to a taken color and to someone else's name.
  const chooseColor = async (name, hue) => {
    if (!sharedColors || !Object.hasOwn(sharedColors, name)) return chooseLocalColor(name, hue);
    try {
      const r = await setChatColor(chat.ns, chat.path, name, hue);
      setSharedColors(r.colors || null);
    } catch (e) { setError(e.message); }
  };
  const [colorTarget, setColorTarget] = useState(null);
  // Colorful message backgrounds (one tint per author) or plain ones. A
  // matter of taste, kept in this browser like the name colors.
  const [plainMessages, setPlainMessages] = useState(() => {
    try { return localStorage.getItem('mdnest_chat_plain') === '1'; } catch { return false; }
  });
  const togglePlainMessages = () => setPlainMessages(plain => {
    try { localStorage.setItem('mdnest_chat_plain', plain ? '0' : '1'); } catch { /* private window */ }
    return !plain;
  });
  // Work opens over the chat. It is mounted on first use and then stays, so
  // its tab, scroll position and typed text are there the next time.
  const [workOpen, setWorkOpen] = useState(restoreWork ? restoreWork.open !== false : null);
  const workToggle = useRef(null);
  const roomRef = useRef(null);
  const showWork = !!(workOpen && doc && !gone && !quote);
  function closeWork(n) {
    setWorkOpen(false);
    if (n == null) return;
    requestAnimationFrame(() => { // after the popup has given the focus back
      const node = scrollRef.current?.querySelector('[data-n="' + n + '"]');
      if (!node) return;
      node.tabIndex = -1;
      node.focus({ preventScroll: true });
      node.scrollIntoView({ block: 'center' });
    });
  }
  const [draft, setDraft] = useState(() => loadDraft(chat.ns, chat.path, draftScope));
  useEffect(() => { saveDraft(chat.ns, chat.path, draft, draftScope); }, [chat.ns, chat.path, draft, draftScope]);
  const [sending, setSending] = useState(false);
  const [postingAs, setPostingAs] = useState(() => {
    if (notesFirst) return '';
    try { return localStorage.getItem(AS_KEY) || ''; } catch { return ''; }
  });
  const [caret, setCaret] = useState(0);
  const draftRef = useRef(null);
  // The draft grows with its content, wrapped lines included, up to a cap
  // (then it scrolls). Measured from scrollHeight after each change.
  useLayoutEffect(() => {
    const el = draftRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = Math.max(120, Math.round(window.innerHeight * 0.4));
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [draft]);
  const [gifs, setGifs] = useState([]);
  const [showGifs, setShowGifs] = useState(false);
  const scrollRef = useRef(null);
  // The view jumps to the bottom only when the chat opens and when you send.
  // Messages from others never move it: they raise a "N new messages" pill
  // instead, and you scroll yourself (or click it).
  const followNext = useRef(true);
  // Set on the first load only: the spot to return to instead of the bottom
  // (see rememberScroll). A send still jumps to the bottom.
  const restoreSpot = useRef(null);
  const [unseen, setUnseen] = useState(0);
  const shownRef = useRef(new Set()); // message numbers already on screen
  const countRef = useRef(0);
  const visible = useVisible();

  const effectiveAs = postingAs.trim() || doc?.you || account || '';

  const [reloadNonce, setReloadNonce] = useState(0);
  const [reloading, setReloading] = useState(false);

  // Load from scratch when the chat changes, or on Refresh. Refresh re-reads
  // the WHOLE note rather than "after N", so it also picks up a message that
  // was edited or removed by hand in the editor, which polling never sees.
  useEffect(() => {
    let cancelled = false;
    if (reloadNonce === 0) {
      setDoc(null);
      setMessages([]);
      setAgentCalls([]);
      restoreSpot.current = recallScroll(chat.ns, chat.path, scope);
    }
    setError('');
    countRef.current = 0;
    followNext.current = true;
    setUnseen(0);
    getChat(chat.ns, chat.path, 0)
      .then((r) => {
        if (cancelled) return;
        setGone(null);
        setDoc({ title: r.title, description: r.description, you: r.you, owner: r.owner, canDelete: !!r.canDelete, canPost: r.canPost !== false, askPrivate: !!r.askPrivate, crew: (r.room?.max_agent_turns || 0) > 0 && r.room?.crew_status !== 'completed', askAgent: typeof r.askAgent === 'string' ? r.askAgent : '' });
        setMessages(r.messages || []);
        setSharedColors(r.colors || null);
        setColorNames(r.colorNames || []);
        setWorking(r.working || []);
        setWork({ goal: r.goal || '', now: r.now || null, queue: r.queue });
        setContexts(r.contexts || {});
        setAgents(r.agents || {});
        setAgentCalls(r.agentCalls || []);
        countRef.current = r.count;
        writeSeen(chat.ns, chat.path, r.count, scope);
      })
      .catch((e) => {
        if (cancelled) return;
        if (e.featureOff) { setGone('off'); return; }
        // The side panel reopens its chat after a reload. If that chat has
        // since gone, or you were taken off it, it quietly goes back to the
        // list rather than reopening on an error.
        if ((e.status === 404 || e.status === 403) && onUnavailable) { onUnavailable(); return; }
        // Opening a deleted chat says so. A 403 on the FIRST load is a chat
        // you were never let into, which the error line below explains.
        if (e.status === 404) setGone('deleted');
        else setError(e.message);
      })
      .finally(() => { if (!cancelled) setReloading(false); });
    return () => { cancelled = true; };
  }, [chat.ns, chat.path, reloadNonce]);

  useEffect(() => {
    let cancelled = false;
    listChatGifs(chat.ns).then((g) => { if (!cancelled) setGifs(g); }).catch(() => {});
    return () => { cancelled = true; };
  }, [chat.ns, reloadNonce]);

  const poll = useCallback(async () => {
    try {
      const r = await getChat(chat.ns, chat.path, countRef.current);
      if (r.messages?.length) {
        // Your own post comes back once more from the next poll (it starts
        // from the old count); it is already on screen, so it is not new.
        const fresh = r.messages.filter((m) => !shownRef.current.has(m.n)).length;
        if (fresh) setUnseen((u) => u + fresh);
        // The one exception to "others never scroll the view": the note with
        // the "Ask X in its own chat" button answers what you just typed.
        if (fresh && scrollRef.current && atBottom(scrollRef.current) && r.messages.some((m) => m.author === 'System' && m.meta?.agentElsewhere)) followNext.current = true;
        setMessages((cur) => mergeMessages(cur, r.messages));
        onActivity?.();
      }
      countRef.current = Math.max(countRef.current, r.count);
      writeSeen(chat.ns, chat.path, countRef.current, scope);
      setWorking(sameOr(r.working || []));
      setWork(sameOr({ goal: r.goal || '', now: r.now || null, queue: r.queue }));
      setContexts(sameOr(r.contexts || {}));
      setAgents(sameOr(r.agents || {}));
      setSharedColors(sameOr(r.colors || null));
      setColorNames(sameOr(r.colorNames || []));
      setAgentCalls(sameOr(r.agentCalls || []));
      const crew = (r.room?.max_agent_turns || 0) > 0 && r.room?.crew_status !== 'completed';
      const canPost = r.canPost !== false;
      if (typeof r.canDelete === 'boolean') setDoc((d) => (d && (d.canDelete !== r.canDelete || d.crew !== crew || d.canPost !== canPost) ? { ...d, canDelete: r.canDelete, canPost, crew } : d));
      setError('');
      setGone(null);
    } catch (e) {
      const g = goneFrom(e);
      if (g) setGone(g);
      else setError(e.message);
    }
  }, [chat.ns, chat.path, onActivity]);

  useEffect(() => {
    if (!visible || (gone ? gone !== 'off' : !doc)) return undefined;
    // Chats was off before the first load: load it again rather than poll.
    const id = setInterval(doc ? poll : () => setReloadNonce((n) => n + 1), CHAT_POLL_MS);
    return () => clearInterval(id);
  }, [doc, visible, gone, poll]);

  const atBottom = (el) => el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  useEffect(() => {
    shownRef.current = new Set(messages.map((m) => m.n));
    const el = scrollRef.current;
    if (!el) return;
    if (followNext.current && messages.length) {
      const spot = restoreSpot.current;
      restoreSpot.current = null;
      const node = spot?.n != null ? el.querySelector(`[data-n="${spot.n}"]`) : null;
      if (node) el.scrollTop += node.getBoundingClientRect().top - el.getBoundingClientRect().top + spot.offset;
      else el.scrollTop = el.scrollHeight;
      followNext.current = false;
      setUnseen(0);
    } else if (el.scrollHeight <= el.clientHeight) {
      setUnseen(0); // everything fits: nothing is out of sight
    }
  }, [messages]);

  // Keep the newest message visible when the same room gets narrower.
  // A reader further up the conversation keeps their own position.
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!notesFirst || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (following.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [notesFirst]);
  const onScroll = () => {
    const el = scrollRef.current;
    following.current = !!el && atBottom(el);
    if (following.current) setUnseen(0);
  };

  // Remember the reading spot when this view goes away (a tab switch, Expand,
  // Pin, another chat), measured once here rather than on every scroll. A
  // layout-effect cleanup runs while the list is still on the page.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    return () => {
      if (!el || !el.isConnected) return;
      if (atBottom(el)) { rememberScroll(chat.ns, chat.path, { n: null }, scope); return; }
      // The first message still (partly) in view, and how far into it.
      const top = el.getBoundingClientRect().top;
      for (const node of el.querySelectorAll('.chat-msg')) {
        const r = node.getBoundingClientRect();
        if (r.bottom > top) {
          rememberScroll(chat.ns, chat.path, { n: node.dataset.n, offset: top - r.top }, scope);
          return;
        }
      }
    };
  }, [chat.ns, chat.path]);

  const showNew = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    setUnseen(0);
  };

  const send = async (override) => {
    const text = (typeof override === 'string' ? override : draft).trim();
    if (!text || sending) return;
    setSending(true);
    try {
      let r;
      if (agentsEnabled && doc?.canPost === false) {
        // Same target rule as the server: @all goes to the Coordinator or
        // first ready agent, and an ask-chat never reaches another agent.
        const named = agentUI?.agentTargets?.(globalAgents, text, askAgent) || [];
        const targets = named.length || !askDirect || mentionsSomeone(text) ? named : globalAgents.filter((a) => a.handle.toLowerCase() === askAgent.toLowerCase());
        if (targets.length !== 1 || !agentUI) throw new Error('This chat is read-only. Mention one workspace agent to ask it a question.');
        const asked = await agentUI.askAgent(chat.ns, chat.path, targets[0].handle, text);
        r = { message: asked.message, agentCalls: [asked.call] };
      } else r = await postChatMessage(chat.ns, chat.path, text, postingAs.trim());
      if (typeof override !== 'string') {
        setDraft('');
        saveDraft(chat.ns, chat.path, '', draftScope); // also when this chat was closed while sending
      }
      followNext.current = true;
      setMessages((cur) => mergeMessages(cur, [r.message]));
      if (r.agentCalls?.length) setAgentCalls((cur) => [...cur, ...r.agentCalls]);
      // Anything posted by others in between is fetched by the next poll,
      // which still starts from the old count.
      onActivity?.();
      setError('');
    } catch (e) {
      const g = goneFrom(e);
      if (g) setGone(g);
      else setError(e.message);
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e) => {
    if ((e.key === 'Tab' || e.key === 'Enter') && suggestions.length && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      applySuggestion(suggestions[0]);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  const savePostingAs = (v) => {
    setPostingAs(v);
    try { if (!notesFirst) localStorage.setItem(AS_KEY, v); } catch { /* ignore */ }
  };

  // A Manual agent's one-line "waiting" note is left out where the card says
  // the same thing (hideManualNotice). Filtered before grouping, so a hidden
  // note never takes a group's author header with it.
  const grouped = useMemo(() => {
    const hide = agentUI?.hideManualNotice;
    return groupMessages(hide ? messages.filter((m) => !hide(m, messages, agentCalls)) : messages);
  }, [messages, agentUI, agentCalls]);
  // A /context report is today's figure, so it sits only on each author's
  // most recent group, not on every old message.
  const latestGroupOf = useMemo(() => {
    const out = {};
    for (const m of grouped) if (m.startsGroup) out[m.author] = m.n;
    return out;
  }, [grouped]);
  // The conversation, built only when the messages (or who "you" are) change.
  // Rendering it on every keystroke ran marked + DOMPurify over every message
  // in the chat, which made typing lag (~66ms a key with 300 messages).
  const decisionRoom = notesFirst && !askAgent;
  const presence = <ChatPresence working={working} account={account} postingAs={effectiveAs} />;
  const posted = () => {
    followNext.current = true;
    poll();
  };
  const messageList = useMemo(() => (
    <>
        {doc?.description && <Html className="chat-description" html={renderMessage(doc.description, chat.ns, gifs)} />}
        {!doc && !error && <div className="chat-empty">Loading…</div>}
        {doc && messages.length === 0 && (decisionRoom && doc.canPost
          ? <div className="nf-empty">
              <strong>Start the conversation</strong>
              <span>Write the first message{agentsEnabled ? ' or type @ to mention someone' : ''}.</span>
            </div>
          : <div className="chat-empty">No messages yet — say hello.</div>)}
        {grouped.map((m) => {
          const own = isOwnMessage(m, account, effectiveAs);
          const color = colors.has(m.author) ? nameColor(colors.get(m.author)) : `var(${colorForAuthor(m.author)})`;
          const agent = notesFirst && (m.via || m.meta?.agentMode || m.meta?.globalAgentError || roleFor(agents, m.author));
          const Author = notesFirst && canRecolor(m.author) ? 'button' : 'span';
          const forMe = !own && mentionsName(m.text, effectiveAs);
          const draftAction = decisionRoom && !quote && doc?.canPost && !approvalIdIn(m.text) && (
            // Says what it does, with a note icon and words on every screen:
            // a pencil alone read as "edit this message", even someone
            // else's (T-113). The message itself never changes.
            <button className="nf-edit" aria-label={m.meta?.decisionDraft ? 'Revise draft' : 'Make a draft from this'}
              title={m.meta?.decisionDraft ? 'Write a new version of this draft' : 'Start a chat draft from this message. The message stays as it is.'}
              data-testid="nf-edit" onClick={() => edit(m)}>
              <NoteIcon />
              <span>{m.meta?.decisionDraft ? 'Revise draft' : 'Make a draft from this'}</span>
            </button>
          );
          return (
            <div key={m.n} data-n={m.n} style={notesFirst ? { '--author-hue': colors.get(m.author) } : undefined}
              className={`chat-msg${agent ? ' nf-agent-message' : ''}${own ? ' own' : ''}${forMe ? ' mentions-me' : ''}${m.startsGroup ? ' first' : ''}`}>
              {m.startsGroup && (
                <div className="chat-msg-meta">
                  {(() => {
                    // Everyone gets a thumbnail: their avatar if they set one,
                    // else their initial in their name colour.
                    const name = typeof m.meta?.globalAgentError === 'string' ? m.meta.globalAgentError : m.author;
                    const av = avatarFor(gifs, name);
                    return av
                      ? <img className="chat-avatar" src={gifUrl(chat.ns, av)} alt="" loading="lazy" />
                      : agentUI && (m.meta?.agentMode || m.meta?.globalAgentError) && globalAgent(name) ? <agentUI.Mascot id={globalAgent(name).mascot} state={m.type === 'error' ? 'could-not-answer' : 'answering'} size={32} />
                      : <span className="chat-avatar chat-avatar-initial" style={notesFirst ? undefined : { background: color }} aria-hidden="true">{notesFirst ? chatInitials(m.author) : initialOf(m.author)}</span>;
                  })()}
                  <Author className="chat-msg-author" style={{ color }}
                    onClick={notesFirst && canRecolor(m.author) ? () => setColorTarget(m.author) : undefined}
                    aria-label={notesFirst && canRecolor(m.author) ? `${m.author}${own ? ' (you)' : ''}, change name color` : undefined}
                    title={roleFor(agents, m.author) ? `Role: ${roleFor(agents, m.author)}` : notesFirst && canRecolor(m.author) ? 'Change name color' : undefined}>{m.author}{notesFirst && own && ' (you)'}</Author>
                  {m.via && <span className="chat-msg-via">via {m.via}</span>}
                  {latestGroupOf[m.author] === m.n && contextLabel(contexts[m.author]) && (
                    <span className={`chat-context${contexts[m.author].pct >= CONTEXT_HIGH ? ' high' : ''}`}
                      title={contextTitle(contexts[m.author])} data-testid="chat-context">
                      {contextLabel(contexts[m.author])}
                    </span>
                  )}
                  <span className="chat-msg-time" title={m.time}>{formatChatTime(m.time)}</span>
                  {draftAction}
                </div>
              )}
              {approvalIdIn(m.text) ? (
                // An agent approval: the message holds only a marker and a
                // neutral line; the card loads the rest for the owner.
                <div className="chat-bubble chat-approval">
                  <Html className="chat-approval-text" html={renderMessage(withoutApprovalMarker(m.text), chat.ns, gifs)} />
                  <ApprovalCard id={approvalIdIn(m.text)} />
                </div>
              ) : (
                <>
                  {notesFirst && m.meta?.decisionDraft && <strong className="nf-revision">Chat draft</strong>}
                  <Html className="chat-bubble" html={renderMessage(m.text, chat.ns, gifs)} />
                </>
              )}
              {notesFirst && <QueueMark queue={work.queue} id={m.id} />}
              {notesFirst && <div className="nf-links">
                {roomSources(m.text, chat.ns).map(path => (
                  <button key={path} onClick={() => onOpenNote(chat.ns, path)}>{path}</button>
                ))}
                {doc?.canPost && !quote && queueChoices(work.queue, m).length > 0 && (
                  // Phones only (CSS): an iPhone never opens the right-click menu.
                  <button className="nf-queue-add" aria-haspopup="menu" onClick={(e) => {
                    const at = e.currentTarget.getBoundingClientRect();
                    setRoomMenu({ x: at.left, y: at.bottom, n: m.n, queueOnly: true });
                  }}>Add to queue</button>
                )}
                {!m.startsGroup && draftAction}
              </div>}
              {/* In a discussion an @name is plain text. Only a recorded
                  call needs a status card, even when a Guide was asked. */}
              {agentUI && (!decisionRoom || agentCalls.some(call => call.messageId === m.id)) &&
                <agentUI.AgentCalls message={m} agents={globalAgents} calls={agentCalls} crew={doc?.crew} askOwner={doc?.askAgent || ''} chat={chat} serverAlias={serverAlias} />}
              {agentUI && doc?.canPost !== false && m.meta?.agentElsewhere && !m.via && messages.some((q) => q.id === m.reply_to && isOwnMessage(q, account, effectiveAs)) && <agentUI.AskElsewhere message={m} messages={messages} agents={globalAgents} chat={chat} onOpen={onOpenChat} />}
            </div>
          );
        })}
    </>
  ), [work.queue, colors, doc, error, messages.length, grouped, gifs, chat.ns, chat.path, account, effectiveAs, contexts, latestGroupOf, agents, agentUI, globalAgents, agentCalls, serverAlias, notesFirst, decisionRoom, quote, onOpenNote]);
  // @-completion: while the word at the caret starts with @, offer the
  // people in this chat (plus @all), most recent first.
  // More than the people who wrote (T-081): a private chat's members, or for
  // an open chat the workspace's people (the list the invite picker shows),
  // after the people who wrote. The server cannot say whether someone else
  // can read an open chat, so the list says that someone without access will
  // not see the mention (readersOpen). Loaded when an @ is typed, and again
  // the next time, so people invited meanwhile are offered. Single mode has
  // neither list, and offers the people who wrote, as before.
  const wantsPeople = draft.includes('@');
  const [readers, setReaders] = useState([]);
  const [readersOpen, setReadersOpen] = useState(false);
  useEffect(() => {
    if (!wantsPeople) return undefined;
    let alive = true;
    (async () => {
      const members = await getChatMembers(chat.ns, chat.path).catch(() => null);
      const people = members?.private ? members.members : await getNamespaceUsers(chat.ns).catch(() => []);
      if (!alive) return;
      setReaders(sameOr((people || []).map(u => u.username).filter(Boolean)));
      setReadersOpen(!members?.private && (people || []).length > 0);
    })();
    return () => { alive = false; };
  }, [wantsPeople, chat.ns, chat.path]);
  const writers = useMemo(() => participants(messages, agents), [messages, agents]);
  const mentionNames = useMemo(() => {
    const others = new Set(globalAgents.map(a => a.handle.toLowerCase()).concat('system'));
    const names = askAgent
      ? [askAgent, ...participants(messages).filter(n => !others.has(String(n).toLowerCase()))]
      : notesFirst ? [...participants(messages, agents), ...readers, ...globalAgents.map(a => a.handle), 'all']
      : [...globalAgents.map(a => a.handle), ...participants(messages, agents), ...readers, 'all'];
    return [...new Set(names)].filter(n => n && n !== effectiveAs && n !== account);
  }, [messages, agents, effectiveAs, account, globalAgents, askAgent, notesFirst, readers]);
  const query = mentionQuery(draft, caret);
  const suggestions = query === null ? [] : mentionNames.filter(n => n.toLowerCase().startsWith(query.toLowerCase())).slice(0, 6);
  // The Agents panel's "Mention": puts @handle at the start of the message
  // box, keeping what was already typed, and focuses it.
  const mentionAgent = (handle) => {
    const tag = `@${handle} `;
    setDraft((d) => (mentionsName(d, handle) ? d : tag + d.replace(/^\s+/, '')));
    requestAnimationFrame(() => {
      const el = draftRef.current;
      if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    });
  };
  const openAgents = () => onDialog?.('agent', {
    title: doc?.title || chat.title, checkMembership: !!account, workspaceAgents: globalAgents, onMention: mentionAgent,
    AgentMascot: agentUI?.Mascot || null, askAgent, askDirect, decisionRoom,
    colors: decisionRoom ? colors : null, chooseColor,
  });
  const focusTitle = useRef(null);
  useEffect(() => {
    if (notesFirst && !quote) focusTitle.current?.focus({ preventScroll: true });
  }, [notesFirst, chat.ns, chat.path]);
  // A chat just created: the message box gets the caret, not the title. On
  // a phone the keyboard would cover the room, so it waits for a tap there.
  useEffect(() => {
    if (!doc || focusComposerFor !== `${chat.ns}/${chat.path}`) return;
    focusComposerFor = null;
    if (isMobile || window.matchMedia?.('(pointer: coarse)').matches) return;
    requestAnimationFrame(() => {
      const box = roomRef.current?.querySelector('textarea[aria-label="Message"]') || draftRef.current;
      box?.focus();
    });
  }, [doc, chat.ns, chat.path, isMobile]);
  // [[note]] in a message: resolved against the workspace's notes on click,
  // then opened like any other note link. A missing note says so in place.
  const openWikiLink = async (a) => {
    const page = a.getAttribute('data-wiki');
    try {
      const path = resolveWikiLink(page, buildPathIndex(await getTree(chat.ns)), chat.path);
      if (path && path !== chat.path && onOpenNote) { onOpenNote(chat.ns, path); return; }
    } catch { /* treated as not found */ }
    a.classList.add('wikilink-broken');
    a.title = `Note not found: ${page}`;
  };
  const openedAgents = useRef(null);
  useEffect(() => {
    if (!chat.openAgents || !doc || openedAgents.current === chat) return;
    openedAgents.current = chat;
    openAgents();
  }, [chat, doc]);
  const applySuggestion = (name) => {
    const r = completeMention(draft, caret, name);
    setDraft(r.text);
    setCaret(r.caret);
    requestAnimationFrame(() => {
      const el = draftRef.current;
      if (el) { el.focus(); el.setSelectionRange(r.caret, r.caret); }
    });
  };

  // Right-click anywhere in the room but the composer opens mdnest's menu,
  // with Copy message when it was on a message. The composer keeps the
  // browser's menu: it carries the spelling suggestions.
  const openRoomMenu = (e) => {
    if (gone) return;
    if (e.target instanceof Element && e.target.closest('textarea, input, .chat-composer, .nf-work')) return;
    e.preventDefault();
    const msgEl = e.target instanceof Element ? e.target.closest('.chat-msg[data-n]') : null;
    const selection = (window.getSelection?.()?.toString() || '').trim();
    setRoomMenu({ x: e.clientX, y: e.clientY, n: msgEl ? Number(msgEl.dataset.n) : null, selection });
  };
  const onRoomMenuAction = (action) => {
    const m = roomMenu;
    if (!m) return;
    if (action === 'toggle-theme') roomControls.toggleTheme();
    if (action === 'refresh-chat') { setReloadNonce(n => n + 1); onActivity?.(); }
    if (action === 'toggle-message-colors') togglePlainMessages();
    if (action === 'copy-selection') copyPlainText(m.selection);
    if (action === 'copy-message') {
      const msg = messages.find((x) => x.n === m.n);
      if (msg) copyPlainText(withoutApprovalMarker(msg.text).trim());
    }
    if (action.startsWith('queue:')) {
      const msg = messages.find((x) => x.n === m.n);
      if (msg) changeChatQueue(chat.ns, chat.path, 'queue', action.slice(6), msg.id).then(setWork, (e) => setError(e.message));
    }
    if (action === 'chat-members') onDialog?.('members');
    if (action === 'connect-agent') openAgents();
    if (action === 'open-note') onOpenNote(chat.ns, chat.path);
    if (action === 'copy-path') copyPlainText(mdnestUri(serverAlias, chat.ns, chat.path));
    if (action === 'delete-chat') onDialog?.('delete', { title: doc?.title, count: countRef.current });
  };

  return (
    <>
    {colorTarget && <ColorPicker name={colorTarget} colors={colors} shared={!!sharedColors && Object.hasOwn(sharedColors, colorTarget)} onClose={() => setColorTarget(null)}
      onChoose={(name, hue) => { chooseColor(name, hue); setColorTarget(null); }} />}
    <section ref={roomRef} className={`chat-room${plainMessages ? ' nf-plain-messages' : ''}`} onContextMenu={openRoomMenu}>
      <ContextMenu
        visible={!!roomMenu}
        trigger={roomMenu?.trigger}
        x={roomMenu?.x || 0}
        y={roomMenu?.y || 0}
        target={roomMenu}
        title={roomMenu?.trigger ? `${chat.ns}/${chat.path}` : doc?.title || chat.path}
        groups={[
          ...(roomMenu?.trigger && roomControls?.toggleTheme ? [[{
            label: roomControls.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode',
            action: 'toggle-theme', icon: 'theme',
          }]] : []),
          ...chatRoomMenuGroups({
            hasMessage: roomMenu?.n != null,
            queueFor: notesFirst && doc?.canPost && roomMenu?.n != null ? queueChoices(work.queue, messages.find((x) => x.n === roomMenu.n)) : [],
            hasSelection: !!roomMenu?.selection,
            canDelete: !!onDialog && !!doc?.canDelete,
            canMembers: !!account && !!onDialog,
          }),
          ...(notesFirst ? [[
            { label: plainMessages ? 'Colorful message backgrounds' : 'Plain message backgrounds', action: 'toggle-message-colors', icon: 'theme' },
            { label: 'Refresh chat', action: 'refresh-chat', icon: 'refresh' },
          ]] : []),
        ].map(group => (roomMenu?.queueOnly ? group.filter(item => item.action.startsWith('queue:')) : group)).filter(group => group.length)}
        onClose={() => setRoomMenu(null)}
        onAction={(action) => onRoomMenuAction(action)}
      />
      <header className="chat-room-header">
        {onBack && (!notesFirst || isMobile) && (
          <button className="chat-btn chat-back" onClick={onBack} aria-label={notesFirst ? 'Back' : 'Back to chats'}>‹</button>
        )}
        <div className="chat-room-title">
          {notesFirst && !gone && !quote
            ? <ChatSwitcher chat={chat} title={doc?.title || chat.path} focusTitle={focusTitle} scope={account || null} onSelect={onOpenChat} />
            : <h2 tabIndex={notesFirst ? -1 : undefined} ref={focusTitle}>{doc?.title || chat.path}</h2>}
          {!notesFirst && <button className="chat-room-path" onClick={() => onOpenNote(chat.ns, chat.path)} title="Open the note behind this chat">
            {chat.ns}/{chat.path}
          </button>}
        </div>
        {!notesFirst && account && onDialog && !gone && (
          <button className="chat-btn chat-members-btn" onClick={() => onDialog('members')}
            title="Who can open this chat" aria-label="Members" data-testid="chat-members-toggle"><span>Members</span></button>
        )}
        <div className="chat-room-tools">
          {notesFirst && doc && !gone && !quote && (
            <button type="button" ref={workToggle} className="chat-btn nf-work-toggle" aria-haspopup="dialog" aria-expanded={showWork}
              onClick={() => setWorkOpen(true)} title="Goal, where things stand, queue, outcomes and inputs">Work{!!work.queue?.waiting.length && <b className="nf-work-count" aria-label={`${work.queue.waiting.length} waiting`}>{work.queue.waiting.length}</b>}</button>
          )}
          {onDialog && !gone && (!notesFirst || doc) && (
            <button className="chat-btn chat-agents-btn" onClick={openAgents} title={decisionRoom ? 'Add agent' : 'Agents in this chat, and how to add one'} aria-label={decisionRoom ? 'Add agent' : 'Agents'} data-testid="chat-agents-toggle">
              {decisionRoom ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M12 4v16M4 12h16" strokeLinecap="round" />
              </svg> : <AgentDenIcon size={16} />}
              <span>{decisionRoom ? 'Add agent' : 'Agents'}</span>
            </button>
          )}
        </div>
        {roomControls?.returnToNote && (
          <button className="chat-btn nf-return-note" title={`Back to note · ${roomControls.notePath}`} aria-label={`Back to note · ${roomControls.notePath.split('/').pop()}`}
            onClick={roomControls.returnToNote}>
            <NoteIcon />
            <span className="nf-return-long">{roomControls.notePath.split('/').pop()}</span>
          </button>
        )}
        {roomControls?.layout}
        {notesFirst && !gone && (
          <button type="button" className="chat-btn chat-btn-icon nf-more" aria-label="More chat options"
            aria-haspopup="menu" aria-expanded={!!roomMenu?.trigger} title="More chat options" onClick={event => {
              if (roomMenu?.trigger) return setRoomMenu(null);
              const rect = event.currentTarget.getBoundingClientRect();
              setRoomMenu({ x: rect.left, y: rect.bottom, n: null, trigger: event.currentTarget });
            }}>•••</button>
        )}
        {notesFirst && onBack && !isMobile && (
          <button className="chat-btn chat-back" title="Close chat" aria-label="Close chat" onClick={onBack}>×</button>
        )}
        {action && (
          <button className={`chat-btn chat-room-action${action.label ? '' : ' chat-btn-icon'}`} onClick={action.onClick}
            title={action.title} aria-label={action.title} data-testid={action.testId}>
            {action.icon}
            {action.label && <span className="chat-label-long">{action.label}</span>}
          </button>
        )}
        {!notesFirst && <button
          className={`chat-btn chat-btn-icon chat-refresh${reloading ? ' spinning' : ''}`}
          onClick={() => { setReloading(true); setReloadNonce((n) => n + 1); onActivity?.(); }}
          disabled={reloading}
          title="Refresh this chat"
          aria-label="Refresh this chat"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>
        </button>}
        {/* Only the chat's owner or an admin may delete it (the server
            decides, and says so as canDelete). */}
        {!notesFirst && onDialog && doc?.canDelete && !gone && (
          <button
            className="chat-btn chat-btn-icon chat-delete"
            onClick={() => onDialog('delete', { title: doc.title, count: countRef.current })}
            title="Delete this chat"
            aria-label="Delete this chat"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>
          </button>
        )}
      </header>

      <div className="chat-panes">
      <div className="chat-thread">
      {notesFirst && doc && !gone && !quote && work.goal && (
        <button type="button" className="nf-goal" data-testid="nf-goal" title={work.goal} onClick={() => setWorkOpen(true)}>
          <b>Goal</b> <span>{work.goal}</span>
        </button>
      )}
      {askAgent && <p className="chat-ask-banner" data-testid="chat-ask-banner">{askDirect ? 'Private chat' : 'Chat'} with {askAgent}. Other agents do not answer here.</p>}
      {onlyYou && !askAgent && !gone && onDialog && (
        <p className="chat-only-you" role="status" data-testid="chat-only-you">
          Only you can see this chat. <button type="button" onClick={() => onDialog('members')}>Add people</button> to share it.
        </p>
      )}
      <div className="chat-messages-wrap">
        <div className="chat-messages" ref={scrollRef} onScroll={onScroll} onClick={(e) => {
          if (copyCodeFrom(e.target)) e.stopPropagation();
          const wiki = e.target.closest('a[data-wiki]');
          if (wiki) {
            e.preventDefault();
            openWikiLink(wiki);
            return;
          }
          if (!notesFirst || e.metaKey || e.ctrlKey || e.shiftKey) return;
          const path = roomLink(e.target.closest('a')?.getAttribute('href'), chat.ns);
          if (path) { e.preventDefault(); onOpenNote(chat.ns, path); }
        }}>
          {messageList}
        </div>
        {unseen > 0 && (
          <button className="chat-new-pill" onClick={showNew} data-testid="chat-new-pill">
            {unseen} new message{unseen === 1 ? '' : 's'} ↓
          </button>
        )}
      </div>

      {error && !gone && (
        <div className="chat-error chat-room-error">
          {/* The server says only "access denied", for a private chat and a
              missing grant alike, so it does not reveal which one it is. */}
          {error === 'access denied'
            ? 'You cannot open this chat. It may be private: ask someone in it to add you.'
            : error}
        </div>
      )}

      {gone ? (
        <div className={`chat-gone${gone === 'off' ? ' chat-off' : ''}`} role="status" data-testid="chat-gone">
          <strong>{gone === 'off' ? 'Chats is turned off on this server.' : gone === 'deleted' ? 'This chat was deleted.' : 'You no longer have access to this chat.'}</strong>
          <span>
            {gone === 'off' ? 'Nothing was deleted: this chat and what you were typing are kept. It goes on by itself when Chats is on again.' : gone === 'deleted'
              ? 'It was deleted or moved, so nothing more can be posted here. Agents waiting in it are told it is gone.'
              : 'You were removed from its members, so nothing more can be posted here.'}
          </span>
          {onGone && gone !== 'off' && <button className="chat-btn" onClick={onGone}>Back to chats</button>}
        </div>
      ) : notesFirst && (!doc || quote || decisionRoom) ? (
        !doc ? null : <>{presence}{!doc.canPost ? <div className="nf-info">This chat is read only.</div>
        : quote && askAgent ? <div className="nf-info">Choose a team chat to discuss this passage. <button className="chat-btn" onClick={onClearQuote}>Cancel</button></div>
        : quote ? <Discussion key={JSON.stringify([quote.ns, quote.path, quote.text])}
          chat={{ ...chat, title: doc.title }} quote={quote} onCancel={onClearQuote} onPosted={posted} />
        : editing !== null ? <DecisionEditor renderPreview={renderDecisionPreview} chat={{ ...chat, title: doc.title }} initial={editing}
          onClose={() => edit(null)} onPosted={() => {
            if (editing.fromComposer && draft === editing.text) setDraft('');
            posted();
          }} onOpenNote={onOpenNote} />
        : <RoomComposer onOpenDen={onOpenDen} mentionNames={mentionNames} writers={writers} readersOpen={readersOpen} sessions={agents} workspaceAgents={globalAgents}
          chat={{ ...chat, title: doc.title }} agentsEnabled={agentsEnabled}
          draft={draft} setDraft={setDraft} onPosted={posted} onEdit={text => edit({ text, fromComposer: true })} />}</>
      ) : (<>
      {showGifs && (
        <div className="chat-gifs" role="listbox" aria-label="React with an image">
          {reactions(gifs).length === 0 ? (
            <span className="chat-gifs-empty">
              No images available. Add some to {chat.ns}/ChatGifs, or ask an agent to make one
              (see Agents).
            </span>
          ) : reactions(gifs).map((g) => (
            <button
              key={g.path}
              className="chat-gif"
              title={g.scope === 'workspace' ? `${g.name} (this workspace)` : g.name}
              onClick={() => { setShowGifs(false); send(gifMarkdown(g)); }}
            >
              <img src={gifUrl(chat.ns, g)} alt={g.name} loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {suggestions.length > 0 && (
        <div className="chat-suggest" role="listbox" aria-label="Mention someone">
          {suggestions.map((n, i) => (
            <button
              key={n}
              role="option"
              aria-selected={i === 0}
              className={`chat-suggest-item${i === 0 ? ' first' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => applySuggestion(n)}
            >{agentUI && globalAgent(n) && <agentUI.Mascot id={globalAgent(n).mascot} size={20} />}@{n}{globalAgent(n) && <span className="agent-tag">agent</span>}</button>
          ))}
          <span className="chat-suggest-hint">Tab to complete</span>
        </div>
      )}
      {presence}
      {/* Slack-style: one roomy box. The text area spans the full width and
          grows with what you type (wrapped lines too, not only Shift+Enter
          ones); the posting name and the buttons sit in a bar inside it. The
          old composer was a one-row input squeezed between them, so a long
          message scrolled out of sight while you were writing it. */}
      <div className="chat-composer">
        <div className="chat-compose-box">
          <textarea
            {...NO_GRAMMAR_ASSIST}
            ref={draftRef}
            className="chat-draft"
            rows={2}
            placeholder={askDirect ? `Ask ${askAgent}` : doc?.title ? `Message ${doc.title}` : 'Message'}
            title="Enter to send, Shift+Enter for a new line"
            value={draft}
            onChange={(e) => { setDraft(e.target.value); setCaret(e.target.selectionStart); }}
            onSelect={(e) => setCaret(e.target.selectionStart)}
            onKeyDown={onKeyDown}
            disabled={!doc}
            aria-label="Message"
          />
          <div className="chat-compose-bar">
            <label className="chat-as">
              <span>as</span>
              <input
                className="chat-input"
                value={postingAs}
                placeholder={doc?.you || account || 'me'}
                onChange={(e) => savePostingAs(e.target.value)}
                maxLength={60}
                aria-label="Posting as"
              />
            </label>
            <button
              className={`chat-btn chat-gif-toggle${showGifs ? ' active' : ''}`}
              onClick={() => setShowGifs((v) => !v)}
              disabled={!doc}
              title="React with an image from ChatGifs"
              aria-label="React with an image"
            >GIF</button>
            <span className="chat-compose-hint">Enter to send · Shift+Enter for a new line</span>
            <button className="chat-btn chat-btn-primary chat-send" onClick={send} disabled={!doc || sending || !draft.trim()}>
              Send
            </button>
          </div>
        </div>
      </div>
      </>)}
      </div>
      {notesFirst && workOpen !== null && doc && !gone && <SessionWork chat={chat} messages={messages}
        work={work} onWork={setWork} refresh={poll} working={working} account={account}
        canEdit={doc.canPost} open={showWork} returnTo={workToggle} currentNote={currentNote} restore={restoreWork} workSnapshot={workSnapshot}
        canPost={decisionRoom && doc.canPost && !doc.crew} onPosted={posted} onOpenNote={onOpenNote}
        onClose={() => closeWork()} onJump={closeWork} />}
      </div>
    </section>
    </>
  );
}

// The chat list is per workspace, and in chat mode the file tree (which holds
// the sidebar's workspace switcher) is hidden, so the header carries its own.
function NsPicker({ ns, namespaces, onSelectNs }) {
  if (!onSelectNs || !namespaces || namespaces.length < 2) return <span className="chat-list-ns">{ns}</span>;
  return (
    <select className="chat-ns-select" value={ns || ''} onChange={(e) => onSelectNs(e.target.value)} aria-label="Workspace">
      {namespaces.map((n) => <option key={n} value={n}>{n}</option>)}
    </select>
  );
}

// docked: shown in the side panel next to a note. It then uses the one-column
// layout phones get (the list OR the conversation, with Back), since the panel
// is too narrow for both. roomAction: one extra button in the conversation's
// header, Pin to side panel here or Expand in the panel.
function ChatView(props) {
  // Reset the whole subtree (including pending receipts and message history)
  // before rendering another account, even when both can see the same room.
  const key = props.notesFirst ? JSON.stringify([props.account, props.ns]) : 'classic';
  return <ChatWorkspace key={key} {...props} />;
}

function ChatWorkspace({ listRefresh, currentNote, restoreWork, workSnapshot, notesFirst, chatHome, roomControls, listOnly, roomOnly, quote, onClearQuote, ns, namespaces, onSelectNs, account, serverAlias, agentsEnabled, onOpenAgents, isMobile, docked, roomAction, openChat, onSelectChat, onOpenNote, onDeleteChat, onClose }) {
  const [chats, setChats] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState(null); // {x, y, chat} while the right-click menu is open
  const [dialog, setDialog] = useState(null); // {kind: 'members' | 'agent' | 'delete', chat} while a popup is open
  const closeDialog = useCallback(() => setDialog(null), []);
  const [membersRevision, setMembersRevision] = useState(0); // counts changes made in Members
  const scope = notesFirst ? account || null : undefined;
  // Unsent text is per person wherever there are accounts, also in the classic
  // view, so nobody else signing in on this browser is shown it (T-159).
  // `account` is null in single-user mode, and undefined where there are
  // accounts but this page does not know whose it is (chat.js: false).
  const draftScope = account === undefined ? false : notesFirst ? scope : account || undefined;
  const filterKey = 'mdnest_room_filter:' + JSON.stringify([account, ns]);
  const [filter, setFilter] = useState(() => {
    try { return notesFirst && sessionStorage.getItem(filterKey) || ''; } catch { return ''; }
  });
  const changeFilter = value => {
    setFilter(value);
    try { if (notesFirst) sessionStorage.setItem(filterKey, value); } catch { /* private window */ }
  };
  const visible = useVisible();
  // Per-browser view choices; failing storage just means the defaults.
  const stored = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private window */ } };
  const [collapsed, setCollapsed] = useState(() => stored('mdnest_chat_list_collapsed', '') === '1');
  const tabKey = notesFirst ? 'mdnest_room_tab:' + JSON.stringify([scope, ns]) : 'mdnest_chat_tab';
  const [tab, setTab] = useState(() => stored(tabKey, 'all'));
  const chooseTab = (t) => { setTab(t); store(tabKey, t); };
  const toggleCollapsed = () => setCollapsed((c) => { store('mdnest_chat_list_collapsed', c ? '' : '1'); return !c; });

  // Pinned chats follow the person (the chat_pins preference). The list is
  // saved WHOLE, so nothing is saved until a read has succeeded: a failed
  // read is not "no pins", and saving over it would drop the real ones.
  // null = not loaded (pin buttons hidden).
  const [pins, setPins] = useState(null);
  useEffect(() => {
    let cancelled = false;
    if (roomOnly) return;
    fetchPreferencesStrict()
      .then((p) => { if (!cancelled) setPins(parsePins(p?.chat_pins)); })
      .catch(() => { if (!cancelled) setPins(null); });
    return () => { cancelled = true; };
  }, [roomOnly]);
  const togglePinFor = (c) => {
    if (!pins) return;
    const next = togglePin(pins, pinKey(c.ns, c.path));
    const value = JSON.stringify(next);
    if (value.length > MAX_CHAT_PINS_LENGTH) { alert('Too many pinned chats. Unpin some first.'); return; }
    const before = pins;
    setPins(next);
    savePreferences({ chat_pins: value }).catch(() => { setPins(before); alert('Could not save your pins. Try again.'); });
  };

  // Scoped to the workspace you are in, like the rest of the sidebar. A chat
  // in another workspace is still reachable by its link (#!chats/ns/path).
  // A response for a workspace you have since switched away from is dropped,
  // or a slow A list could land under B's heading.
  const nsRef = useRef(ns);
  nsRef.current = ns;
  const refresh = useCallback(async () => {
    if (roomOnly) return;
    if (!ns) { setChats([]); setLoading(false); return; }
    try {
      const list = await listChats(ns);
      if (nsRef.current !== ns) return;
      setChats(list);
      setError('');
    } catch (e) {
      if (nsRef.current === ns) setError(e.message);
    } finally {
      if (nsRef.current === ns) setLoading(false);
    }
  }, [ns, roomOnly]);

  useImperativeHandle(listRefresh, () => refresh, [refresh]);
  useEffect(() => { setLoading(true); setChats([]); refresh(); }, [refresh]);
  useEffect(() => {
    if (roomOnly || !visible) return undefined;
    const id = setInterval(refresh, CHAT_LIST_POLL_MS);
    return () => clearInterval(id);
  }, [visible, refresh]);

  const compact = isMobile || docked || listOnly || roomOnly;
  const showList = !roomOnly && (listOnly || !compact || !openChat);
  const showRoom = !listOnly && !!openChat;
  const narrow = collapsed && !compact;
  const pinnedHere = chatsForTab(chats, pins || [], 'pinned');
  const newChatForm = creating && (
    <NewChatForm
      inviteOnly={!!(notesFirst && quote)}
      ns={ns}
      account={account}
      canPrivate={!!account}
      onCancel={() => setCreating(false)}
      onCreated={(c) => { setCreating(false); refresh(); onSelectChat(c); }}
    />
  );
  const railChats = tab === 'pinned' && pinnedHere.length ? pinnedHere : chats;

  return (
    <div className={`chat-panel${docked || listOnly ? ' docked' : ''}${notesFirst ? ' nf-room-view' : ''}`}>
      {chatHome && createPortal(
        // Only when nothing fills the main area. The chats are in the list
        // on the left, so this is one line and the way to start a new one.
        <section className="nf-welcome" aria-label="Chats">
          <p>{chats.length || loading ? 'Pick a chat on the left or start a new one.' : 'No chats in ' + ns + ' yet. Start the first one.'}</p>
          {newChatForm || <button className="chat-btn chat-btn-primary" onClick={() => setCreating(true)}>+ New chat</button>}
        </section>, chatHome)}
      {showList && narrow && (
        // Collapsed: a slim strip with the way back out and one initial per
        // chat (the Pinned tab's chats when you are on it), unread marked.
        <aside className="chat-list collapsed" data-testid="chat-list-collapsed">
          <button className="chat-btn chat-btn-icon chat-collapse" onClick={toggleCollapsed}
            title="Show the chat list" aria-label="Show the chat list" aria-expanded="false">&#187;</button>
          <ul className="chat-rail">
            {railChats.map((c) => {
              const active = openChat && openChat.ns === c.ns && openChat.path === c.path;
              const unread = active ? 0 : Math.max(0, c.count - readSeen(c.ns, c.path, scope));
              return (
                <li key={`${c.ns}/${c.path}`}>
                  <button className={`chat-rail-item${active ? ' active' : ''}`} title={c.title}
                    aria-label={`${c.title}${unread ? `, ${unread} unread` : ''}`}
                    style={{ background: `var(${colorForAuthor(c.title)})` }}
                    onClick={() => onSelectChat({ ns: c.ns, path: c.path })}>
                    {initialOf(c.title)}
                    {unread > 0 && <span className="chat-rail-unread" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
      )}
      {showList && !narrow && (
        <aside className="chat-list">
          <header className="chat-list-header">
            {/* Phone: the app bar already says "Chats", so this row is the
                way back plus the count, laid out like the task board's
                header (← on the left). Desktop keeps the title and ✕. */}
            {listOnly ? <h2>Chats</h2> : compact ? (
              <>
                {onClose && <button className="chat-btn chat-back" onClick={onClose} title="Back to where you were" aria-label="Leave chats">&#8592;</button>}
                <NsPicker ns={ns} namespaces={namespaces} onSelectNs={onSelectNs} />
                <span className="chat-list-count">{loading ? '' : `${chats.length} chat${chats.length === 1 ? '' : 's'}`}</span>
              </>
            ) : (
              <h2>Chats</h2>
            )}
            <div className="chat-list-actions">
              <button className="chat-btn chat-btn-icon" onClick={refresh} title="Refresh the list of chats" aria-label="Refresh the list of chats">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>
              </button>
              <button className="chat-btn chat-btn-primary" onClick={() => setCreating((v) => !v)}>+ New</button>
              {!compact && (
                <button className="chat-btn chat-btn-icon chat-collapse" onClick={toggleCollapsed}
                  title="Hide the chat list" aria-label="Hide the chat list" aria-expanded="true">&#171;</button>
              )}
              {/* No ✕ on desktop: the toolbar's "← Back to …" is the way out,
                  and two exits for one view was the confusing part. */}
            </div>
            {/* Desktop: the workspace gets its own full-width row, so the
                title and the buttons share one line instead of wrapping. */}
            {!compact && (
              <div className="chat-list-scope">
                <span className="chat-list-in">in</span>
                <NsPicker ns={ns} namespaces={namespaces} onSelectNs={onSelectNs} />
              </div>
            )}
          </header>
          {notesFirst && quote && !openChat && (
            <div className="nf-info">
              <strong>Discuss a passage</strong>
              <div>{quote.ns}/{quote.path}</div>
              <p>Choose a chat to check who can read the passage before you send it.</p>
              <button className="chat-btn" onClick={onClearQuote}>Cancel</button>
            </div>
          )}
          {!chatHome && newChatForm}
          {chats.length > 0 && (
            <ChatTabs tab={tab} onTab={chooseTab} pinnedCount={pinnedHere.length} allCount={chats.length} />
          )}
          <ChatList
            scope={scope}
            chats={notesFirst && quote ? chats.filter(c => !c.askAgent) : chats} loading={loading} error={error} openChat={openChat} onSelect={onSelectChat} filter={filter} onFilter={changeFilter}
            onMenu={(x, y, c) => setMenu({ x, y, chat: c })}
            pins={pins} onTogglePin={togglePinFor} tab={tab}
          />
          {/* Right-click on a chat: the same menu component as the file tree. */}
          <ContextMenu
            visible={!!menu}
            x={menu?.x || 0}
            y={menu?.y || 0}
            target={menu?.chat || null}
            title={menu?.chat?.title}
            groups={chatMenuGroups({ canDelete: !!onDeleteChat && !!menu?.chat?.canDelete, canMembers: !!account, pinned: pins && menu?.chat ? pins.includes(pinKey(menu.chat.ns, menu.chat.path)) : undefined })}
            onClose={() => setMenu(null)}
            onAction={async (action, c) => {
              if (!c) return;
              if (action === 'pin-chat' || action === 'unpin-chat') togglePinFor(c);
              if (action === 'open-note') onOpenNote(c.ns, c.path);
              if (action === 'chat-members') setDialog({ kind: 'members', chat: c });
              if (action === 'connect-agent' && notesFirst) {
                onSelectChat({ ns: c.ns, path: c.path, private: c.private, openAgents: true });
                return;
              }
              if (action === 'connect-agent') setDialog({ kind: 'agent', chat: { ...c, onMention: (handle) => {
                const existing = loadDraft(c.ns, c.path, draftScope);
                if (!mentionsName(existing, handle)) saveDraft(c.ns, c.path, `@${handle} ${existing.replace(/^\s+/, '')}`, draftScope);
                closeDialog();
                onSelectChat({ ns: c.ns, path: c.path });
              } } });
              if (action === 'copy-path') copyPlainText(mdnestUri(serverAlias, c.ns, c.path));
              if (action === 'delete-chat' && onDeleteChat) setDialog({ kind: 'delete', chat: c });
            }}
          />
        </aside>
      )}
      {showRoom ? (
        <ChatRoom
          membersRevision={membersRevision}
          isMobile={isMobile} notesFirst={notesFirst} quote={quote} onClearQuote={onClearQuote}
          agentsEnabled={agentsEnabled}
          // Also per account: text read under one name is never stored under another.
          key={`${openChat.ns}/${openChat.path}/${account ?? ''}`}
          chat={openChat}
          account={account}
          serverAlias={serverAlias}
          onOpenNote={onOpenNote}
          onOpenChat={(c, text) => {
            // Never drop what was already typed there, or add it twice.
            const existing = loadDraft(c.ns, c.path, draftScope).trim();
            if (text && !existing.includes(text)) saveDraft(c.ns, c.path, existing ? `${existing}\n\n${text}` : text, draftScope);
            onSelectChat(c);
            refresh();
          }}
          onBack={roomOnly ? onClose : compact ? () => onSelectChat(null) : null}
          onUnavailable={docked || roomOnly ? () => onSelectChat(null) : null}
          currentNote={currentNote} restoreWork={restoreWork} workSnapshot={workSnapshot}
          action={roomAction} roomControls={roomControls}
          onOpenDen={onOpenAgents || null}
          onActivity={roomControls?.refreshChatList || refresh}
          onDialog={(kind, extra) => {
            if (kind === 'delete' && !onDeleteChat) return;
            const entry = chats.find((c) => c.ns === openChat.ns && c.path === openChat.path);
            setDialog({ kind, chat: { ...openChat, title: entry?.title || openChat.title, private: entry?.private ?? openChat.private, ...extra } });
          }}
          onGone={() => { onSelectChat(null); refresh(); }}
        />
      ) : !compact && (
        <section className="chat-room chat-room-placeholder">
          <div className="chat-empty">
            Pick a chat, or start one with <b>+ New</b>. A chat is an ordinary note, so people here and agents using
            <code> mdnest chat</code> talk in the same file.
          </div>
        </section>
      )}
      {dialog?.kind === 'members' && account && (
        <ChatDialog label="Members" onClose={closeDialog}>
          <ChatMembers chat={dialog.chat} account={account} onClose={closeDialog} onChanged={() => { setMembersRevision((n) => n + 1); refresh(); }} />
        </ChatDialog>
      )}
      {dialog?.kind === 'delete' && onDeleteChat && (
        <ChatDialog label="Delete this chat" onClose={closeDialog}>
          <ChatDeleteConfirm
            chat={dialog.chat}
            onCancel={closeDialog}
            onConfirm={async () => {
              await onDeleteChat(dialog.chat.ns, dialog.chat.path);
              setDialog(null);
              refresh();
            }}
          />
        </ChatDialog>
      )}
      {dialog?.kind === 'agent' && (
        <ChatDialog label={dialog.chat.decisionRoom ? 'Add agent' : 'Agents'} wide onClose={closeDialog}>
          <ChatAgentPanel chat={dialog.chat} serverAlias={serverAlias} onClose={closeDialog}
            workspaceAgents={dialog.chat.decisionRoom ? null : dialog.chat.workspaceAgents || null}
            agentsEnabled={!!agentsEnabled && !dialog.chat.decisionRoom}
            AgentMascot={dialog.chat.AgentMascot || null}
            decisionRoom={dialog.chat.decisionRoom}
            onMention={dialog.chat.onMention}
            onOpenDen={() => { closeDialog(); onOpenAgents?.(); }} />
        </ChatDialog>
      )}
    </div>
  );
}

export default ChatView;
