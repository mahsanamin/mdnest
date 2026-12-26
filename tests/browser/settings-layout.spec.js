// The Settings dialog layout: a grouped section list beside the open section
// on a laptop, list then section on a phone. Checks that every section this
// server offers is listed, that the dialog keeps one size and keeps its title
// and close button in view, that it fits a short laptop screen, and that it
// works from the keyboard. Screenshots go to tests/browser-results/.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';

async function openSettings(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.toolbar-more-btn').first()).toBeVisible({ timeout: 20_000 });
  await page.locator('.toolbar-more-btn').first().click();
  await page.locator('.toolbar-more-settings').click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
}

// The sections this server should offer, from its own config (the browser
// harness runs single mode, where the one user can restart the server).
async function expectedSections(page) {
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  const groups = [['Your account', ['Appearance', 'Password', 'API Tokens']], ['Connect apps', ['CLI', 'MCP', 'REST API']]];
  const ns = [config.pages?.enabled && 'Pages', config.agents?.enabled && 'Agents'].filter(Boolean);
  if (ns.length) groups.push(['This namespace', ns]);
  if (config.authMode !== 'multi') groups.push(['Admin', ['Server']]);
  return groups;
}

const box = (page, sel) => page.locator(sel).boundingBox();

test('laptop: every section is listed in its group, and the dialog keeps one size', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSettings(page);
  const expected = await expectedSections(page);
  const titles = await page.locator('.settings-group-title').evaluateAll((els) => els.map((e) => e.firstChild.textContent));
  expect(titles).toEqual(expected.map(([t]) => t));
  await expect(page.getByRole('tab')).toHaveText(expected.flatMap(([, items]) => items));
  // It opens on the first section.
  await expect(page.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: '../browser-results/settings-layout-wide.png' });

  const first = await box(page, '.settings-dialog');
  for (const name of expected.flatMap(([, items]) => items)) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(page.locator('.settings-pane-title')).toHaveText(name);
    const now = await box(page, '.settings-dialog');
    expect([now.x, now.y, now.width, now.height]).toEqual([first.x, first.y, first.width, first.height]);
  }
  // A long section scrolls on its own; the title, list and close stay put.
  await page.getByRole('tab', { name: 'CLI', exact: true }).click();
  const main = page.locator('.settings-main');
  expect(await main.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await main.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect(page.getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
  await expect(page.getByRole('tab', { name: 'Appearance' })).toBeInViewport();
});

test('short laptop screen: the whole dialog fits, with every section in reach', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 700 });
  await openSettings(page);
  const d = await box(page, '.settings-dialog');
  expect(d.y).toBeGreaterThanOrEqual(0);
  expect(d.y + d.height).toBeLessThanOrEqual(700);
  const nav = page.locator('.settings-nav');
  expect(await nav.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  await page.screenshot({ path: '../browser-results/settings-layout-short.png' });
});

test('phone: the list comes first, a section opens with Back, nothing sticks out', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSettings(page);
  await expect(page.locator('.settings-main')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Back to all settings' })).toBeHidden();
  await page.screenshot({ path: '../browser-results/settings-layout-phone-list.png' });

  await page.getByRole('tab', { name: 'API Tokens' }).click();
  await expect(page.locator('.settings-nav')).toBeHidden();
  await expect(page.locator('.settings-pane-title')).toHaveText('API Tokens');
  const d = await box(page, '.settings-dialog');
  expect(d.x).toBeGreaterThanOrEqual(0);
  expect(d.x + d.width).toBeLessThanOrEqual(390);
  const overflow = await page.locator('.settings-main').evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path: '../browser-results/settings-layout-phone-section.png' });

  await page.getByRole('button', { name: 'Back to all settings' }).click();
  await expect(page.getByRole('tab', { name: 'CLI' })).toBeVisible();
});

test('switching sections keeps what was typed', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSettings(page);
  await page.getByRole('tab', { name: 'API Tokens' }).click();
  await page.getByLabel('Token name').fill('half-typed');
  await page.getByRole('tab', { name: 'Password' }).click();
  await page.getByLabel('Current password').fill('not-sent');
  await page.getByRole('tab', { name: 'CLI', exact: true }).click();
  await page.getByRole('tab', { name: 'API Tokens' }).click();
  await expect(page.getByLabel('Token name')).toHaveValue('half-typed');
  await page.getByRole('tab', { name: 'Password' }).click();
  await expect(page.getByLabel('Current password')).toHaveValue('not-sent');
});

test('keyboard: arrows move through the sections, Escape closes', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openSettings(page);
  await expect(page.getByRole('tab', { name: 'Appearance' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('tab', { name: 'Password' })).toBeFocused();
  await expect(page.locator('.settings-pane-title')).toHaveText('Password');
  await page.keyboard.press('End');
  await expect(page.getByRole('tab').last()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
});

test('phone: only the selected section row is highlighted', async ({ browser, baseURL }) => {
  // A touch phone: no hover, so the row left under the finger after the tap
  // that opened Settings must not look selected.
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, colorScheme: 'dark' });
  const page = await context.newPage();
  await openSettings(page);
  // Put the pointer on a row that is not selected.
  const other = page.getByRole('tab', { name: 'API Tokens' });
  const b = await other.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  const backgrounds = await page.getByRole('tab').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
  const lit = backgrounds.filter((c) => c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent');
  expect(lit).toHaveLength(1);
  await context.close();
});

test('a wrong current password says so in the form and keeps you signed in', async ({ page }) => {
  await openSettings(page);
  await page.getByRole('tab', { name: 'Password', exact: true }).click();
  await page.getByLabel('Current password').fill('not-my-password');
  await page.getByLabel('New password', { exact: true }).fill('something-else-1');
  await page.getByLabel('Confirm new password').fill('something-else-1');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('alert')).toHaveText(/current password is (incorrect|not right)/i);
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  // Still signed in after a reload.
  await page.reload();
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
});
