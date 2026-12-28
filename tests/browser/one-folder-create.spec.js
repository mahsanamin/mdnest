// T-200: a person who may write in one folder gets the create buttons, and
// what they make goes into that folder. A reader gets none.
// T-202: Rename is not offered on that folder, because the server refuses it.
// Multi mode only (tests/e2e-collab-multi.sh passes the seeded admin).
import { test, expect } from '@playwright/test';

const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';
const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';

test('a person with one folder makes a note there, a reader is not offered it', async ({ request, browser }) => {
  test.skip(!ADMIN, 'needs multi mode and an admin (tests/e2e-collab-multi.sh)');
  const id = Date.now().toString(36);
  const dir = `kitchen-${id}`;
  const call = (token, method, url, data) => request.fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, data });
  const signIn = async (username, password) => (await request.post('/api/auth/login', { data: { username, password } })).json();
  const admin = (await signIn(ADMIN, ADMIN_PASS)).token;
  const alice = (await signIn(process.env.MDNEST_USER, process.env.MDNEST_PASSWORD)).token;
  expect((await call(alice, 'POST', `/api/note?ns=${NS}&path=${dir}/Rota.md`, '# Rota\n')).status()).toBe(201);

  const open = async (first, permission, viewport) => {
    const username = `${first}${id}`;
    const invited = await call(admin, 'POST', '/api/admin/invite', { email: `${username}@e2e.local`, username, password: 'tempPass123', role: 'collaborator' });
    expect(invited.status()).toBeLessThan(300);
    const user = await invited.json();
    expect((await call(admin, 'POST', '/api/admin/grants', { user_id: user.id, namespace: NS, path: `/${dir}`, permission })).status()).toBeLessThan(300);
    const r = await signIn(username, 'tempPass123');
    if (r.status === 'change_password_required') {
      await request.post('/api/auth/change-password-forced', { data: { tempToken: r.tempToken, newPassword: 'finalPass123' } });
    }
    const page = await (await browser.newContext({ viewport })).newPage();
    await page.goto('/');
    await page.fill('input[name=username]', username);
    await page.fill('input[name=password]', 'finalPass123');
    await page.click('button:has-text("Sign in")');
    await expect(page.locator('.tree-row', { hasText: dir })).toHaveCount(1, { timeout: 20_000 });
    return page;
  };

  try {
    const page = await open('felix', 'write', { width: 1280, height: 700 });
    await expect(page.getByRole('button', { name: '+ Folder', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '+ Note', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText(`${NS}:/${dir}/`);
    await page.keyboard.type('Bread');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`${dir}/Bread\\.md`));
    const row = page.locator('.tree-row', { hasText: dir });
    await row.click({ button: 'right' });
    const menu = page.locator('.context-menu');
    await expect(menu.getByText('Delete folder', { exact: true })).toBeVisible();
    await expect(menu.getByText('Rename', { exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.locator('.tree-row', { hasText: 'Bread.md' }).click({ button: 'right' });
    await expect(menu.getByText('Rename', { exact: true })).toBeVisible();
    await page.context().close();

    // A phone starts on the empty screen, which has the button too.
    const phone = await open('petra', 'write', { width: 390, height: 844 });
    await phone.locator('.empty-start').getByRole('button', { name: 'New note' }).click();
    await expect(phone.getByRole('dialog')).toContainText(`${NS}:/${dir}/`);
    await phone.context().close();

    const reader = await open('rosa', 'read', { width: 1280, height: 700 });
    await expect(reader.locator('.empty-start')).toContainText('Select a note to get started.');
    await expect(reader.getByRole('button', { name: '+ Note', exact: true })).toHaveCount(0);
    await reader.context().close();
  } finally {
    await call(alice, 'DELETE', `/api/note?ns=${NS}&path=${dir}`);
  }
});
