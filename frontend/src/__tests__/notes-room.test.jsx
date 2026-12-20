// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { getChat, listChats, request } from '../api.js';
import { loadDraft, roomSources, saveDraft } from '../chat.js';
import ChatView from '../components/ChatView.jsx';
import { RoomComposer } from '../components/RoomActions.jsx';

vi.mock('../api.js', async original => ({
  ...await original(), request: vi.fn(), getChat: vi.fn(), listChats: vi.fn(),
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

it('keeps the Work view on a note request and lets Chat restore a draft', async () => {
  const openNote = vi.fn();
  const workSnapshot = { current: null };
  await render({ canSwitchChat: true, onOpenNote: openNote, workSnapshot });
  await type('Message', 'Unsent');
  await act(async () => find('.nf-work-toggle').click());
  await act(async () => find('.nf-work nav button:last-child').click());
  await act(async () => find('.nf-work-note').click());
  expect(openNote).toHaveBeenCalledWith('space', 'folder/file.md', expect.any(Function));
  expect(workSnapshot.current().showLinks).toBe(true);
  expect(find('.nf-work').hidden).toBe(false);
  expect(find('.nf-work nav button:last-child').getAttribute('aria-pressed')).toBe('true');
  await act(async () => find('.nf-view-choice button').click());
  expect(find('.nf-work').hidden).toBe(true);
  expect(find('textarea').value).toBe('Unsent');
  await act(async () => find('.nf-work-toggle').click());
  expect(find('.nf-work nav button:last-child').getAttribute('aria-pressed')).toBe('true');
});
