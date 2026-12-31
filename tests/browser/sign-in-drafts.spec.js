// What is half written outside the note survives an ended sign-in: a comment,
// a reply, an edit of a comment, a chat message and the last words typed in a
// sticky (T-159). Another account on the same browser sees none of it.
//
// Runs in both harnesses; comments and the second account need a team setup
// (tests/e2e-collab-multi.sh).
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const USER2 = process.env.MDNEST_USER2 || '';
const PASS2 = process.env.MDNEST_PASSWORD2 || '';
const NS = 'testing_workspace';
const FORM = 'input[name=username]';

async function signIn(page, u = USER, p = PASS) {
  await page.fill(FORM, u);
  await page.fill('input[name=password]', p);
  await page.click('button:has-text("Sign in")');
  // Not the sidebar: a chat or the board in the address covers it.
  await expect(page.locator(FORM)).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('.toolbar, .chat-view').first()).toBeVisible({ timeout: 20_000 });
}
const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(`/api${u}`, { method: m, body: b, headers: { Authorization: `Bearer ${localStorage.getItem('mdnest_token')}`, 'Content-Type': 'application/json' } });
  return { status: r.status, text: await r.text() };
}, [method, url, body]);
const endSignIn = async (page) => {
  await page.evaluate(() => { localStorage.mdnest_token = `${localStorage.mdnest_token}x`; });
  await expect(page.locator(FORM)).toBeVisible({ timeout: 40_000 });
};
const config = (page) => page.evaluate(async () => (await fetch('/api/config')).json());
const openNote = async (page, file) => {
  await page.evaluate((h) => { window.location.hash = h; }, `#${NS}/${file}`);
  await expect(page.locator('.toolbar-path-base')).toHaveText(file, { timeout: 20_000 });
};

test('the last words typed in a sticky survive an ended sign-in', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await signIn(page);
  // The board is per person and replaced whole: never against a real account.
  test.skip(!process.env.MDNEST_E2E_JWT_SECRET, 'only on a test server');
  const before = JSON.parse((await api(page, 'GET', '/stickies')).text).stickies || [];
  const words = `sticky words ${Date.now()}`;
  try {
    if (!(await page.locator('.stickies-panel').count())) await page.locator('[data-testid=toolbar-stickies]').click();
    await page.locator('.stickies-add').click();
    await page.evaluate(() => { localStorage.mdnest_token = `${localStorage.mdnest_token}x`; });
    await page.locator('.sticky-body').first().fill(words);
    await expect.soft(page.locator('.login-notice')).toContainText('Your text is kept.', { timeout: 30_000 });
    // The board cannot be read at the first sign-in, and the page is reloaded.
    const noBoard = (route) => (route.request().method() === 'GET' ? route.abort() : route.continue());
    await page.route('**/api/stickies', noBoard);
    await signIn(page);
    await page.reload();
    await expect(page.locator('.toolbar').first()).toBeVisible({ timeout: 20_000 });
    await page.unroute('**/api/stickies', noBoard);
    await page.reload();
    await expect.poll(async () => (await api(page, 'GET', '/stickies')).text, { timeout: 20_000 }).toContain(words);
  } finally {
    await api(page, 'PUT', '/stickies', JSON.stringify({ stickies: before }));
  }
});

test('a half written comment, reply and edit survive, for their writer only', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  test.skip(!(await config(page)).liveCollab, 'needs a team setup');
  await signIn(page);
  const file = `e2e-drafts-${Date.now()}.md`;
  expect((await api(page, 'POST', `/note?ns=${NS}&path=${file}`, '# Drafts\n')).status).toBe(201);
  const panel = page.locator('.comment-sidebar');
  const openPanel = async () => {
    await openNote(page, file);
    if (!(await panel.count())) await page.locator('.toolbar-comments').click();
    await expect(panel).toBeVisible();
  };
  const general = panel.getByPlaceholder('Add a general comment...');
  const reply = panel.getByPlaceholder('Reply...');
  const edit = panel.locator('.comment-edit-textarea');
  try {
    await openPanel();
    await general.fill('First question');
    await panel.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel.locator('.comment-body')).toHaveText('First question');
    // A reload where the note is open before the server says comments are on.
    await page.route('**/api/config', async (route) => {
      await new Promise((done) => setTimeout(done, 3000));
      await route.continue();
    });
    await page.reload();
    await openPanel();
    await expect(panel.locator('.comment-body')).toHaveText('First question', { timeout: 20_000 });
    await page.unroute('**/api/config');
    await panel.getByRole('button', { name: 'Edit' }).click();
    await edit.fill('First question, longer');
    await general.fill('half a comment');
    await endSignIn(page);
    await signIn(page);
    await openPanel();
    await expect(general).toHaveValue('half a comment');
    // The thread first, so a slow comment list does not read as a lost draft.
    await expect(panel.locator('.comment-item')).toHaveCount(1, { timeout: 20_000 });
    await expect(edit).toHaveValue('First question, longer');

    await panel.getByRole('button', { name: 'Cancel' }).click();
    await panel.getByRole('button', { name: 'Reply' }).click();
    await reply.fill('half a reply');
    await endSignIn(page);

    if (USER2) {
      await signIn(page, USER2, PASS2);
      await openPanel();
      await expect(panel.locator('.comment-body')).toHaveText('First question');
      await expect(general).toHaveValue('');
      await expect(reply).toHaveCount(0);
      await endSignIn(page);
    }
    await signIn(page);
    await openPanel();
    await expect(general).toHaveValue('half a comment');
    await expect(reply).toHaveValue('half a reply');
    // Sent is gone, also after a reload.
    await panel.getByRole('button', { name: 'Send' }).click();
    await panel.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect(panel.locator('.comment-body')).toHaveCount(3);
    await page.reload();
    await openPanel();
    await expect(general).toHaveValue('');
    await expect(reply).toHaveCount(0);
  } finally {
    await api(page, 'DELETE', `/note?ns=${NS}&path=${file}`).catch(() => {});
  }
});

test('a half written chat message survives, and another account does not get it', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  test.skip(!(await config(page)).chat, 'needs chats');
  await signIn(page);
  const file = `e2e-draft-chat-${Date.now()}.md`;
  const made = await api(page, 'POST', `/chat/convert?ns=${NS}&path=${file}&title=Drafts`);
  expect(made.status).toBeLessThan(300);
  const box = page.getByRole('textbox', { name: 'Message' });
  const openChat = async () => {
    await page.evaluate((h) => { window.location.hash = h; }, `#!chats/${NS}/${file}`);
    await expect(box).toBeVisible({ timeout: 20_000 });
  };
  try {
    await openChat();
    await box.fill('half a message');
    await endSignIn(page);
    if (USER2) {
      await signIn(page, USER2, PASS2);
      await openChat();
      await expect(box).toHaveValue('');
      await endSignIn(page);
    }
    await signIn(page);
    await openChat();
    await expect(box).toHaveValue('half a message');
  } finally {
    await api(page, 'DELETE', `/note?ns=${NS}&path=${file}`).catch(() => {});
  }
});
