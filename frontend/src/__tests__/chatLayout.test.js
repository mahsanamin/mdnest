import { describe, it, expect } from 'vitest';
import { readLayoutChoice, saveLayoutChoice, readLastChat, saveLastChat, lastChatKey } from '../chatLayout.js';

function memory() {
  const m = new Map();
  return {
    getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: k => m.delete(k),
  };
}
const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };

describe('chat layout choice', () => {
  it('is full size until beside is chosen, and remembers both', () => {
    const s = memory();
    expect(readLayoutChoice(s)).toBe(false);
    saveLayoutChoice(true, s);
    expect(readLayoutChoice(s)).toBe(true);
    saveLayoutChoice(false, s);
    expect(readLayoutChoice(s)).toBe(false);
  });

  it('falls back to full size when storage fails', () => {
    expect(readLayoutChoice(broken)).toBe(false);
    expect(() => saveLayoutChoice(true, broken)).not.toThrow();
  });
});

describe('last chat per workspace', () => {
  const alice = 'mdnest_notes_first:"alice"';
  const bob = 'mdnest_notes_first:"bob"';

  it('is kept per account and per workspace', () => {
    const s = memory();
    saveLastChat(alice, 'work', 'plan.md', s);
    saveLastChat(alice, 'home', 'trip.md', s);
    expect(readLastChat(alice, 'work', s)).toBe('plan.md');
    expect(readLastChat(alice, 'home', s)).toBe('trip.md');
    // Another person on the same browser never gets alice's chat.
    expect(readLastChat(bob, 'work', s)).toBe(null);
    expect(lastChatKey(alice, 'work')).not.toBe(lastChatKey(bob, 'work'));
  });

  it('forgets a chat, and needs an account and a workspace', () => {
    const s = memory();
    saveLastChat(alice, 'work', 'plan.md', s);
    saveLastChat(alice, 'work', null, s);
    expect(readLastChat(alice, 'work', s)).toBe(null);
    saveLastChat(null, 'work', 'plan.md', s);
    expect(readLastChat(null, 'work', s)).toBe(null);
    expect(readLastChat(alice, '', s)).toBe(null);
    expect(readLastChat(alice, 'work', broken)).toBe(null);
  });
});

describe('chat open when a workspace was left', () => {
  const alice = 'mdnest_notes_first:"alice"';
  const bob = 'mdnest_notes_first:"bob"';

  it('is unknown until saved, then kept per account and workspace', async () => {
    const { readChatOpen, saveChatOpen } = await import('../chatLayout.js');
    const s = memory();
    expect(readChatOpen(alice, 'work', s)).toBe(null);
    saveChatOpen(alice, 'work', true, s);
    saveChatOpen(alice, 'home', false, s);
    expect(readChatOpen(alice, 'work', s)).toBe(true);
    expect(readChatOpen(alice, 'home', s)).toBe(false);
    expect(readChatOpen(bob, 'work', s)).toBe(null);
    expect(readChatOpen(alice, 'work', broken)).toBe(null);
  });
});
