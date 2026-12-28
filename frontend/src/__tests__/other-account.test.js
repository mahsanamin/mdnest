// @vitest-environment jsdom
// The sign-in is kept per browser. Once another tab has signed in as somebody
// else, this page must send nothing more (T-158).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const token = (id) => `h.${btoa(JSON.stringify({ user_id: id, sub: `u${id}` }))}.s`;
let api;
let sent;

beforeEach(async () => {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('mdnest_token', token(1));
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
    sent.push(opts?.headers?.Authorization);
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({}), text: async () => '' };
  }));
  api = await import('../api.js');
  api.bindAccount('1');
});

describe('another account signs in', () => {
  it('sends nothing with the other sign-in, and tells the app once', async () => {
    const told = vi.fn();
    api.onAccountChanged(told);
    await api.request('/tree');
    localStorage.setItem('mdnest_token', token(2));
    await expect(api.saveNote('ns', 'a.md', 'text')).rejects.toMatchObject({ status: 401 });
    api.saveNoteOnLeave('ns', 'a.md', 'text');
    await expect(api.request('/tree')).rejects.toMatchObject({ status: 401 });
    expect(api.getToken()).toBe(null);
    expect(sent).toEqual([`Bearer ${token(1)}`]);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it('stays stopped when the first account comes back, until the page is loaded again', async () => {
    localStorage.setItem('mdnest_token', token(2));
    expect(api.accountChanged()).toBe(true);
    localStorage.setItem('mdnest_token', token(1));
    await expect(api.request('/tree')).rejects.toMatchObject({ status: 401 });
  });

  it('does not sign the other person out', () => {
    localStorage.setItem('mdnest_token', token(2));
    api.signInEnded('expired');
    expect(localStorage.getItem('mdnest_token')).toBe(token(2));
  });
});

it('a new sign-in of the same account goes on', async () => {
  const again = `h.${btoa(JSON.stringify({ user_id: 1, sub: 'u1', iat: 9 }))}.s`;
  localStorage.setItem('mdnest_token', again);
  await api.request('/tree');
  expect(sent).toEqual([`Bearer ${again}`]);
});
