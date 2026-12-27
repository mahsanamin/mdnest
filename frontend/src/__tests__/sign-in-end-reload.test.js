// @vitest-environment jsdom
// The page reloads to the sign-in screen when the server ends the sign-in. A
// Back pressed at that moment cancels the reload in the browser, and the page
// stayed up signed out (T-216).
import { expect, it, vi } from 'vitest';

it('reloads again when a step through the history cancelled the reload', async () => {
  localStorage.setItem('mdnest_token', 'h.e30.s');
  const events = new EventTarget();
  const reload = vi.fn();
  vi.stubGlobal('window', { location: { reload }, addEventListener: events.addEventListener.bind(events) });
  const api = await import('../api.js');
  events.dispatchEvent(new Event('popstate'));
  expect(reload).not.toHaveBeenCalled();
  api.signInEnded();
  expect(reload).toHaveBeenCalledTimes(1);
  events.dispatchEvent(new Event('popstate'));
  expect(reload).toHaveBeenCalledTimes(2);
  vi.unstubAllGlobals();
});
