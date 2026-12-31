// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getChat, getChatMembers, listChats, request } from '../api.js';
import { loadDraft, roomSources, saveDraft } from '../chat.js';
import ChatView from '../components/ChatView.jsx';
import { RoomComposer } from '../components/RoomActions.jsx';

vi.mock('../agents/agentsApi.js', () => ({ listAgents: async () => ({ agents: [] }) }));
vi.mock('../api.js', async original => ({
  ...await original(), getChatMembers: vi.fn(async () => null), request: vi.fn(), getChat: vi.fn(), listChats: vi.fn(), setChatColor: vi.fn(),
  listChatGifs: async () => [], fetchPreferencesStrict: async () => ({}),
  getNamespaceUsers: async () => [],
  getTree: async () => ({ children: [{ type: 'folder', path: 'folder', children: [{ path: 'folder/file.md' }] }] }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const chat = { ns: 'space', path: 'room.md' };
const quote = { ns: chat.ns, path: 'folder/file.md', text: 'Selected text' };
const props = { notesFirst: true, roomOnly: true, ns: chat.ns, openChat: chat, account: 'a' };
let host, root;
const render = async extra => act(async () => root.render(<ChatView {...props} {...extra} />));
const find = selector => host.querySelector(selector);
const click = async id => act(async () => find(`[data-testid="nf-${id}"]`).click());
const body = index => JSON.parse(request.mock.calls.at(index)[1].body);
const answer = data => request.mockResolvedValueOnce({ ok: !data.error, json: async () => data });
async function type(label, value) {
  const input = find(`[aria-label="${label}"]`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  saveDraft(chat.ns, chat.path, '', 'a');
  getChat.mockResolvedValue({ title: 'Room', count: 1, messages: [
    { author: 'A', text: 'Draft\n\n## Sources\n\n- [[folder/file.md]]', n: 1, meta: { decisionDraft: true } },
  ] });
  listChats.mockResolvedValue([{ ...chat, title: 'Room', count: 1 }]);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.resetAllMocks(); });

it('renders only the list and locks invitation privacy while choosing a quote destination', async () => {
  await render({ listOnly: true, roomOnly: false, quote });
  expect(find('.chat-list-item')).toBeTruthy();
  expect(getChat).not.toHaveBeenCalled();
  await act(async () => find('.chat-list-actions .chat-btn-primary').click());
  const privacy = find('[data-testid="chat-new-private"]');
  expect(privacy.checked && privacy.disabled).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

it('keeps an unsent message to its account in the classic view too', async () => {
  const classic = { notesFirst: false, account: 'mira' };
  await render(classic);
  const box = find('textarea');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'only mine');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await render({ ...classic, account: 'pat' });
  expect(find('textarea').value).toBe('');
  await render(classic);
  expect(find('textarea').value).toBe('only mine');
  saveDraft(chat.ns, chat.path, '', 'mira');
});

it('isolates replies by account and ignores legacy drafts, without polling the list', async () => {
  saveDraft(chat.ns, chat.path, 'unowned');
  await render();
  expect(find('textarea').value).toBe('');
  await type('Message', 'private');
  await render({ account: 'b' });
  expect(find('textarea').value).toBe('');
  await render();
  expect(find('textarea').value).toBe('private');
  expect(loadDraft(chat.ns, chat.path)).toBe('unowned');
  expect(listChats).not.toHaveBeenCalled();
});

it('requires preview, preserves a blocked question and sends the exact passage after retry', async () => {
  const onClearQuote = vi.fn();
  answer({ error: 'Access changed' });
  await render({ quote, onClearQuote });
  expect(body(0)).toEqual({ action: 'preview', source: quote });
  await type('Question', 'Why?');
  await click('discuss');
  expect(request).toHaveBeenCalledTimes(1);
  answer({ token: 'preview', audience: 'Room readers' });
  await act(async () => find('[role=alert] button').click());
  expect(host.textContent).toContain('Room readers');
  answer({});
  await click('discuss');
  expect(body(-1)).toEqual({ action: 'discuss', token: 'preview', text: 'Why?', source: quote });
  expect(onClearQuote).toHaveBeenCalledOnce();
});

async function key(input, value) {
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })));
}

it('completes saved sessions and participants inline without workspace agents enabled', async () => {
  getChat.mockResolvedValue({ title: 'Room', agents: { Helper: 'Review' }, count: 1,
    messages: [{ author: 'Rae', text: 'Hi', n: 1 }] });
  await render();
  const input = find('[aria-label="Message"]');
  await type('Message', 'Please @he');
  await key(input, 'Tab');
  expect(input.value).toBe('Please @Helper ');
  await type('Message', 'Please @Helper and @Ra');
  await act(async () => find('[role=option]').click());
  expect(input.value).toBe('Please @Helper and @Rae ');
  expect(request).not.toHaveBeenCalled();
});

it('keeps member controls and the file path accessible from More', async () => {
  getChatMembers.mockResolvedValue({ private: true, members: [] });
  await render();
  await act(async () => find('.nf-more').click());
  expect(find('.context-menu-title').textContent).toBe('space/room.md');
  await act(async () => find('.chat-messages').dispatchEvent(new Event('scroll')));
  expect(find('.context-menu-title')).toBeTruthy();
  const members = [...host.querySelectorAll('[role=menuitem]')].find(el => el.textContent.startsWith('Members'));
  await act(async () => members.click());
  expect(find('[data-testid=chat-members]')).toBeTruthy();
  expect(getChatMembers).toHaveBeenCalledWith(chat.ns, chat.path);
});

it('says that only you can see the chat until somebody is added, and offers to add people (T-203)', async () => {
  const alone = '[data-testid=chat-only-you]';
  getChatMembers.mockResolvedValue({ private: true, members: [{ id: 1, username: 'a' }] });
  await render();
  expect(find(alone).textContent).toBe('Only you can see this chat. Add people to share it.');
  await act(async () => find(`${alone} button`).click());
  expect(find('[data-testid=chat-members]')).toBeTruthy();
  // It goes when somebody else is on the list, and never shows on an open
  // chat, or when the list cannot be read.
  for (const members of [
    { private: true, members: [{ id: 1, username: 'a' }, { id: 2, username: 'b' }] },
    { private: false, members: [] }, null, new Error('offline'),
  ]) {
    if (members instanceof Error) getChatMembers.mockRejectedValue(members); else getChatMembers.mockResolvedValue(members);
    await render({ openChat: { ...chat, path: `other-${JSON.stringify(members)?.length}.md` } });
    expect(find('.chat-messages')).toBeTruthy();
    expect(find(alone)).toBeNull();
  }
});

it('shows the private chat warning when a direct link has no membership metadata', async () => {
  getChatMembers.mockResolvedValue({ private: true });
  await render();
  await act(async () => find('[data-testid=chat-agents-toggle]').click());
  expect(find('[data-testid=chat-agent-private]')).toBeTruthy();
});

it('opens a join prompt directly, while single-agent rooms stay restricted', async () => {
  await render();
  await act(async () => find('[data-testid=chat-agents-toggle]').click());
  // It opens on the person's agents; a new one starts with its name (T-198).
  expect(find('[data-testid=saved-agents]')).toBeTruthy();
  await act(async () => find('.nf-agents-head button').click());
  expect(find('[aria-label="Agent name"]')).toBe(document.activeElement);
  expect(find('[data-testid=chat-agent-prompt]')).toBeTruthy();
  await act(async () => find('.chat-agent-close').click());
  getChat.mockResolvedValue({ title: 'Solo', askAgent: 'Solo', count: 0, messages: [] });
  await render({ agentsEnabled: true, openChat: { ...chat, path: 'solo.md' } });
  await act(async () => find('[data-testid=chat-agents-toggle]').click());
  expect(find('[data-testid=chat-agent-only]')).toBeTruthy();
  expect(find('[data-testid=saved-agents]')).toBeNull();
  expect(find('[aria-label="Agent name"]')).toBeNull();
});

it('uses only an explicit Guide choice and preserves the question for a people-only fallback', async () => {
  function Composer() {
    const [draft, setDraft] = useState('@agent explain');
    return <RoomComposer chat={chat} agentsEnabled draft={draft} setDraft={setDraft} onPosted={() => {}} />;
  }
  await act(async () => root.render(<Composer />));
  answer({ agents: [{ id: 'guide', name: 'Guide', scope: 'docs', runner: 'managed' }] });
  await click('ask');
  expect(host.textContent).toContain('managed');
  await act(async () => find('[role=option]').click());
  answer({ error: 'Offline' });
  await click('guide-send');
  expect(request.mock.calls[1][0]).toContain('/agents/guide?');
  expect(body(1)).toEqual({ id: 'guide', text: '@agent explain', sources: [] });
  await act(async () => find('.nf-buttons button').click());
  answer({});
  await click('message');
  expect(body(2)).toEqual({ action: 'message', text: '@agent explain' });
});

it('reviews a revision once, retries the same save and retries only the post after creation', async () => {
  const onOpenNote = vi.fn();
  await render({ onOpenNote });
  await act(async () => find('.nf-links button').click());
  expect(onOpenNote).toHaveBeenCalledWith(chat.ns, quote.path);
  await click('edit');
  expect(find('textarea').value).toBe('Draft');
  await type('Markdown draft', 'Edited');
  answer({ token: 'revision' });
  await click('draft');
  await type('File name', 'result');
  await act(async () => {
    const folder = find('select');
    folder.value = 'folder';
    folder.dispatchEvent(new Event('change', { bubbles: true }));
  });
  answer({ token: 'review', audience: 'Readers' });
  await click('review');
  const destination = 'folder/result.md';
  expect(body(1)).toEqual({ action: 'review', text: 'Edited', sources: [{ ns: chat.ns, path: quote.path }], destination, token: 'revision' });
  request.mockRejectedValueOnce(new Error('timeout'));
  await click('save');
  answer({ token: 'saved', path: destination });
  await click('save');
  expect(body(2)).toEqual(body(3));
  expect(body(3)).toEqual({ ...body(1), action: 'save', token: 'review' });
  expect(request).toHaveBeenCalledTimes(4);
  answer({ error: 'Offline' });
  await click('share');
  answer({});
  await click('share');
  expect(body(4)).toEqual({ action: 'share', destination, token: 'saved' });
  expect(body(5)).toEqual(body(4));
  expect(request).toHaveBeenCalledTimes(6);
});

it('identifies local citations only, deduplicated and decoded', () => {
  expect(roomSources('[[a.md]] [[../bad.md]] [a](#space/a.md) [b](#space/a%20b.md) [c](#other/c.md)', 'space')).toEqual(['a.md', 'a b.md']);
});

it('keeps Work open until the note it opens is there, and keeps its tab and the draft', async () => {
  const openNote = vi.fn().mockResolvedValue(undefined);
  const workSnapshot = { current: null };
  await render({ onOpenNote: openNote, workSnapshot });
  await type('Message', 'Unsent');
  await act(async () => find('.nf-work-toggle').click());
  await act(async () => document.querySelector('.nf-work nav button:last-child').click());
  await act(async () => document.querySelector('.nf-work-note').click());
  expect(openNote).toHaveBeenCalledWith('space', 'folder/file.md', expect.any(Function));
  expect(workSnapshot.current().tab).toBe('inputs');
  expect(document.querySelector('.nf-work nav button:last-child').getAttribute('aria-pressed')).toBe('true');
  openNote.mockResolvedValue(true); // this time it opens
  await act(async () => document.querySelector('.nf-work-note').click());
  expect(document.querySelector('.nf-work')).toBe(null);
  expect(workSnapshot.current()).toMatchObject({ open: false, tab: 'inputs' });
  expect(find('textarea').value).toBe('Unsent');
  await act(async () => find('.nf-work-toggle').click());
  expect(document.querySelector('.nf-work nav button:last-child').getAttribute('aria-pressed')).toBe('true');
});

it('keeps distinct participant colors across rooms and allows a personal change', async () => {
  const account = 'color-viewer';
  const names = Array.from({ length: 20 }, (_, i) => 'Agent' + i);
  getChat.mockResolvedValue({ title: 'Room', count: names.length,
    messages: names.map((author, i) => ({ author, n: i + 1, text: 'Hi' })) });
  await render({ account });
  const colors = () => [...host.querySelectorAll('.chat-msg-author')].map(el => el.style.color);
  const first = colors();
  expect(new Set(first).size).toBe(names.length);
  await act(async () => find('button.chat-msg-author').click());
  await act(async () => find('.nf-color-options button:not(:disabled)').click());
  const changed = colors();
  expect(changed[0]).not.toBe(first[0]);
  expect(changed.slice(1)).toEqual(first.slice(1));
  expect(new Set(changed).size).toBe(names.length);
  await render({ account, openChat: { ...chat, path: 'second.md' } });
  expect(colors()).toEqual(changed);
  await render({ account: 'another-viewer' });
  expect(colors()).toEqual(first);
});

it('uses the colors the server hands out and saves a change there', async () => {
  const { setChatColor } = await import('../api.js');
  getChat.mockResolvedValue({ title: 'Room', count: 2, colors: { Mina: 10, Omar: 200 }, colorNames: ['Mina'],
    messages: [{ author: 'Mina', n: 1, text: 'Hi' }, { author: 'Omar', n: 2, text: 'Hello' }] });
  setChatColor.mockResolvedValue({ colors: { Mina: 77, Omar: 200 } });
  await render({ account: 'shared-colors' });
  const hues = () => [...host.querySelectorAll('.chat-msg')].map(row => row.style.getPropertyValue('--author-hue'));
  expect(hues()).toEqual(['10', '200']);
  // Only your own name is offered, and the server's colors stay out of storage.
  expect(host.querySelectorAll('button.chat-msg-author').length).toBe(1);
  expect(localStorage.getItem('mdnest_name_colors:' + JSON.stringify(['shared-colors', chat.ns])) || '').not.toContain('Mina');
  await act(async () => find('button.chat-msg-author').click());
  expect(find('.nf-color-picker').textContent).toContain('Everyone in this workspace sees it');
  await act(async () => find('.nf-color-options button:not(:disabled)').click());
  expect(setChatColor).toHaveBeenCalledWith(chat.ns, chat.path, 'Mina', expect.any(Number));
  expect(hues()).toEqual(['77', '200']);
  // A refusal (taken color, someone else's name) changes nothing.
  setChatColor.mockRejectedValue(new Error('that color is already used in this chat, pick another'));
  await act(async () => find('button.chat-msg-author').click());
  await act(async () => find('.nf-color-options button:not(:disabled)').click());
  expect(hues()).toEqual(['77', '200']);
});

it('assigns colliding names consistently regardless of the message order', async () => {
  // Aa and BB have the same base-31 name hash.
  async function load(account, names) {
    getChat.mockResolvedValue({ title: 'Room', count: 2,
      messages: names.map((author, i) => ({ author, n: i + 1, text: 'Hello' })) });
    await render({ account });
    return Object.fromEntries([...host.querySelectorAll('.chat-msg-author')].map(el => [el.textContent, el.style.color]));
  }
  const forward = await load('first-viewer', ['Aa', 'BB']);
  expect(forward.Aa).not.toBe(forward.BB);
  expect(await load('second-viewer', ['BB', 'Aa'])).toEqual(forward);
});

it('keeps the same tint for each author and marks agent messages separately', async () => {
  getChat.mockResolvedValue({ title: 'Team', count: 3, messages: [
    { author: 'Mina Lee', n: 1, text: 'Hello' },
    { author: 'Guide', via: 'mina', n: 2, text: 'Hi' },
    { author: 'Mina Lee', n: 3, text: 'Thanks' },
  ] });
  await render({ account: 'tints' });
  const [human, agent, again] = host.querySelectorAll('.chat-msg');
  const hue = row => row.style.getPropertyValue('--author-hue');
  expect(hue(human)).not.toBe('');
  expect(hue(human)).toBe(hue(again));
  expect(hue(agent)).not.toBe(hue(human));
  expect(human.querySelector('.chat-avatar').textContent).toBe('ML');
  expect(human.classList.contains('nf-agent-message')).toBe(false);
  expect(agent.classList.contains('nf-agent-message')).toBe(true);
});
