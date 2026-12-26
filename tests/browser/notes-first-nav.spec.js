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
  await page.getByTestId('nf-mode').getByRole('button', { name: 'Basic' }).click();
  const modes = page.getByRole('group', { name: 'Note mode' });
  await expect(modes.getByRole('button')).toHaveText(['Live', 'Basic', 'Preview']);
  await expect(modes.getByRole('button', { name: 'Basic' })).toHaveAttribute('aria-pressed', 'true');
  await modes.getByText('Preview').click();
  await expect(modes.getByText('Preview')).toHaveAttribute('aria-pressed', 'true');
  await modes.getByText('Basic').click();
  const editor = page.locator('.editor-textarea');
  await expect(editor).toBeVisible();
  const theme = page.locator('.toolbar .nf-theme');
  const html = page.locator('html');
  const before = await html.getAttribute('data-theme');
  const target = before === 'dark' ? 'light' : 'dark';
  await expect(theme).toHaveAccessibleName('Switch to ' + target + ' mode');
  await Promise.all([page.waitForResponse(r => r.url().includes('/api/preferences') && r.request().method() === 'PATCH' && r.ok()), theme.click()]);
  await expect(html).toHaveAttribute('data-theme', target);
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', target);
  await Promise.all([page.waitForResponse(r => r.url().includes('/api/preferences') && r.request().method() === 'PATCH' && r.ok()), theme.click()]);
  await expect(html).toHaveAttribute('data-theme', before);
  await modes.getByText('Basic').click();
  await expect(editor).toBeVisible();
  const original = await editor.elementHandle();
  const search = page.locator('.sidebar-search input');
  await search.fill(file);
  await page.getByTestId('nf-chats').click();
  await expect(search).toBeHidden();
  await expect(page.locator('.chat-list')).toHaveCount(1);
  // Chats leaves the note in place: the list is on the left, no screen covers it.
  await expect(editor).toBeVisible();
  const list = page.locator('.chat-list');
  await list.getByRole('button', { name: '+ New', exact: true }).click();
  await expect(list.getByRole('button', { name: 'Create chat' })).toBeVisible();
  await list.getByRole('button', { name: 'Cancel' }).click();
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
  const title = 'Design review ' + room.slice(7, -3);
  const other = new URLSearchParams({ ns, path: room.replace('Review-', 'Plan-'), title: 'Planning ' + room });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const headers = { Authorization: 'Bearer ' + token };
  const params = new URLSearchParams({ ns, path: room, title });
  expect((await page.request.post('/api/chat/convert?' + params, { headers })).status()).toBe(201);
  try {
    expect((await page.request.post('/api/chat/convert?' + other, { headers })).status()).toBe(201);
    // A long conversation must scroll independently of the question box.
    const data = Array.from({ length: 32 }, (_, i) => `- Review point ${i + 1}`).join('\n');
    const reply = { action: 'message', text: 'For @Guide later\n\n' + data };
    expect((await page.request.post('/api/chat/decision?' + params, { headers, data: reply })).ok()).toBe(true);
    await page.route('**/api/agents?*', route => route.fulfill({
      json: { agents: [{ handle: 'Guide', mode: 'openrouter', runnable: true }] },
    }));
    await page.goto(`/?notesFirst=1#${ns}/${file}`);
    await page.getByTestId('nf-mode').getByRole('button', { name: 'Basic' }).click();
    const editor = page.locator('.editor-textarea');
    await expect(editor).toBeVisible();
    await page.locator('.sidebar .tree-row', { hasText: room }).click();
    await expect(page.locator('.chat-room-title h2')).toHaveText(title);
    await expect(editor).toBeHidden();
    await expect(page.locator('.chat-list-item.active')).toContainText(title);
    const message = page.getByLabel('Message', { exact: true });
    await message.fill('Can we try the new layout?');
    const header = page.locator('.chat-room-header');
    const more = header.getByRole('button', { name: 'More chat options' });
    const titleSwitch = header.getByRole('button', { name: 'Switch chat' });
    await expect(titleSwitch).toHaveText(title, { timeout: 2500 });
    await expect(header.getByRole('button', { name: 'Close chat' })).toBeVisible();
    await expect(header.getByRole('button', { name: 'Chat', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const noteShortcut = header.getByRole('button', { name: 'Back to note' });
    await expect(noteShortcut).toContainText(file);
    const tabs = header.getByRole('group', { name: 'Chat view' });
    const shortcutBox = await noteShortcut.boundingBox();
    // A wide header is one row, so the note shortcut sits right of the tabs
    // and never over them.
    const tabsBox = await tabs.boundingBox();
    expect(shortcutBox.x).toBeGreaterThanOrEqual(tabsBox.x + tabsBox.width);
    expect(Math.abs(shortcutBox.y + shortcutBox.height / 2 - (tabsBox.y + tabsBox.height / 2))).toBeLessThan(16);
    const short = await message.boundingBox();
    await message.fill('One\nTwo\nThree\nFour');
    await expect.poll(async () => (await message.boundingBox()).height).toBeGreaterThan(short.height);
    await message.fill('Can we try the new layout?');
    await expect.poll(async () => (await message.boundingBox()).height).toBe(short.height);
    const author = page.locator('button.chat-msg-author').first();
    const bubble = page.locator('.chat-bubble').first();
    const initialTint = await bubble.evaluate(el => getComputedStyle(el).backgroundColor);
    expect(initialTint).not.toBe('rgba(0, 0, 0, 0)');
    await author.click();
    const palette = page.getByRole('dialog', { name: /Color for/ });
    const bounds = await palette.boundingBox();
    expect(Math.abs(bounds.x + bounds.width / 2 - 720)).toBeLessThan(2);
    await palette.locator('.nf-color-options button').first().click();
    await expect(bubble).not.toHaveCSS('background-color', initialTint);
    const color = await author.evaluate(el => getComputedStyle(el).color);
    await message.focus();
    const html = page.locator('html');
    const before = await html.getAttribute('data-theme');
    const target = before === 'dark' ? 'light' : 'dark';
    await more.press('Enter');
    const themeItem = page.getByRole('menuitem', { name: 'Switch to ' + target + ' mode' });
    await expect(themeItem).toBeFocused({ timeout: 2000 });
    await page.keyboard.press('ArrowDown');
    await expect(themeItem).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    for (const mode of [target, before]) {
      await more.click();
      await page.getByRole('menuitem', { name: 'Switch to ' + mode + ' mode' }).click();
      await expect(html).toHaveAttribute('data-theme', mode);
    }
    await page.screenshot({ path: test.info().outputPath('focused.png') });
    const questions = [];
    await page.route('**/api/agents/guide?*', route => {
      const body = route.request().postDataJSON();
      if (body.id) questions.push(body);
      return route.fulfill({ json: { agents: [{ id: 'Guide', name: 'Guide', runner: 'managed', scope: 'Workspace' }] } });
    });
    const addAgent = page.getByRole('button', { name: 'Add agent', exact: true });
    await addAgent.click({ timeout: 3000 });
    const dialog = page.getByRole('dialog', { name: 'Add agent' });
    await expect(dialog.getByRole('button', { name: 'Your session' })).toHaveCount(0);
    await expect(dialog.getByTestId('chat-add-workspace')).toHaveCount(0);
    const agentName = dialog.getByLabel('Agent name');
    await expect(agentName).toBeFocused();
    await agentName.fill('Reviewer');
    await expect(dialog.getByTestId('chat-agent-prompt')).toContainText(room + ' --as Reviewer');
    const copy = dialog.getByRole('button', { name: 'Copy prompt' });
    await expect(copy).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath('add-agent.png') });
    await copy.click();
    await expect(dialog.getByText('Copied!')).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText('Waiting for Reviewer');
    await dialog.locator('.chat-agent-close').click();
    if (config.agents?.enabled) {
      await message.press('End');
      await message.pressSequentially('@Gu');
      await expect(page.getByRole('option', { name: /@Guide/ })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath('agents.png') });
      await message.press('Tab');
      await expect(message).toHaveValue('Can we try the new layout?@Guide ');
      await expect(message).toBeFocused();
      await expect(page.getByTestId('nf-guide-send')).toHaveCount(0);
      await expect(page.getByText('Send posts to the chat.', { exact: false })).toBeVisible();
      await message.fill('@all hello');
      await expect(page.getByText('Send posts to the chat.', { exact: false })).toHaveCount(0);
      await message.fill('Can we try the new layout?');
      await page.getByTestId('nf-ask').click();
      await page.getByRole('option', { name: /@Guide/ }).click();
      await expect(page.getByTestId('nf-guide-send')).toHaveText('Ask Guide');
      await expect(page.getByTestId('nf-guide-send')).toBeInViewport({ ratio: 1 });
      await expect(message).toHaveValue('Can we try the new layout?');
      await page.locator('.nf-buttons').getByText('Cancel').click();
      expect(questions).toEqual([]);
      await expect(page.locator('.chat-bubble').first()).toContainText('@Guide');
      await expect(page.locator('.agent-call-list')).toHaveCount(0);
    }
    const work = page.getByRole('complementary', { name: 'Chat work' });
    const toggleWork = page.getByRole('button', { name: 'Work', exact: true });
    await toggleWork.click();
    await expect(work).toBeVisible();
    await expect(message).toBeVisible();
    const workBox = await work.boundingBox();
    const headerBox = await header.boundingBox();
    expect(Math.abs(headerBox.x + headerBox.width - workBox.x)).toBeLessThan(1);
    expect(workBox.y).toBe(headerBox.y);
    await page.screenshot({ path: test.info().outputPath('wide-work.png') });
    await work.getByLabel('Share an outcome').fill('Approved the layout');
    await work.getByRole('button', { name: 'Post outcome' }).click();
    await expect(work.locator('article')).toContainText('Approved the layout');
    await expect(page.locator('.sidebar .chat-list-item.active')).toContainText('Approved the layout', { timeout: 3000 });
    await page.reload();
    await expect(work.locator('article')).toContainText('Approved the layout');
    await expect(author).toHaveCSS('color', color);
    await expect(message).toHaveValue('Can we try the new layout?');
    await work.getByRole('button', { name: /View message/ }).click();
    await expect(page.locator('.chat-msg:focus')).toContainText('Approved the layout');
    await expect(message).toHaveValue('Can we try the new layout?');
    await page.getByTestId('nf-split').click();
    await page.reload();
    await expect(page.getByTestId('chat-expand')).toBeVisible();
    await expect(message).toHaveValue('Can we try the new layout?');
    await page.getByTestId('nf-mode').getByText('Basic').click();
    await expect(editor).toBeVisible();
    const divider = page.getByRole('separator', { name: 'Resize the side panel' });
    await expect(page.locator('.sidebar .tree-row', { hasText: file })).toBeVisible();
    await page.getByTestId('nf-chats').click();
    const start = Number(await divider.getAttribute('aria-valuenow'));
    await divider.press('ArrowLeft');
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 16));
    const rect = await divider.boundingBox();
    await page.mouse.move(rect.x + 2, rect.y + 80);
    await page.mouse.down();
    await page.mouse.move(rect.x - 38, rect.y + 80, { steps: 5 });
    await page.mouse.up();
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 56));
    // The split is a layout choice, independent of which chat is open.
    const left = page.locator('.sidebar .chat-list');
    await left.locator('.chat-list-item', { hasText: other.get('title') }).click();
    await expect(page.locator('.chat-room-title h2')).toHaveText(other.get('title'));
    await expect(editor).toBeVisible();
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 56));
    await message.fill('Second draft');
    await page.getByTestId('nf-files').click();
    await page.locator('.sidebar .tree-row', { hasText: room }).click();
    await expect(message).toHaveValue('Can we try the new layout?');
    await expect(editor).toBeVisible();
    await expect(left).toBeHidden();
    const switcher = page.getByRole('button', { name: 'Switch chat' });
    await switcher.click();
    const picker = page.getByRole('region', { name: 'Choose a chat' });
    await picker.getByRole('textbox').fill(other.get('title'));
    await expect(picker.locator('.chat-list-item')).toHaveCount(1);
    await page.screenshot({ path: test.info().outputPath('switch.png') });
    await picker.locator('.chat-list-item', { hasText: other.get('title') }).click();
    await expect(message).toHaveValue('Second draft');
    await expect(picker).toBeHidden();
    await expect(editor).toBeVisible();
    await expect(left).toBeHidden();
    await switcher.click();
    await page.keyboard.press('Escape');
    await expect(switcher).toBeFocused();
    await page.getByTestId('nf-chats').click();
    await expect(editor).toBeVisible();
    await left.locator('.chat-list-item', { hasText: title }).click();
    await expect(message).toHaveValue('Can we try the new layout?');
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 56));
    await page.screenshot({ path: test.info().outputPath('split.png') });
    await page.getByTestId('chat-expand').click();
    const list = page.locator('.chat-list');
    await expect(list).toBeVisible();
    await expect(editor).toBeHidden();
    await expect(message).toHaveValue('Can we try the new layout?');
    expect((await message.boundingBox()).width).toBeGreaterThan(900);
    await list.locator('.chat-list-item', { hasText: other.get('title') }).click();
    await expect(page.locator('.chat-room-title h2')).toHaveText(other.get('title'));
    await expect(message).toHaveValue('Second draft');
    await toggleWork.click();
    await expect(work).toContainText('No outcomes yet');
    await toggleWork.click();
    await expect(editor).toBeHidden();
    await list.locator('.chat-list-item', { hasText: title }).click();
    await expect(message).toHaveValue('Can we try the new layout?');
    await page.getByTestId('nf-split').click();
    await expect(list).toBeHidden();
    await expect(divider).toHaveAttribute('aria-valuenow', String(start + 56));
    await page.setViewportSize({ width: 1024, height: 768 });
    await divider.press('Home');
    await expect(addAgent.locator('span')).toBeInViewport({ ratio: 1 });
    await expect(header.getByRole('button', { name: 'Close chat' })).toBeInViewport({ ratio: 1 });
    await expect(header.getByTestId('chat-expand')).toHaveAccessibleName('Expand chat');
    await expect(header.getByRole('button', { name: 'Chat', exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('narrow-header.png') });
    await switcher.click();
    await expect(picker).toBeInViewport({ ratio: 1 });
    await expect(picker.locator('.chat-list-item').first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('narrow-picker.png') });
    await editor.click();
    await expect(picker).toBeHidden();
    const narrow = await page.locator('.nf-room').boundingBox();
    const grip = await divider.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2 - 80, grip.y + grip.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await page.locator('.nf-room').boundingBox()).width).toBe(narrow.width + 80);
    await expect(editor).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId('nf-files').click();
    await expect(list).toBeHidden();
    await page.getByRole('button', { name: 'Expand chat' }).click();
    await expect(list).toBeVisible();
    await expect(editor).toBeHidden();
    await page.locator('.chat-room-header').getByRole('button', { name: 'Back to note' }).click();
    await expect(editor).toBeVisible();
    await page.getByTestId('nf-back').click();
    await expect(message).toHaveValue('Can we try the new layout?');
    await list.locator('.chat-list-item', { hasText: title }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: /Agents/ }).click();
    await expect(agentName).toBeFocused();
    await dialog.locator('.chat-agent-close').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(addAgent.locator('span')).toBeInViewport({ ratio: 1 });
    await expect(header.getByRole('button', { name: 'Back to note' })).toBeInViewport({ ratio: 1 });
    await expect(header.getByRole('button', { name: 'Work', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(header.getByRole('button', { name: 'Back', exact: true })).toBeInViewport({ ratio: 1 });
    await expect(noteShortcut).toHaveText('Note', { useInnerText: true });
    expect((await noteShortcut.boundingBox()).y).toBeLessThan((await tabs.boundingBox()).y);
    await page.screenshot({ path: test.info().outputPath('phone-header.png') });
    await addAgent.click();
    await expect(agentName).toBeFocused();
    await agentName.fill('OnPhone');
    await expect(copy).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: test.info().outputPath('phone-agent.png') });
    await dialog.locator('.chat-agent-close').click();
    await page.locator('.chat-room-header').getByRole('button', { name: 'Back to note' }).click();
    await expect(editor).toBeVisible();
    await expect(page.getByTestId('nf-mode').getByText('Live')).toBeInViewport();
    // Light or dark is in the ⋯ menu on a phone, so the note's name has room.
    await expect(page.locator('.toolbar .nf-theme')).toBeHidden();
    await page.screenshot({ path: test.info().outputPath('phone-note.png') });
    await page.getByTestId('nf-back').click();
    await expect(message).toHaveValue('Can we try the new layout?');
    await expect(dialog).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await header.getByRole('button', { name: 'Close chat' }).click();
    await expect(editor).toBeVisible();
    await page.locator('.toolbar-panel-chats').click();
    await expect(editor).toBeHidden();
    await expect(message).toHaveValue('Can we try the new layout?');
    // The address bar keeps the note URL. Reopen the chat from a fresh page.
    await page.goto('about:blank');
    await page.goto('/?notesFirst=1#!chats/' + ns + '/' + room);
    await expect(page.locator('.chat-room-title h2')).toHaveText(title);
    await toggleWork.click();
    await expect(work.locator('article')).toContainText('Approved the layout');
    page.once('dialog', dialog => dialog.accept());
    await work.getByRole('button', { name: 'Discard' }).click();
    await expect(work).toContainText('No outcomes yet');
  } finally {
    await page.request.delete('/api/note?' + other, { headers });
    await page.request.delete('/api/note?' + params, { headers });
  }
});

