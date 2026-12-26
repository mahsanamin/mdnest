// Creating, renaming, deleting and restoring notes from the web app: its own
// dialogs (never a browser popup), honest about what is lost, and nothing
// typed is thrown away. Every test removes the files it made.
import { test, expect } from '@playwright/test';
import { answerName } from './name-dialog.js';

const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';
const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const PHONE = { width: 390, height: 844 };

let popups;
let dir;
test.beforeEach(async ({ page }, info) => {
  popups = [];
  page.on('dialog', (d) => { popups.push(d.message()); d.dismiss(); });
  dir = `safety-${info.workerIndex}-${Date.now()}`;
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
});
test.afterEach(async ({ page }) => {
  await api(page, 'DELETE', `/api/note?ns=${NS}&path=${dir}`).catch(() => {});
  expect(popups, 'a browser popup opened').toEqual([]);
});

const api = (page, method, url, body) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, body: b, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') } });
  return { status: r.status, text: await r.text() };
}, [method, url, body]);
const noteUrl = (p) => `/api/note?ns=${NS}&path=${encodeURIComponent(p)}`;

// A folder with the given notes in it, open in the tree and picked as the
// place for new items.
async function folder(page, notes = {}) {
  for (const [name, text] of Object.entries({ 'Seed.md': 'seed\n', ...notes })) {
    expect((await api(page, 'POST', noteUrl(`${dir}/${name}`), text)).status).toBe(201);
  }
  await page.reload();
  const row = page.locator('.tree-row', { hasText: dir }).first();
  await row.click();
  await expect(page.locator('.tree-row', { hasText: 'Seed.md' }).first()).toBeVisible();
  return row;
}
const row = (page, name) => page.locator('.tree-row', { hasText: name }).first();
const menu = async (page, target, label) => {
  await target.click({ button: 'right' });
  await page.locator('.context-menu-item', { hasText: label }).first().click();
};

test('a new note is asked for in the app, says where it goes, and Escape cancels', async ({ page }) => {
  await folder(page);
  const button = page.locator('button.sidebar-action-btn', { hasText: '+ Note' });
  await button.click();
  const dialog = page.getByRole('dialog', { name: 'New note' });
  await expect(dialog).toContainText(`${NS}:/${dir}/`);
  await expect(dialog.locator('input')).toBeFocused();
  await dialog.locator('input').fill('Half typed');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
  expect((await api(page, 'GET', noteUrl(`${dir}/Half typed.md`))).status).toBe(404);

  await button.click();
  await answerName(page, 'Trip plan');
  await expect(page.locator('.toolbar-path')).toContainText('Trip plan.md');
  expect((await api(page, 'GET', noteUrl(`${dir}/Trip plan.md`))).status).toBe(200);
});

test('renaming the open note keeps its text, typed a moment before', async ({ page }) => {
  await folder(page, { 'Old.md': 'first line\n' });
  await row(page, 'Old.md').click();
  await page.locator('.editor-mode-toggle button:has-text("Basic")').click();
  await page.locator('.editor-textarea').press('ControlOrMeta+End');
  await page.locator('.editor-textarea').pressSequentially('typed just now');
  await menu(page, row(page, 'Old.md'), 'Rename');
  await expect(page.getByTestId('name-dialog').locator('input')).toHaveValue('Old.md');
  await answerName(page, 'New');
  await expect(page.locator('.toolbar-path')).toContainText('New.md');
  await expect.poll(async () => (await api(page, 'GET', noteUrl(`${dir}/New.md`))).text).toContain('typed just now');
  await page.waitForTimeout(1500); // a late autosave would bring the old name back
  expect((await api(page, 'GET', noteUrl(`${dir}/Old.md`))).status).toBe(404);
});

for (const mode of ['Basic', 'Live']) {
  test(`typing goes into a new note at once in the ${mode} editor`, async ({ page }) => {
    await folder(page, { 'Other.md': 'other\n' });
    await row(page, 'Other.md').click();
    await page.locator(`.editor-mode-toggle button:has-text("${mode}")`).click();
    await page.locator('button.sidebar-action-btn', { hasText: '+ Note' }).click();
    await answerName(page, `Fresh ${mode}`);
    const editor = page.locator(mode === 'Live' ? '.live-editor-wrapper .ProseMirror' : '.editor-textarea');
    await expect(editor).toBeFocused();
    // No click: the first words, with the space that used to press "+ Note".
    await page.keyboard.type('hello there');
    await expect(page.getByTestId('name-dialog')).toHaveCount(0);
    await expect.poll(async () => (await api(page, 'GET', noteUrl(`${dir}/Fresh ${mode}.md`))).text).toContain('hello there');
  });
}

test('a new note opens for typing on a phone that was in Preview', async ({ page }) => {
  await page.evaluate(() => { localStorage.setItem('mdnest_mobile_view', 'preview'); localStorage.setItem('mdnest_view_mode', 'preview'); });
  await page.setViewportSize(PHONE);
  await page.reload();
  await page.locator('.toolbar-hamburger').click();
  await page.locator('button.sidebar-action-btn', { hasText: '+ Note' }).click();
  await answerName(page, `${dir}/On a phone`);
  await page.locator('.live-editor-wrapper .ProseMirror:focus, .editor-textarea:focus').waitFor();
  await page.keyboard.type('packing list');
  await expect.poll(async () => (await api(page, 'GET', noteUrl(`${dir}/On a phone.md`))).text).toContain('packing list');
  expect(await page.evaluate(() => localStorage.getItem('mdnest_mobile_view'))).toBe('preview');
});

test('a taken name says so once and keeps what was typed', async ({ page }) => {
  await folder(page, { 'Trip plan.md': 'the plan\n', 'Other.md': 'other\n' });
  const dialog = page.getByTestId('name-dialog');
  const input = dialog.locator('input');
  const tryName = async (name, message) => {
    await input.fill(name);
    await input.press('Enter');
    await expect(dialog.getByRole('alert')).toHaveText(message);
    await expect(input).toHaveValue(name);
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  };
  await page.locator('button.sidebar-action-btn', { hasText: '+ Note' }).click();
  await tryName('Trip plan', 'A note called Trip plan already exists here.');
  // The server answers "created" for a folder that is already there.
  await api(page, 'POST', `/api/folder?ns=${NS}&path=${dir}/Hotels`);
  await page.locator('button.sidebar-action-btn', { hasText: '+ Folder' }).click();
  await tryName('Hotels', 'A folder called Hotels already exists here.');
  await menu(page, row(page, 'Other.md'), 'Rename');
  await tryName('Trip plan', 'A note called Trip plan already exists here.');
  expect((await api(page, 'GET', noteUrl(`${dir}/Trip plan.md`))).text).toContain('the plan');
});

test('the name dialog fits a phone', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await page.reload();
  await page.locator('.toolbar-hamburger').click();
  await page.locator('button.sidebar-action-btn', { hasText: '+ Note' }).click();
  const dialog = page.getByTestId('name-dialog');
  await expect(dialog.getByRole('button', { name: 'Create note' })).toBeInViewport();
  await expect(dialog.getByRole('button', { name: 'Close', exact: true })).toBeInViewport();
  await page.keyboard.press('Escape');
});
