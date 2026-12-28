// A person's own agents under Add agent (T-198), against the real server.
import { expect, test } from '@playwright/test';

test('A saved agent is there in another chat, in my order, and a hidden one is not', async ({ page }) => {
  const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
  const stamp = Date.now().toString(36);
  const paths = [`Agents-${stamp}-a.md`, `Agents-${stamp}-b.md`];
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/?notesFirst=1');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const headers = { Authorization: 'Bearer ' + token };
  const note = (path) => `ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`;
  const before = await (await page.request.get('/api/preferences?with=saved_agents', { headers })).json();
  // This test replaces the list, so it must not run against a real account.
  test.skip(!!before.saved_agents && before.saved_agents !== '[]', 'This account has saved agents');
  const open = async (path) => {
    await page.goto(`/?notesFirst=1#!chats/${ns}/${path}`);
    await page.reload();
    await page.getByRole('button', { name: 'Add agent', exact: true }).click();
    return page.getByRole('dialog', { name: 'Add agent' });
  };
  try {
    for (const path of paths) expect((await page.request.post(`/api/chat/convert?${note(path)}&title=Menu`, { headers })).status()).toBe(201);

    let dialog = await open(paths[0]);
    const rows = dialog.getByTestId('saved-agents').locator('li');
    await expect(rows).toHaveCount(12);
    await page.screenshot({ path: test.info().outputPath('list.png') });
    // A changed built-in one becomes an own copy.
    await dialog.getByRole('button', { name: 'Use Reviewer', exact: true }).click();
    await expect(dialog.getByLabel('Agent name')).toHaveValue('reviewer');
    await expect(dialog.getByTestId('chat-agent-prompt')).toContainText('--as reviewer');
    await dialog.getByLabel('Agent name').fill('menu-checker');
    await dialog.getByText('Job (optional)').click();
    await dialog.getByLabel('Job', { exact: true }).fill('Check every dish for its allergens.');
    await dialog.getByRole('button', { name: 'Save to my agents' }).click();
    await expect(dialog.getByRole('button', { name: /my agents$/ })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('form.png') });
    await dialog.getByRole('button', { name: 'Back to agents' }).click();
    await expect(rows).toHaveCount(13);
    await expect(rows.first()).toContainText('menu-checker');

    await dialog.getByRole('button', { name: 'Arrange' }).click();
    await dialog.getByRole('button', { name: 'Move menu-checker down' }).click();
    await dialog.getByRole('button', { name: 'Move menu-checker down' }).click();
    await dialog.getByRole('button', { name: 'Hide Writer', exact: true }).click();
    await rows.filter({ hasText: 'Helper' }).dragTo(rows.first());
    await page.screenshot({ path: test.info().outputPath('arrange.png') });
    const names = ['helper', 'coordinator', 'researcher', 'menu-checker', 'reviewer'];
    const order = () => rows.evaluateAll((els) => els.slice(0, 5).map((el) => el.dataset.name));
    await expect.poll(order).toEqual(names);
    await expect.poll(async () => (await (await page.request.get('/api/preferences?with=saved_agents', { headers })).json()).saved_agents || '').toMatch(/^\[\{"id":"helper"/);

    dialog = await open(paths[1]);
    await expect.poll(order).toEqual(names);
    await expect(rows).toHaveCount(12);
    await dialog.getByRole('button', { name: 'Show hidden (1)' }).click();
    await expect(rows).toHaveCount(13);
    await dialog.getByRole('button', { name: 'Use menu-checker' }).click();
    await expect(dialog.getByTestId('chat-agent-prompt')).toContainText('Your job: Check every dish for its allergens.');
    await dialog.getByRole('button', { name: 'Back to agents' }).click();

    await page.setViewportSize({ width: 390, height: 760 });
    await dialog.getByRole('button', { name: 'Arrange' }).click();
    await page.screenshot({ path: test.info().outputPath('phone.png') });
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await dialog.getByRole('button', { name: 'Delete menu-checker' }).click();
    await dialog.getByRole('button', { name: 'Really delete menu-checker' }).click();
    await expect(rows).toHaveCount(11); // the hidden one is not shown
  } finally {
    await page.waitForTimeout(500);
    await page.request.patch('/api/preferences', { headers, data: { saved_agents: '[]' } });
    for (const path of paths) await page.request.delete(`/api/note?${note(path)}`, { headers });
  }
});
