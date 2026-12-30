// A link to a heading in another note, clicked in Preview, lands on the
// heading when the note is a shared one. GitHub issue 191: a shared note
// keeps its Live editor mounted but hidden in Preview, the hidden editor's
// copy of the heading came first in the page, and scrolling to a heading
// that is not drawn does nothing. So the note opened at its top.
//
// The hidden editor only exists with shared editing, so this runs from
// tests/e2e-collab-multi.sh; it skips in the single-mode stack, where
// heading-links.spec.js covers the same click.
import { test, expect } from '@playwright/test';
import { serverHas } from './server-config.js';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';

async function signIn(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}

const api = (page, method, path, body) => page.evaluate(async ([ns, m, p, b]) => {
  const h = { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') };
  const u = `/api/note?ns=${ns}&path=${encodeURIComponent(p)}`;
  if (m === 'PUT') await fetch(u, { method: 'POST', headers: h, body: '' });
  await fetch(u, { method: m, headers: h, body: b });
}, [NS, method, path, body]);

const filler = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} with enough words to take a line.`).join('\n\n');

test('a heading link to another shared note lands on the heading in Preview', async ({ page }) => {
  test.setTimeout(90_000);
  // Preview, with Live as the editor: the pair that keeps a hidden editor.
  await page.addInitScript(() => {
    localStorage.setItem('mdnest_view_mode', 'preview');
    localStorage.setItem('mdnest_editor_mode', 'live');
  });
  await signIn(page);
  if (!(await serverHas(page, 'sharedEditing'))) test.skip(true, 'shared editing is off');
  const dir = `e2e-heading-shared-${Date.now()}`;
  await api(page, 'PUT', `${dir}/B.md`, `# Top\n\n${filler}\n\n## Some heading\n\nYou should land here.\n\n${filler}\n`);
  await api(page, 'PUT', `${dir}/A.md`, '# From here\n\n[Go](B.md#Some%20heading)\n');
  try {
    await page.goto(`/#${NS}/${dir}/A.md`);
    await page.locator('.preview-pane a', { hasText: 'Go' }).click({ timeout: 20_000 });
    await expect(page.locator('.toolbar-path')).toContainText('B.md', { timeout: 15_000 });
    // The case under test: the hidden editor has drawn its own copy.
    await expect(page.locator('.editor-wrapper .ProseMirror h2', { hasText: 'Some heading' })).toBeHidden({ timeout: 20_000 });
    await expect(page.locator('.editor-wrapper .ProseMirror h2', { hasText: 'Some heading' })).toHaveCount(1);
    const h = page.locator('.preview-pane h2', { hasText: 'Some heading' });
    await expect(h).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => h.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.top < window.innerHeight / 2;
    }), { timeout: 15_000 }).toBe(true);
  } finally {
    await api(page, 'DELETE', dir);
  }
});
