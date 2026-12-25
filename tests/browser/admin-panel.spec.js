// The admin panel must open, and closing it must bring the notes back.
//
// v4.8.20 shipped with "Manage users & access" opening a blank page. App.jsx
// returns the admin panel early, and two hooks had been added below that
// return, so opening the panel ran fewer hooks than the render before it and
// React threw away the whole app (error 300). No test opened the panel, so
// nothing caught it.
//
// The panel exists only in multi mode and only for an admin, so this skips on
// the single-mode stack and runs in tests/e2e-collab-multi.sh, which passes
// the seeded admin's sign-in as MDNEST_ADMIN_USER / MDNEST_ADMIN_PASSWORD.
import { test, expect } from '@playwright/test';

const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';

async function login(page, u, p) {
  await page.goto('/');
  await page.fill('input[name=username]', u);
  await page.fill('input[name=password]', p);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}

test('an admin opens the admin panel and comes back to the notes', async ({ page }) => {
  if (!ADMIN) test.skip(true, 'set MDNEST_ADMIN_USER/MDNEST_ADMIN_PASSWORD to run (needs multi mode and an admin)');
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await login(page, ADMIN, ADMIN_PASS);
  await page.locator('.toolbar-more-btn').click();
  await page.getByRole('menuitem', { name: 'Manage users & access' }).click();

  // The panel, with its tabs, and the people list loaded from the server.
  await expect(page.locator('.admin-panel')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('heading', { name: 'Admin Panel' })).toBeVisible();
  await expect(page.locator('.admin-tabs button', { hasText: 'People' })).toBeVisible();
  await expect(page.locator('[data-testid="adm-person"]').first()).toBeVisible({ timeout: 10_000 });

  // Back to the notes: the panel goes and the workspace is there again.
  await page.locator('.admin-close').click();
  await expect(page.locator('.admin-panel')).toHaveCount(0);
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();

  // Open it a second time: the first open and the reopen take different paths
  // through React (mount, then update).
  await page.locator('.toolbar-more-btn').click();
  await page.getByRole('menuitem', { name: 'Manage users & access' }).click();
  await expect(page.locator('.admin-panel')).toBeVisible();

  expect(errors, 'no uncaught error in the page').toEqual([]);
});
