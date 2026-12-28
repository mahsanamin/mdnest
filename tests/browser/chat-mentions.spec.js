import { test, expect } from '@playwright/test';

// T-080: a mention of you shows on the Chats buttons and in the browser tab
// title, without the chat list open. Two accounts, so it runs in
// tests/e2e-collab-multi.sh (alice and bob). That server has Notes First off,
// so the admin turns it on for these tests and puts it back afterwards.

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const FEATURES = ['chat', 'notesFirst'];
test.describe.configure({ timeout: 120_000 });
test.skip(!ADMIN || !process.env.MDNEST_USER2, 'needs team mode, an admin and a second account (tests/e2e-collab-multi.sh)');

async function adminHeaders(request) {
  const r = await request.post('/api/auth/login', { data: { username: ADMIN, password: process.env.MDNEST_ADMIN_PASSWORD } });
  return { Authorization: `Bearer ${(await r.json()).token}` };
}

test.beforeEach(async ({ request }) => {
  const headers = await adminHeaders(request);
  for (const key of FEATURES) expect((await request.put('/api/admin/features', { headers, data: { key, on: true } })).ok()).toBe(true);
});

test.afterEach(async ({ request }) => {
  const headers = await adminHeaders(request);
  for (const key of FEATURES) expect((await request.delete(`/api/admin/features?key=${key}`, { headers })).ok()).toBe(true);
});

async function signIn(page, user, password) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.fill('input[name=username]', user);
  await page.fill('input[name=password]', password);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  return { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
}

test('A mention shows on the Chats buttons and in the tab title', async ({ page, browser }) => {
  const alice = process.env.MDNEST_USER || 'alice';
  const aliceHeaders = await signIn(page, alice, process.env.MDNEST_PASSWORD || 'alicepass123');
  const id = Date.now().toString(36);
  const note = `mention-note-${id}.md`;
  const chat = { ns, path: `Mention-${id}.md`, title: `Mention ${id}` };
  const made = [];
  const bobContext = await browser.newContext();
  try {
    expect((await page.request.post('/api/note?' + new URLSearchParams({ ns, path: note }), { headers: aliceHeaders, data: '# Release' })).ok()).toBe(true);
    made.push(note);
    expect((await page.request.post('/api/chat/convert?' + new URLSearchParams(chat), { headers: aliceHeaders })).status()).toBe(201);
    made.push(chat.path);

    // Alice is in a note with the Files tab showing.
    await page.goto(`/?notesFirst=1#${ns}/${note}`);
    await expect(page.locator('.toolbar-path')).toContainText(note);
    await expect(page.getByTestId('nf-files')).toHaveAttribute('aria-pressed', 'true');
    const badge = page.getByTestId('nf-chats-mentions');
    await expect(badge).toHaveCount(0);

    // Bob mentions her.
    const bob = await bobContext.newPage();
    const bobHeaders = await signIn(bob, process.env.MDNEST_USER2, process.env.MDNEST_PASSWORD2);
    const q = new URLSearchParams({ ns, path: chat.path });
    expect((await bob.request.post('/api/chat?' + q, { headers: bobHeaders, data: `@${alice} can you check the release notes?` })).ok()).toBe(true);

    await expect(badge).toHaveText('1', { timeout: 30_000 });
    await expect.poll(() => page.title()).toMatch(/^\(1\) /);

    // Opening the chat reads it, and the count goes away.
    await page.getByTestId('nf-chats').click();
    await page.locator('.chat-list-item', { hasText: chat.title }).click();
    await expect(page.locator('.chat-room-title h2')).toHaveText(chat.title);
    await expect(badge).toHaveCount(0);
    await page.locator('.chat-room-header').getByRole('button', { name: 'Close chat' }).click();
    await expect(badge).toHaveCount(0);
    await expect.poll(() => page.title()).not.toMatch(/^\(\d+\) /);
  } finally {
    await bobContext.close();
    for (const path of made) await page.request.delete('/api/note?' + new URLSearchParams({ ns, path }), { headers: aliceHeaders });
  }
});

