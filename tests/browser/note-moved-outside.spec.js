// The open note gets a new name without the live "it moved" message: live
// collaboration is off, or the rename was made on the disk or by git sync
// (T-160). A reader is taken along when the server knows where the note went,
// and is told it moved or was deleted when the server cannot know.
//
// Runs in both harnesses. The git cases are in backend/handlers/moved_test.go.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { serverHas } from './server-config.js';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const NOTES_DIR = process.env.MDNEST_NOTES_DIR || '';
const NS = 'testing_workspace';
const GONE = '[data-testid=missing-note-banner]';

async function setup(page, request, dir) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const call = (method, url, data) => request.fetch(`/api${url}`, { method, data, headers: { Authorization: `Bearer ${token}` } });
  const note = (file) => `/note?ns=${NS}&path=${encodeURIComponent(file)}`;
  expect((await call('POST', note(`${dir}/before.md`), `# Note\n\nwords of ${dir}\n`)).status()).toBe(201);
  await page.evaluate((h) => { window.location.hash = h; }, `#${NS}/${dir}/before.md`);
  await expect(page.locator('.toolbar-path-base')).toHaveText('before.md', { timeout: 20_000 });
  await expect(page.locator('.editor-wrapper .ProseMirror')).toContainText(`words of ${dir}`, { timeout: 20_000 });
  return { call, remove: () => call('DELETE', note(dir)) };
}
const hash = (page) => page.evaluate(() => decodeURIComponent(window.location.hash));

test('a rename in the app takes a reader along without the live message', async ({ page, request }) => {
  test.setTimeout(60_000);
  const dir = `e2e-moved-${Date.now()}`;
  const s = await setup(page, request, dir);
  try {
    expect((await s.call('POST', `/move?ns=${NS}&from=${dir}/before.md&to=${dir}/after.md`)).status()).toBe(200);
    await expect.poll(() => hash(page), { timeout: 20_000 }).toBe(`#${NS}/${dir}/after.md`);
    await expect(page.locator('.editor-wrapper .ProseMirror')).toContainText(`words of ${dir}`);
    await expect(page.locator(GONE)).toHaveCount(0);
  } finally {
    await s.remove();
  }
});

test('a rename on the disk with no history: the reader is told it cannot be followed', async ({ page, request }) => {
  test.skip(!NOTES_DIR, 'needs the notes folder of the test server');
  test.setTimeout(120_000);
  const dir = `e2e-moved-disk-${Date.now()}`;
  const s = await setup(page, request, dir);
  try {
    const at = (f) => path.join(NOTES_DIR, NS, dir, f);
    fs.renameSync(at('before.md'), at('after.md'));
    await expect(page.locator(GONE)).toContainText('the server cannot tell where it went', { timeout: 20_000 });
    // Back again (git-sync stashes a new note for a moment): no more banner.
    // With shared editing the note's room has shut, so the banner stays.
    if (!await serverHas(page, 'sharedEditing')) {
      fs.renameSync(at('after.md'), at('before.md'));
      await expect(page.locator(GONE)).toHaveCount(0, { timeout: 20_000 });
      fs.renameSync(at('before.md'), at('after.md'));
      await expect(page.locator(GONE)).toBeVisible({ timeout: 20_000 });
    }
    await page.locator(GONE).getByRole('button', { name: 'Dismiss' }).click();
    await page.waitForTimeout(8000);
    await expect(page.locator(GONE)).toHaveCount(0);
    // It comes back to a room that has shut: said, so the read-only editor
    // is not left without a reason.
    if (await serverHas(page, 'sharedEditing')) {
      // The room looks at its file every so often, and then shuts.
      await expect(page.locator('.editor-readonly-bar')).toBeVisible({ timeout: 45_000 });
      fs.renameSync(at('after.md'), at('before.md'));
      await expect(page.locator(GONE)).toContainText('This note is back. Open it again to keep editing.', { timeout: 20_000 });
      await page.locator(GONE).getByRole('button', { name: 'Dismiss' }).click();
      await page.waitForTimeout(8000);
      await expect(page.locator(GONE)).toHaveCount(0);
    }
  } finally {
    await s.remove();
  }
});

// One "not found" that passes (git-sync sets files aside for a moment) while
// somebody is typing.
for (const back of ['as it was', 'as another note']) {
  test(`typing while the note is away, then back ${back}`, async ({ page, request }) => {
    test.skip(!NOTES_DIR, 'needs the notes folder of the test server');
    test.setTimeout(90_000);
    const dir = `e2e-moved-gap-${Date.now()}`;
    const s = await setup(page, request, dir);
    try {
      const at = (f) => path.join(NOTES_DIR, NS, dir, f);
      const editor = page.locator('.editor-wrapper .ProseMirror');
      const type = async (t) => {
        await editor.locator('p', { hasText: 'words of' }).click();
        await page.keyboard.press('End');
        await page.keyboard.type(t);
      };
      fs.renameSync(at('before.md'), at('aside.tmp'));
      await type(' GAPTEXT');
      await expect(page.locator(GONE)).toContainText('Your latest edits were not saved', { timeout: 20_000 });
      if (await serverHas(page, 'sharedEditing')) {
        // The room has shut and the editor is read-only until the note is
        // opened again: the warning and the text stay on screen.
        fs.renameSync(at('aside.tmp'), at('before.md'));
        await page.waitForTimeout(12_000);
        await expect(page.locator(GONE)).toContainText('This note is back. Open it again to keep editing.');
        await expect(page.locator(GONE)).toContainText('Your latest edits were not saved');
        await expect(page.locator(GONE).getByRole('button', { name: 'Copy text' })).toBeVisible();
        // Basic may not take text that would never be saved either.
        await page.getByRole('button', { name: 'Basic', exact: true }).click();
        await expect(page.locator('.editor-wrapper textarea')).not.toBeEditable();
      } else if (back === 'as it was') {
        fs.renameSync(at('aside.tmp'), at('before.md'));
        await expect(page.locator(GONE)).toHaveCount(0, { timeout: 20_000 });
        await type(' AFTERTEXT');
        await expect.poll(() => fs.readFileSync(at('before.md'), 'utf8'), { timeout: 20_000 }).toContain('GAPTEXT AFTERTEXT');
        await expect(page.getByTestId('unsaved-banner')).toHaveCount(0);
      } else {
        fs.writeFileSync(at('before.md'), '# Another note\n');
        await expect(page.locator(GONE)).toHaveCount(0, { timeout: 20_000 });
        await expect(page.getByTestId('unsaved-banner').getByRole('button', { name: 'Copy text' })).toBeVisible();
        await expect(page.getByTestId('unsaved-banner')).toContainText('changed while it could not be reached');
        await page.waitForTimeout(8000);
        expect(fs.readFileSync(at('before.md'), 'utf8')).toBe('# Another note\n');
        await expect(page.getByTestId('unsaved-banner')).toBeVisible();
      }
    } finally {
      await s.remove();
    }
  });
}
