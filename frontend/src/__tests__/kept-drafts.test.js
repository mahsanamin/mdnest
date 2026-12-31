// @vitest-environment jsdom
// What is half written outside the note is kept per person (T-159).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import CommentSidebar from '../components/CommentSidebar.jsx';
import { loadDraft, saveDraft } from '../chat.js';
import { commentDraftKey, forgetCommentDrafts, moveCommentDrafts, readCommentDraft, writeCommentDraft } from '../commentDrafts.js';
import { forgetText, keepStickies, signInNotice, takeStickies, markExpired } from '../signInEnd.js';
import { putBackCards, unsavedCards } from '../stickies.js';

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

describe('a comment typed before the account is known', () => {
  it('stays in the page, then is filed under the account', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const show = (userInfo) => act(async () => root.render(createElement(CommentSidebar, { comments: [], ns: 'ns', currentPath: 'early.md', userInfo })));
    // Until /api/me answers, the page has a name from the sign-in and no number.
    await show({ username: 'mira' });
    const box = host.querySelector('textarea');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'typed early');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(box.value).toBe('typed early');
    expect(localStorage.length).toBe(0);
    await show({ id: 7, username: 'mira' });
    expect(host.querySelector('textarea').value).toBe('typed early');
    expect(Object.keys(localStorage)).toEqual([commentDraftKey(7, 'ns', 'early.md')]);
    act(() => root.unmount());
    host.remove();
    forgetCommentDrafts();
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
