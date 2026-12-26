// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ChatPresence } from '../components/ChatView.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-10-06T10:05:00Z') });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

// A poll that brings nothing new does not redraw the chat, so the line has to
// count its own minutes. Without that, an agent that stopped right after it was
// handed a message never looked any older.
it('counts the minutes while the chat itself is quiet', () => {
  const working = [{ author: 'coda', kind: 'thinking', since: '2026-10-06T10:05:00Z' }];
  act(() => root.render(<ChatPresence working={working} account="mira" postingAs="mira" />));
  expect(host.textContent).toBe('coda has new messages');
  act(() => vi.advanceTimersByTime(3 * 60_000));
  expect(host.textContent).toBe('coda has new messages · 3 min');
});
