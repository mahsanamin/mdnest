// T-075: a person with no access yet reads plain words, and the sidebar is
// empty instead of showing a "root" folder with "No files yet".
// Multi mode only (tests/e2e-collab-multi.sh).
import { test, expect } from '@playwright/test';

const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';

test('a person with no access yet sees plain words and an empty sidebar', async ({ page, request }) => {
  if (!ADMIN) test.skip(true, 'needs multi mode and an admin (tests/e2e-collab-multi.sh)');
  let r = await (await request.post('/api/auth/login', { data: { username: ADMIN, password: ADMIN_PASS } })).json();
  const name = `none${Date.now()}`;
  const inv = await request.post('/api/admin/invite', { headers: { Authorization: `Bearer ${r.token}` }, data: { email: `${name}@e2e.local`, username: name, password: 'tempPass123', role: 'collaborator' } });
  expect(inv.status()).toBeLessThan(300);
  r = await (await request.post('/api/auth/login', { data: { username: name, password: 'tempPass123' } })).json();
  if (r.status === 'change_password_required') {
    await request.post('/api/auth/change-password-forced', { data: { tempToken: r.tempToken, newPassword: 'finalPass123' } });
  }

  await page.goto('/');
  await page.fill('input[name=username]', name);
  await page.fill('input[name=password]', 'finalPass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.getByText('Your account has no access to any namespace yet. Ask an admin to give you access.')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByText(/mounted/i)).toHaveCount(0);
  await expect(page.locator('.tree-root-row')).toHaveCount(0);
  await expect(page.getByText('No files yet')).toHaveCount(0);
});
