// Creating and restoring a note while people share it live (multi mode).
// The one-account tests are in note-safety.spec.js.
//
// Runs from tests/e2e-collab-multi.sh; skips without a second account.
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerName } from './name-dialog.js';

const NS = 'testing_workspace';
const NOTES_DIR = process.env.MDNEST_NOTES_DIR || '';
const ALICE = [process.env.MDNEST_USER, process.env.MDNEST_PASSWORD];
const BOB = [process.env.MDNEST_USER2 || '', process.env.MDNEST_PASSWORD2 || ''];
const CONTAINER = process.env.MDNEST_BACKEND_CONTAINER || '';
test.skip(!BOB[0] || !NOTES_DIR || !CONTAINER, 'needs tests/e2e-collab-multi.sh');

const root = join(NOTES_DIR, NS);
// Committed inside the backend's container, as git-sync does: on a Mac,
// Docker's file sharing shows a commit made on the host a second late.
const git = (...a) => execFileSync('docker', ['exec', '-w', `/notes/${NS}`, CONTAINER, 'git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { stdio: 'pipe' }).toString();
const EDITOR = '.live-editor-wrapper .ProseMirror';

async function signIn(browser, [user, pass]) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/');
  await page.fill('input[name=username]', user);
  await page.fill('input[name=password]', pass);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  return page;
}
const open = async (page, name) => {
  await page.goto('about:blank');
  await page.goto(`/#${NS}/${name}`);
  await expect(page.locator('.toolbar-path')).toContainText(name, { timeout: 20_000 });
  await page.locator('.editor-mode-toggle button:has-text("Live")').click();
  await expect(page.locator(EDITOR)).toBeVisible({ timeout: 20_000 });
};

test('typing goes into a new shared note at once', async ({ browser }) => {
  const name = `Fresh-${Date.now()}`;
  const page = await signIn(browser, ALICE);
  try {
    await page.locator('button.sidebar-action-btn', { hasText: '+ Note' }).click();
    await answerName(page, name);
    await page.locator(`${EDITOR}:focus, .editor-textarea:focus`).waitFor();
    await page.keyboard.type('hello there');
    await expect.poll(() => readFileSync(join(root, `${name}.md`), 'utf8'), { timeout: 15_000 }).toContain('hello there');
  } finally {
    await page.context().close();
    rmSync(join(root, `${name}.md`), { force: true });
  }
});

test('a restore counts what someone else is typing, names them, and loses nothing a version has', async ({ browser }) => {
  test.setTimeout(120_000);
  test.skip(existsSync(join(root, '.git')), 'this workspace has its own history');
  const name = `Shared-${Date.now()}.md`;
  const sync = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'sync'); };
  let alice; let bob;
  try {
    writeFileSync(join(root, name), 'version one\n');
    git('init', '-q');
    sync();
    writeFileSync(join(root, name), 'version two\n');
    sync();
    [alice, bob] = await Promise.all([signIn(browser, ALICE), signIn(browser, BOB)]);
    await open(alice, name);
    await open(bob, name);
    await expect(bob.locator(EDITOR)).toContainText('version two');
    const ask = async () => {
      await expect(async () => {
        await alice.locator('.tree-row', { hasText: name }).first().click({ button: 'right' });
        await expect(alice.locator('.context-menu-item', { hasText: 'History' })).toBeVisible({ timeout: 1000 });
      }).toPass({ timeout: 15_000 });
      await alice.locator('.context-menu-item', { hasText: 'History' }).click();
      const history = alice.getByRole('dialog', { name: 'Version history' });
      await history.locator('.history-commit-item').last().click();
      await expect(history.locator('.history-content')).toContainText('version one');
      await history.getByRole('button', { name: 'Restore this version' }).click();
      return alice.getByTestId('confirm-dialog');
    };
    // Bob types and Alice asks straight away.
    await bob.locator(EDITOR).click();
    await bob.keyboard.press('ControlOrMeta+End');
    await bob.keyboard.type(' plus an hour by Bob');
    await expect(alice.locator(EDITOR)).toContainText('plus an hour by Bob');
    let dialog = await ask();
    await expect(dialog).toContainText(`${BOB[0]} has this note open`);
    await expect(dialog).toContainText('that text will be gone for good');
    expect(readFileSync(join(root, name), 'utf8')).toContain('plus an hour by Bob');
    await alice.keyboard.press('Escape');
    await alice.keyboard.press('Escape');

    sync();
    dialog = await ask();
    await expect(dialog).toContainText('is in the version history too');
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    for (const page of [alice, bob]) {
      await expect(page.locator(EDITOR)).toContainText('version one', { timeout: 30_000 });
      await expect(page.locator(EDITOR)).not.toContainText('version two');
    }
    await expect.poll(() => readFileSync(join(root, name), 'utf8')).toContain('version one');
    sync();
    expect(git('log', '-p', '--format=', '--', name)).toContain('plus an hour by Bob');
  } finally {
    for (const p of [alice, bob]) await p?.context().close();
    execFileSync('docker', ['exec', CONTAINER, 'rm', '-rf', `/notes/${NS}/.git`]);
    rmSync(join(root, name), { force: true });
  }
});