test('Live to Basic keeps the insertion point among repeated words and Markdown markers', async ({ page }) => {
  await page.goto('/');
  test.skip(!await page.evaluate(async () => (await (await fetch('/api/config')).json()).notesFirst), 'Requires Notes First');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const data = '---\ntitle: Repeat\n---\n\n## Repeat\n\nRepeat **Repeat** again\n\n- Repeat\n- Repeat\n';
  for (const [selector, prefix] of [['h2', '## '], ['strong', '**'], ['li:last-child p', '- ']]) {
    const path = 'caret-' + Date.now() + '.md';
    const endpoint = '/api/note?' + new URLSearchParams({ ns, path });
    expect((await page.request.post(endpoint, { headers, data })).ok()).toBe(true);
    try {
      await page.goto('/?notesFirst=1#' + ns + '/' + path);
      const modes = page.getByTestId('nf-mode');
      await modes.getByText('Live', { exact: true }).click();
      const target = page.locator('.live-editor-crepe-root .ProseMirror ' + selector).last();
      await target.click();
      await target.evaluate(el => {
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
        window.getSelection().collapse(text, 3);
      });
      await modes.getByText('Basic').click();
      const editor = page.locator('.editor-textarea');
      await expect(editor).toHaveValue(data);
      const offset = data.lastIndexOf(prefix + 'Repeat') + prefix.length + 3;
      expect(await editor.evaluate(el => el.selectionStart)).toBe(offset);
      await page.keyboard.type('X');
      await expect(editor).toHaveValue(data.slice(0, offset) + 'X' + data.slice(offset));
      await page.goto('/');
    } finally {
      await page.request.delete(endpoint, { headers });
    }
  }
});

