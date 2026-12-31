// @vitest-environment jsdom
// What is half written outside the note is kept per person (T-159).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import CommentSidebar from '../components/CommentSidebar.jsx';
import { createComment } from '../api.js';
import { loadDraft, saveDraft } from '../chat.js';
import { commentDraftKey, forgetCommentDrafts, moveCommentDrafts, readCommentDraft, writeCommentDraft } from '../commentDrafts.js';
import { forgetText, keepStickies, signInNotice, takeStickies, markExpired } from '../signInEnd.js';
import { putBackCards, unsavedCards } from '../stickies.js';

vi.mock('../api.js', async (original) => ({ ...await original(), createComment: vi.fn(async () => ({})) }));

const card = (id, body, updated = 1) => ({ id, title: '', body, items: [], color: 'yellow', x: null, y: null, w: null, created_at: 1, updated_at: updated });

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe('comment drafts', () => {
  const key = commentDraftKey(1, 'ns', 'a/b.md');

  it('are one person\'s, and go when emptied', () => {
    writeCommentDraft(key, { text: 'half' });
    expect(readCommentDraft(key)).toEqual({ text: 'half' });
    expect(readCommentDraft(commentDraftKey(2, 'ns', 'a/b.md'))).toEqual({});
    writeCommentDraft(key, { text: '', replyTo: null });
    expect(localStorage.length).toBe(0);
  });

  it('keep the newest text when storage is full', () => {
    writeCommentDraft(key, { text: 'a' });
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    writeCommentDraft(key, { text: 'ab' });
    expect(readCommentDraft(key)).toEqual({ text: 'ab' });
    full.mockRestore();
    writeCommentDraft(key, {});
  });

  it('show what another tab wrote later, also after a move', () => {
    writeCommentDraft(key, { text: 'x' });
    // The other tab: the same storage, its own memory.
    localStorage.setItem(key, JSON.stringify({ text: 'the longer draft' }));
    expect(readCommentDraft(key)).toEqual({ text: 'the longer draft' });
    moveCommentDrafts('ns', 'a/b.md', 'ns', 'a/c.md');
    const moved = commentDraftKey(1, 'ns', 'a/c.md');
    expect(readCommentDraft(moved)).toEqual({ text: 'the longer draft' });
    writeCommentDraft(moved, {});
  });

  it('go on sign-out', () => {
    writeCommentDraft(key, { text: 'half' });
    forgetCommentDrafts();
    expect(readCommentDraft(key)).toEqual({});
    expect(localStorage.length).toBe(0);
  });

  it('follow a moved folder', () => {
    writeCommentDraft(key, { text: 'half' });
    moveCommentDrafts('ns', 'a', 'other', 'c');
    expect(readCommentDraft(key)).toEqual({});
    expect(readCommentDraft(commentDraftKey(1, 'other', 'c/b.md'))).toEqual({ text: 'half' });
  });
});

