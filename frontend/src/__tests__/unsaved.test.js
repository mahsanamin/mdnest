import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { UnsavedNotes, canRetry, retryDelay, stuckReason } from '../unsaved.js';
import { mergeThreeWay } from '../sharedText.js';

const err = (status) => Object.assign(new Error('x'), { status });
let server, open, saves, u, conflicts;

function make() {
  server = new Map([['a.md', { text: 'one\ntwo\n', v: 1 }]]);
  open = null;
  saves = [];
  conflicts = 0;
  const api = {
    fail: null,
    saveNote: async (ns, path, text, etag) => {
      saves.push([path, text, etag]);
      if (api.fail) throw api.fail;
      const f = server.get(path);
      if (!f) throw err(404);
      if (etag !== `v${f.v}`) throw err(409);
      server.set(path, { text, v: f.v + 1 });
      return { etag: `v${f.v + 1}` };
    },
    getNote: async (ns, path) => {
      const f = server.get(path);
      if (!f) throw err(404);
      return { text: f.text, etag: `v${f.v}` };
    },
  };
  u = new UnsavedNotes({
    ...api,
    saveNote: (...a) => api.saveNote(...a),
    loadMerge: async () => mergeThreeWay,
    isOpen: (ns, path) => path === open,
    retryOpen: () => {},
    savesDone: async () => {},
    onChange: () => {},
    onConflict: () => { conflicts += 1; },
  });
  return api;
}

let api;
beforeEach(() => { vi.useFakeTimers(); api = make(); });
afterEach(() => vi.useRealTimers());
const typed = (text) => u.put('ns', 'a.md', { base: 'one\ntwo\n', etag: 'v1', text });

describe('text that is not saved yet', () => {
  it('tries again later each time, up to every 30 s, until it works', async () => {
    api.fail = err(502);
    typed('one mine\ntwo\n');
    await u.deliver('ns', 'a.md');
    expect(u.view('ns', 'b.md').label).toBe('a.md is not saved, trying again');
    await vi.advanceTimersByTimeAsync(60_000);
    // 0, 2, 6, 14, 30, 60 s: not a request every few seconds.
    expect(saves.length).toBeLessThanOrEqual(6);
    api.fail = null;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(server.get('a.md').text).toBe('one mine\ntwo\n');
    expect(u.size).toBe(0);
    expect([0, 1, 2, 3, 9].map(retryDelay)).toEqual([2000, 4000, 8000, 16000, 30000]);
  });

  it('merges with a newer version, and keeps both sides of a line both changed', async () => {
    server.set('a.md', { text: 'one theirs\ntwo\n', v: 2 });
    typed('one mine\ntwo\n');
    await u.deliver('ns', 'a.md');
    expect(server.get('a.md').text).toContain('one mine');
    expect(server.get('a.md').text).toContain('one theirs');
    expect(conflicts).toBe(1);
  });

  it.each([[403, 'no longer change'], [404, 'moved or deleted']])('does not send a refused save (%i) again', async (status, why) => {
    api.fail = err(status);
    typed('one mine\ntwo\n');
    await u.deliver('ns', 'a.md');
    api.fail = null;
    await vi.advanceTimersByTimeAsync(120_000);
    u.retryNow();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saves).toHaveLength(1);
    expect(u.view('ns', 'b.md').stuck.text).toBe('one mine\ntwo\n');
    expect(stuckReason(status)).toContain(why);
  });

  it('sends nothing for a note after access to it is gone, until it can be opened again', async () => {
    u.refuse('ns', 'a.md');
    typed('one mine\ntwo\n');
    u.deliverLeft();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saves).toHaveLength(0);
    expect(await u.reopen('ns', 'a.md', 'one\ntwo\n', 'v1')).toBe('one mine\ntwo\n');
    await u.deliver('ns', 'a.md');
    expect(server.get('a.md').text).toBe('one mine\ntwo\n');
  });

  it('takes a save that arrived without its answer as saved', async () => {
    server.set('a.md', { text: 'one mine\ntwo\n', v: 2 });
    typed('one mine\ntwo\n');
    await u.deliver('ns', 'a.md');
    expect(server.get('a.md')).toEqual({ text: 'one mine\ntwo\n', v: 2 });
    expect(u.size).toBe(0);
  });

  it('keeps what was typed while a save was out', () => {
    typed('one m\ntwo\n');
    typed('one mine\ntwo\n');
    u.settle('ns', 'a.md', 'one m\ntwo\n', 'one m\ntwo\n', 'v2');
    expect(u.get('ns', 'a.md')).toMatchObject({ text: 'one mine\ntwo\n', base: 'one m\ntwo\n', etag: 'v2' });
  });

  it('follows a renamed folder, and forgets a deleted one', () => {
    u.put('ns', 'dir/a.md', { base: '', etag: 'v1', text: 'x' });
    u.put('ns', 'dirt.md', { base: '', etag: 'v1', text: 'y' });
    u.move('ns', 'dir', 'ns', 'new');
    expect(u.all().map((n) => n.path).sort()).toEqual(['dirt.md', 'new/a.md']);
    u.drop('ns', 'new');
    expect(u.all().map((n) => n.path)).toEqual(['dirt.md']);
  });

  it('knows which failures pass', () => {
    expect([undefined, 500, 503, 408, 429].map((s) => canRetry(err(s)))).toEqual([true, true, true, true, true]);
    expect([400, 401, 403, 404, 409, 413].some((s) => canRetry(err(s)))).toBe(false);
  });
});

describe('a note that answers again after "not found"', () => {
  const make = () => {
    const u = new UnsavedNotes({ retryOpen: () => {}, isOpen: () => true, onChange: () => {} });
    u.put('ns', 'a.md', { base: 'x', etag: '"1"', text: 'x typed' });
    u.failed('ns', 'a.md', { status: 404 });
    return u;
  };

  it('is sent when it is the same version', () => {
    const u = make();
    u.back('ns', 'a.md', '"1"');
    expect(u.get('ns', 'a.md').stuck).toBeNull();
  });

  it('is not sent over another version, and says why truthfully', () => {
    const u = make();
    u.back('ns', 'a.md', '"2"');
    const { stuck } = u.view('ns', 'a.md', false, false);
    expect(stuckReason(stuck.stuck)).toContain('changed while');
    u.back('ns', 'a.md', '"1"'); // the version it was made on, after all
    expect(u.get('ns', 'a.md').stuck).toBeNull();
  });
});
