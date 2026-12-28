// The goal of a chat and its "where things stand" text (T-193), against the
// real server: they last over a reload and add nothing to the conversation.
import { expect, test } from '@playwright/test';

test('Goal and where things stand are saved with the chat', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const path = 'Goal-' + Date.now().toString(36) + '.md';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const api = (method, endpoint, extra = '', data = undefined) => page.request.fetch(
    `/api/${endpoint}?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}${extra}`,
    { method, data, headers: { Authorization: 'Bearer ' + token } });
  try {
    expect((await api('POST', 'chat/convert', '&title=Menu')).status()).toBe(201);
    expect((await api('POST', 'chat', '&as=Mina', 'Hello')).status()).toBe(201);
    await page.goto(`/?notesFirst=1#!chats/${ns}/${path}`);
    await expect(page.locator('.chat-bubble')).toHaveCount(1);
    await expect(page.getByTestId('nf-goal')).toHaveCount(0);

    const work = page.getByRole('dialog', { name: 'Work' });
    const button = page.getByRole('button', { name: 'Work', exact: true });
    await button.click();
    await work.getByRole('button', { name: 'Write goal' }).click();
    await work.getByLabel('Goal', { exact: true }).last().fill('Agree the autumn menu');
    // Closing Work keeps the unfinished text.
    await page.keyboard.press('Escape');
    await button.click();
    await expect(work.getByRole('textbox', { name: 'Goal' })).toHaveValue('Agree the autumn menu');
    await work.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(work.getByRole('button', { name: 'Edit goal' })).toBeVisible();

    await work.getByRole('button', { name: 'Write where things stand' }).click();
    const text = work.getByRole('textbox', { name: 'Where things stand' });
    await text.fill('Soups are agreed.\nCards are next.');
    // An agent saves its own text first: nothing is overwritten unseen.
    expect((await api('POST', 'chat/work', '&set=now&as=coda', 'coda was here')).ok()).toBe(true);
    await work.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(work.getByRole('alert')).toContainText('coda was here');
    await expect(text).toHaveValue('Soups are agreed.\nCards are next.');
    await page.screenshot({ path: test.info().outputPath('goal-conflict.png') });
    await work.getByRole('button', { name: 'Replace it' }).click();
    await expect(work.getByText('Cards are next.')).toBeVisible();
    await expect(work).toContainText('0 messages since');
    await page.screenshot({ path: test.info().outputPath('goal-now.png') });
    await page.keyboard.press('Escape');

    await page.reload();
    await expect(page.getByTestId('nf-goal')).toContainText('Agree the autumn menu');
    await expect(page.locator('.chat-bubble')).toHaveCount(1);
    await page.screenshot({ path: test.info().outputPath('goal-line.png') });
    await page.getByTestId('nf-goal').click();
    await expect(work).toContainText('Soups are agreed.');
  } finally {
    await api('DELETE', 'note');
  }
});
