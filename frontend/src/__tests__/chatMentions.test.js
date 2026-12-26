// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import { unreadMentions, writeSeen, mentionsLabel } from '../chat.js';

describe('unread mentions (T-080)', () => {
  beforeEach(() => localStorage.clear());
  const list = [
    { ns: 'w', path: 'a.md', mentionedAt: 2 },
    { ns: 'w', path: 'b.md', mentionedAt: 5 },
    { ns: 'w', path: 'c.md' },
  ];

  it('counts chats whose latest mention of you is past what you have seen', () => {
    expect(unreadMentions(list, 'priya', null)).toBe(2);
    writeSeen('w', 'a.md', 2, 'priya');
    expect(unreadMentions(list, 'priya', null)).toBe(1);
    writeSeen('w', 'b.md', 4, 'priya');
    expect(unreadMentions(list, 'priya', null)).toBe(1);
  });

  it('leaves out the chat in front of you, and reads seen per account', () => {
    expect(unreadMentions(list, 'priya', { ns: 'w', path: 'b.md' })).toBe(1);
    writeSeen('w', 'a.md', 9, 'noah');
    expect(unreadMentions(list, 'priya', null)).toBe(2);
  });

  it('says what the number means', () => {
    expect(mentionsLabel(1)).toBe('1 chat with an unread mention of you');
    expect(mentionsLabel(3)).toBe('3 chats with an unread mention of you');
  });
});
