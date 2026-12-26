// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { accountOf, forgetText, keepText, markExpired, signInNotice, takeText } from '../signInEnd.js';

const token = (claims) => `x.${btoa(JSON.stringify(claims))}.y`;
const note = { ns: 'ns', path: 'a.md', base: 'one', etag: 'v1', text: 'one more', stuck: null, failed: true, room: true };
const raw = () => JSON.stringify({ ...sessionStorage });

beforeEach(() => sessionStorage.clear());

it('hands the text back once, to the account it belongs to', () => {
  expect(keepText('7', [note])).toBe(true);
  expect(takeText('7')).toEqual([{ ns: 'ns', path: 'a.md', base: 'one', etag: 'v1', text: 'one more', stuck: null }]);
  expect(sessionStorage.length).toBe(0);
  expect(takeText('7')).toEqual([]);
});

it('gives nothing to another account, and keeps nothing for later either', () => {
  keepText('7', [note]);
  expect(takeText('8')).toEqual([]);
  expect(sessionStorage.length).toBe(0);
});

it('stores neither the account nor the token', () => {
  const t = token({ sub: 'priya-the-writer', user_id: 4711 });
  keepText(accountOf(t), [note]);
  expect(raw()).not.toContain('priya-the-writer');
  expect(raw()).not.toContain('4711');
  expect(raw()).not.toContain(t);
});

it('is gone after signing out', () => {
  markExpired();
  keepText('7', [note]);
  forgetText();
  expect(sessionStorage.length).toBe(0);
});

it('says so when the browser will not store it, and leaves nothing half done', () => {
  const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
  expect(keepText('7', [note])).toBe(false);
  set.mockRestore();
  expect(sessionStorage.length).toBe(0);
  expect(keepText('7', [])).toBe(true);
});

it('says the text is kept only when it is', () => {
  expect(signInNotice()).toBe('');
  markExpired();
  expect(signInNotice()).toBe('Your sign-in has expired. Sign in to go on.');
  keepText('7', [note]);
  expect(signInNotice()).toBe('Your sign-in has expired. Sign in to go on. Your text is kept.');
});

it('knows an account by its id, or by its name where there are no ids', () => {
  expect(accountOf(token({ sub: 'me', user_id: 3 }))).toBe('3');
  expect(accountOf(token({ sub: 'me' }))).toBe('me');
  expect(accountOf('nonsense')).toBe(null);
  expect(accountOf(null)).toBe(null);
});
