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
import fs from 'node:fs';
import path from 'node:path';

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

// T-071: on a phone the Give access row stacks, every tab can be reached, and
// "Remove admin" is not pressed against the small x that removes access.
test('the admin panel fits a phone', async ({ browser, baseURL, request }) => {
  if (!ADMIN) test.skip(true, 'set MDNEST_ADMIN_USER/MDNEST_ADMIN_PASSWORD to run (needs multi mode and an admin)');
  const tok = (await (await request.post('/api/auth/login', { data: { username: ADMIN, password: ADMIN_PASS } })).json()).token;
  const auth = { Authorization: `Bearer ${tok}` };
  const who = `phone${Date.now()}`;
  const u = await (await request.post('/api/admin/invite', { headers: auth, data: { email: `${who}@e2e.local`, username: who, password: 'tempPass123', role: 'collaborator' } })).json();
  await request.post('/api/admin/grants', { headers: auth, data: { user_id: u.id, namespace: 'testing_workspace', path: '/', permission: 'write' } });
  await request.post('/api/admin/namespace-admins', { headers: auth, data: { user_id: u.id, namespace: 'testing_workspace' } });

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  try {
    await login(page, ADMIN, ADMIN_PASS);
    await page.locator('.toolbar-more-btn').first().click();
    await page.getByRole('menuitem', { name: 'Manage users & access' }).click();
    await expect(page.locator('.admin-panel')).toBeVisible({ timeout: 10_000 });
    const width = 390;
    const inView = async (loc) => { const b = await loc.boundingBox(); return b && b.x >= 0 && b.x + b.width <= width + 0.5; };

    // Every tab can be brought into view and its label stays on one line.
    for (const tab of await page.locator('.admin-tabs button').all()) {
      await tab.scrollIntoViewIfNeeded();
      expect(await inView(tab), `${await tab.textContent()} tab in view`).toBe(true);
      const b = await tab.boundingBox();
      expect(b.height, `${await tab.textContent()} on one line`).toBeLessThan(48);
    }
    await page.locator('.admin-tabs button', { hasText: 'People' }).click();

    // A person's Give access row: the pickers show what is picked, and the
    // button is not cut off.
    const personHead = page.locator('[data-testid="adm-person"]', { hasText: who }).locator('.grants-user-header');
    if (!(await page.locator('[data-testid="adm-person"].expanded', { hasText: who }).count())) await personHead.click();
    const row = page.locator('[data-testid="adm-person"].expanded', { hasText: who }).locator('.adm-add-row').first();
    for (const el of await row.locator('select, button, .path-picker').all()) {
      expect(await inView(el), 'Give access control in view').toBe(true);
    }
    expect((await row.locator('select').first().boundingBox()).width).toBeGreaterThan(150);

    // A namespace card: Remove admin is apart from the x.
    await page.locator('.admin-tabs button', { hasText: 'Namespaces' }).click();
    const nsHead = page.locator('[data-testid="adm-namespace"]', { hasText: 'testing_workspace' }).locator('.grants-user-header');
    // A lone namespace opens by itself; a click would close it.
    if ((await nsHead.getAttribute('aria-expanded')) !== 'true') await nsHead.click();
    const nsRow = page.locator('.adm-ns-row', { hasText: who });
    const x = (await nsRow.locator('.share-revoke-btn').first().boundingBox());
    const remove = (await nsRow.getByRole('button', { name: 'Remove admin' }).boundingBox());
    const apart = remove.y >= x.y + x.height + 8 || x.y >= remove.y + remove.height + 8
      || remove.x >= x.x + x.width + 16 || x.x >= remove.x + remove.width + 16;
    expect(apart, 'Remove admin is apart from the remove x').toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    // Groups: the create row's button is not cut off either.
    await page.locator('.admin-tabs button', { hasText: 'Groups' }).click();
    const create = page.getByRole('button', { name: '+ Create' });
    await expect(create).toBeVisible();
    expect(await inView(create), '+ Create in view').toBe(true);
  } finally {
    await context.close();
  }
});