test('A mention in a chat you cannot read tells you nothing', async ({ page, browser }) => {
  const alice = process.env.MDNEST_USER || 'alice';
  const bobName = process.env.MDNEST_USER2 || 'bob';
  const aliceHeaders = await signIn(page, alice, process.env.MDNEST_PASSWORD || 'alicepass123');
  const id = Date.now().toString(36);
  const note = `mention-note-${id}.md`;
  // A private chat with alice alone: bob, though in the workspace, cannot read it.
  const chat = { ns, path: `Secret-${id}.md`, title: `Secret plans ${id}`, private: '1' };
  const made = [];
  const bobContext = await browser.newContext();
  try {
    expect((await page.request.post('/api/note?' + new URLSearchParams({ ns, path: note }), { headers: aliceHeaders, data: '# Release' })).ok()).toBe(true);
    made.push(note);
    expect((await page.request.post('/api/chat/convert?' + new URLSearchParams(chat), { headers: aliceHeaders })).status()).toBe(201);
    made.push(chat.path);
    const q = new URLSearchParams({ ns, path: chat.path });
    expect((await page.request.post('/api/chat?' + q, { headers: aliceHeaders, data: `@${bobName} the launch date is Friday` })).ok()).toBe(true);

    const bob = await bobContext.newPage();
    const bobHeaders = await signIn(bob, bobName, process.env.MDNEST_PASSWORD2);
    // Through the API: no row, so no count, title or text.
    const list = await (await bob.request.get('/api/chats?' + new URLSearchParams({ ns }), { headers: bobHeaders })).text();
    expect(list).not.toContain(chat.path);
    expect(list).not.toContain('Secret plans');
    expect(list).not.toContain('launch date');
    expect((await bob.request.get('/api/chat?' + q, { headers: bobHeaders })).status()).toBe(403);

    // Through the page: no count, past one full poll of the chat list.
    await bob.goto(`/?notesFirst=1#${ns}/${note}`);
    await expect(bob.locator('.toolbar-path')).toContainText(note);
    await bob.waitForTimeout(17_000);
    await expect(bob.getByTestId('nf-chats-mentions')).toHaveCount(0);
    expect(await bob.title()).not.toMatch(/^\(\d+\) /);
    await bob.getByTestId('nf-chats').click();
    await expect(bob.locator('.chat-list')).not.toContainText('Secret plans');
  } finally {
    await bobContext.close();
    for (const path of made) await page.request.delete('/api/note?' + new URLSearchParams({ ns, path }), { headers: aliceHeaders });
  }
});

// T-254: the count sat on the last letter of "Chats".
test('On a phone the mention count does not cover the word Chats', async ({ page }) => {
  await page.route(/\/api\/chats\?/, (route) => route.fulfill({ json: { chats: [
    { ns, path: 'made-up.md', title: 'Made up', count: 3, mentionedAt: 3 },
  ] } }));
  await signIn(page, process.env.MDNEST_USER || 'alice', process.env.MDNEST_PASSWORD || 'alicepass123');
  for (const width of [390, 700]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/?notesFirst=1&w=${width}#${ns}/`);
    const button = page.getByTestId('toolbar-chats');
    await expect(button.locator('.mention-badge')).toHaveText('1');
    await expect(button.locator('.bar-label')).toBeVisible();
    const [label, badge] = await Promise.all([button.locator('.bar-label').boundingBox(), button.locator('.mention-badge').boundingBox()]);
    expect(badge.x).toBeGreaterThanOrEqual(label.x + label.width);
  }
});

// T-203: a new chat is private to the person who made it, and nothing said so.
test('A new chat says only you can see it, until you add somebody there', async ({ page, browser }) => {
  const headers = await signIn(page, process.env.MDNEST_USER || 'alice', process.env.MDNEST_PASSWORD || 'alicepass123');
  const title = `Morning shift ${Date.now().toString(36)}`;
  const bobContext = await browser.newContext();
  let url;
  try {
    const bob = await bobContext.newPage();
    const bobHeaders = await signIn(bob, process.env.MDNEST_USER2, process.env.MDNEST_PASSWORD2);
    await page.goto(`/?notesFirst=1#${ns}/`);
    await page.getByTestId('nf-chats').click();
    await page.locator('.chat-list-actions .chat-btn-primary').click();
    await page.getByPlaceholder('Chat name').fill(title);
    const made = page.waitForResponse((r) => r.url().includes('/api/chat/convert'));
    await page.keyboard.press('Enter');
    url = '/api/note?' + new URLSearchParams({ ns, path: new URL((await made).url()).searchParams.get('path') });

    const line = page.getByTestId('chat-only-you');
    await expect(line).toHaveText('Only you can see this chat. Add people to share it.');
    expect((await bob.request.get(url, { headers: bobHeaders })).status()).toBe(403);
    // Not only before the first message.
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Good morning');
    await page.keyboard.press('Enter');
    await expect(page.locator('.chat-messages')).toContainText('Good morning');
    await expect(line).toBeVisible();

    await line.getByRole('button', { name: 'Add people' }).click();
    await page.getByTestId('chat-member-pick').selectOption({ label: process.env.MDNEST_USER2 });
    await page.getByTestId('chat-member-add').click();
    await expect(line).toHaveCount(0);
    expect((await bob.request.get(url, { headers: bobHeaders })).status()).toBe(200);
  } finally {
    await bobContext.close();
    if (url) await page.request.delete(url, { headers });
  }
});
