// Work opens over the chat and never takes its place (T-191). The chat behind
// it keeps its scroll position and the unfinished message.
import { expect, test } from '@playwright/test';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
const path = 'work-popup.md';
const messages = Array.from({ length: 40 }, (_, i) => ({
  n: i + 1, author: i % 2 ? 'Writer' : 'Reviewer',
  text: i === 4 ? 'Work outcome: Menu is agreed' : i === 5 ? 'See https://example.com/prices' : 'Message number ' + (i + 1),
}));

async function open(page, list = messages) {
  await page.route('**/api/config', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), notesFirst: true, chat: true } });
  });
  await page.route('**/api/chat?*', async route => {
    if (new URL(route.request().url()).searchParams.get('path') !== path) return route.continue();
    await route.fulfill({ json: { title: 'Autumn menu', count: list.length, messages: list, canPost: true } });
  });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  // Two steps, so that Back stays in the app instead of leaving the page.
  await page.goto('/?notesFirst=1');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  // Loaded: the app numbered this entry, which Back needs.
  await expect.poll(() => page.evaluate(() => typeof history.state?.mdnest?.n)).toBe('number');
  await page.goto(`/?notesFirst=1#!chats/${ns}/${path}`);
}

for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['wide', { width: 1280, height: 800 }]]) {
  test(`Work opens over the chat and leaves it as it was (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page);
    const thread = page.locator('.chat-messages');
    const message = page.getByLabel('Message', { exact: true });
    await expect(page.locator('.chat-msg[data-n="40"]')).toBeInViewport();
    await message.fill('Half a sentence');
    await thread.evaluate(el => { el.scrollTop = Math.round(el.scrollHeight / 3); });
    const before = await thread.evaluate(el => ({ top: el.scrollTop, width: el.clientWidth }));
    expect(before.top).toBeGreaterThan(100);

    const button = page.getByRole('button', { name: 'Work', exact: true });
    const work = page.getByRole('dialog', { name: 'Work' });
    await button.click();
    await expect(work).toBeVisible();
    // The chat is still there behind it, at the same place and width.
    await expect(thread).toBeVisible();
    await expect(page.locator('.chat-room-header')).toBeInViewport();
    expect(await thread.evaluate(el => ({ top: el.scrollTop, width: el.clientWidth }))).toEqual(before);
    if (name === 'phone') {
      const box = await work.boundingBox();
      expect(Math.round(box.y + box.height)).toBe(viewport.height); // comes up from the bottom
      expect(box.y).toBeGreaterThan(40);
    }
    await work.getByRole('button', { name: /Outcomes/ }).click();
    await expect(work).toContainText('Menu is agreed');
    await page.screenshot({ path: test.info().outputPath(name + '.png') });

    // Work keeps its tab and its own typed text; every way out leaves the chat alone.
    await work.getByLabel('Share an outcome').fill('Not posted yet');
    await work.getByRole('button', { name: /Inputs/ }).click();
    await expect(work).toContainText('example.com');
    const ways = [
      () => page.keyboard.press('Escape'),
      () => page.mouse.click(5, 5),
      () => work.getByRole('button', { name: 'Close' }).click(),
      () => page.goBack(),
    ];
    for (const close of ways) {
      await close();
      await expect(work).toHaveCount(0);
      await expect(message).toHaveValue('Half a sentence');
      expect(await thread.evaluate(el => el.scrollTop)).toBe(before.top);
      await button.click();
      await expect(work.getByRole('button', { name: /Inputs/ })).toHaveAttribute('aria-pressed', 'true');
    }
    await work.getByRole('button', { name: /Outcomes/ }).click();
    await expect(work.getByLabel('Share an outcome')).toHaveValue('Not posted yet');

    await work.getByRole('button', { name: /View message/ }).click();
    await expect(work).toHaveCount(0);
    await expect(page.locator('.chat-msg[data-n="5"]')).toBeFocused();
    await expect(page.locator('.chat-msg[data-n="5"]')).toBeInViewport();
  });
}

test('An empty Work says what belongs in each tab, and Tab stays inside', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, []);
  await page.getByRole('button', { name: 'Work', exact: true }).click();
  const work = page.getByRole('dialog', { name: 'Work' });
  await expect(work).toContainText('What this chat is for');
  await expect(work).toContainText('what is blocked');
  await work.getByRole('button', { name: /Outcomes/ }).click();
  await expect(work).toContainText('Finished results');
  await work.getByRole('button', { name: /Inputs/ }).click();
  await expect(work).toContainText('the work starts from');
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press('Tab');
    expect(await work.evaluate(el => el.contains(document.activeElement))).toBe(true);
  }
});
