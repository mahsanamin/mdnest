// Stickies and the Pages list open over the screen in Notes First (T-192), so
// a chat beside a note keeps its place and its draft.
import { expect, test } from '@playwright/test';

test('Stickies and Pages open over a chat beside a note, and the chat stays', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const stamp = Date.now().toString(36);
  const chat = `Popups-${stamp}.md`;
  const file = `Popups-note-${stamp}.md`;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?notesFirst=1');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  const q = (path) => `ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`;
  const config = await (await page.request.get('/api/config')).json();
  try {
    expect((await page.request.post(`/api/chat/convert?${q(chat)}&title=Menu`, { headers })).ok()).toBe(true);
    expect((await page.request.post(`/api/note?${q(file)}`, { headers, data: '# Prices\n' })).ok()).toBe(true);
    await page.goto(`/?notesFirst=1#!chats/${ns}/${chat}`);
    await page.reload();
    const message = page.getByLabel('Message', { exact: true });
    await message.fill('Half a sentence');
    await page.getByRole('button', { name: 'Beside note', exact: true }).click();
    await page.locator('.sidebar .tree-row', { hasText: file }).click();
    await expect(page.getByTestId('chat-expand')).toBeVisible();

    await page.getByTestId('toolbar-stickies').click();
    const stickies = page.getByRole('dialog', { name: 'Stickies' });
    await expect(stickies.getByRole('button', { name: '+ New sticky' })).toBeVisible();
    await expect(page.getByTestId('chat-expand')).toBeVisible();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('stickies.png') });
    // Back closes it and stays here.
    await page.goBack();
    await expect(stickies).toHaveCount(0);
    await expect(message).toHaveValue('Half a sentence');

    // The full board is one click away, and the chat is there again after it.
    await page.getByTestId('toolbar-stickies').click();
    await stickies.getByRole('button', { name: 'Open the full board' }).click();
    const board = page.locator('.stickies-board');
    await expect(board).toBeVisible();
    await expect(stickies).toHaveCount(0);
    await board.locator('.stickies-close').click();
    await expect(board).toHaveCount(0);
    await expect(page.getByTestId('chat-expand')).toBeVisible();
    await expect(message).toHaveValue('Half a sentence');

    if (config.pages?.enabled) {
      await page.locator('.main .toolbar-more-btn').click();
      await page.getByTestId('more-pages').click();
      const pages = page.getByRole('dialog', { name: 'Pages' });
      await expect(pages.getByTestId('pages-panel')).toBeVisible();
      await expect(page.getByTestId('chat-expand')).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('pages.png') });
      await page.keyboard.press('Escape');
      await expect(pages).toHaveCount(0);
      // The full view fills the note's place, not the chat's.
      await page.locator('.main .toolbar-more-btn').click();
      await page.getByTestId('more-pages').click();
      await pages.getByRole('button', { name: 'Open the full Pages view' }).click();
      await expect(page.getByTestId('pages-view')).toBeVisible();
      await expect(pages).toHaveCount(0);
      await expect(page.getByTestId('chat-expand')).toBeVisible();
      await page.getByTestId('pages-view-back').click();
      await expect(page.getByTestId('pages-view')).toHaveCount(0);
    }

    // Outline is used while reading, so it stays beside the note.
    await page.getByTestId('toolbar-outline').click();
    await expect(page.getByTestId('side-panel-title')).toHaveText('Outline');

    await page.setViewportSize({ width: 390, height: 760 });
    await page.locator('.toolbar-more-btn').click();
    await page.locator('.toolbar-more-menu').getByRole('menuitem', { name: 'Stickies' }).click();
    await expect(stickies).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('phone.png') });
    const box = await stickies.boundingBox();
    expect(Math.round(box.y + box.height)).toBe(760);
  } finally {
    for (const path of [chat, file]) await page.request.delete(`/api/note?${q(path)}`, { headers });
  }
});
