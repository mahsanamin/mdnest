// What the sidebar tells people: search results, a search that failed, the
// sync line and the menu under their name.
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
  await page.goto(`/#${ns}/`);
});

test.afterEach(async ({ page }) => {
  if (file) await note(page, 'DELETE');
});

test('a search that gets no answer says so and can be tried again', async ({ page }) => {
  const word = `zebra${Date.now()}`;
  file = `search-${Date.now()}.md`;
  await note(page, 'POST', '');
  await note(page, 'PUT', `# Animals\n\nA ${word} here.\n`);
  await page.route('**/api/search*', (route) => route.abort());
  await page.locator('.search-input').fill(word);
  const failed = page.getByRole('alert').filter({ hasText: 'Search did not work. Check your connection.' });
  await expect(failed).toBeVisible();
  await expect(page.getByText('No matches')).toHaveCount(0);

  await page.unroute('**/api/search*');
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.search-result-item', { hasText: file })).toBeVisible();
  await expect(failed).toHaveCount(0);

  await page.locator('.search-input').fill(`nothing-${word}`);
  await expect(page.getByText('No matches')).toBeVisible();
});

test('the menu under your name works with the keyboard', async ({ page }) => {
  const name = page.locator('.sidebar-footer').getByRole('button', { expanded: false });
  await name.focus();
  await page.keyboard.press('Enter');
  const menu = page.locator('.sidebar-footer').getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Sign Out' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(name).toBeFocused();

  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await menu.getByRole('menuitem', { name: 'Settings' }).focus();
  await page.screenshot({ path: test.info().outputPath('usermenu.png') });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');

  await name.focus();
  await page.keyboard.press('Enter');
  await menu.getByRole('menuitem', { name: 'Sign Out' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('input[name=username]')).toBeVisible();
});

test('a note found by its name is listed once, as a note', async ({ page }) => {
  const word = `weekend${Date.now()}`;
  file = `${word} plan.md`;
  await note(page, 'POST', '');
  await note(page, 'PUT', '# Plan\n\nBuy bread.\n');
  await page.reload();
  const inTree = page.locator(`.tree-row[data-path="${file}"]`);
  await expect(inTree).toBeVisible();
  const answered = page.waitForResponse('**/api/search*');
  await page.locator('.search-input').fill(word);
  expect((await (await answered).json()).map((r) => r.line)).toEqual([0]);
  await expect(page.getByText('Searching...')).toHaveCount(0);
  await expect(inTree).toBeVisible();
  await expect(page.locator('.search-results')).toHaveCount(0);
  await expect(page.getByText('No matches')).toHaveCount(0);
});

test('the sync line is there for a workspace in git and gone without git', async ({ page }) => {
  const bar = page.locator('.sync-status-bar');
  const show = async (status) => {
    await page.route('**/api/admin/sync-status*', (route) => route.fulfill({ json: status }));
    const answered = page.waitForResponse('**/api/admin/sync-status*');
    await page.reload();
    await answered;
    await expect(page.locator('.tree-root-row')).toBeVisible();
  };
  await show({ isGitRepo: true, hasRemote: false });
  await expect(bar).toHaveText('No remote');
  await show({ isGitRepo: false, hasRemote: false });
  await page.waitForTimeout(500); // the line would be drawn by now
  await expect(bar).toHaveCount(0);
});
