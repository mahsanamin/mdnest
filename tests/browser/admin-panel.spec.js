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
