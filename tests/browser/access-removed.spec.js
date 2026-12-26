// T-074: when an admin takes a person's access away, their open note closes
// with one clear line, and nothing they typed is sent after that.
//
// Multi mode only (tests/e2e-collab-multi.sh passes the seeded admin). The
// spec makes its own account so no other spec loses access.
import { test, expect } from '@playwright/test';

const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';
const NS = 'testing_workspace';
// A superadmin has no access to notes, so the note is written as alice.
const WRITER = process.env.MDNEST_USER || 'alice';
const WRITER_PASS = process.env.MDNEST_PASSWORD || 'alicepass123';

async function apiLogin(request, username, password, final) {
  let r = await (await request.post('/api/auth/login', { data: { username, password } })).json();
  if (r.status === 'change_password_required') {
    r = await (await request.post('/api/auth/change-password-forced', { data: { tempToken: r.tempToken, newPassword: final } })).json();
  }
  expect(r.token, `login ${username}`).toBeTruthy();
  return r.token;
}

test('losing access closes the open note with one line and sends nothing after', async ({ page, request }) => {
  test.setTimeout(90_000);
  if (!ADMIN) test.skip(true, 'needs multi mode and an admin (tests/e2e-collab-multi.sh)');
  const admin = await apiLogin(request, ADMIN, ADMIN_PASS, ADMIN_PASS);
  const auth = { Authorization: `Bearer ${admin}` };
  const name = `lose${Date.now()}`;
  const folder = `lose-${Date.now()}`;
  const note = `${folder}/plan.md`;
  const writer = await apiLogin(request, WRITER, WRITER_PASS, WRITER_PASS);
  expect((await request.post(`/api/note?ns=${NS}&path=${note}`, { headers: { Authorization: `Bearer ${writer}` }, data: '# Plan\n\nfirst line\n' })).status()).toBeLessThan(300);
  const inv = await request.post('/api/admin/invite', { headers: auth, data: { email: `${name}@e2e.local`, username: name, password: 'tempPass123', role: 'collaborator' } });
  expect(inv.status()).toBeLessThan(300);
  const user = await inv.json();
  const grant = await (await request.post('/api/admin/grants', { headers: auth, data: { user_id: user.id, namespace: NS, path: `/${folder}`, permission: 'write' } })).json();
  await apiLogin(request, name, 'tempPass123', 'finalPass123');

  await page.goto(`/#${NS}/${note}`);
  await page.fill('input[name=username]', name);
  await page.fill('input[name=password]', 'finalPass123');
  await page.click('button:has-text("Sign in")');
  const editor = page.locator('.ProseMirror, textarea.editor-textarea').first();
  await expect(editor).toContainText('first line', { timeout: 20_000 });

  // Unsaved typing, then the admin removes the access.
  await editor.click();
  await page.keyboard.press('End');
  // This save cannot get through, so the words are only in this tab.
  await page.route('**/api/note?**', (r) => (r.request().method() === 'PUT' ? r.abort() : r.fallback()));
  await page.keyboard.type(' typed before');
  await expect(page.locator('[data-testid=save-status]:visible')).toContainText('Not saved', { timeout: 20_000 });
  const removed = await request.delete(`/api/admin/grants?id=${grant.id}`, { headers: auth });
  expect(removed.status()).toBeLessThan(300);

  const notice = page.getByTestId('notice-bar');
  await expect(notice).toContainText(`You no longer have access to ${NS}/${note}`, { timeout: 15_000 });
  await expect(page.locator('.ProseMirror, textarea.editor-textarea')).toHaveCount(0);

  // From the moment the line shows, nothing of theirs goes out: no save, and
  // no live text on the socket.
  const sent = [];
  page.on('request', (r) => { if (r.url().includes('/api/note') && r.method() !== 'GET') sent.push(r.method() + ' ' + r.url()); });
  page.on('websocket', (ws) => ws.on('framesent', (f) => { if (String(f.payload).includes('typed')) sent.push('ws'); }));
  await page.keyboard.type(' typed after');
  await page.unroute('**/api/note?**');
  // Long enough for several of the retries a failed save gets.
  await page.waitForTimeout(12_000);
  expect(sent).toEqual([]);
  // The words are not lost: they are offered to copy.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByTestId('unsaved-banner').getByRole('button', { name: 'Copy text' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('typed before');
});
