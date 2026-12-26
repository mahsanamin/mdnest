// Feature switches on the Features screen: a superadmin turns a feature on,
// uses it and turns it off again, other open tabs follow, and a normal user
// can change nothing.
//
// Runs in both harnesses: tests/e2e-browser.sh (single mode, where the one
// user owns the server) and tests/e2e-collab-multi.sh (admin is a superadmin,
// alice a collaborator). Every switch is reset after each test, since the
// other specs share this server.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const ADMIN = process.env.MDNEST_ADMIN_USER || USER;
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || PASS;
const KEYS = ['chat', 'notesFirst', 'taskBoard', 'marp', 'marpThemes', 'excalidraw', 'agentApprovals'];

async function api(request, user, pass) {
  const r = await request.post('/api/auth/login', { data: { username: user, password: pass } });
  const headers = { Authorization: `Bearer ${(await r.json()).token}` };
  return {
    headers,
    put: (key, on) => request.put('/api/admin/features', { headers, data: { key, on } }),
    reset: (key) => request.delete(`/api/admin/features?key=${key}`, { headers }),
    get: (path) => request.get(path, { headers }),
  };
}

async function signIn(page, user, pass, url = '/') {
  await page.goto(url);
  await page.fill('input[name=username]', user);
  await page.fill('input[name=password]', pass);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.sidebar-user-row')).toBeAttached({ timeout: 20_000 });
}

const screen = (page) => page.getByTestId('features-screen');
const row = (page, id) => page.getByTestId(`feature-${id}`);
const flip = (page, id) => row(page, id).getByTestId('feature-switch');
const board = (page) => page.locator('.toolbar-view-board');

async function open(page) {
  await page.locator('.toolbar-more-btn').click();
  await page.getByTestId('more-features').click();
  await expect(screen(page)).toBeVisible();
}

test.afterEach(async ({ request }) => {
  const admin = await api(request, ADMIN, ADMIN_PASS);
  for (const key of KEYS) expect((await admin.reset(key)).ok()).toBe(true);
});

test('a superadmin turns the task board on, uses it, and turns it off again', async ({ page, request, browser }, testInfo) => {
  const admin = await api(request, ADMIN, ADMIN_PASS);
  await admin.put('taskBoard', false);
  // In multi mode a superadmin runs the server but reads no notes without a
  // grant, so this one gets a workspace for the length of the test.
  let grant = null;
  if (ADMIN !== USER) {
    const me = (await (await admin.get('/api/admin/users')).json()).find((u) => u.username === ADMIN);
    const r = await request.post('/api/admin/grants', { headers: admin.headers, data: { user_id: me.id, namespace: 'testing_workspace', path: '/', permission: 'write' } });
    expect(r.ok()).toBe(true);
    grant = await r.json();
  }
  await signIn(page, ADMIN, ADMIN_PASS);
  await expect(board(page)).toHaveCount(0);

  // Someone else already has mdnest open. Their clock is ours to move, so the
  // once-a-minute check does not take a minute.
  const other = await (await browser.newContext()).newPage();
  await other.clock.install();
  await signIn(other, USER, PASS);
  await expect(board(other)).toHaveCount(0);

  await open(page);
  await expect(flip(page, 'task-board')).toHaveAttribute('aria-checked', 'false');
  await flip(page, 'task-board').click(); // on: no question
  await expect(flip(page, 'task-board')).toHaveAttribute('aria-checked', 'true');
  await expect(row(page, 'task-board').getByTestId('feature-source')).toContainText(`Turned on by ${ADMIN}`);
  // The month as a word: 26/12 and 12/26 read as different days by country.
  await expect(row(page, 'task-board').getByTestId('feature-source')).toContainText(/ on (\d{1,2} )?[A-Z][a-z]{2} (\d{1,2}, )?\d{4}\./);
  await screen(page).screenshot({ path: testInfo.outputPath('features-switches.png') });
  await page.keyboard.press('Escape');

  await board(page).click();
  await expect(page.locator('.tb-panel')).toBeVisible();
  await other.clock.runFor(61_000);
  await expect(board(other)).toBeVisible();
  await board(other).click();
  await expect(other.locator('.tb-panel')).toBeVisible();

  await open(page);
  await flip(page, 'task-board').click();
  const ask = row(page, 'task-board').getByTestId('feature-confirm');
  await expect(ask).toContainText(ADMIN === USER ? 'You lose the task board' : 'Everyone on this server loses the task board');
  await expect(ask).toContainText('kept');
  await screen(page).screenshot({ path: testInfo.outputPath('features-confirm.png') });
  // Escape answers the question, not the whole screen, and changes nothing.
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(screen(page)).toBeVisible();
  await expect(flip(page, 'task-board')).toHaveAttribute('aria-checked', 'true');

  await flip(page, 'task-board').click();
  await page.getByTestId('feature-turn-off').click();
  await expect(flip(page, 'task-board')).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(page.locator('.tb-panel')).toHaveCount(0); // the open board closed
  await expect(board(page)).toHaveCount(0);
  expect((await admin.get('/api/board?ns=testing_workspace')).status()).toBe(404);

  await other.clock.runFor(61_000);
  await expect(other.locator('.tb-panel')).toHaveCount(0);
  await expect(board(other)).toHaveCount(0);
  await other.context().close();
  if (grant) expect((await request.delete(`/api/admin/grants?id=${grant.id}`, { headers: admin.headers })).ok()).toBe(true);
});

