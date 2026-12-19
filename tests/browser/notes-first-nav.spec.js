import { test, expect } from '@playwright/test';

test('Notes First preserves the file filter and editor when switching tabs', async ({ page }) => {
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
  await page.goto(`/?notesFirst=1#${ns}/${file}`);
  await page.getByTestId('nf-mode').selectOption('basic');
  const editor = page.locator('.editor-textarea');
  await expect(editor).toBeVisible();
  const original = await editor.elementHandle();
  const search = page.locator('.sidebar-search input');
  await search.fill(file);
  await page.getByTestId('nf-chats').click();
  await expect(search).toBeHidden();
  await expect(page.locator('.chat-list')).toHaveCount(1);
  const home = page.getByRole('region', { name: 'Workspace chats' });
  await home.getByRole('button', { name: '+ New chat' }).click();
  await expect(home.getByRole('button', { name: 'Create chat' })).toBeVisible();
  await home.getByRole('button', { name: 'Cancel' }).click();
  await page.getByTestId('nf-files').click();
  await expect(search).toHaveValue(file);
  expect(await original.evaluate(node => node.isConnected)).toBe(true);
  await editor.selectText();
  await page.getByTestId('nf-selection-discuss').click();
  await expect(page.locator('.chat-list')).toContainText('Discuss a passage');
});

test('Opening a chat from Files focuses the room and keeps drafts across layouts', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
  const room = 'Review-' + Date.now().toString(36) + '.md';
  const title = 'Design review';
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await page.waitForFunction(() => localStorage.getItem('mdnest_token'));
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const headers = { Authorization: 'Bearer ' + token };
  const params = new URLSearchParams({ ns, path: room, title });
  expect((await page.request.post('/api/chat/convert?' + params, { headers })).status()).toBe(201);
  try {
    // A long conversation must scroll independently of the question box.
    const data = Array.from({ length: 32 }, (_, i) => `- Review point ${i + 1}`).join('\n');
    const reply = { action: 'message', text: 'For @Guide later\n\n' + data };
    expect((await page.request.post('/api/chat/decision?' + params, { headers, data: reply })).ok()).toBe(true);
    await page.route('**/api/agents?*', route => route.fulfill({
      json: { agents: [{ handle: 'Guide', mode: 'openrouter', runnable: true }] },
    }));
    await page.goto(`/?notesFirst=1#${ns}/${file}`);
    await page.getByTestId('nf-mode').selectOption('basic');
    const editor = page.locator('.editor-textarea');
    await expect(editor).toBeVisible();
    await page.locator('.sidebar .tree-row', { hasText: room }).click();
    await expect(page.locator('.chat-room-title h2')).toHaveText(title);
    await expect(editor).toBeHidden();
    await expect(page.locator('.chat-list-item.active')).toContainText(title);
    const message = page.getByLabel('Message', { exact: true });
    await message.fill('Can we try the new layout?');
    await page.screenshot({ path: test.info().outputPath('focused.png') });
    const questions = [];
    await page.route('**/api/agents/guide?*', route => {
      const body = route.request().postDataJSON();
      if (body.id) questions.push(body);
      return route.fulfill({ json: { agents: [{ id: 'Guide', name: 'Guide', runner: 'managed', scope: 'Workspace' }] } });
    });
    await page.getByTestId('chat-agents-toggle').click();
    await page.getByRole('button', { name: 'Your session', exact: true }).click();
    await expect(page.getByTestId('chat-job-presets')).toBeVisible();
    if (config.agents?.enabled) {
      await page.getByRole('button', { name: 'Back to agents' }).click();
      await expect(page.getByRole('button', { name: 'Ask Guide', exact: true })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('agents.png') });
      await page.getByRole('button', { name: 'Ask Guide', exact: true }).click();
      await expect(page.getByTestId('nf-guide-send')).toHaveText('Ask Guide');
      await expect(page.getByTestId('nf-guide-send')).toBeInViewport({ ratio: 1 });
      await expect(message).toHaveValue('Can we try the new layout?');
      await page.locator('.nf-buttons').getByText('Cancel').click();
      expect(questions).toEqual([]);
      await expect(page.locator('.chat-bubble').first()).toContainText('@Guide');
      await expect(page.locator('.agent-call-list')).toHaveCount(0);
    } else await page.locator('.chat-agent-close').click();
    await page.getByTestId('nf-split').click();
    await expect(editor).toBeVisible();
    const divider = page.getByRole('separator', { name: 'Resize the side panel' });
    const start = Number(await divider.getAttribute('aria-valuenow'));
    await divider.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 16));
    const rect = await divider.boundingBox();
    await page.mouse.move(rect.x + 2, rect.y + 80);
    await page.mouse.down();
    await page.mouse.move(rect.x - 38, rect.y + 80, { steps: 5 });
    await page.mouse.up();
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 56));
    await page.screenshot({ path: test.info().outputPath('split.png') });
    await page.getByTestId('chat-expand').click();
    await expect(page.locator('.sidebar')).toBeHidden();
    await expect(editor).toBeHidden();
    await expect(message).toHaveValue('Can we try the new layout?');
    await page.getByTestId('nf-restore').click();
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 56));
    await page.getByRole('button', { name: 'Close chat' }).click();
    await expect(editor).toBeVisible();
    await page.locator('.toolbar-panel-chats').click();
    await expect(editor).toBeHidden();
    await expect(message).toHaveValue('Can we try the new layout?');
  } finally {
    await page.request.delete('/api/note?' + params, { headers });
  }
});