// T-214: the notice covered the message box of a chat beside the note, and
// stayed, with the wrong words, over the next note.
test('the notice about a restored note names it, stays in the note area and leaves with the note', async ({ browser }) => {
  test.setTimeout(90_000);
  const id = Date.now();
  const [name, next] = [`Restored-${id}.md`, `Next-${id}.md`];
  let alice; let bob;
  try {
    for (const n of [name, next]) writeFileSync(join(root, n), `text of ${n}\n`);
    [alice, bob] = await Promise.all([signIn(browser, ALICE), signIn(browser, BOB)]);
    await open(alice, name);
    // Any side panel will do: the note area ends where the panel starts.
    await alice.locator('[data-testid=toolbar-stickies]').click();
    const status = await bob.evaluate(async ([ns, path]) => {
      const headers = { Authorization: `Bearer ${localStorage.getItem('mdnest_token')}` };
      const url = `/api/note?ns=${ns}&path=${encodeURIComponent(path)}`;
      const etag = (await fetch(url, { headers })).headers.get('ETag');
      return (await fetch(`${url}&restore-from=abcdef1234`, { method: 'PUT', headers: { ...headers, 'If-Match': etag }, body: 'an older text\n' })).status;
    }, [NS, name]);
    expect(status).toBeLessThan(300);
    const notice = alice.locator('.restore-banner');
    await expect(notice).toContainText(`${BOB[0]} restored ${name} to an earlier version (abcdef1)`, { timeout: 20_000 });
    // Polled: the note area takes a moment to make room for the panel.
    await expect.poll(async () => {
      const [box, panel] = [await notice.boundingBox(), await alice.getByTestId('side-panel').boundingBox()];
      return box.x + box.width - panel.x;
    }).toBeLessThanOrEqual(0);
    await alice.locator('.tree-row', { hasText: next }).click();
    await expect(alice.locator(EDITOR)).toContainText(`text of ${next}`, { timeout: 20_000 });
    await expect(notice).toHaveCount(0);
    await alice.locator('.tree-row', { hasText: name }).click();
    await expect(alice.locator(EDITOR)).toContainText('an older text', { timeout: 20_000 });
    await expect(notice).toHaveCount(0);
  } finally {
    for (const p of [alice, bob]) await p?.context().close();
    for (const n of [name, next]) rmSync(join(root, n), { force: true });
  }
});

test('a note someone deleted under you takes typing again once you bring it back', async ({ browser }) => {
  test.setTimeout(120_000);
  test.skip(existsSync(join(root, '.git')), 'this workspace has its own history');
  const dir = `Back-${Date.now()}`;
  const name = `${dir}/Plan.md`;
  let alice; let bob;
  try {
    [alice, bob] = await Promise.all([signIn(browser, ALICE), signIn(browser, BOB)]);
    const send = (method, path, body) => bob.evaluate(async ([m, u, b]) => (await fetch(u, {
      method: m, headers: { Authorization: `Bearer ${localStorage.getItem('mdnest_token')}` }, body: b,
    })).status, [method, `/api/note?ns=${NS}&path=${encodeURIComponent(path)}`, body]);
    expect(await send('POST', name, 'the packing list\n')).toBe(201);
    expect(await send('POST', `${dir}/Other.md`, 'other\n')).toBe(201);
    git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'sync');
    await open(alice, name);
    await expect(alice.locator('.editor-wrapper[data-shared=bound]')).toBeVisible({ timeout: 20_000 });
    await send('DELETE', name);
    await expect(alice.getByTestId('missing-note-banner')).toBeVisible({ timeout: 15_000 });
    const item = alice.locator('.context-menu-item', { hasText: 'Deleted notes' });
    await expect(async () => {
      await alice.locator('.tree-row', { hasText: dir }).first().click({ button: 'right' });
      await expect(item).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await item.click();
    await alice.getByRole('button', { name: 'Restore this note' }).click();
    await expect(alice.getByTestId('deleted-notes')).toHaveCount(0, { timeout: 15_000 });
    await expect(alice.getByTestId('missing-note-banner')).toHaveCount(0);
    await expect(alice.locator(EDITOR)).toContainText('the packing list', { timeout: 20_000 });
    await alice.locator(EDITOR).locator('p', { hasText: 'the packing list' }).click();
    await alice.keyboard.press('End');
    await alice.keyboard.type(' and socks');
    await expect.poll(() => readFileSync(join(root, name), 'utf8'), { timeout: 15_000 }).toContain('the packing list and socks');
  } finally {
    for (const p of [alice, bob]) await p?.context().close();
    execFileSync('docker', ['exec', CONTAINER, 'rm', '-rf', `/notes/${NS}/.git`, `/notes/${NS}/${dir}`]);
  }
});