// Someone reading in Live who never placed a caret: Basic must open where they
// were reading, as it did before the caret was carried over, and must not take
// the keyboard (on a phone that opens the on-screen keyboard).
test('Live to Basic keeps the reading position when no caret was placed', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const path = 'reading-' + Date.now() + '.md';
  const endpoint = '/api/note?' + new URLSearchParams({ ns, path });
  const data = '# Long note\n\n' + Array.from({ length: 300 }, (_, i) => `Paragraph ${i + 1} of the long note.`).join('\n\n') + '\n';
  expect((await page.request.post(endpoint, { headers, data })).ok()).toBe(true);
  try {
    await page.goto('/#' + ns + '/' + path);
    const modes = page.locator('.editor-mode-toggle');
    // Read some way down in Basic. The app remembers that position.
    await modes.getByText('Basic', { exact: true }).click();
    const editor = page.locator('.editor-textarea');
    await expect(editor).toHaveValue(data);
    await page.waitForTimeout(500); // the scroll listener attaches shortly after the mode change
    await editor.evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; });
    const read = await editor.evaluate(el => el.scrollTop);
    expect(read).toBeGreaterThan(200);
    await page.waitForTimeout(500); // and saves after a short pause
    // Look at it in Live without clicking into the text, then come back.
    await modes.getByText('Live', { exact: true }).click();
    await expect(page.locator('.live-editor-crepe-root .ProseMirror')).toContainText('Paragraph 300');
    await modes.getByText('Basic', { exact: true }).click();
    await expect(editor).toHaveValue(data);
    await expect.poll(() => editor.evaluate(el => el.scrollTop), { timeout: 10_000 }).toBeGreaterThan(read - 50);
    expect(await editor.evaluate(el => document.activeElement === el)).toBe(false);
  } finally {
    await page.request.delete(endpoint, { headers });
  }
});

