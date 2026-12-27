// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { readPlace, writePlace, samePlace, stepFor } from '../place.js';

const at = (url, more = {}) => ({ url, room: null, pages: false, screen: null, prev: null, ...more });
const note = at('#ns/a.md');

describe('which moves are a Back step', () => {
  it('a move is a step, a correction is not, and standing still is nothing', () => {
    expect(stepFor(note, at('#ns/b.md'), true)).toBe('push');
    expect(stepFor(note, at('#ns/renamed.md'), false)).toBe('replace');
    expect(stepFor(note, at('#ns/a.md'), true)).toBe('none');
  });
  it('a chat over the same address is its own place', () => {
    expect(samePlace(note, at('#ns/a.md', { room: 'chat.md' }))).toBe(false);
    expect(stepFor(note, at('#ns/a.md', { room: 'chat.md' }), true)).toBe('push');
  });
  it('closing what was opened from here steps back to it', () => {
    for (const open of [at('#ns/a.md', { room: 'chat.md' }), at('#ns/a.md', { pages: true }), at('#ns/a.md', { screen: 'settings' }), at('#!board/ns/a.md'), at('#!stickies'), at('#!admin/people')]) {
      expect(stepFor({ ...open, prev: note }, note, true)).toBe('back');
      expect(stepFor({ ...open, prev: note }, note, false)).toBe('back');
    }
    const milestones = at('#!milestones/ns');
    expect(stepFor({ ...at('#!milestones/ns/m1'), prev: milestones }, milestones, true)).toBe('back');
  });
  it('closing onto another place than the one before is a step', () => {
    expect(stepFor({ ...at('#!board/ns/b.md'), prev: note }, at('#ns/b.md'), true)).toBe('push');
  });
  it('opening the note before again is a new step, not a step back', () => {
    expect(stepFor({ ...at('#ns/b.md'), prev: note }, note, true)).toBe('push');
  });
});

describe('the history entry', () => {
  beforeEach(() => window.history.replaceState(null, '', '/#ns/a.md'));
  it('an entry the app did not write is not known', () => {
    expect(readPlace()).toMatchObject({ url: '#ns/a.md', known: false, room: null });
  });
  it('round-trips, keeps other state, and leaves the address as it was', () => {
    window.history.replaceState({ mine: 1 }, '', '/#ns/a.md');
    writePlace({ url: '#ns/a.md', room: 'chat.md', n: 3, prev: { ...note, n: 2, prev: note } });
    expect(window.location.hash).toBe('#ns/a.md');
    expect(window.history.state.mine).toBe(1);
    expect(readPlace()).toMatchObject({ url: '#ns/a.md', room: 'chat.md', n: 3, known: true, prev: { url: '#ns/a.md', room: null } });
    // One place back is enough: the chain must not grow with every step.
    expect(readPlace().prev.prev).toBeUndefined();
  });
});
