// The note you have open is deleted or renamed by someone else.
//
// The next note you opened then looked normal and took no typing: it started
// with the read-only state of the note that had gone, and the Live editor
// applied that first value when it finished loading (T-104). A third note
// worked, because the state had been cleared by then.
//
// Two accounts and live collaboration: tests/e2e-collab-multi.sh. Elsewhere
// it skips.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const USER2 = process.env.MDNEST_USER2 || '';
const PASS2 = process.env.MDNEST_PASSWORD2 || '';
const NOTES_DIR = process.env.MDNEST_NOTES_DIR || '';
const NS = 'testing_workspace';
const EDITOR = '.editor-wrapper .ProseMirror';

async function login(page, u, p) {
  await page.addInitScript(() => { try { localStorage.setItem('mdnest_editor_mode', 'live'); } catch { /* ignore */ } });
  await page.goto('/');
  await page.fill('input[name=username]', u);
  await page.fill('input[name=password]', p);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  const cfg = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!cfg.liveCollab || !cfg.sharedEditing, 'needs live collaboration (tests/e2e-collab-multi.sh)');
}

async function call(page, method, url, body) {
  return page.evaluate(async ([m, u, b]) => {
    const r = await fetch(u, { method: m, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body: b, cache: 'no-store' });
    return { status: r.status, text: await r.text() };
  }, [method, url, body]);
}
const note = (file) => `/api/note?ns=${NS}&path=${encodeURIComponent(file)}`;
const remove = (page, file) => call(page, 'DELETE', note(file));
const rename = (page, from, to) => call(page, 'POST', `/api/move?ns=${NS}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
async function read(page, file) {
  if (NOTES_DIR) {
    try { return fs.readFileSync(path.join(NOTES_DIR, NS, file), 'utf8'); } catch { return ''; }
  }
  return (await call(page, 'GET', note(file))).text;
}

async function open(page, file, marker) {
  await page.evaluate((h) => { window.location.hash = h; }, `#${NS}/${file}`);
  await expect(page.locator(EDITOR)).toContainText(marker, { timeout: 20_000 });
}
async function clickInTree(page, name) {
  await page.locator('.sidebar .tree-row', { hasText: name }).first().click();
}
const inRoom = (page) => expect(page.locator('.editor-wrapper[data-shared=bound]')).toBeVisible({ timeout: 20_000 });

async function typeAfter(page, text, words) {
  await page.locator(`${EDITOR} p`, { hasText: text }).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(words, { delay: 20 });
}

// Alice and Bob in the same note, and a second note next to it.
async function setup(browser) {
  test.skip(!USER2, 'needs a second account (tests/e2e-collab-multi.sh)');
  const a = await browser.newContext(); const alice = await a.newPage();
  const b = await browser.newContext(); const bob = await b.newPage();
  await login(alice, USER, PASS);
  await login(bob, USER2, PASS2);
  const dir = `e2e-gone-${Date.now()}`;
  const file = `${dir}/OldName.md`;
  const next = `${dir}/next.md`;
  expect((await call(alice, 'POST', note(file), '# Old\n\nshared text\n')).status).toBe(201);
  expect((await call(alice, 'POST', note(next), '# Next\n\nnext text\n')).status).toBe(201);
  await open(alice, file, 'shared text');
  await inRoom(alice);
  await open(bob, file, 'shared text');
  await inRoom(bob);
  return { alice, bob, dir, file, next, done: async () => { await remove(alice, dir); await a.close(); await b.close(); } };
}

for (const how of ['deleted', 'renamed']) {
  test(`after the open note was ${how} by someone else, the next note in the list can be edited`, async ({ browser }) => {
    test.setTimeout(120_000);
    const { alice, bob, dir, file, next, done } = await setup(browser);
    try {
      // In the note for a while, as a person is. Leaving within a second or so
      // hid the bug: the editor then loads slower than the state clears.
      await typeAfter(alice, 'shared text', ' and more');
      await expect.poll(() => read(alice, file), { timeout: 20_000 }).toContain('and more');
      await alice.waitForTimeout(3000);
      if (how === 'deleted') await remove(bob, file);
      else await rename(bob, file, `${dir}/NewName.md`);
      if (how === 'deleted') {
        await expect(alice.locator('[data-testid=missing-note-banner]')).toBeVisible({ timeout: 15_000 });
        await expect(alice.locator('.editor-readonly-bar')).toBeVisible();
      } else {
        // The screen goes along with a rename (note-renamed.spec.js).
        await expect(alice.locator('.toolbar-path')).toContainText('NewName.md', { timeout: 15_000 });
      }
      await alice.waitForTimeout(500);
      await clickInTree(alice, 'next.md');
      await expect(alice.locator(EDITOR)).toContainText('next text', { timeout: 20_000 });
      await expect(alice.locator('.editor-readonly-bar')).toHaveCount(0);
      await typeAfter(alice, 'next text', ' typed after');
      await expect.poll(() => read(alice, next), { timeout: 20_000 }).toContain('next text typed after');
    } finally { await done(); }
  });
}