test('Files distinguishes a nested chat from a note and offers the raw source', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const folder = 'Work-' + Date.now();
  const path = folder + '/review.md';
  const params = new URLSearchParams({ ns, path, title: 'Review together' });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  const note = folder + '/Chat.md';
  try {
    expect((await page.request.post('/api/note?' + new URLSearchParams({ ns, path: note }), { headers, data: '# Ordinary note' })).ok()).toBe(true);
    expect((await page.request.post('/api/chat/convert?' + params, { headers })).ok()).toBe(true);
    await page.goto('/?notesFirst=1#' + ns + '/' + note);
    await page.getByTestId('nf-mode').getByText('Basic').click();
    const row = page.locator('.tree-row[data-path="' + path + '"]');
    await expect(row).toBeVisible();
    await expect(row.locator('.tree-chat-badge')).toHaveText('Chat', { timeout: 3000 });
    await expect(page.locator('.tree-row[data-path="' + note + '"] .tree-chat-badge')).toHaveCount(0);
    await expect(row).toHaveAttribute('title', /Open chat/);
    await page.screenshot({ path: test.info().outputPath('chat-row.png') });
    await row.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Open as note' }).click();
    await expect(page.locator('.editor-textarea')).toHaveValue(/mdnest-chat/);
    await expect(page.locator('.chat-room')).toHaveCount(0);
    await row.click();
    await expect(page.locator('.chat-room-title h2')).toHaveText('Review together');
  } finally {
    await page.request.delete('/api/note?' + new URLSearchParams({ ns, path: folder }), { headers });
  }
});


