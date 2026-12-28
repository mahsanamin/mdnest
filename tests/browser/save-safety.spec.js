// Nothing typed is lost when a save cannot go through.
//
// The autosave used to try once: a failed request went to the browser console
// and nothing else happened. The words stayed on screen, unmarked, until the
// next keystroke happened to save them; opening another note or reloading
// threw them away without a word (T-103).
//
// Every case checks the bytes in the file. Runs in both harnesses:
// tests/e2e-browser.sh (single-user) and tests/e2e-collab-multi.sh (a team
// install, where the note is in its shared room while the network is away).
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const NOTES_DIR = process.env.MDNEST_NOTES_DIR || '';
const NS = 'testing_workspace';
const LIVE = '.editor-wrapper .ProseMirror';
const BASIC = '.editor-wrapper textarea';
const STATUS = '[data-testid=save-status]:visible';

async function login(page) {
  await page.goto('/');
  await signIn(page);
  return page.evaluate(async () => (await fetch('/api/config')).json());
}

async function signIn(page) {
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}

// Requests made by the test itself, outside the page and its broken network.
function outside(request, token) {
  const call = (method, file, data) => request.fetch(`/api/note?ns=${NS}&path=${encodeURIComponent(file)}`, {
    method, data, headers: { Authorization: `Bearer ${token}` },
  });
  return {
    make: async (file, text) => { expect((await call('POST', file, text)).status()).toBe(201); },
    write: async (file, text) => { expect((await call('PUT', file, text)).status()).toBe(200); },
    remove: (file) => call('DELETE', file),
    read: async (file) => {
      if (NOTES_DIR) {
        try { return fs.readFileSync(path.join(NOTES_DIR, NS, file), 'utf8'); } catch { return ''; }
      }
      return (await call('GET', file)).text();
    },
  };
}

async function setup(page, request, mode) {
  const cfg = await login(page);
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const files = outside(request, token);
  const dir = `e2e-save-${Date.now()}`;
  const a = `${dir}/first.md`;
  const b = `${dir}/second.md`;
  await files.make(a, '# First\n\nstart here\n\nlast line\n');
  await files.make(b, '# Second\n\nsomething else\n');
  await open(page, a, 'start here');
  await pickMode(page, mode);
  const shared = !!(cfg.liveCollab && cfg.sharedEditing) && mode !== 'basic';
  if (shared) await expect(page.locator('.editor-wrapper[data-shared=bound]')).toBeVisible({ timeout: 20_000 });
  return { files, dir, a, b, shared };
}

async function editorText(page) {
  const basic = page.locator(BASIC);
  if (await basic.count()) return basic.inputValue();
  const live = page.locator(LIVE);
  return (await live.count()) ? live.innerText() : '';
}

// The app opens every note in Live; Basic is one click away.
async function pickMode(page, mode) {
  if (mode !== 'basic') return;
  await page.locator('.toolbar button', { hasText: /^Basic$/ }).click();
  await expect(page.locator(BASIC)).toBeVisible({ timeout: 15_000 });
}

async function open(page, file, marker) {
  await page.evaluate((h) => { window.location.hash = h; }, `#${NS}/${file}`);
  await expect.poll(() => editorText(page), { timeout: 20_000 }).toContain(marker);
}

async function typeAfter(page, text, words) {
  const basic = page.locator(BASIC);
  if (await basic.count()) {
    await basic.evaluate((el, t) => {
      const at = el.value.indexOf(t) + t.length;
      el.focus();
      el.setSelectionRange(at, at);
    }, text);
  } else {
    await page.locator(`${LIVE} p`, { hasText: text }).first().click();
    await page.keyboard.press('End');
  }
  await page.keyboard.type(words, { delay: 20 });
}

// Saves fail, everything else works: a proxy or a server in trouble.
async function failSaves(page) {
  const handler = (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 502, body: 'bad gateway' }) : route.fallback());
  await page.route('**/api/note?**', handler);
  return () => page.unroute('**/api/note?**', handler);
}

const once = (text, word) => text.split(word).length - 1;