// T-209: the panel has an address, so a reload stays on the tab and Back
// leaves the panel. The people list must not be there for anybody else.
const address = (page) => page.evaluate(() => decodeURIComponent(location.hash));

test('a reload keeps the tab of the admin panel, and Back leaves it', async ({ page }) => {
  if (!ADMIN) test.skip(true, 'needs multi mode and an admin');
  await login(page, ADMIN, ADMIN_PASS);
  const before = await address(page);
  await page.locator('.toolbar-more-btn').click();
  await page.getByRole('menuitem', { name: 'Manage users & access' }).click();
  await page.locator('.admin-tabs button', { hasText: 'Namespaces' }).click();
  await expect.poll(() => address(page)).toBe('#!admin/namespaces');
  await page.reload();
  await expect(page.locator('.admin-tabs button.active')).toHaveText('Namespaces', { timeout: 20_000 });
  await page.goBack();
  await expect(page.locator('.admin-panel')).toHaveCount(0);
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  await expect.poll(() => address(page)).toBe(before);
  // Forward opens it again, on the same tab; its own button closes it.
  await page.goForward();
  await expect(page.locator('.admin-tabs button.active')).toHaveText('Namespaces');
  await page.locator('.admin-close').click();
  await expect(page.locator('.admin-panel')).toHaveCount(0);
  await expect.poll(() => address(page)).toBe(before);
});

test('the admin panel address shows somebody else their notes, never the panel', async ({ page }) => {
  if (!ADMIN) test.skip(true, 'needs multi mode');
  const asked = [];
  page.on('request', (r) => { if (r.url().includes('/api/admin/')) asked.push(r.url()); });
  // Notes the panel even if it is there for one frame only.
  await page.addInitScript(() => {
    window.panelSeen = false;
    new MutationObserver(() => { if (document.querySelector('.admin-panel')) window.panelSeen = true; })
      .observe(document, { childList: true, subtree: true });
  });
  await login(page, process.env.MDNEST_USER, process.env.MDNEST_PASSWORD);
  await page.goto('/?again=1#!admin/people');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => address(page)).not.toContain('!admin');
  await page.evaluate(() => { location.hash = '#!admin/namespaces'; });
  await expect.poll(() => address(page)).not.toContain('!admin');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  expect(await page.evaluate(() => window.panelSeen)).toBe(false);
  expect(asked.filter((u) => /users|grants|namespace|groups/.test(u))).toEqual([]);
});

