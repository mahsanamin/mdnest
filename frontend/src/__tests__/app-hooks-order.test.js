import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

// App() leaves early for the sign-in screen and for the admin panel. A hook
// placed after those returns runs on some renders and not on others, and React
// then discards the whole app. v4.8.20 opened a blank page for "Manage users &
// access" because two hooks had been added below them. The browser test for
// that is tests/browser/admin-panel.spec.js; this one says so in seconds.
it('App calls no hook after its early returns', () => {
  const lines = readFileSync(fileURLToPath(new URL('../App.jsx', import.meta.url)), 'utf8').split('\n');
  const start = lines.findIndex((l) => l === 'function App() {');
  const firstReturn = lines.findIndex((l, i) => i > start && l === '  if (!authenticated) {');
  const end = lines.findIndex((l, i) => i > firstReturn && l === '}');
  expect(start, 'the App component').toBeGreaterThan(-1);
  expect(firstReturn, 'the sign-in return in App').toBeGreaterThan(start);
  expect(end, 'the end of App').toBeGreaterThan(firstReturn);

  const hookCall = /(^|[^\w.])use[A-Z]\w*\(/;
  const late = [];
  for (let i = firstReturn; i < end; i++) {
    const code = lines[i].replace(/\/\/.*$/, '');
    if (hookCall.test(code)) late.push(`App.jsx:${i + 1}: ${lines[i].trim()}`);
  }
  expect(late, 'move these above "if (!authenticated)"').toEqual([]);
});