for (const mode of ['live', 'basic']) {
  test(`${mode}: words typed with the network off are saved when it is back`, async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const { files, dir, a } = await setup(page, request, mode);
    try {
      await context.setOffline(true);
      await typeAfter(page, 'start here', ' offline words');
      await expect(page.locator(STATUS)).toContainText('Not saved, trying again', { timeout: 15_000 });
      await page.waitForTimeout(3000);
      expect(await files.read(a)).not.toContain('offline words');
      await context.setOffline(false);
      await expect.poll(() => files.read(a), { timeout: 30_000 }).toContain('start here offline words');
      await expect(page.locator(STATUS)).toHaveCount(0, { timeout: 10_000 });
      expect(once(await files.read(a), 'offline words')).toBe(1);
    } finally {
      await context.setOffline(false);
      await files.remove(dir);
    }
  });

  test(`${mode}: leaving a note that could not be saved keeps its words`, async ({ page, request }) => {
    test.setTimeout(120_000);
    const { files, dir, a, b } = await setup(page, request, mode);
    try {
      const mend = await failSaves(page);
      await typeAfter(page, 'start here', ' kept words');
      await page.waitForTimeout(2000);
      await open(page, b, 'something else');
      // The other note is named, so nobody thinks this one is the problem.
      await expect(page.locator(STATUS)).toContainText('first.md', { timeout: 10_000 });
      // Back while it still cannot be saved: the words are on screen.
      await open(page, a, 'kept words');
      await open(page, b, 'something else');
      await mend();
      await expect.poll(() => files.read(a), { timeout: 30_000 }).toContain('start here kept words');
      await expect(page.locator(STATUS)).toHaveCount(0, { timeout: 10_000 });
      // (A team install may add its hidden note id at the end.)
      expect(await files.read(b)).toMatch(/^# Second\n\nsomething else\n(\n<!-- mdnest:\S+ -->\n)?$/);
      await open(page, a, 'kept words');
      await page.waitForTimeout(3000);
      expect(once(await files.read(a), 'kept words')).toBe(1);
    } finally {
      await files.remove(dir);
    }
  });

  test(`${mode}: a newer version saved by someone else meanwhile is kept, and so are the words`, async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const { files, dir, a } = await setup(page, request, mode);
    try {
      await context.setOffline(true);
      await typeAfter(page, 'start here', ' my words');
      await page.waitForTimeout(2000);
      await files.write(a, '# First\n\nstart here\n\nlast line changed by them\n');
      await context.setOffline(false);
      await expect.poll(() => files.read(a), { timeout: 40_000 }).toContain('my words');
      const text = await files.read(a);
      expect(text).toContain('start here my words');
      expect(text).toContain('last line changed by them');
      expect(once(text, 'my words')).toBe(1);
      await expect.poll(() => editorText(page), { timeout: 15_000 }).toContain('changed by them');
    } finally {
      await context.setOffline(false);
      await files.remove(dir);
    }
  });

  test(`${mode}: reloading with unsaved words asks first`, async ({ page, request }) => {
    test.setTimeout(120_000);
    const { files, dir, a } = await setup(page, request, mode);
    try {
      const mend = await failSaves(page);
      await typeAfter(page, 'start here', ' asked words');
      await page.waitForTimeout(2000);
      const asked = page.waitForEvent('dialog', { timeout: 15_000 });
      page.evaluate(() => { window.location.reload(); }).catch(() => {});
      const dialog = await asked;
      expect(dialog.type()).toBe('beforeunload');
      await dialog.dismiss(); // stay
      expect(await editorText(page)).toContain('asked words');
      await mend();
      await expect.poll(() => files.read(a), { timeout: 30_000 }).toContain('asked words');
      // All saved: nothing to ask.
      await expect(page.locator(STATUS)).toHaveCount(0, { timeout: 10_000 });
      await page.waitForTimeout(1500);
      let again = false;
      page.on('dialog', (d) => { again = true; d.accept(); });
      await page.reload();
      expect(again).toBe(false);
      await expect.poll(() => editorText(page), { timeout: 20_000 }).toContain('asked words');
    } finally {
      await files.remove(dir);
    }
  });
}

for (const where of ['open', 'left']) {
  test(`a note deleted while a save for it waits (${where}) is not created again, and its text is offered`, async ({ page, context, request }) => {
    test.setTimeout(120_000);
    const { files, dir, a, b } = await setup(page, request, 'basic');
    try {
      const mend = await failSaves(page);
      await typeAfter(page, 'start here', ' orphan words');
      await expect(page.locator(STATUS)).toContainText('Not saved, trying again', { timeout: 15_000 });
      if (where === 'left') await open(page, b, 'something else');
      await files.remove(a);
      await mend();
      const banner = page.locator(where === 'left' ? '[data-testid=unsaved-banner]' : '[data-testid=missing-note-banner]');
      await expect(banner).toBeVisible({ timeout: 40_000 });
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await banner.locator('button', { hasText: 'Copy text' }).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('start here orphan words');
      // Nothing is tried again, and nothing brought the file back.
      let puts = 0;
      page.on('request', (r) => { if (r.method() === 'PUT' && r.url().includes('first.md')) puts += 1; });
      await page.waitForTimeout(6000);
      expect(puts).toBe(0);
      expect((await request.fetch(`/api/note?ns=${NS}&path=${encodeURIComponent(a)}`, {
        headers: { Authorization: `Bearer ${await page.evaluate(() => localStorage.getItem('mdnest_token'))}` },
      })).status()).toBe(404);
    } finally {
      await files.remove(dir);
    }
  });
}

test('switching from Live to Basic right after typing keeps the words', async ({ page, request }) => {
  test.setTimeout(120_000);
  const { files, dir, a } = await setup(page, request, 'live');
  try {
    await typeAfter(page, 'start here', ' switched words');
    await page.locator('.toolbar button', { hasText: /^Basic$/ }).click();
    await expect(page.locator(BASIC)).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => files.read(a), { timeout: 20_000 }).toContain('start here switched words');
    // Past the check of the open note against the file.
    await page.waitForTimeout(6000);
    expect(await editorText(page)).toContain('start here switched words');
    expect(once(await files.read(a), 'switched words')).toBe(1);
  } finally {
    await files.remove(dir);
  }
});