for (const [when, early, slow] of [['', false, false], [', also while the page still loads', true, false], [', picked before the first load was complete', false, true]]) test(`Back skips a workspace the person can no longer open${when}`, async ({ page, request }) => {
  if (!ADMIN) test.skip(true, 'needs multi mode and an admin');
  const tok = (await (await request.post('/api/auth/login', { data: { username: ADMIN, password: ADMIN_PASS } })).json()).token;
  const auth = { Authorization: `Bearer ${tok}` };
  // A workspace is a folder on the server; this one is made for the test.
  test.skip(!process.env.MDNEST_NOTES_DIR, 'needs the notes folder on this machine');
  const second = `lost${Date.now()}`;
  const folder = path.join(process.env.MDNEST_NOTES_DIR, second);
  fs.mkdirSync(folder);
  fs.chmodSync(folder, 0o777);
  try {
    const who = `back${Date.now()}`;
    const u = await (await request.post('/api/admin/invite', { headers: auth, data: { email: `${who}@e2e.local`, username: who, password: 'tempPass123', role: 'collaborator' } })).json();
    const grant = async (namespace) => (await request.post('/api/admin/grants', { headers: auth, data: { user_id: u.id, namespace, path: '/', permission: 'write' } })).json();
    await grant('testing_workspace');
    const lost = await grant(second);
    const first = await (await request.post('/api/auth/login', { data: { username: who, password: 'tempPass123' } })).json();
    await request.post('/api/auth/change-password-forced', { data: { tempToken: first.tempToken, newPassword: 'finalPass123' } });
    let settle;
    const complete = new Promise((resolve) => { settle = resolve; });
    // The sign-in form waits for the first answer; the page after it does not.
    let asks = 0;
    if (slow) await page.route('**/api/config', async (route) => { if (asks++) await complete; await route.continue(); });
    await login(page, who, 'finalPass123');
    const pick = page.locator('.sidebar .ns-select');
    await pick.selectOption('testing_workspace');
    await expect.poll(() => address(page)).toContain('#testing_workspace');
    await pick.selectOption(second);
    await expect.poll(() => address(page)).toContain(`#${second}`);
    await pick.selectOption('testing_workspace');
    await expect.poll(() => address(page)).toContain('#testing_workspace');
    settle();
    expect((await request.delete(`/api/admin/grants?id=${lost.id}`, { headers: auth })).ok()).toBe(true);
    let listArrives;
    const held = new Promise((resolve) => { listArrives = resolve; });
    if (early) await page.route('**/api/namespaces', async (route) => { await held; await route.continue(); });
    const asked = page.waitForRequest('**/api/namespaces');
    await page.reload(); // reads the list again; one workspace is left, so there is nothing to choose
    await asked;
    if (!early) await expect(page.locator('.sidebar .ns-label')).toBeVisible({ timeout: 20_000 });
    await page.goBack();
    listArrives();
    await expect(page.locator('.sidebar .ns-label')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(500);
    await expect.poll(() => address(page)).toContain('#testing_workspace');
    await expect(page.locator('[data-testid="notice-bar"].error')).toHaveCount(0);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

// T-217: one click on "Can edit" changed it, and one click on the x removed the
// access. Read back through the API: the list on screen is not the proof.
test('access changes only when chosen, and Enter does not remove it', async ({ page, request }) => {
  if (!ADMIN) test.skip(true, 'needs multi mode and an admin');
  const tok = (await (await request.post('/api/auth/login', { data: { username: ADMIN, password: ADMIN_PASS } })).json()).token;
  const headers = { Authorization: `Bearer ${tok}` };
  const who = `access${Date.now()}`;
  const u = await (await request.post('/api/admin/invite', { headers, data: { email: `${who}@e2e.local`, username: who, password: 'tempPass123', role: 'collaborator' } })).json();
  await request.post('/api/admin/grants', { headers, data: { user_id: u.id, namespace: 'testing_workspace', path: '/Garden', permission: 'write' } });
  const stored = async () => (await (await request.get('/api/admin/grants', { headers })).json()).filter((g) => g.user_id === u.id).map((g) => `${g.path} ${g.permission}`);

  await login(page, ADMIN, ADMIN_PASS);
  await page.locator('.toolbar-more-btn').first().click();
  await page.getByRole('menuitem', { name: 'Manage users & access' }).click();
  const person = page.locator('[data-testid="adm-person"]', { hasText: who });
  await person.locator('.grants-user-header').click();
  const pick = person.getByRole('combobox', { name: `Access of ${who}` });
  await expect(pick).toHaveValue('write');
  await pick.click();
  await page.keyboard.press('Escape');
  expect(await stored()).toEqual(['/Garden write']);
  await pick.selectOption({ label: 'Can view' });
  await expect.poll(stored).toEqual(['/Garden read']);
  await expect(pick).toHaveValue('read');

  const dialog = page.getByRole('dialog', { name: 'Remove this access?' });
  await person.getByRole('button', { name: 'Remove this access' }).click();
  await expect(dialog).toContainText(`${who} loses “Can view” on testing_workspace/Garden.`);
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(await stored()).toEqual(['/Garden read']);
  await person.getByRole('button', { name: 'Remove this access' }).click();
  await dialog.getByRole('button', { name: 'Remove access' }).click();
  await expect.poll(stored).toEqual([]);
  await expect(dialog).toHaveCount(0);
});

// T-241: one click on the x took a person out of a group, and with that went
// every access the group gives. Both places ask first now, with Cancel
// selected. Read back through the API: the list on screen is not the proof.
test('taking a person out of a group asks first, in People and in Groups', async ({ page, request }) => {
  if (!ADMIN) test.skip(true, 'needs multi mode and an admin');
  const tok = (await (await request.post('/api/auth/login', { data: { username: ADMIN, password: ADMIN_PASS } })).json()).token;
  const headers = { Authorization: `Bearer ${tok}` };
  const who = `member${Date.now()}`;
  const group = `Gardeners ${Date.now()}`;
  const u = await (await request.post('/api/admin/invite', { headers, data: { email: `${who}@e2e.local`, username: who, password: 'tempPass123', role: 'collaborator' } })).json();
  const g = await (await request.post('/api/admin/groups', { headers, data: { name: group, description: '' } })).json();
  const join = async () => expect((await request.post('/api/admin/groups/members', { headers, data: { group_id: g.id, user_id: u.id } })).status()).toBeLessThan(300);
  const members = async () => (await (await request.get(`/api/admin/groups/members?group_id=${g.id}`, { headers })).json()).map((m) => m.user_id);
  const dialog = page.getByRole('dialog', { name: 'Remove from this group?' });
  // One click removes nobody, Enter on the selected Cancel changes nothing,
  // and only the confirm button takes the person out.
  const askThenRemove = async (x) => {
    await x.click();
    await expect(dialog).toContainText(`${who} is taken out of ${group} and loses the access that group gives.`);
    expect(await members()).toEqual([u.id]);
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(await members()).toEqual([u.id]);
    await x.click();
    await dialog.getByRole('button', { name: 'Remove from group' }).click();
    await expect.poll(members).toEqual([]);
    await expect(dialog).toHaveCount(0);
  };

  try {
    await join();
    await login(page, ADMIN, ADMIN_PASS);
    await page.locator('.toolbar-more-btn').first().click();
    await page.getByRole('menuitem', { name: 'Manage users & access' }).click();
    const person = page.locator('[data-testid="adm-person"]', { hasText: who });
    await person.locator('.grants-user-header').click();
    await askThenRemove(person.getByRole('button', { name: `Remove from ${group}` }));

    await join();
    await page.locator('.admin-tabs button', { hasText: 'Groups' }).click();
    const card = page.locator('.grants-user-card', { hasText: group });
    await card.locator('.grants-user-header').click();
    await askThenRemove(card.getByRole('button', { name: `Remove ${who} from ${group}` }));
  } finally {
    await request.delete(`/api/admin/groups?id=${g.id}`, { headers });
  }
});

// T-047: on a server that keeps its workspaces in git, a new superadmin adds
// the first one in the Admin Panel. Back on the notes the page still said
// "No namespaces found" with the Docker mount lines, and had no way to get
// access, because the list was not read again. A superadmin opens notes only
// through access they give themselves, so the page must say that. The two
// answers are faked: before the workspace exists, and after.
test('back from the admin panel, a superadmin with no access is shown how to get it', async ({ page }) => {
  if (!ADMIN) test.skip(true, 'needs multi mode and an admin');
  let added = false;
  await page.route('**/api/namespaces', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'X-Namespaces-Empty-Reason': added ? 'no-access' : 'none-mounted' },
    body: '[]',
  }));
  await login(page, ADMIN, ADMIN_PASS);
  const box = page.getByTestId('empty-namespaces');
  await expect(box).toContainText('No namespaces found', { timeout: 20_000 });

  await page.locator('.toolbar-more-btn').first().click();
  await page.getByRole('menuitem', { name: 'Manage users & access' }).click();
  await expect(page.locator('.admin-panel')).toBeVisible({ timeout: 10_000 });
  added = true;
  await page.locator('.admin-close').click();

  await expect(box).toContainText('No namespaces you can open yet');
  await expect(box).toContainText('Admins do not get access automatically');
  await expect(box.getByRole('button', { name: 'Give me access to all namespaces' })).toBeVisible();
  // The place named in the text can be opened from here.
  await box.getByRole('button', { name: 'Manage users & access' }).click();
  await expect(page.locator('.admin-panel')).toBeVisible();
});
