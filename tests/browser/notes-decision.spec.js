import { expect, test } from '@playwright/test';

// Real chat, review and file writes. The mobile test separately simulates
// a dropped share request so we can check the retry without a network fault.
test('Discuss a passage, save a decision, then explicitly share its link', async ({ page }) => {
  test.setTimeout(75_000);
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const id = Date.now().toString(36);
  const note = 'Research-' + id + '.md';
  const room = 'Discussion-' + id + '.md';
  const saved = 'Decision-' + id + '.md';
  const title = 'First invite ' + id;
  const passage = '64 teams finished setup but did not invite a teammate.';
  const question = 'Could this be a visibility issue?';
  const decision = '# First invite\n\nTest the invitation prompt after setup.';
  await page.setViewportSize({ width: 1320, height: 840 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const api = (method, endpoint, path, data, extra = '') => page.request.fetch(
    `/api/${endpoint}?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}${extra}`,
    { method, data, headers: { Authorization: 'Bearer ' + token } });
  try {
    expect((await api('POST', 'note', note, '# First invite review\n\n## Where do teams stop?\n\n' + passage + '\n\n## What to check next\n\nCan people find the invite button?')).status()).toBe(201);
    expect((await api('POST', 'chat/convert', room, undefined, '&title=' + encodeURIComponent(title))).status()).toBe(201);
    await page.goto(`/?notesFirst=1#${ns}/${note}`);
    await page.getByTestId('nf-mode').getByRole('button', { name: 'Basic' }).click();
    const editor = page.locator('.editor-textarea');
    await expect(editor).toHaveValue(/64 teams/);
    await editor.evaluate((el, sentence) => {
      el.focus();
      const offset = el.value.indexOf(sentence);
      el.setSelectionRange(offset, offset + sentence.length);
    }, passage);
    await page.getByTestId('nf-selection-discuss').click();
    await page.locator('.chat-list-item').filter({ hasText: title }).click();
    const card = page.getByTestId('nf-quote');
    await expect(card).toContainText(passage);
    await card.getByLabel('Question').fill(question);
    await expect(page.getByTestId('nf-discuss')).toBeEnabled();
    expect(await (await api('GET', 'note', room)).text()).not.toContain(passage);
    await page.getByTestId('nf-discuss').click();
    await expect(page.locator('.chat-bubble').last()).toContainText(question);
    await page.getByTestId('nf-edit').last().click();
    await page.getByLabel('Markdown draft').fill(decision);
    await page.getByTestId('nf-draft').click();
    await page.getByLabel('File name', { exact: true }).fill(saved);
    await page.getByTestId('nf-review').click();
    await expect(page.getByRole('region', { name: 'Decision preview' })).toContainText('Test the invitation prompt');
    await page.getByTestId('nf-save').click();
    await expect(page.getByTestId('nf-share')).toBeVisible();
    const file = await (await api('GET', 'note', saved)).text();
    expect(file).toContain(decision);
    expect(file).toContain(note);
    expect(file).not.toContain(question);
    expect(await (await api('GET', 'note', room)).text()).not.toContain(saved);
    await page.getByTestId('nf-share').click();
    await expect(page.locator('.nf-links').getByText(saved, { exact: true })).toBeVisible();
    const message = page.getByLabel('Message', { exact: true });
    await message.fill('Unfinished reply');
    await page.getByTestId('chat-expand').click();
    await expect(editor).toBeHidden();
    await page.getByRole('button', { name: 'Work', exact: true }).click();
    const work = page.getByRole('complementary', { name: 'Chat work' });
    await expect(work.locator('article')).toContainText(saved);
    await work.getByLabel('Share an outcome').fill('Still considering this');
    await page.locator('.nf-work article .nf-work-note').filter({ hasText: saved }).click();
    await expect(editor).toHaveValue(/Test the invitation prompt/);
    await expect(work).toBeVisible({ timeout: 2500 });
    await expect(work.getByLabel('Share an outcome')).toHaveValue('Still considering this');
    await expect(work.locator('button[aria-current="page"]')).toHaveText(saved);
    const chatTab = page.getByRole('button', { name: 'Chat', exact: true });
    const workTab = page.getByRole('button', { name: 'Work', exact: true });
    await expect(workTab).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: test.info().outputPath('work-note.png') });
    const links = work.getByRole('button', { name: /Links/ });
    await links.click();
    await work.getByRole('button', { name: note, exact: true }).click();
    await expect(editor).toHaveValue(/64 teams/);
    await expect(links).toHaveAttribute('aria-pressed', 'true');
    await expect(work.locator('button[aria-current="page"]')).toHaveText(note);
    await chatTab.click();
    await expect(message).toHaveValue('Unfinished reply');
    await workTab.click();
    await expect(links).toHaveAttribute('aria-pressed', 'true');
    await work.getByRole('button', { name: /Outcomes/ }).click();
    await expect(work.getByLabel('Share an outcome')).toHaveValue('Still considering this');
    await work.getByRole('button', { name: /View message/ }).click();
    await expect(page.locator('.chat-msg:focus')).toContainText(saved);
    await expect(message).toHaveValue('Unfinished reply');
  } finally {
    for (const path of [saved, room, note]) await api('DELETE', 'note', path);
  }
});
