import { test, expect } from '@playwright/test';

// T-080: a mention of you shows on the Chats buttons and in the browser tab
// title, without the chat list open. Two accounts, so it runs in the multi
// mode harness (MDNEST_E2E_HARNESS=collab: alice and bob) with Notes First
// on: MDNEST_E2E_BACKEND_ENV="ENABLE_NOTES_FIRST=true".

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
test.describe.configure({ timeout: 120_000 });

async function signIn(page, user, password) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(config.authMode !== 'multi' || !config.chat || !config.notesFirst, 'Requires multi mode, chat and Notes First');
  test.skip(!process.env.MDNEST_USER2, 'Requires a second account');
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
    await expect(page.getByTestId('toolbar-chats').locator('.mention-badge')).toHaveText('1');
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