test('Notes First goes off with Chats, says why, and comes back with it', async ({ page, request }) => {
  const admin = await api(request, ADMIN, ADMIN_PASS);
  await admin.put('chat', true);
  await admin.put('notesFirst', true);
  await signIn(page, ADMIN, ADMIN_PASS, '/?notesFirst=1');
  await expect(page.locator('.app.notes-first')).toBeVisible();

  await open(page);
  await flip(page, 'chat').click();
  await expect(row(page, 'chat').getByTestId('feature-confirm')).toContainText('Notes First goes off with it');
  await page.getByTestId('feature-turn-off').click();
  await expect(flip(page, 'notes-first')).toHaveAttribute('aria-checked', 'false');
  await expect(flip(page, 'notes-first')).toBeDisabled();
  await expect(row(page, 'notes-first').getByTestId('feature-needs')).toContainText('Needs Chats');
  await expect(page.locator('.app.notes-first')).toHaveCount(0);
  await expect(page.locator('.app')).toBeVisible();

  await flip(page, 'chat').click();
  await expect(flip(page, 'notes-first')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.app.notes-first')).toBeVisible();
});

test('turning approvals off says how many requests are waiting; Reset goes back to the config file', async ({ page, request }) => {
  const admin = await api(request, ADMIN, ADMIN_PASS);
  await admin.put('agentApprovals', true);
  await signIn(page, ADMIN, ADMIN_PASS);
  await open(page);
  await flip(page, 'approvals').click();
  await expect(row(page, 'approvals').getByTestId('feature-confirm')).toContainText(/(No requests are|\d+ requests? (is|are)) waiting now/);
  await page.getByTestId('feature-keep').click();
  await expect(flip(page, 'approvals')).toHaveAttribute('aria-checked', 'true');

  await row(page, 'approvals').getByTestId('feature-reset').click();
  await expect(row(page, 'approvals').getByTestId('feature-source')).toContainText('From the config file');
  await expect(row(page, 'agents').getByTestId('feature-restart')).toContainText('Set in the config file, needs a restart');
});

test('a normal user sees no switch and the server refuses them', async ({ page, request }) => {
  test.skip(ADMIN === USER, 'needs a second, ordinary account (multi mode)');
  await signIn(page, USER, PASS);
  await open(page);
  await expect(row(page, 'task-board')).toBeVisible();
  await expect(screen(page).locator('h4').first()).toHaveText('Features a superadmin can turn on and off'); // T-121
  await expect(page.getByTestId('feature-switch')).toHaveCount(0);
  await expect(page.getByTestId('feature-reset')).toHaveCount(0);
  await expect(row(page, 'task-board').getByTestId('feature-ask')).toContainText('A superadmin can turn this');
  const me = await api(request, USER, PASS);
  const before = await (await request.get('/api/config')).json();
  for (const key of KEYS) {
    expect((await me.put(key, !before[key])).status()).toBe(403);
    expect((await me.reset(key)).status()).toBe(403);
  }
  expect((await me.get('/api/admin/features')).status()).toBe(403);
  const after = await (await request.get('/api/config')).json();
  for (const key of KEYS) expect(after[key], key).toEqual(before[key]);
});

test('the screen is a dialog like Settings: switches first, labelled close, fits a phone', async ({ page }, testInfo) => {
  await signIn(page, ADMIN, ADMIN_PASS);
  await open(page);
  await expect(page.getByRole('dialog', { name: 'Features' })).toBeVisible();
  const [header, intro] = await Promise.all([screen(page).locator('.settings-header').boundingBox(), page.locator('.features-intro').boundingBox()]);
  expect(intro.y - (header.y + header.height)).toBeGreaterThanOrEqual(16);
  // T-061: the title lines up with the text under it, and the header stays in
  // place while the list scrolls, as in Settings.
  const title = await screen(page).locator('h3').boundingBox();
  expect(Math.abs(title.x - intro.x)).toBeLessThanOrEqual(1);
  await expect(screen(page).locator('h4').first()).toHaveText('Features you can turn on and off');
  await expect(flip(page, 'chat')).toBeInViewport();
  await row(page, 'notes').scrollIntoViewIfNeeded();
  await expect(page.locator('.features-intro')).not.toBeInViewport();
  expect(await screen(page).locator('.settings-header').boundingBox()).toEqual(header);
  const close = screen(page).getByRole('button', { name: 'Close', exact: true });
  await expect(close.locator('svg')).toBeVisible();
  await close.click();
  await expect(screen(page)).toHaveCount(0);

  // The same size as Settings on a wide screen, a laptop and a phone, and most
  // of the switches in view without scrolling.
  const sizes = {};
  for (const [width, height] of [[1920, 1080], [1280, 720], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.locator('.toolbar-more-btn').click();
    await page.locator('.toolbar-more-settings').click();
    const settings = await page.getByRole('dialog', { name: 'Settings' }).boundingBox();
    await page.keyboard.press('Escape');
    await open(page);
    expect(await screen(page).boundingBox(), `${width} wide`).toEqual(settings);
    sizes[width] = settings.width;
    if (width >= 1280) for (const id of ['chat', 'notes-first', 'task-board', 'slides', 'slide-themes']) await expect(flip(page, id)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
  }
  expect(sizes).toEqual({ 1920: 880, 1280: 880, 390: 390 });

  await open(page);
  const box = await screen(page).boundingBox();
  expect(box).toMatchObject({ x: 0, width: 390 });
  await expect(flip(page, 'chat')).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('features-switches-phone.png') });
});

test('T-122: no connection is said in plain words, with a way to try again', async ({ page }) => {
  await signIn(page, ADMIN, ADMIN_PASS);
  const cut = (route) => route.abort();
  await page.route('**/api/admin/features*', cut);
  await open(page);
  const failed = page.getByTestId('features-load-error');
  await expect(failed).toContainText('The switches could not be loaded. Check your connection');
  await page.unroute('**/api/admin/features*', cut);
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect(failed).toHaveCount(0);
  await expect(flip(page, 'drawings')).toBeVisible();

  // Turn it on, so there is no question first, and cut only the save.
  if (await flip(page, 'drawings').getAttribute('aria-checked') === 'true') {
    await flip(page, 'drawings').click();
    await page.getByTestId('feature-turn-off').click();
    await expect(flip(page, 'drawings')).toHaveAttribute('aria-checked', 'false');
  }
  await page.route('**/api/admin/features*', cut);
  await flip(page, 'drawings').click();
  await expect(row(page, 'drawings').getByTestId('feature-error')).toHaveText('The switch was not saved. Check your connection and try again.');
  await expect(flip(page, 'drawings')).toHaveAttribute('aria-checked', 'false');
});
