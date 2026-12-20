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
  await page.waitForFunction(() => localStorage.getItem('mdnest_token'));
  await page.goto(`/?notesFirst=1#!chats/${ns}/${path}`);
  const toggle = page.getByRole('button', { name: 'Work', exact: true });
  await toggle.click();
  await expect(page.locator('.nf-work.overlay')).toBeVisible();
  await page.getByRole('button', { name: /Links 0/ }).click();
  await expect(page.locator('.nf-work')).toContainText('No references yet');
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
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
  expect(actions).toEqual(['draft', 'review', 'save', 'share', 'share']);
});
