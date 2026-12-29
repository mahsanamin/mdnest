// Exercise the production chat route on a phone. Keep all room writes in
// memory, including a simulated failed link post after a successful save.
import { expect, test } from '@playwright/test';

test('Notes First keeps creation and link sharing separate on mobile', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const path = 'room-test.md';
  const actions = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/config', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), notesFirst: true, chat: true } });
  });
  await page.route('**/api/chat?*', async route => {
    if (new URL(route.request().url()).searchParams.get('path') !== path) return route.continue();
    await route.fulfill({ json: { title: 'Test room', count: 0, messages: [], canPost: true } });
  });
  await page.route('**/api/chat/decision?*', async route => {
    const { action, destination } = route.request().postDataJSON();
    actions.push(action);
    if (action === 'share' && actions.length === 4) {
      return route.fulfill({ status: 409, json: { error: 'Posting failed' } });
    }
    await route.fulfill({ json: { token: action, audience: 'Room members', path: destination } });
  });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  await page.goto(`/?notesFirst=1#!chats/${ns}/${path}`);
  const toggle = page.getByRole('button', { name: 'Work', exact: true });
  await toggle.click();
  await expect(page.getByRole('dialog', { name: 'Work' })).toBeVisible();
  await page.getByRole('button', { name: /Inputs 0/ }).click();
  await expect(page.locator('.nf-work')).toContainText('No inputs yet');
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await page.getByLabel('Message', { exact: true }).fill('# Decision');
  await page.getByRole('button', { name: 'New draft' }).click();
  await page.getByLabel('Markdown draft').fill('# Decision');
  await page.getByTestId('nf-draft').click();
  await page.getByLabel('File name', { exact: true }).fill('result.md');
  await page.getByTestId('nf-review').click();
  await expect(page.locator('.nf-decision')).toContainText('Room members');
  await page.getByTestId('nf-save').click();
  await expect(page.getByTestId('nf-share')).toBeVisible();
  expect(actions).toEqual(['draft', 'review', 'save']);
  await page.getByTestId('nf-share').click();
  await expect(page.locator('.nf-decision')).toContainText('Posting failed');
  await page.getByTestId('nf-share').click();
  await expect(page.getByTestId('nf-message')).toBeVisible();
  await expect(page.getByLabel('Message', { exact: true })).toHaveValue('');
  expect(actions).toEqual(['draft', 'review', 'save', 'share', 'share']);
});

test('Work links keep their place through a phone note visit and a failed open', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
  const path = 'work-phone.md';
  const messages = [file, ...Array.from({ length: 13 }, (_, i) => 'missing-' + i + '.md')].map((name, i) =>
    ({ n: i + 1, text: '[[' + name + ']]', author: 'Writer' }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/chat?*', async route => {
    if (new URL(route.request().url()).searchParams.get('path') !== path) return route.continue();
    await route.fulfill({ json: { title: 'Review notes', count: messages.length, messages, canPost: true } });
  });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  await page.goto('/?notesFirst=1#!chats/' + ns + '/' + path);
  await page.getByRole('button', { name: 'Work', exact: true }).click();
  const work = page.getByRole('dialog', { name: 'Work' });
  await work.getByRole('button', { name: /Outcomes/ }).click();
  await work.getByLabel('Share an outcome').fill('Hold this thought');
  const links = work.getByRole('button', { name: /Inputs 14/ });
  await links.click();
  // Four link rows fit under the goal on a phone, with the source of each.
  await expect(work.locator('article').nth(3)).toBeInViewport({ ratio: 1 });
  const missing = work.getByRole('button', { name: 'missing-12.md' });
  await Promise.all([page.waitForResponse(r => r.url().includes('note?') && r.url().includes('missing-12.md')), missing.click()]);
  await expect(work).toBeVisible({ timeout: 2000 });
  await expect(work.getByRole('alert')).toContainText('missing-12.md');
  const source = work.getByRole('button', { name: file, exact: true });
  await source.scrollIntoViewIfNeeded();
  await expect(source).toBeInViewport();
  await source.click();
  const back = page.getByTestId('nf-back');
  await expect(back).toContainText('Back to Work');
  await back.click();
  await expect(links).toHaveAttribute('aria-pressed', 'true');
  await expect(source).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('phone-work.png') });
  // Work covers the chat, so it is closed first. It reopens where it was.
  await work.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Back to note' }).click();
  await back.click();
  await page.getByRole('button', { name: 'Work', exact: true }).click();
  await expect(links).toHaveAttribute('aria-pressed', 'true');
  await expect(source).toBeInViewport();
  await work.getByRole('button', { name: /Outcomes/ }).click();
  await expect(work.getByLabel('Share an outcome')).toHaveValue('Hold this thought');
});
