// The Version history dialog, with the server's answers filled in: this stack
// has no git backup.
import { expect, test } from '@playwright/test';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
let file;

const note = (page, method, body) => page.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
}, [method, `/api/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(file)}`, body]);

test.beforeEach(async ({ page }) => {
  file = '';
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  file = `history-${Date.now()}.md`;
  await note(page, 'POST', '');
  await note(page, 'PUT', '# Now\n');
  await page.goto(`/#${ns}/${file}`);
  await expect(page.locator('.toolbar-path-base')).toHaveText(file);
});

test.afterEach(async ({ page }) => {
  await page.goto('/'); // leave the note first: an open one can be saved again
  if (file) await note(page, 'DELETE');
});

async function openHistory(page) {
  await page.locator(`.tree-row[data-path="${file}"]`).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'History' }).click();
  return page.getByRole('dialog', { name: 'Version history' });
}

test('its buttons look like every other dialog, and Restore is the main one', async ({ page }) => {
  await page.route('**/api/note/history*', (route) => route.fulfill({
    json: [{ commit: 'a'.repeat(40), author: 'Sam', unix_ts: 1790000000, message: 'First' }],
  }));
  await page.route('**/api/note/at*', (route) => route.fulfill({ body: '# Before\n' }));
  const dialog = await openHistory(page);
  await expect(dialog.getByText('# Before')).toBeVisible();
  const restore = dialog.getByRole('button', { name: 'Restore this version' });
  await expect(restore).toBeEnabled();
  await expect(restore).toHaveClass(/modal-btn-primary/);
  await expect(restore).toHaveCSS('border-radius', '6px');
  await expect(dialog.getByRole('button', { name: 'Done' })).toHaveCSS('border-radius', '6px');
  await page.screenshot({ path: test.info().outputPath('history.png') });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);
});

test('without git backup it says so plainly, with no error and nothing to restore', async ({ page }) => {
  await page.route('**/api/note/history*', (route) => route.fulfill({ status: 404, json: { error: 'not a git repo' } }));
  const dialog = await openHistory(page);
  await expect(dialog).toContainText('does not keep earlier versions of its notes yet');
  await expect(dialog.getByRole('link', { name: 'How to turn it on' })).toHaveAttribute('href', /^https:\/\/mdnest\.dev\/docs\//);
  await expect(dialog.locator('.admin-error')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Restore this version' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('nobackup.png') });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