test('Local @ completion keeps the message and never opens an agent question', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const path = 'Mentions-' + Date.now() + '.md';
  const params = new URLSearchParams({ ns, path, title: 'Mentions' });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  expect((await page.request.post('/api/chat/convert?' + params, { headers })).ok()).toBe(true);
  try {
    for (const name of ['Alfa', 'Alpine']) {
      expect((await page.request.post('/api/chat/agents?' + params + '&name=' + name, { headers, data: 'Review' })).ok()).toBe(true);
    }
    const requests = [];
    page.on('request', r => { if (/\/agents\/guide|\/chat\/decision/.test(r.url())) requests.push(r.url()); });
    await page.goto('/?notesFirst=1#!chats/' + ns + '/' + path);
    const message = page.getByLabel('Message', { exact: true });
    await message.fill('Check @noSuchName');
    await expect(page.locator('.nf-mentions, .chat-suggest')).toHaveCount(0);
    await expect(page.getByTestId('nf-message')).toBeEnabled();
    await message.press('Tab');
    await expect(message).not.toBeFocused();
    await message.fill('Check  here');
    await message.press('Home');
    for (let i = 0; i < 6; i++) await message.press('ArrowRight');
    await message.pressSequentially('@al');
    await expect(page.getByRole('option', { name: /@Al/ })).toHaveCount(2);
    await message.press('ArrowDown');
    await message.press('Tab');
    await expect(message).toBeFocused();
    await message.pressSequentially('please');
    await expect(message).toHaveValue('Check @Alpine please here');
    await message.fill('@Al');
    await message.press('Escape');
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(message).toHaveValue('@Al');
    await message.pressSequentially('f');
    await page.getByRole('option', { name: /@Alfa/ }).click();
    await message.pressSequentially('hello');
    await expect(message).toHaveValue('@Alfa hello');
    expect(requests).toEqual([]);
    await message.press('Enter');
    await expect(page.locator('.chat-bubble').last()).toContainText('@Alfa hello');
    await page.getByRole('button', { name: 'Add agent', exact: true }).click();
    await page.getByRole('button', { name: "Edit Alfa's job" }).click();
    await expect(page.getByLabel('Agent name')).toHaveValue('Alfa');
    await expect(page.getByLabel('Job', { exact: true })).toHaveValue('Review');
  } finally {
    await page.request.delete('/api/note?' + params, { headers });
  }
});

