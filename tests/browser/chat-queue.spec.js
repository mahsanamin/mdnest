// The queue of a busy agent (T-194), against the real server.
import { devices, expect, test } from '@playwright/test';

// Signs in and makes a chat with one message, and an agent, coda, that has a
// queue. Returns the API of that chat and its address.
async function chatWithQueue(page) {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const path = 'Queue-' + Date.now().toString(36) + '.md';
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const api = (method, endpoint, extra = '', data = undefined) => page.request.fetch(
    `/api/${endpoint}?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}${extra}`,
    { method, data, headers: { Authorization: 'Bearer ' + token } });
  expect((await api('POST', 'chat/convert', '&title=Menu')).status()).toBe(201);
  expect((await api('POST', 'chat', '&as=Mina', 'The soup needs a photo')).status()).toBe(201);
  expect((await api('POST', 'chat/work', '&set=join&as=coda')).status()).toBe(200);
  return { api, url: `/?notesFirst=1#!chats/${ns}/${path}` };
}

test('A message for an agent waits in Work until the agent takes it up', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 840 });
  const { api, url } = await chatWithQueue(page);
  try {
    await page.goto(url);
    const bubbles = page.locator('.chat-msg');
    await expect(bubbles).toHaveCount(1);
    await expect(page.getByTestId('nf-queue-mark')).toHaveCount(0);

    await page.getByRole('textbox', { name: 'Message' }).fill('@coda also add the opening hours');
    await page.getByTestId('nf-message').click();
    await expect(bubbles.nth(1).getByTestId('nf-queue-mark')).toHaveText('In coda’s queue');
    // One without a name, from its menu. The button for phones is not here.
    await expect(page.locator('.nf-queue-add').first()).toBeHidden();
    await bubbles.nth(0).locator('.chat-bubble').click({ button: 'right' });
    await page.getByText('Add to queue for coda').click();
    await expect(bubbles.nth(0).getByTestId('nf-queue-mark')).toHaveText('In coda’s queue');

    const button = page.locator('.nf-work-toggle');
    await expect(button).toHaveText('Work2');
    await button.click();
    const work = page.getByRole('dialog', { name: 'Work' });
    await work.getByRole('button', { name: /^Queue/ }).click();
    await expect(work.locator('article')).toHaveCount(2);
    await page.screenshot({ path: test.info().outputPath('queue.png') });
    await work.locator('article').filter({ hasText: 'needs a photo' }).getByRole('button', { name: 'Remove' }).click();
    await expect(work.locator('article')).toHaveCount(1);
    await expect(work.locator('article')).toContainText('opening hours');

    // The agent takes it up: it leaves Work and the chat says so.
    const { messages, count } = await (await api('GET', 'chat')).json();
    expect(count).toBe(2);
    expect((await api('POST', 'chat/work', '&set=take&as=coda', messages[1].id)).status()).toBe(200);
    await expect(work.locator('article')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(bubbles.nth(1).getByTestId('nf-queue-mark')).toHaveText('coda took this up');
    await expect(bubbles.nth(0).getByTestId('nf-queue-mark')).toHaveCount(0);
    await expect(button).toHaveText('Work');
    await page.screenshot({ path: test.info().outputPath('queue-taken.png') });
  } finally {
    await api('DELETE', 'note');
  }
});

test.describe('on an iPhone', () => {
  // The screen and touch of an iPhone, which never opens a right-click menu.
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13'];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });

  test('A message goes in the queue with two taps', async ({ page }) => {
    const { api, url } = await chatWithQueue(page);
    try {
      await page.goto(url);
      const message = page.locator('.chat-msg').first();
      const add = message.getByRole('button', { name: 'Add to queue' });
      await expect(add).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('queue-phone.png') });
      await add.tap();
      const choice = page.getByText('Add to queue for coda');
      await expect(choice).toBeInViewport({ ratio: 1 });
      await expect(page.getByText('Delete chat')).toHaveCount(0); // only the queue choices
      expect(await page.locator('.context-menu-sep').count()).toBeLessThan(2); // no lines of empty groups
      await page.waitForTimeout(300); // the menu fades in
      await page.screenshot({ path: test.info().outputPath('queue-phone-menu.png') });
      await choice.tap();
      await expect(message.getByTestId('nf-queue-mark')).toHaveText('In coda’s queue');
      await expect(add).toHaveCount(0);
      const chat = await (await api('GET', 'chat')).json();
      expect(chat.messages).toHaveLength(1);
    } finally {
      await api('DELETE', 'note');
    }
  });
});