describe('the comment box before /api/me has answered', () => {
  const stored = { text: 'a long stored draft', anchor: null, replyTo: 'c1', reply: 'a long stored reply' };
  const key = commentDraftKey('7', 'ns', 'early.md');
  const comments = ['c1', 'c2'].map((id) => ({ id, author: 'pat', authorId: 2, body: id, createdAt: '2026-10-06T10:00:00Z' }));
  let host, root;

  // The page has a name from the sign-in and no number yet; `account` comes
  // from the token, so it is there from the start.
  const show = (userInfo) => act(async () => root.render(createElement(CommentSidebar, { comments, ns: 'ns', currentPath: 'early.md', account: '7', userInfo })));
  const box = (at) => host.querySelector(`textarea[placeholder="${at}"]`);
  const type = (el, value) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const click = (el) => act(async () => el.click());
  const button = (label) => [...host.querySelectorAll('button')].filter((x) => x.textContent.trim() === label);

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    forgetCommentDrafts();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); });

  it('shows the stored draft, so typing adds to it', async () => {
    writeCommentDraft(key, stored);
    await show({ username: 'mira' });
    expect(box('Add a general comment...').value).toBe(stored.text);
    await type(box('Add a general comment...'), `${stored.text} x`);
    await show({ id: 7, username: 'mira' });
    expect(readCommentDraft(key).text).toBe('a long stored draft x');
  });

  it('shows the stored reply, so it is not wiped by opening another blind', async () => {
    writeCommentDraft(key, stored);
    await show({ username: 'mira' });
    expect(box('Reply...').value).toBe(stored.reply);
  });

  it('keeps a half written reply when Reply is pressed again on its thread', async () => {
    writeCommentDraft(key, stored);
    await show({ id: 7, username: 'mira' });
    await click(button('Reply')[0]);
    expect(box('Reply...').value).toBe(stored.reply);
    await click(button('Reply')[button('Reply').length - 1]); // the other thread starts empty
    expect(box('Reply...').value).toBe('');
  });

  it('keeps each thread\'s half written reply, also through Edit', async () => {
    writeCommentDraft(key, stored);
    const mine = comments.map((c) => ({ ...c, authorId: 7 }));
    await act(async () => root.render(createElement(CommentSidebar, { comments: mine, ns: 'ns', currentPath: 'early.md', account: '7', userInfo: { id: 7 } })));
    const reply = (i) => click(button('Reply')[i]);
    await reply(1);
    await type(box('Reply...'), 'for the second');
    await reply(0);
    expect(box('Reply...').value).toBe(stored.reply);
    await click(button('Edit')[1]);
    await click(button('Cancel')[0]);
    await reply(0);
    expect(box('Reply...').value).toBe(stored.reply);
    await reply(1);
    expect(box('Reply...').value).toBe('for the second');
    // Cancel gives that one up, and only that one.
    await click(button('Cancel')[0]);
    await reply(1);
    expect(box('Reply...').value).toBe('');
    await reply(0);
    expect(box('Reply...').value).toBe(stored.reply);
  });

  it('clears what was sent, when the number arrives while it is sending', async () => {
    let answer;
    createComment.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
    await show({ username: 'mira' });
    await type(box('Add a general comment...'), 'sent early');
    await click(button('Comment')[0]);
    await show({ id: 7, username: 'mira' });
    expect(box('Add a general comment...').value).toBe('sent early'); // the same draft, number or not
    await act(async () => answer({}));
    expect(box('Add a general comment...').value).toBe('');
    expect(localStorage.length).toBe(0);
  });
});

describe('a chat draft of an unknown account', () => {
  it('stays in the page', () => {
    saveDraft('ns', 'c.md', 'half', false);
    expect(loadDraft('ns', 'c.md', false)).toBe('half');
    expect(localStorage.length).toBe(0);
  });
});

describe('sticky cards the server does not have', () => {
  it('are the changed and new ones', () => {
    expect(unsavedCards([card('1', 'a'), card('2', 'b')], [card('1', 'a'), card('2', 'bb'), card('3', 'c')]))
      .toEqual([card('2', 'bb'), card('3', 'c')]);
  });

  it('go back over the board, but not over a later change', () => {
    const board = [card('1', 'server', 5), card('2', 'old', 1)];
    expect(putBackCards(board, [card('1', 'mine', 4), card('2', 'mine', 2), card('3', 'new', 2)]).map((c) => c.body))
      .toEqual(['new', 'server', 'mine']);
  });

  it('are kept for their person only, and once', () => {
    markExpired();
    keepStickies('1', [card('1', 'mine')]);
    expect(signInNotice()).toContain('Your text is kept.');
    expect(sessionStorage.getItem('mdnest_kept_stickies')).toContain('mine');
    expect(takeStickies('2')).toEqual([]);
    expect(takeStickies('1')).toEqual([]);
    keepStickies('1', [card('1', 'mine')]);
    expect(takeStickies('1')).toEqual([card('1', 'mine')]);
    keepStickies('1', [card('1', 'mine')]);
    forgetText();
    expect(takeStickies('1')).toEqual([]);
  });

  it('stay kept when the board was never read', () => {
    keepStickies('1', [card('1', 'mine')]);
    expect(keepStickies('1', null)).toBe(true);
    expect(takeStickies('1')).toEqual([card('1', 'mine')]);
  });
});