test('Opening Agent Den leaves the workspace in place while loading', async ({ page }) => {
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.agents?.enabled, 'Requires Notes First and Agent Den');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  let resume;
  const blocked = new Promise(resolve => { resume = resolve; });
  await page.route('**/Agents-*.js*', async route => {
    await blocked;
    await route.continue();
  });
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  await page.goto('/?notesFirst=1#' + ns + '/' + (process.env.MDNEST_SEED_FILE || 'e2e-seed.md'));
  const den = page.locator('.sidebar .nf-den');
  await expect(den).toBeVisible();
  const sidebar = page.locator('.sidebar');
  const before = await sidebar.boundingBox();
  try {
    await den.click();
    await expect(page.getByText('Loading agents...', { exact: true })).toBeVisible();
    expect(await sidebar.boundingBox()).toEqual(before);
  } finally {
    resume();
  }
  await expect(page.getByRole('dialog', { name: 'Agent Den' })).toBeVisible();
  expect(await sidebar.boundingBox()).toEqual(before);
});

test('A full chat without a note lets me pick one without losing my draft', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
  const path = 'Pick-note-' + Date.now() + '.md';
  const params = new URLSearchParams({ ns, path, title: 'Pick a note' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  expect((await page.request.post('/api/chat/convert?' + params, { headers })).ok()).toBe(true);
  try {
    await page.goto('/?notesFirst=1#!chats/' + ns + '/' + path);
    const message = page.getByLabel('Message', { exact: true });
    await message.fill('Keep this draft');
    const split = page.getByRole('button', { name: 'Beside note', exact: true });
    await expect(split).toHaveAttribute('title', /Pick a note/);
    await split.click();
    await expect(page.getByTestId('nf-files')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.sidebar .tree-row', { hasText: file }).click();
    await expect(page.getByTestId('chat-expand')).toBeVisible();
    await expect(page.getByTestId('nf-mode')).toBeVisible();
    await expect(message).toHaveValue('Keep this draft');
    await page.getByTestId('chat-expand').click();
    await expect(page.getByTestId('nf-chats')).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await page.request.delete('/api/note?' + params, { headers });
  }
});

test('The note bar keeps file actions in the More menu and shows table tools only in a table', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const path = 'Quiet-bar-' + Date.now() + '.md';
  const endpoint = '/api/note?' + new URLSearchParams({ ns, path });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  test.skip(!await page.evaluate(async () => (await (await fetch('/api/config')).json()).notesFirst), 'Requires Notes First');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  const data = 'Plain paragraph\n\n| A | B |\n| --- | --- |\n| one | two |\n';
  expect((await page.request.post(endpoint, { headers, data })).ok()).toBe(true);
  try {
    await page.goto('/?notesFirst=1#' + ns + '/' + path);
    await page.getByTestId('nf-mode').getByText('Live', { exact: true }).click();
    const prose = page.locator('.live-editor-crepe-root .ProseMirror');
    await expect(prose.locator('td').first()).toBeVisible();
    // The bar is the name, the mode and the panels. File actions are one
    // click away in the menu, reachable by keyboard.
    const bar = page.locator('.toolbar');
    await expect(bar.locator('.toolbar-path-base')).toHaveText(path);
    for (const gone of ['.toolbar-path-actions', '.toolbar-inline-reveal', '.toolbar-inline-refresh']) {
      await expect(bar.locator(gone)).toBeHidden();
    }
    const more = bar.getByRole('button', { name: 'More' });
    await more.focus();
    await page.keyboard.press('Enter');
    const menu = bar.getByRole('menu');
    for (const name of ['Show in tree', 'Reload note', 'Rename', 'Delete']) {
      await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
    }
    await page.keyboard.press('Tab');
    await expect(menu.getByRole('menuitem', { name: 'Show in tree' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    // Row and column tools follow the caret into a table and leave with it.
    const tools = page.getByTestId('live-toolbar-table');
    await prose.locator('p', { hasText: 'Plain paragraph' }).click();
    await expect(tools).toHaveCount(0);
    await prose.locator('td', { hasText: 'one' }).click();
    await expect(tools).toBeVisible();
    const rows = await prose.locator('tr').count();
    await tools.getByTitle('Add row').click();
    await expect(prose.locator('tr')).toHaveCount(rows + 1);
    await expect(tools).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('bar-table.png') });
    await prose.locator('p', { hasText: 'Plain paragraph' }).click();
    await expect(tools).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('bar.png') });
    // Let the added row save before the note goes away.
    await page.goto('/');
  } finally {
    await page.request.delete(endpoint, { headers });
  }
});

