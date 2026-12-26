// The Features screen: every feature, whether it is on for this install, how
// to use it, and how to turn one on. Reached from the user menu at the bottom
// of the sidebar and from the version popover, in the classic layout, in Notes
// First and at phone width, with no update on offer.
//
// Runs in both harnesses: tests/e2e-browser.sh (single mode, the e2e user)
// and tests/e2e-collab-multi.sh (multi mode, alice, a plain collaborator).
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';

// No newer release: the "see what's new" button in the version popover is then
// hidden, which is exactly when the Features screen must still be reachable.
async function noUpdate(page) {
  await page.route('**/api/config', async (route) => {
    const res = await route.fetch();
    const cfg = await res.json();
    delete cfg.latestRelease;
    await route.fulfill({ response: res, json: cfg });
  });
}

async function signIn(page, url = '/') {
  await page.goto(url);
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.sidebar-user-row')).toBeAttached({ timeout: 20_000 });
}

const screen = (page) => page.getByTestId('features-screen');
const row = (page, id) => page.getByTestId(`feature-${id}`);

async function openFromUserMenu(page) {
  await page.locator('.sidebar-user-row').click();
  await page.getByTestId('menu-features').click();
  await expect(screen(page)).toBeVisible();
}

test('opens from the user menu and shows on and off features with their guide', async ({ page, request }, testInfo) => {
  const cfg = await (await request.get('/api/config')).json();
  const multi = cfg.authMode === 'multi';
  const chunks = [];
  page.on('request', (r) => { if (/\/assets\/FeaturesScreen-[^/]*\.(js|css)$/.test(new URL(r.url()).pathname)) chunks.push(r.url()); });
  await noUpdate(page);
  await signIn(page);
  await page.waitForTimeout(500);
  expect(chunks, 'the Features chunk loads only when the screen is opened').toEqual([]);

  await openFromUserMenu(page);
  expect(chunks.length).toBeGreaterThan(0);

  // Always there: on, with a guide and no "turn it on" steps.
  await expect(row(page, 'notes').getByTestId('feature-state')).toHaveText('On');
  await expect(row(page, 'notes').getByTestId('feature-enable')).toHaveCount(0);
  await expect(row(page, 'notes').getByTestId('feature-guide')).toHaveAttribute('href', 'https://mdnest.dev/docs/user-guide#editing');

  // A flagged feature shows the state this server reports.
  await expect(row(page, 'task-board')).toHaveAttribute('data-state', cfg.taskBoard ? 'on' : 'off');
  await expect(row(page, 'chat')).toHaveAttribute('data-state', cfg.chat ? 'on' : 'off');

  // One that is off here: team accounts on single mode, company sign-in on a
  // multi-mode server with local passwords. Steps, the setting and a prompt.
  const off = multi ? { id: 'sso', setting: 'USER_PROVIDER=sso' } : { id: 'multi-user', setting: 'AUTH_MODE=multi' };
  const offRow = row(page, off.id);
  await expect(offRow).toHaveAttribute('data-state', 'off');
  await expect(offRow.getByTestId('feature-state')).toHaveText('Off');
  await expect(offRow).toContainText('Needs team setup');
  await expect(offRow.getByTestId('feature-enable')).toContainText(off.setting);
  await expect(offRow.getByTestId('feature-enable')).toContainText('./mdnest-server rebuild');
  await expect(offRow.getByTestId('feature-prompt')).toContainText(off.setting);
  await offRow.getByTestId('feature-copy-prompt').click();
  await expect(offRow.getByTestId('feature-copy-prompt')).toHaveText('Copied');

  // Not reported by the config: says so instead of guessing.
  await expect(row(page, 'mcp').getByTestId('feature-state')).toHaveText('Set up on the server');

  await expect(page.getByTestId('features-whats-new')).toHaveAttribute('href', `https://mdnest.dev/whats-new#from=${cfg.version}`);
  await screen(page).screenshot({ path: testInfo.outputPath('features-screen.png') });
  await offRow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('features-screen-off.png') });

  await page.keyboard.press('Escape');
  await expect(screen(page)).toHaveCount(0);
});

test('opens from the version popover next to the version number', async ({ page }) => {
  await noUpdate(page);
  await signIn(page);
  await page.locator('.version-info-btn').click();
  await expect(page.locator('.version-info-update')).toHaveCount(0);
  await page.getByTestId('version-features').click();
  await expect(screen(page)).toBeVisible();
  await expect(page.getByTestId('features-whats-new')).toBeVisible();
});

test('reachable in the Notes First layout', async ({ page, request }) => {
  const cfg = await (await request.get('/api/config')).json();
  test.skip(!cfg.notesFirst, 'this server has Notes First off');
  await noUpdate(page);
  await signIn(page, '/?notesFirst=1');
  await expect(page.locator('.app.notes-first')).toBeVisible();
  await expect(page.locator('.sidebar-user-row')).toBeVisible();
  await openFromUserMenu(page);
  await expect(row(page, 'notes-first')).toHaveAttribute('data-state', 'on');
});

test('reachable at phone width, from the ⋯ menu and from the sidebar', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await noUpdate(page);
  await signIn(page);
  // The sidebar starts hidden on a phone, so the ⋯ menu carries the entry too.
  await page.locator('.toolbar-more-btn').click();
  await page.getByTestId('more-features').click();
  await expect(screen(page)).toBeVisible();
  const box = await screen(page).boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('features-screen-phone.png') });
  await page.keyboard.press('Escape');
  await expect(screen(page)).toHaveCount(0);

  // And from the sidebar's account menu once the sidebar is open.
  await page.locator('.toolbar-hamburger').click();
  await expect(page.locator('.sidebar-user-row')).toBeInViewport();
  await openFromUserMenu(page);
});

test('the ⋯ menu entry works on a desktop too', async ({ page }) => {
  await noUpdate(page);
  await signIn(page);
  await page.locator('.toolbar-more-btn').click();
  await page.getByTestId('more-features').click();
  await expect(screen(page)).toBeVisible();
});
