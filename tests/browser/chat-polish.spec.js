import { test, expect } from '@playwright/test';

// Small chat problems found by walking the product as a new user (T-083 to
// T-088). Each test is the walk's steps.

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';

async function signIn(page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  return { config, headers };
}

async function makeChat(page, headers, name) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const c = { ns, path: `Polish-${name}-${id}.md`, title: `Polish ${name} ${id}` };
  expect((await page.request.post('/api/chat/convert?' + new URLSearchParams(c), { headers })).status()).toBe(201);
  return { ...c, id, remove: () => page.request.delete('/api/note?' + new URLSearchParams({ ns: c.ns, path: c.path }), { headers }) };
}

test('The chat menu keeps a gap from the right edge of the window (T-084)', async ({ page }) => {
  const { headers } = await signIn(page);
  const c = await makeChat(page, headers, 'Menu');
  try {
    for (const [width, height] of [[1440, 900], [1280, 800], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/?notesFirst=1&w=${width}#!chats/${ns}/${c.path}`);
      await expect(page.locator('.chat-room-title h2')).toHaveText(c.title, { timeout: 20_000 });
      await page.getByRole('button', { name: 'More chat options' }).click();
      const menu = page.locator('.context-menu');
      await expect(menu).toBeVisible();
      await page.waitForTimeout(300); // after the opening animation
      const box = await menu.boundingBox();
      const edge = await page.evaluate(() => document.documentElement.clientWidth);
      expect(box.x + box.width, `menu right edge at ${width}px`).toBeLessThanOrEqual(edge - 4);
      expect(box.x).toBeGreaterThanOrEqual(4);
      await page.keyboard.press('Escape');
    }
  } finally {
    await c.remove();
  }
});

test('With no chats, the hint is where the list would start (T-088)', async ({ page }) => {
  await signIn(page);
  await page.route('**/api/chats?*', route => route.fulfill({ json: { chats: [] } }));
  await page.goto(`/?notesFirst=1#${ns}/${file}`);
  await page.getByTestId('nf-chats').click();
  const hint = page.locator('.chat-list .chat-empty');
  await expect(hint).toContainText('+ New');
  // Nothing to filter, so no filter field.
  await expect(page.getByLabel('Filter chats')).toHaveCount(0);
  const header = await page.locator('.chat-list-header').boundingBox();
  const box = await hint.boundingBox();
  expect(box.y - (header.y + header.height)).toBeLessThan(40);
});

test('A new chat is ready to type in (T-087)', async ({ page }) => {
  const { headers } = await signIn(page);
  const title = `Polish Ready ${Date.now().toString(36)}`;
  await page.goto(`/?notesFirst=1#${ns}/${file}`);
  await page.getByTestId('nf-chats').click();
  await page.locator('.chat-list').getByRole('button', { name: '+ New', exact: true }).click();
  await page.getByPlaceholder('Chat name').fill(title);
  await page.getByRole('button', { name: 'Create chat' }).click();
  await expect(page.locator('.chat-room-title h2')).toHaveText(title, { timeout: 20_000 });
  try {
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeFocused({ timeout: 5_000 });
    await page.keyboard.type('first words');
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('first words');
  } finally {
    const list = await (await page.request.get('/api/chats?' + new URLSearchParams({ ns }), { headers })).json();
    for (const c of list.chats || []) if (c.title === title) await page.request.delete('/api/note?' + new URLSearchParams({ ns, path: c.path }), { headers });
  }
});

test('A draft is called a chat draft and says what it is for (T-086)', async ({ page }) => {
  const { headers } = await signIn(page);
  const c = await makeChat(page, headers, 'Draft');
  try {
    await page.goto(`/?notesFirst=1#!chats/${ns}/${c.path}`);
    await expect(page.locator('.chat-room-title h2')).toHaveText(c.title, { timeout: 20_000 });
    const button = page.getByRole('button', { name: 'New draft' });
    await expect(button).toHaveAttribute('title', /chat/);
    await button.click();
    const card = page.locator('.nf-decision');
    await expect(card.locator('h3')).toHaveText('Chat draft');
    await expect(card).toContainText('A draft is text you write together in this chat');
    await expect(card).toContainText('Everyone in this chat will see this draft');
    await expect(card.getByRole('button', { name: 'Post draft to chat' })).toBeVisible();
    await expect(card).not.toContainText(/\broom\b/i);
  } finally {
    await c.remove();
  }
});

test('Ask agent with no agents says where one comes from (T-085)', async ({ page }) => {
  const { config, headers } = await signIn(page);
  test.skip(!config.agents?.enabled, 'Requires Agent Den');
  const c = await makeChat(page, headers, 'Ask');
  let canManage = true;
  await page.route('**/api/agents/guide?*', route => route.fulfill({ json: { agents: [] } }));
  await page.route('**/api/agents?*', route => route.fulfill({ json: { agents: [], canManage } }));
  try {
    await page.goto(`/?notesFirst=1#!chats/${ns}/${c.path}`);
    await expect(page.locator('.chat-room-title h2')).toHaveText(c.title, { timeout: 20_000 });
    const hint = page.locator('.nf-guide-empty');

    // Someone who may create agents gets a way to Agent Den.
    await page.getByTestId('nf-ask').click();
    await expect(hint).toContainText('No workspace agents are available');
    await hint.getByRole('button', { name: 'Agent Den' }).click();
    await expect(page.locator('.den-intro')).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('.den-intro')).toHaveCount(0);

    // Everyone else is told to ask an admin.
    canManage = false;
    await page.getByTestId('nf-ask').click();
    await expect(hint).toContainText('Ask a workspace admin');
    await expect(hint.getByRole('button')).toHaveCount(0);
  } finally {
    await c.remove();
  }
});

