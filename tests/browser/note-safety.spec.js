// Creating, renaming, deleting and restoring notes from the web app: its own
// dialogs (never a browser popup), honest about what is lost, and nothing
// typed is thrown away. Every test removes the files it made.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  const item = page.locator('.context-menu-item', { hasText: label }).first();
  // Again if the menu did not come up: the phone's side panel slides in.
  await expect(async () => {
    await target.click({ button: 'right' });
    await expect(item).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await item.click();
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
    await page.locator(mode === 'Live' ? '.live-editor-wrapper .ProseMirror:focus' : '.editor-textarea:focus').waitFor();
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

// --- Delete, Deleted notes and restore, in a workspace with history ---------
//
// The workspace is a git repository of its own that the test makes and
// removes. sync() stands in for one round of git-sync (git-sync itself is
// tested in tests/git-sync-history.sh).
const NOTES_DIR = process.env.MDNEST_NOTES_DIR || '';

test.describe('with version history', () => {
  test.skip(!NOTES_DIR, 'needs MDNEST_NOTES_DIR (tests/e2e-browser.sh sets it)');
  let ns;
  let root;
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, stdio: 'pipe' });
  // On a Mac, Docker's file sharing shows a commit made here to the backend a
  // second late, so wait until the backend has it. (git-sync commits from a
  // container and has no such delay.)
  let synced = 0;
  const sync = async (page) => {
    synced += 1;
    write('zz-sync.txt', String(synced));
    git('add', '-A');
    git('commit', '-q', '-m', 'sync');
    await expect.poll(async () => {
      const r = await api(page, 'GET', `/api/note/history?ns=${ns}&path=zz-sync.txt`);
      return r.status === 200 ? JSON.parse(r.text).length : r.status;
    }, { timeout: 15_000 }).toBe(synced);
  };
  const write = (name, text) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text); };
  // Deleted by the backend, as the app does it. A file deleted here on a Mac
  // stays "there" for the Deleted notes list for up to a second.
  const remove = async (page, name) => {
    expect((await api(page, 'DELETE', `/api/note?ns=${ns}&path=${encodeURIComponent(name)}`)).status).toBe(200);
  };
  const disk = (name) => (existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8') : null);
  const versions = (name) => git('log', '-p', '--format=', '--', name).toString();
  const confirm = (page) => page.getByTestId('confirm-dialog');
  const open = async (page, name) => {
    // A full load: the page may have read the workspace list before this one
    // was made.
    await page.goto('about:blank');
    await page.goto(`/#${ns}/${name}`);
    await expect(page.locator('.toolbar-path')).toContainText(name.split('/').pop(), { timeout: 20_000 });
    await page.locator('.editor-mode-toggle button:has-text("Basic")').click();
    await expect(page.locator('.editor-textarea')).toBeVisible();
  };
  const type = async (page, text) => {
    await page.locator('.editor-textarea').press('ControlOrMeta+End');
    await page.locator('.editor-textarea').pressSequentially(text);
  };

  test.beforeEach(() => {
    ns = `zz_${dir}`;
    root = join(NOTES_DIR, ns);
    mkdirSync(root);
    synced = 0;
    git('init', '-q');
  });
  test.afterEach(() => rmSync(root, { recursive: true, force: true }));

  test('a deleted note is found and brought back', async ({ page }) => {
    write('Trips/Plan.md', 'the packing list\n');
    write('Trips/Other.md', 'other\n');
    await sync(page);
    await open(page, 'Trips/Plan.md');
    await menu(page, row(page, 'Plan.md'), /^Delete$/);
    await expect(confirm(page)).toContainText('"Plan.md" will be deleted.');
    await expect(confirm(page)).toContainText('You can bring it back');
    await page.keyboard.press('Escape');
    await expect(confirm(page)).toHaveCount(0);
    expect(disk('Trips/Plan.md')).not.toBeNull();

    await menu(page, row(page, 'Plan.md'), /^Delete$/);
    // Cancel is selected, so Enter keeps the note (T-218).
    await expect(confirm(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(confirm(page)).toHaveCount(0);
    expect(disk('Trips/Plan.md')).not.toBeNull();

    await menu(page, row(page, 'Plan.md'), /^Delete$/);
    await confirm(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(row(page, 'Plan.md')).toHaveCount(0);
    expect(disk('Trips/Plan.md')).toBeNull();

    // Before and after the next sync, it is in the list.
    for (const after of [false, true]) {
      if (after) await sync(page);
      await menu(page, row(page, 'Trips'), 'Deleted notes');
      const list = page.getByTestId('deleted-notes');
      await expect(list.locator('.history-commit-item')).toHaveCount(1);
      await expect(list).toContainText('the packing list');
      if (!after) { await page.keyboard.press('Escape'); await expect(list).toHaveCount(0); }
    }
    await page.getByRole('button', { name: 'Restore this note' }).click();
    await expect(page.locator('.toolbar-path')).toContainText('Plan.md');
    await expect(page.getByTestId('deleted-notes')).toHaveCount(0);
    expect(disk('Trips/Plan.md')).toContain('the packing list');
  });

  test('bringing a note back never writes over one that took its name', async ({ page }) => {
    write('Trips/Plan.md', 'the old plan\n');
    write('Trips/Other.md', 'other\n');
    await sync(page);
    await remove(page, 'Trips/Plan.md');
    await open(page, 'Trips/Other.md');
    await menu(page, row(page, 'Trips'), 'Deleted notes');
    await expect(page.getByTestId('deleted-notes')).toContainText('the old plan');
    write('Trips/Plan.md', 'the new plan\n');
    await page.getByRole('button', { name: 'Restore this note' }).click();
    await expect(page.getByTestId('deleted-notes').getByRole('alert')).toContainText('already exists here');
    expect(disk('Trips/Plan.md')).toBe('the new plan\n');
  });

  test('deleting text that is in no version yet says so and offers a copy', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    write('Plan.md', 'first\n');
    await sync(page);
    await open(page, 'Plan.md');
    await type(page, 'typed just now');
    await menu(page, row(page, 'Plan.md'), /^Delete$/);
    await expect(confirm(page)).toContainText('that text will be gone for good');
    await confirm(page).getByRole('button', { name: 'Copy current text' }).click();
    await expect(confirm(page)).toContainText('Copied.');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('typed just now');
    // A sync ran while the question was open: it is asked again, truthfully.
    await sync(page);
    await confirm(page).getByRole('button', { name: 'Delete for good' }).click();
    await expect(confirm(page)).toContainText('This changed a moment ago');
    await expect(confirm(page)).toContainText('You can bring it back');
    expect(disk('Plan.md')).toContain('typed just now');
    await confirm(page).getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(confirm(page)).toHaveCount(0);
    expect(disk('Plan.md')).toBeNull();
  });

  test('deleting a folder counts its notes, and leaves a folder with a longer name open', async ({ page }) => {
    for (const n of ['Trip/a.md', 'Trip/Old/b.md', 'Trip/c.md', 'Trips/open.md']) write(n, `${n}\n`);
    await sync(page);
    write('Trip/c.md', 'newer\n');
    await open(page, 'Trips/open.md');
    await menu(page, page.locator('.tree-row').filter({ hasText: /^\W*Trip\W*$/ }).first(), 'Delete folder');
    await expect(confirm(page)).toContainText('3 notes');
    await expect(confirm(page)).toContainText('1 file has text that is not in the version history yet');
    await expect(confirm(page)).toContainText('c.md');
    await confirm(page).getByRole('button', { name: 'Delete for good' }).click();
    await expect(confirm(page)).toHaveCount(0);
    expect(existsSync(join(root, 'Trip'))).toBe(false);
    await expect(page.locator('.toolbar-path')).toContainText('open.md');
  });

  test('a restore never takes text without saying so, and what a version has survives', async ({ page }) => {
    write('Plan.md', 'version one\n');
    await sync(page);
    write('Plan.md', 'version two\n');
    await sync(page);
    await open(page, 'Plan.md');
    await type(page, 'an hour of work');
    const history = page.getByRole('dialog', { name: 'Version history' });
    const askRestore = async () => {
      await menu(page, row(page, 'Plan.md'), 'History');
      await history.locator('.history-commit-item').last().click();
      await expect(history.locator('.history-content')).toContainText('version one');
      await history.getByRole('button', { name: 'Restore this version' }).click();
    };
    await askRestore();
    await expect(confirm(page)).toContainText('that text will be gone for good');
    await expect(confirm(page).getByRole('button', { name: 'Copy current text' })).toBeVisible();
    // Escape closes the question, not the history under it.
    await page.keyboard.press('Escape');
    await expect(confirm(page)).toHaveCount(0);
    await expect(history).toBeVisible();
    expect(disk('Plan.md')).toContain('an hour of work');
    await page.keyboard.press('Escape');

    await sync(page);
    await askRestore();
    await expect(confirm(page)).toContainText('is in the version history too');
    // Another program saves while the question is open: nothing is written.
    write('Plan.md', 'written meanwhile\n');
    await confirm(page).getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(confirm(page)).toContainText('This changed a moment ago');
    expect(disk('Plan.md')).toBe('written meanwhile\n');
    await sync(page);
    await confirm(page).getByRole('button', { name: /^Restore/ }).click();
    await expect(confirm(page)).toContainText('is in the version history too');
    await confirm(page).getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(history).toHaveCount(0);
    await expect.poll(() => disk('Plan.md')).toContain('version one');
    await sync(page);
    expect(versions('Plan.md')).toContain('an hour of work');
    expect(versions('Plan.md')).toContain('written meanwhile');
  });

  test('text a second tab could not save yet is still there after a restore', async ({ page, context }) => {
    write('Plan.md', 'version one\n');
    await sync(page);
    write('Plan.md', 'version two\n');
    await sync(page);
    const other = await context.newPage();
    await open(other, 'Plan.md');
    await open(page, 'Plan.md');
    await other.route('**/api/note?**', (r) => (r.request().method() === 'PUT' ? r.abort() : r.continue()));
    await type(other, 'typed in the other tab');
    await menu(page, row(page, 'Plan.md'), 'History');
    const history = page.getByRole('dialog', { name: 'Version history' });
    await history.locator('.history-commit-item').last().click();
    await history.getByRole('button', { name: 'Restore this version' }).click();
    await confirm(page).getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(history).toHaveCount(0);
    await page.waitForTimeout(6000); // longer than the note poll of the other tab
    await expect(other.locator('.editor-textarea')).toHaveValue(/typed in the other tab/);
    await other.unroute('**/api/note?**');
    await other.close({ runBeforeUnload: false });
  });

  test('the delete question and the deleted list fit a phone', async ({ page }) => {
    write('Plan.md', 'a line\n'.repeat(80));
    write('Other.md', 'other\n');
    await sync(page);
    await open(page, 'Other.md');
    await remove(page, 'Plan.md');
    await page.setViewportSize(PHONE);
    await page.reload();
    await page.locator('.toolbar-hamburger').click();
    await menu(page, row(page, 'Other.md'), /^Delete$/);
    for (const name of ['Delete', 'Cancel', 'Close']) await expect(confirm(page).getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await menu(page, row(page, 'root'), 'Deleted notes');
    await expect(page.getByTestId('deleted-notes')).toContainText('Plan.md');
    for (const name of ['Restore this note', 'Close']) await expect(page.getByTestId('deleted-notes').getByRole('button', { name, exact: true }).last()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
  });
});

test('without version history, deleting says it cannot be brought back', async ({ page }) => {
  test.skip(existsSync(join(NOTES_DIR, NS, '.git')), 'this workspace has history');
  await folder(page, { 'Gone.md': 'text\n' });
  await menu(page, row(page, 'Gone.md'), /^Delete$/);
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toContainText('no version history, so it cannot be brought back');
  await dialog.getByRole('button', { name: 'Delete for good' }).click();
  await expect(row(page, 'Gone.md')).toHaveCount(0);
  await menu(page, row(page, dir), 'Deleted notes');
  await expect(page.getByTestId('deleted-notes').getByRole('alert')).toContainText('no version history');
  await page.keyboard.press('Escape');
});

test('the delete question for a plain note sends no request that fails (T-257)', async ({ page }) => {
  await folder(page, { 'Plain.md': 'just text\n' });
  const failed = [];
  page.on('response', (r) => { if (r.url().includes('/api/') && r.status() >= 400) failed.push(`${r.status()} ${new URL(r.url()).pathname}`); });
  await menu(page, row(page, 'Plain.md'), 'Delete');
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toContainText('no version history');
  await dialog.getByRole('button', { name: 'Delete for good' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.tree-row', { hasText: 'Plain.md' })).toHaveCount(0);
  expect(failed).toEqual([]);
  expect((await api(page, 'GET', noteUrl(`${dir}/Plain.md`))).status).toBe(404);
});
