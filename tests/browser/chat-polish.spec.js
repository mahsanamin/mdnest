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