test('A [[note]] link in a chat message opens the note beside the chat (T-083)', async ({ page }) => {
  const { headers } = await signIn(page);
  const c = await makeChat(page, headers, 'Links');
  const page1 = file.replace(/\.md$/, '');
  try {
    const q = new URLSearchParams({ ns, path: c.path });
    const text = `See [[${page1}]] and [[No-such-note-${c.id}]]`;
    expect((await page.request.post('/api/chat/decision?' + q, { headers, data: { action: 'message', text } })).ok()).toBe(true);
    await page.goto(`/?notesFirst=1#!chats/${ns}/${c.path}`);
    await expect(page.locator('.chat-room-title h2')).toHaveText(c.title, { timeout: 20_000 });

    const bubble = page.locator('.chat-bubble').last();
    await expect(bubble).not.toContainText('[[');
    const missing = bubble.getByRole('link', { name: `No-such-note-${c.id}` });
    await missing.click();
    await expect(missing).toHaveAttribute('title', /Note not found/);

    await bubble.getByRole('link', { name: page1, exact: true }).click();
    await expect(page.locator('.toolbar-path')).toContainText(file, { timeout: 10_000 });
    await expect(page.locator('.chat-room-title h2')).toHaveText(c.title);
    await expect(page.locator('.nf-room')).toHaveClass(/nf-split/);
  } finally {
    await c.remove();
  }
});

test('@ offers everyone who can read the chat, not only who wrote (T-081)', async ({ page }) => {
  const { headers } = await signIn(page);
  const c = await makeChat(page, headers, 'Mention');
  // A private chat: its members are offered, and nobody else.
  let members = { private: true, members: [{ id: 1, username: 'e2e' }, { id: 7, username: 'priya' }] };
  await page.route('**/api/chat/members?*', route => route.fulfill({ json: members }));
  await page.route('**/api/namespace/users?*', route => route.fulfill({
    json: [{ id: 1, username: 'e2e' }, { id: 7, username: 'priya' }, { id: 8, username: 'olivia' }, { id: 9, username: 'outsider' }],
  }));
  try {
    await page.goto(`/?notesFirst=1#!chats/${ns}/${c.path}`);
    await expect(page.locator('.chat-room-title h2')).toHaveText(c.title, { timeout: 20_000 });
    const box = page.getByRole('textbox', { name: 'Message' });
    const options = page.getByRole('listbox', { name: 'Mention someone' }).getByRole('option');
    await box.fill('Hi @pri');
    await expect(options.filter({ hasText: 'priya' })).toHaveCount(1, { timeout: 5_000 });
    await expect(options.filter({ hasText: 'priya' })).toContainText('Member');
    await expect(page.locator('.chat-suggest-note')).toHaveCount(0);
    await box.fill('Hi @out');
    await expect(options).toHaveCount(0);

    // An open chat: everyone in the workspace.
    members = { private: false, members: [] };
    await box.fill('');
    await box.fill('Hi @oli');
    await expect(options.filter({ hasText: 'olivia' })).toHaveCount(1, { timeout: 5_000 });
    // The server cannot say who else can read an open chat, so the list says
    // what happens to someone who cannot (T-081, option C).
    await expect(options.filter({ hasText: 'olivia' })).toContainText('In workspace');
    await expect(page.locator('.chat-suggest-note')).toHaveText('Someone without access to this chat will not see the mention.');
  } finally {
    await c.remove();
  }
});

