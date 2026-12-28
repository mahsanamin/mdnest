// The file tree's right-click menu stays inside the window, and scrolls when
// the window is lower than the menu.
import { expect, test } from '@playwright/test';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
let dir;

const api = (page, method, route) => page.evaluate(async ([method, url]) => {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') } });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
}, [method, `/api/${route}?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(dir)}`]);

test.beforeEach(async ({ page }) => {
  dir = '';
  await page.setViewportSize({ width: 1280, height: 700 });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  dir = `menu-fit-${Date.now()}`;
  await api(page, 'POST', 'folder');
  await page.goto(`/#${ns}/`);
  await page.reload();
});

test.afterEach(async ({ page }) => {
  if (dir) await api(page, 'DELETE', 'note');
});

for (const height of [700, 320]) {
  test(`the folder menu can be used to its last item in a window ${height}px high`, async ({ page }) => {
    const row = page.locator(`.tree-row[data-path="${dir}"]`);
    await expect(row).toBeVisible();
    await page.setViewportSize({ width: 1280, height });
    await row.scrollIntoViewIfNeeded();
    await row.click({ button: 'right' });
    const menu = page.locator('.context-menu');
    await expect(menu).toHaveCSS('opacity', '1'); // done opening
    const box = await menu.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    const last = menu.getByRole('menuitem').last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(last).toHaveText(/Delete/);
    await last.click();
    // The app's own dialog asks; its button says Delete, or Delete for good.
    await page.getByTestId('confirm-dialog').getByRole('button', { name: /^Delete/ }).click();
    await expect(row).toHaveCount(0);
    dir = '';
  });
}
