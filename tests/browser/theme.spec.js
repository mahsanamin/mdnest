// Light/dark theme, end to end in a real browser.
//
// The unit tests pin the resolution rules and the palette's contrast. What
// only a browser can show is that the pieces are actually connected: that the
// OS setting reaches the document, that a choice is written to the SERVER and
// so survives a browser that has been cleared, and that the first paint is not
// the wrong colour.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';

async function signIn(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}

// Reset the stored preference so tests do not leak into each other. The
// preference is server-side, so clearing storage is not enough.
async function clearPreference(page) {
  await page.evaluate(async () => {
    const t = localStorage.getItem('mdnest_token');
    await fetch('/api/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
      body: JSON.stringify({ theme: 'auto' }),
    });
  });
}

test.describe('theme', () => {
  test('follows the OS when nothing is chosen', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await signIn(page);
    await clearPreference(page);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await page.emulateMedia({ colorScheme: 'dark' });
    // No reload: 'auto' has to track the OS live, which is the whole point of
    // it. A user who flips their system theme should not have to refresh.
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test('the toolbar toggle flips the theme and paints the page', async ({ page }) => {
    await signIn(page);
    await clearPreference(page);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);

    await page.locator('.toolbar-more-btn').click(); // theme lives in the ⋯ menu
    await page.locator('.toolbar-more-theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // The attribute alone proves nothing — the stylesheet has to respond to
    // it. A missing or mis-scoped light block would leave this unchanged.
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(lightBg).not.toBe(darkBg);
  });

  test('the choice is stored on the server, not in the browser', async ({ page, context }) => {
    await signIn(page);
    await clearPreference(page);
    await page.reload();

    await page.locator('.toolbar-more-btn').click(); // theme lives in the ⋯ menu
    await page.locator('.toolbar-more-theme').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // It reached the API, not just React state.
    const stored = await page.evaluate(async () => {
      const t = localStorage.getItem('mdnest_token');
      const r = await fetch('/api/preferences', { headers: { Authorization: 'Bearer ' + t } });
      return r.json();
    });
    expect(stored.theme).toBe('light');

    // The real claim: wipe everything the browser remembers except the login,
    // and the theme still comes back. This is what separates a server-side
    // preference from a localStorage one — and it fails if the app ever starts
    // treating the paint cache as the source of truth.
    const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
    await context.clearCookies();
    await page.evaluate((t) => { localStorage.clear(); localStorage.setItem('mdnest_token', t); }, token);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('a stored light preference beats a dark OS', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await signIn(page);
    await page.evaluate(async () => {
      const t = localStorage.getItem('mdnest_token');
      await fetch('/api/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
        body: JSON.stringify({ theme: 'light' }),
      });
    });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('there is no dark flash before the app loads', async ({ page }) => {
    await signIn(page);
    await page.evaluate(async () => {
      const t = localStorage.getItem('mdnest_token');
      await fetch('/api/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + t },
        body: JSON.stringify({ theme: 'light' }),
      });
    });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // The inline boot script must have painted light before the bundle ran.
    // Checking at DOMContentLoaded catches a regression where the theme is
    // only applied from React, which would show a full-page dark flash on
    // every load for every light-mode user.
    await page.goto('/', { waitUntil: 'commit' });
    const early = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
    expect(early).toBe('light');
  });

  test('Settings exposes the three-way choice including Match system', async ({ page }) => {
    await signIn(page);
    await page.locator('.toolbar-more-btn').click(); // Settings lives in the ⋯ menu
    await page.locator('.toolbar-more-settings').click();
    await page.locator('.settings-tabs button:has-text("Appearance")').click();

    await expect(page.locator('.theme-option:has-text("Match system")')).toBeVisible();
    await page.locator('.theme-option:has-text("Light")').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.locator('.theme-option:has-text("Dark")').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });
});

// T-252: right after a reload the page is usable before the server has said
// which layout and which theme are in use. Each test holds one of those
// answers back for as long as the person is quicker than it.
const storedTheme = (page) => page.evaluate(async () => {
  const r = await fetch('/api/preferences?read=1', { headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') } });
  return (await r.json()).theme;
});
async function reloadHolding(page, address) {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route(address, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const answer = await route.fetch(); // as it was when the page asked
    await held;
    return route.fulfill({ response: answer });
  });
  await page.reload();
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  return release;
}

// Escape and a press outside close the menu, whichever bar shows it.
async function closesTheMenu(page) {
  const menu = page.locator('.toolbar-more-menu');
  for (const close of [() => page.keyboard.press('Escape'), () => page.mouse.click(640, 600)]) {
    await page.locator('.toolbar-more-btn').click();
    await expect(menu).toBeVisible();
    await close();
    await expect(menu).toHaveCount(0);
  }
}

test('the more menu stays open when the Notes First bar takes over after a reload', async ({ page }) => {
  await signIn(page);
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await clearPreference(page);
  await page.goto('/?notesFirst=1');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark'); // not what an earlier test left
  const release = await reloadHolding(page, '**/api/config');
  await expect(page.locator('.note-bar')).toHaveCount(0); // the other bar, for now
  await closesTheMenu(page);
  await page.locator('.toolbar-more-btn').click();
  await expect(page.locator('.toolbar-more-theme')).toBeVisible();
  release();
  await expect(page.locator('.note-bar')).toBeVisible();
  await page.locator('.toolbar-more-theme').click({ timeout: 5_000 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => storedTheme(page)).toBe('light');
  await closesTheMenu(page);
});

test('a theme picked before the stored one has arrived is kept', async ({ page }) => {
  await signIn(page);
  await clearPreference(page);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark'); // not what an earlier test left
  await page.locator('.toolbar-more-btn').click();
  await page.locator('.toolbar-more-theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect.poll(() => storedTheme(page)).toBe('light');

  // Light is on screen, the computer is dark, and the answer is on its way.
  const answered = page.waitForResponse((r) => r.url().endsWith('/api/preferences') && r.request().method() === 'GET');
  const release = await reloadHolding(page, '**/api/preferences');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('.toolbar-more-btn').click();
  const item = page.locator('.toolbar-more-theme');
  await expect(item).toHaveText('Dark mode');
  await item.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => storedTheme(page)).toBe('dark');
  // The answer from before the pick (light) arrives last, and must not win.
  release();
  await answered;
  await page.waitForTimeout(500);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.unroute('**/api/preferences'); // the last load is an ordinary one
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