test('The draft action beside a message says what it does (T-113)', async ({ page }) => {
  const { headers } = await signIn(page);
  const c = await makeChat(page, headers, 'Pencil');
  try {
    const q = new URLSearchParams({ ns, path: c.path });
    expect((await page.request.post('/api/chat/decision?' + q, { headers, data: { action: 'message', text: 'Pizza on Friday?' } })).ok()).toBe(true);
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/?notesFirst=1&w=${width}#!chats/${ns}/${c.path}`);
      await expect(page.locator('.chat-room-title h2')).toHaveText(c.title, { timeout: 20_000 });
      const message = page.locator('.chat-msg').filter({ hasText: 'Pizza on Friday?' }).last();
      await message.hover();
      const action = message.getByTestId('nf-edit');
      await expect(action).toHaveAccessibleName('Make a draft from this');
      // Words on screen, on a phone too, and no pencil.
      await expect(action.locator('span')).toBeVisible();
      await expect(action).toContainText('Make a draft from this');
      await expect(action.locator('path[d^="m15 5"]')).toHaveCount(0);
      await action.click();
      await expect(page.locator('.nf-decision h3')).toHaveText('Chat draft');
    }
  } finally {
    await c.remove();
  }
});

// Every message below is typed with no click in the box in between.
for (const [where, width] of [['full size', 1440], ['beside a note', 1440], ['full size', 390], ['opened from a note', 390]]) {
  test(`The cursor stays in the box after a message is sent, ${where} at ${width}px (T-204)`, async ({ page }) => {
    const { headers } = await signIn(page, width, width === 390 ? 844 : 900);
    const c = await makeChat(page, headers, 'Row');
    const box = page.getByRole('textbox', { name: 'Message' });
    const sent = (text) => expect(page.locator('.chat-bubble', { hasText: text })).toHaveCount(1);
    try {
      if (where === 'full size') {
        await page.goto(`/?notesFirst=1#!chats/${ns}/${c.path}`);
      } else {
        await page.goto(`/?notesFirst=1#${ns}/${file}`);
        await expect(page.locator('.toolbar-path')).toContainText(file, { timeout: 20_000 });
        if (width === 390) await page.getByRole('button', { name: 'Files and chats' }).click();
        await page.getByTestId('nf-chats').click();
        await page.locator('.chat-list-item', { hasText: c.title }).click();
      }
      await expect(page.locator('.chat-room-title h2')).toHaveText(c.title, { timeout: 20_000 });
      if (where === 'beside a note') {
        const beside = page.getByRole('button', { name: 'Beside note', exact: true });
        if (await beside.isVisible()) await beside.click();
        await expect(page.locator('.toolbar-path')).toBeVisible();
      }
      await box.click();
      await page.keyboard.type('one flour');
      await page.keyboard.press('Enter');
      await sent('one flour');
      await expect(box).toHaveValue('');
      await page.keyboard.type('two sugar');
      await page.keyboard.press('Enter');
      await sent('two sugar');
      await page.keyboard.type('three yeast');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await sent('three yeast');
      await expect(box).toHaveValue('');

      // Typed while the message before it is still on its way.
      await page.route('**/api/chat/decision?*', async (route) => { await page.waitForTimeout(800); await route.continue(); });
      await page.keyboard.type('four eggs');
      await page.keyboard.press('Enter');
      await page.keyboard.type('five butter');
      await sent('four eggs');
      await expect(box).toHaveValue('five butter');
      await page.keyboard.press('Enter');
      await sent('five butter');
      await expect(box).toHaveValue('');
      await expect(box).toBeFocused();

      // Someone who went back to the note meanwhile is not pulled out of it.
      if (where === 'beside a note') {
        await page.keyboard.type('six salt');
        await page.keyboard.press('Enter');
        const note = page.locator('.ProseMirror').first();
        await note.click();
        await sent('six salt');
        await expect(box).toHaveValue('');
        await expect(note).toBeFocused();
      }
    } finally {
      await c.remove();
    }
  });
}

test('The classic layout asks for a chat name too, not a channel name (T-205)', async ({ page }) => {
  await signIn(page);
  await page.goto(`/?notesFirst=0#!chats`);
  await page.locator('button:has-text("+ New")').first().click();
  const form = page.locator('.chat-new');
  await expect(form.locator('input').first()).toHaveAttribute('placeholder', 'Chat name');
  await expect(page.getByTestId('nf-chats')).toHaveCount(0); // the classic layout
});
