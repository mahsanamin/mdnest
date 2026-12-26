// Dialogs share one close button, named "Close", and close on Escape. The
// full list of dialogs is checked in frontend/src/__tests__/dialog-close.test.jsx;
// this spec checks two real ones in the browser.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';

async function login(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}

async function openSettings(page) {
  await page.locator('.toolbar-more-btn').first().click();
  await page.locator('.toolbar-more-settings').click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openCopyTo(page) {
  const row = page.locator('.tree-row', { hasText: 'e2e-seed.md' }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: 'Copy to…' }).first().click();
  const dialog = page.getByTestId('transfer-modal');
  await expect(dialog).toBeVisible();
  return dialog;
}

test('Settings and Copy to close with the Close button and with Escape', async ({ page }) => {
  await login(page);
  for (const open of [openSettings, openCopyTo]) {
    let dialog = await open(page);
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toHaveCount(1);
    await expect(close).toBeInViewport();
    await close.click();
    await expect(dialog).toBeHidden();

    dialog = await open(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

test('Escape in the Copy to search box clears it first, then closes', async ({ page }) => {
  await login(page);
  const dialog = await openCopyTo(page);
  const search = dialog.locator('.moveto-search');
  await search.fill('zz');
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});