test('The chat picker shows a file path only when two chats share a title', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const stamp = Date.now().toString(36);
  const chats = [
    new URLSearchParams({ ns, path: 'Solo-' + stamp + '.md', title: 'Solo ' + stamp }),
    new URLSearchParams({ ns, path: 'Twin-a-' + stamp + '.md', title: 'Twin ' + stamp }),
    new URLSearchParams({ ns, path: 'Twin-b-' + stamp + '.md', title: 'Twin ' + stamp }),
  ];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  try {
    for (const c of chats) expect((await page.request.post('/api/chat/convert?' + c, { headers })).status()).toBe(201);
    expect((await page.request.post('/api/chat/decision?' + chats[0], { headers, data: { action: 'message', text: 'A message with a background' } })).ok()).toBe(true);
    await page.goto('/?notesFirst=1#!chats/' + ns + '/' + chats[0].get('path'));
    // With room to spare the header is one row: title, tabs, buttons.
    const header = page.locator('.chat-room-header');
    const tops = [];
    for (const part of [header.getByRole('button', { name: 'Switch chat' }), header.getByRole('group', { name: 'Chat view' }), header.getByTestId('chat-agents-toggle'), header.getByRole('button', { name: 'Close chat' })]) {
      const box = await part.boundingBox();
      tops.push(box.y + box.height / 2);
    }
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(16);
    expect((await header.boundingBox()).height).toBeLessThan(64);
    // Whatever has focus in the header right after the chat opens shows no box.
    expect(await page.evaluate(() => {
      const el = document.activeElement;
      return el && el.closest('.chat-room-header') ? getComputedStyle(el).outlineStyle : 'not in the header';
    })).toBe('none');
    await header.getByRole('button', { name: 'Chat', exact: true }).focus();
    await page.screenshot({ path: test.info().outputPath('header.png') });
    await page.getByRole('button', { name: 'Switch chat' }).click();
    const picker = page.getByRole('region', { name: 'Choose a chat' });
    const filter = picker.getByRole('textbox');
    await filter.fill('Solo ' + stamp);
    await expect(picker.locator('.chat-list-item')).toHaveCount(1);
    await expect(picker.locator('.chat-list-path')).toHaveCount(0);
    await filter.fill('Twin ' + stamp);
    await expect(picker.locator('.chat-list-item')).toHaveCount(2);
    await expect(picker.locator('.chat-list-path')).toHaveText([chats[1].get('path'), chats[2].get('path')], { ignoreCase: true });
    await page.screenshot({ path: test.info().outputPath('picker.png') });
    await page.keyboard.press('Escape');
    // Colorful or plain message backgrounds is a choice, kept in this browser.
    const bubble = page.locator('.chat-msg .chat-bubble').first();
    const background = () => bubble.evaluate(el => getComputedStyle(el).backgroundColor);
    const colorful = await background();
    const more = page.getByRole('button', { name: 'More chat options' });
    await more.click();
    await page.getByRole('menuitem', { name: 'Plain message backgrounds' }).click();
    await expect.poll(background).not.toBe(colorful);
    const plain = await background();
    await page.reload();
    await expect(bubble).toBeVisible();
    expect(await background()).toBe(plain);
    await page.screenshot({ path: test.info().outputPath('plain.png') });
    await more.click();
    await page.getByRole('menuitem', { name: 'Colorful message backgrounds' }).click();
    await expect.poll(background).toBe(colorful);
  } finally {
    for (const c of chats) await page.request.delete('/api/note?' + c, { headers });
  }
});

