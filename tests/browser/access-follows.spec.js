// Access given on a folder follows it when it is renamed (T-201). The person
// who has it keeps typing in the open note, the dialog says who loses access
// before a move to another workspace, and whoever makes a folder where people
// already have access is told, with a way to change it.
//
// Several accounts and live collaboration: tests/e2e-collab-multi.sh.
// Elsewhere it skips. The spec makes its own workspaces and accounts.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';
const NOTES_DIR = process.env.MDNEST_NOTES_DIR || '';
const LIVE = '.editor-wrapper .ProseMirror';

test.skip(!ADMIN || !NOTES_DIR, 'needs multi mode and an admin (tests/e2e-collab-multi.sh)');

const stamp = Date.now();
const WS = `follow_ws_${stamp}`;
const OTHER = `follow_other_${stamp}`;
const WENDY = `wendy${stamp}`;
const FELIX = `felix${stamp}`;

test.beforeAll(() => {
  for (const ns of [WS, OTHER]) {
    fs.mkdirSync(path.join(NOTES_DIR, ns));
    fs.chmodSync(path.join(NOTES_DIR, ns), 0o777);
  }
});
test.afterAll(() => {
  for (const ns of [WS, OTHER]) fs.rmSync(path.join(NOTES_DIR, ns), { recursive: true, force: true });
});

async function ok(res) {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
}

async function token(request, username, password, final) {
  let r = await ok(await request.post('/api/auth/login', { data: { username, password } }));
  if (r.tempToken) r = await ok(await request.post('/api/auth/change-password-forced', { data: { tempToken: r.tempToken, newPassword: final } }));
  return r.token;
}

async function signIn(browser, username, hash) {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/#${hash}`);
  await page.fill('input[name=username]', username);
  await page.fill('input[name=password]', 'finalPass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  return page;
}

async function menuOn(page, name, item) {
  const row = page.locator('.tree-row', { hasText: name }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: item, exact: true }).click();
}

async function fillName(page, name) {
  const dialog = page.getByTestId('name-dialog');
  await dialog.locator('input').fill(name);
  await dialog.locator('button.primary').click();
  await expect(dialog).toHaveCount(0);
}

test('access follows a renamed folder, and nobody is surprised by it', async ({ browser, request }) => {
  test.setTimeout(150_000);
  const as = (t) => ({ Authorization: `Bearer ${t}` });
  const admin = as(await token(request, ADMIN, ADMIN_PASS, ADMIN_PASS));
  const invite = async (username, extra) => {
    await ok(await request.post('/api/admin/invite', { headers: admin, data: { email: `${username}@e2e.local`, username, password: 'tempPass123', ...extra } }));
    return as(await token(request, username, 'tempPass123', 'finalPass123'));
  };
  const wendyAuth = await invite(WENDY, { role: 'admin', namespace: WS });
  await invite(FELIX, { role: 'collaborator' });
  const users = await ok(await request.get('/api/admin/users', { headers: admin }));
  const id = (name) => users.find((u) => u.username === name).id;
  const grant = async (name, namespace, p) => ok(await request.post('/api/admin/grants', { headers: admin, data: { user_id: id(name), namespace, path: p, permission: 'write' } }));
  await grant(WENDY, OTHER, '/');
  const make = async (p, data) => ok(await request.post(`/api/note?ns=${WS}&path=${encodeURIComponent(p)}`, { headers: wendyAuth, data }));
  await make('Garden/plan.md', '# Plan\n\nfirst line\n');
  await make('Team/x.md', 'x\n');
  await grant(FELIX, WS, '/Garden');
  await grant(FELIX, WS, '/Team/Old');

  const felix = await signIn(browser, FELIX, `${WS}/Garden/plan.md`);
  const wendy = await signIn(browser, WENDY, `${WS}/Team/x.md`);
  try {
    await expect(felix.locator(LIVE)).toContainText('first line', { timeout: 20_000 });
    await expect(felix.locator('.editor-wrapper[data-shared=bound]')).toBeVisible({ timeout: 20_000 });

    await menuOn(wendy, 'Garden', 'Rename');
    await fillName(wendy, 'Garden 2026');

    // Felix is taken along and keeps writing.
    await expect.poll(() => felix.evaluate(() => decodeURIComponent(window.location.hash)), { timeout: 15_000 }).toBe(`#${WS}/Garden 2026/plan.md`);
    await expect(felix.locator('.editor-wrapper[data-shared=bound]')).toBeVisible({ timeout: 20_000 });
    await felix.locator(`${LIVE} p`, { hasText: 'first line' }).first().click();
    await felix.keyboard.press('End');
    await felix.keyboard.type(' by felix', { delay: 20 });
    await expect.poll(() => fs.readFileSync(path.join(NOTES_DIR, WS, 'Garden 2026/plan.md'), 'utf8'), { timeout: 20_000 }).toContain('first line by felix');
    await expect(felix.getByTestId('missing-note-banner')).toHaveCount(0);

    // A move to another workspace: who loses access, before anything moves.
    await menuOn(wendy, 'Garden 2026', 'Move to…');
    const modal = wendy.getByTestId('transfer-modal');
    await modal.getByTestId('transfer-namespace').selectOption(OTHER);
    await modal.getByRole('option', { name: '/ (root)' }).click();
    await expect(modal.getByTestId('transfer-access-lost')).toContainText('1 person loses the access given here', { timeout: 10_000 });
    await expect(modal.getByTestId('transfer-access-lost')).toContainText(FELIX);
    await wendy.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);

    // A folder made where felix already has access.
    await menuOn(wendy, 'Team', 'New folder');
    await fillName(wendy, 'Old');
    const notice = wendy.getByTestId('access-notice');
    await expect(notice).toContainText(`1 person already has access to this folder. Who: ${FELIX}.`);
    await notice.getByRole('button', { name: 'Manage access' }).click();
    const share = wendy.getByRole('dialog', { name: 'Manage access' });
    await expect(share).toContainText('Team/Old');
    await expect(share).toContainText(FELIX);
    await expect(notice).toHaveCount(0);
  } finally {
    await felix.context().close();
    await wendy.context().close();
  }
});
