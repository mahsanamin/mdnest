// The Comments panel next to the rest of the screen: Escape closes it without
// losing typed text, and the ⋯ menu opens above it on a phone. Comments need
// team setup, so this runs on tests/e2e-collab-multi.sh.
import { expect, test } from '@playwright/test';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
let file;

const note = (page, method, body) => page.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
}, [method, `/api/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(file)}`, body]);

test.beforeEach(async ({ page }) => {
  file = '';
  await page.goto('/');
  test.skip(!(await page.evaluate(async () => (await (await fetch('/api/config')).json()).liveCollab)), 'needs a team setup');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  file = `comments-panel-${Date.now()}.md`;
  await note(page, 'POST', '');
  await note(page, 'PUT', '# Comments\n');
  await page.goto(`/#${ns}/${file}`);
  await expect(page.locator('.toolbar-path-base')).toHaveText(file);
});

test.afterEach(async ({ page }) => {
  if (file) await note(page, 'DELETE');
});

test('Escape closes the panel, but not while it holds a typed comment', async ({ page }) => {
  const panel = page.locator('.comment-sidebar');
  await page.locator('.toolbar-comments').click();
  await expect(panel).toBeVisible();
  const box = panel.getByPlaceholder('Add a general comment...');
  await box.fill('Half a thought');
  await box.press('Escape');
  await expect(box).toHaveValue('Half a thought');

  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(panel.locator('.comment-body')).toHaveText('Half a thought');
  // Escape in a reply box closes the box, the next one closes the panel.
  await panel.getByRole('button', { name: 'Reply' }).click();
  await panel.getByPlaceholder('Reply...').press('Escape');
  await expect(panel.getByPlaceholder('Reply...')).toHaveCount(0);
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);

  await page.locator('.toolbar-comments').click();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(panel).toHaveCount(0);
});

test('deleting a comment asks first, and says that its replies go too (T-091)', async ({ page }) => {
  const panel = page.locator('.comment-sidebar');
  await page.locator('.toolbar-comments').click();
  await panel.getByPlaceholder('Add a general comment...').fill('Is the venue booked?');
  await panel.getByRole('button', { name: 'Comment', exact: true }).click();
  await panel.getByRole('button', { name: 'Reply' }).click();
  await panel.getByPlaceholder('Reply...').fill('Yes, since Monday');
  await panel.getByRole('button', { name: 'Send' }).click();
  await expect(panel.locator('.comment-body')).toHaveCount(2);

  const remove = panel.locator('.comment-item > .comment-actions').getByRole('button', { name: 'Delete' });
  const dialog = page.getByRole('dialog', { name: 'Delete this comment?' });
  await remove.click();
  await expect(dialog).toContainText('Is the venue booked?');
  await expect(dialog).toContainText('The reply to it goes too.');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(panel.locator('.comment-body')).toHaveCount(2);

  await remove.click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(panel.locator('.comment-body')).toHaveCount(0);
});

test('Comments and Stickies are never open side by side', async ({ page }) => {
  const comments = page.locator('.comment-sidebar');
  const stickies = page.locator('.stickies-panel');
  await page.getByTestId('toolbar-stickies').click();
  await expect(stickies).toBeVisible();

  await page.locator('.toolbar-comments').click();
  await expect(comments).toBeVisible();
  await expect(stickies).toHaveCount(0);

  await page.getByTestId('toolbar-stickies').click();
  await expect(stickies).toBeVisible();
  await expect(comments).toHaveCount(0);
});

test('on a phone the ⋯ menu opens above the panel', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.toolbar-comments').click();
  const panel = page.locator('.comment-sidebar');
  await expect(panel).toBeVisible();
  await page.locator('.toolbar-more-btn').click();
  const settings = page.locator('.toolbar-more-settings');
  await expect(settings).toBeVisible();
  // What a tap in the middle of the entry would hit.
  expect(await settings.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
  await page.screenshot({ path: test.info().outputPath('menu.png') });
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  await expect(panel).toBeVisible();
});