test('A chat beside a note comes back beside it after Stickies took the panel', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
  const path = 'Beside-again-' + Date.now() + '.md';
  const params = new URLSearchParams({ ns, path, title: 'Beside again' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  expect((await page.request.post('/api/chat/convert?' + params, { headers })).ok()).toBe(true);
  try {
    await page.goto('/?notesFirst=1#!chats/' + ns + '/' + path);
    const message = page.getByLabel('Message', { exact: true });
    await message.fill('Still here');
    await page.getByRole('button', { name: 'Beside note', exact: true }).click();
    await page.locator('.sidebar .tree-row', { hasText: file }).click();
    await expect(page.getByTestId('chat-expand')).toBeVisible();
    await page.getByTestId('toolbar-stickies').click();
    await expect(page.getByTestId('chat-expand')).toHaveCount(0);
    await page.getByTestId('toolbar-chats').click();
    // Same layout as before: the note, Files on the left, the chat beside it.
    await expect(page.getByTestId('chat-expand')).toBeVisible();
    await expect(page.getByTestId('nf-mode')).toBeVisible();
    await expect(page.getByTestId('nf-files')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.sidebar .tree-row', { hasText: file })).toBeVisible();
    // Beside a note the chat header is still one row, with nothing cut off.
    const sideHeader = page.locator('.chat-room-header');
    expect((await sideHeader.boundingBox()).height).toBeLessThan(64);
    expect(await sideHeader.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(sideHeader.getByRole('button', { name: 'Close chat' })).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.chat-room-header').getByTestId('chat-agents-toggle')).toBeVisible();
    // The note keeps its room the moment the chat is back, with no squeeze.
    expect((await page.locator('.main').boundingBox()).width).toBeGreaterThan(400);
    await page.screenshot({ path: test.info().outputPath('beside-again.png') });
  } finally {
    await page.request.delete('/api/note?' + params, { headers });
  }
});

// The reported bug: with the task board open, pick Chats and open a chat. A
// reload showed the board again instead of the chat.
test('A chat opened over the task board is still open after a reload', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
  const room = 'BoardRoom-' + Date.now().toString(36) + '.md';
  const title = 'Board room ' + room.slice(10, -3);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat || !config.taskBoard, 'Requires Notes First, chat and the task board');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const headers = { Authorization: 'Bearer ' + token };
  const params = new URLSearchParams({ ns, path: room, title });
  expect((await page.request.post('/api/chat/convert?' + params, { headers })).status()).toBe(201);
  try {
    await page.goto(`/?notesFirst=1#${ns}/${file}`);
    await expect(page.locator('.toolbar-path')).toContainText(file, { timeout: 20_000 });
    await page.locator('.toolbar-view-board').click();
    await expect(page.locator('.tb-panel')).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('nf-chats').click();
    await page.locator('.chat-list-item', { hasText: title }).click();
    const heading = page.locator('.chat-room-title h2');
    await expect(heading).toHaveText(title);
    await expect(page.locator('.tb-panel')).toBeHidden();
    await page.reload();
    await expect(heading).toHaveText(title, { timeout: 20_000 });
    await expect(page.locator('.tb-panel')).toBeHidden();
    // Closing the chat still lands on the board it was opened over.
    await page.locator('.chat-room-header').getByRole('button', { name: 'Close chat' }).click();
    await expect(page.locator('.tb-panel')).toBeVisible({ timeout: 30_000 });
  } finally {
    await page.request.delete('/api/note?' + params, { headers });
  }
});

test('The chat stays beside the main area when the task board opens, and can be put beside the board', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
  const room = 'BesideBoard-' + Date.now().toString(36) + '.md';
  const title = 'Beside board ' + room.slice(12, -3);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat || !config.taskBoard, 'Requires Notes First, chat and the task board');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const headers = { Authorization: 'Bearer ' + token };
  const params = new URLSearchParams({ ns, path: room, title });
  expect((await page.request.post('/api/chat/convert?' + params, { headers })).status()).toBe(201);
  const board = page.locator('.tb-panel');
  const chat = page.locator('.nf-room');
  const heading = page.locator('.chat-room-title h2');
  try {
    await page.goto(`/?notesFirst=1#${ns}/${file}`);
    await expect(page.locator('.toolbar-path')).toContainText(file, { timeout: 20_000 });
    await page.getByTestId('nf-chats').click();
    await page.locator('.chat-list-item', { hasText: title }).click();
    await page.getByRole('button', { name: 'Beside note', exact: true }).click();
    await expect(chat).toHaveClass(/nf-split/);

    // Opening the board swaps the note for the board. The chat stays where it was put.
    await page.locator('.toolbar-view-board').click();
    await expect(board).toBeVisible({ timeout: 30_000 });
    await expect(chat).toHaveClass(/nf-split/);
    await expect(heading).toHaveText(title);

    // Full size and back, with the board underneath: the button is always there.
    await page.getByTestId('chat-expand').click();
    await expect(chat).toHaveClass(/nf-focus/);
    await expect(board).toBeHidden();
    await page.getByRole('button', { name: 'Beside board', exact: true }).click();
    await expect(chat).toHaveClass(/nf-split/);
    await expect(board).toBeVisible();

    // Picking another chat from the list keeps the layout.
    await page.getByTestId('nf-chats').click();
    await page.locator('.chat-list-item', { hasText: title }).click();
    await expect(chat).toHaveClass(/nf-split/);
    await expect(board).toBeVisible();

    await page.reload();
    await expect(heading).toHaveText(title, { timeout: 20_000 });
    await expect(chat).toHaveClass(/nf-split/);
    await expect(board).toBeVisible({ timeout: 30_000 });

    await page.locator('.chat-room-header').getByRole('button', { name: 'Close chat' }).click();
    await expect(chat).toHaveCount(0);
    await expect(board).toBeVisible();
  } finally {
    await page.request.delete('/api/note?' + params, { headers });
  }
});
