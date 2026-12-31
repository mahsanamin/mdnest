// Someone renames or moves the note you have open.
//
// Everyone in it used to be told "This note is no longer here ... Your latest
// edits were not saved", also when they had typed nothing, and never where it
// went (T-107). Now the screen goes along and says who renamed it; only people
// who may open the note at its new place learn the new path.
//
// Several accounts and live collaboration: tests/e2e-collab-multi.sh.
// Elsewhere it skips.
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { serverHas } from './server-config.js';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const USER2 = process.env.MDNEST_USER2 || '';
const PASS2 = process.env.MDNEST_PASSWORD2 || '';
const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';
const NOTES_DIR = process.env.MDNEST_NOTES_DIR || '';
const NS = 'testing_workspace';
const LIVE = '.editor-wrapper .ProseMirror';
const BASIC = '.editor-wrapper textarea';
const GONE = '[data-testid=missing-note-banner]';

test.skip(!USER2 || !NOTES_DIR, 'needs a second account (tests/e2e-collab-multi.sh)');

async function login(browser, u, p) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/');
  await page.fill('input[name=username]', u);
  await page.fill('input[name=password]', p);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  return page;
}

async function call(page, method, url, body) {
  return page.evaluate(async ([m, u, b]) => {
    const r = await fetch(`/api${u}`, {
      method: m,
      headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token'), ...(b && b.startsWith('{') ? { 'Content-Type': 'application/json' } : {}) },
      body: b, cache: 'no-store',
    });
    return { status: r.status, text: await r.text() };
  }, [method, url, body]);
}
const note = (file, ns = NS) => `/note?ns=${ns}&path=${encodeURIComponent(file)}`;
async function make(page, file, text, ns) { expect((await call(page, 'POST', note(file, ns), text)).status).toBe(201); }
async function move(page, from, to) {
  expect((await call(page, 'POST', `/move?ns=${NS}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)).status).toBe(200);
}
const onDisk = (file, ns = NS) => { try { return fs.readFileSync(path.join(NOTES_DIR, ns, file), 'utf8'); } catch { return null; } };

const text = async (page) => {
  if (await page.locator(BASIC).count()) return page.locator(BASIC).inputValue();
  return (await page.locator(LIVE).count()) ? page.locator(LIVE).innerText() : '';
};
async function open(page, file, marker) {
  await page.evaluate((h) => { window.location.hash = h; }, `#${NS}/${file}`);
  await expect.poll(() => text(page), { timeout: 20_000 }).toContain(marker);
}
async function inRoom(page) {
  test.skip(!await serverHas(page, 'sharedEditing'), 'waits for a shared room, and shared editing is off on this server');
  await expect(page.locator('.editor-wrapper[data-shared=bound]')).toBeVisible({ timeout: 20_000 });
}
async function caretAfter(page, words) {
  if (await page.locator(BASIC).count()) {
    await page.locator(BASIC).evaluate((el, t) => { const at = el.value.indexOf(t) + t.length; el.focus(); el.setSelectionRange(at, at); }, words);
  } else {
    await page.locator(`${LIVE} p`, { hasText: words }).first().click();
    await page.keyboard.press('End');
  }
}
// For a test that works with or without shared editing.
async function roomIfAny(page) {
  if (await serverHas(page, 'sharedEditing')) await inRoom(page);
}
const at = (page, file) => expect.poll(() => page.evaluate(() => decodeURIComponent(window.location.hash)), { timeout: 15_000 }).toBe(`#${NS}/${file}`);

for (const mode of ['live', 'basic']) {
  test(`${mode}: a rename by someone else takes the reader along, mid-sentence`, async ({ browser }) => {
    test.setTimeout(120_000);
    const alice = await login(browser, USER, PASS);
    const bob = await login(browser, USER2, PASS2);
    const dir = `e2e-ren-${Date.now()}`;
    try {
      await make(alice, `${dir}/OldName.md`, '# Plan\n\nfirst line\n\nlast line\n');
      await open(alice, `${dir}/OldName.md`, 'first line');
      if (mode === 'live') await roomIfAny(alice);
      else {
        // The app opens every note in Live; Basic is one click away.
        await alice.locator('.toolbar button', { hasText: /^Basic$/ }).click();
        await expect(alice.locator(BASIC)).toBeVisible({ timeout: 15_000 });
      }
      await caretAfter(alice, 'first line');
      // Typing through the rename, without touching the mouse again.
      const words = ' one two three four five six seven eight nine ten';
      const typing = alice.keyboard.type(words, { delay: 60 });
      await alice.waitForTimeout(1200);
      await move(bob, `${dir}/OldName.md`, `${dir}/NewName.md`);
      await typing;
      await at(alice, `${dir}/NewName.md`);
      await expect(alice.getByText(`Renamed to NewName.md by ${USER2}`)).toBeVisible();
      await expect(alice.locator(GONE)).toHaveCount(0);
      await expect.poll(() => onDisk(`${dir}/NewName.md`), { timeout: 20_000 }).toContain(`first line${words}`);
      expect(onDisk(`${dir}/NewName.md`)).toContain('last line');
      expect(onDisk(`${dir}/OldName.md`)).toBe(null);
      expect(await text(alice)).toContain(`first line${words}`);
      await expect(alice.locator('[data-testid=save-status]:visible')).toHaveCount(0, { timeout: 10_000 });
    } finally {
      await call(bob, 'DELETE', note(dir));
      await alice.context().close(); await bob.context().close();
    }
  });
}

test('both people keep editing together after the folder was moved', async ({ browser }) => {
  test.setTimeout(120_000);
  const alice = await login(browser, USER, PASS);
  const bob = await login(browser, USER2, PASS2);
  const dir = `e2e-ren-${Date.now()}`;
  try {
    await make(alice, `${dir}/a/note.md`, '# Plan\n\nfirst line\n\nlast line\n');
    for (const p of [alice, bob]) { await open(p, `${dir}/a/note.md`, 'first line'); await inRoom(p); }
    await move(bob, `${dir}/a`, `${dir}/b`);
    for (const p of [alice, bob]) { await at(p, `${dir}/b/note.md`); await inRoom(p); }
    await caretAfter(alice, 'first line');
    await alice.keyboard.type(' from alice', { delay: 20 });
    await expect.poll(() => text(bob), { timeout: 15_000 }).toContain('first line from alice');
    await caretAfter(bob, 'last line');
    await bob.keyboard.type(' from bob', { delay: 20 });
    await expect.poll(() => text(alice), { timeout: 15_000 }).toContain('last line from bob');
    await expect.poll(() => onDisk(`${dir}/b/note.md`), { timeout: 20_000 }).toContain('last line from bob');
    const file = onDisk(`${dir}/b/note.md`);
    for (const w of ['from alice', 'from bob', 'first line', 'last line']) expect(file.split(w).length - 1, w).toBe(1);
    expect(onDisk(`${dir}/a/note.md`)).toBe(null);
  } finally {
    await call(bob, 'DELETE', note(dir));
    await alice.context().close(); await bob.context().close();
  }
});

test('a person who may not open the new place is told the note is gone, and no path', async ({ browser, request }) => {
  test.setTimeout(120_000);
  test.skip(!ADMIN, 'needs the admin account');
  // The admin hands out access; the notes are made and moved by people who
  // have it (an admin has none of their own).
  const admin = await login(browser, ADMIN, ADMIN_PASS);
  const bob = await login(browser, USER2, PASS2);
  const dir = `e2e-ren-${Date.now()}`;
  const dana = `dana${Date.now()}`;
  let page;
  try {
    await make(bob, `${dir}/open/plan.md`, '# Plan\n\nfirst line\n');
    await make(bob, `${dir}/board/x.md`, 'x\n');
    expect((await call(admin, 'POST', '/admin/invite', JSON.stringify({ email: `${dana}@e2e.local`, username: dana, password: 'danatemp123', role: 'collaborator' }))).status).toBeLessThan(300);
    const users = JSON.parse((await call(admin, 'GET', '/admin/users')).text);
    const id = (Array.isArray(users) ? users : users.users).find((u) => u.username === dana).id;
    expect((await call(admin, 'POST', '/admin/grants', JSON.stringify({ user_id: id, namespace: NS, path: `/${dir}/open`, permission: 'write' }))).status).toBeLessThan(300);
    const first = await (await request.post('/api/auth/login', { data: { username: dana, password: 'danatemp123' } })).json();
    if (first.tempToken) await request.post('/api/auth/change-password-forced', { data: { tempToken: first.tempToken, newPassword: 'danapass123' } });
    page = await login(browser, dana, first.tempToken ? 'danapass123' : 'danatemp123');
    const heard = [];
    page.on('websocket', (ws) => ws.on('framereceived', (f) => heard.push(String(f.payload))));
    await page.reload(); // so that the socket is one we listen to
    await open(page, `${dir}/open/plan.md`, 'first line');
    await roomIfAny(page);
    await move(bob, `${dir}/open/plan.md`, `${dir}/board/redundancies.md`);
    await expect(page.locator(GONE)).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(GONE)).toContainText('This note is no longer here');
    // Nothing was typed, so nothing is said about edits.
    await expect(page.locator(GONE)).not.toContainText('edits');
    await page.waitForTimeout(2000);
    expect(heard.length).toBeGreaterThan(0);
    expect(heard.join('\n')).not.toContain('redundancies');
    expect(await page.content()).not.toContain('redundancies');
  } finally {
    await call(bob, 'DELETE', note(dir));
    if (page) await page.context().close();
    await admin.context().close(); await bob.context().close();
  }
});

test('a note deleted under unsaved typing says the edits were not saved, and offers them', async ({ browser }) => {
  test.setTimeout(120_000);
  const alice = await login(browser, USER, PASS);
  const bob = await login(browser, USER2, PASS2);
  const file = `e2e-ren-${Date.now()}.md`;
  try {
    await make(alice, file, '# Plan\n\nfirst line\n');
    await open(alice, file, 'first line');
    await roomIfAny(alice);
    await alice.route('**/api/note?**', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 502, body: 'x' }) : r.fallback()));
    await caretAfter(alice, 'first line');
    await alice.keyboard.type(' only on my screen', { delay: 20 });
    await alice.waitForTimeout(1500);
    await call(bob, 'DELETE', note(file));
    await expect(alice.locator(GONE)).toContainText('Your latest edits were not saved.', { timeout: 15_000 });
    await alice.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await alice.locator(GONE).getByRole('button', { name: 'Copy text' }).click();
    expect(await alice.evaluate(() => navigator.clipboard.readText())).toContain('first line only on my screen');
    expect(onDisk(file)).toBe(null);
  } finally {
    await alice.context().close(); await bob.context().close();
  }
});

test('a move to another workspace says where it went, one click away', async ({ browser }) => {
  test.setTimeout(120_000);
  test.skip(!ADMIN, 'needs the admin account');
  // A folder in the notes root is a workspace; both people get access to it.
  const other = `second_ws_${Date.now()}`;
  fs.mkdirSync(path.join(NOTES_DIR, other));
  fs.chmodSync(path.join(NOTES_DIR, other), 0o777);
  const admin = await login(browser, ADMIN, ADMIN_PASS);
  const users = JSON.parse((await call(admin, 'GET', '/admin/users')).text);
  for (const name of [USER, USER2]) {
    const id = (Array.isArray(users) ? users : users.users).find((u) => u.username === name).id;
    expect((await call(admin, 'POST', '/admin/grants', JSON.stringify({ user_id: id, namespace: other, path: '/', permission: 'write' }))).status).toBeLessThan(300);
  }
  await admin.context().close();
  const reader = await login(browser, USER, PASS);
  const mover = await login(browser, USER2, PASS2);
  const file = `e2e-ren-${Date.now()}.md`;
  try {
    await make(reader, file, '# Plan\n\nfirst line\n');
    await open(reader, file, 'first line');
    await roomIfAny(reader);
    const r = await call(mover, 'POST', '/transfer', JSON.stringify({ mode: 'move', from: { ns: NS, path: file }, to: { ns: other, path: file } }));
    expect(r.status, r.text).toBe(200);
    await expect(reader.locator(GONE)).toContainText(`This note is now in ${other}: ${file}, moved by ${USER2}.`, { timeout: 15_000 });
    await reader.locator(GONE).getByRole('button', { name: 'Open it there' }).click();
    await expect.poll(() => reader.evaluate(() => decodeURIComponent(window.location.hash)), { timeout: 15_000 }).toBe(`#${other}/${file}`);
    await expect.poll(() => text(reader), { timeout: 15_000 }).toContain('first line');
    await expect(reader.locator(GONE)).toHaveCount(0);
  } finally {
    await call(mover, 'DELETE', note(file, other));
    await reader.context().close(); await mover.context().close();
    fs.rmSync(path.join(NOTES_DIR, other), { recursive: true, force: true });
  }
});

// The live message said where the note is. The later "not found" check must
// not replace that with "cannot tell".
for (const variant of ['unchanged', 'edited', 'empty']) {
  test(`the note's new workspace stays on screen: ${variant}`, async ({ browser }) => {
    test.skip(!ADMIN, 'needs the admin account');
    test.setTimeout(120_000);
    const other = `second_ws_${Date.now()}`;
    fs.mkdirSync(path.join(NOTES_DIR, other));
    fs.chmodSync(path.join(NOTES_DIR, other), 0o777);
    const admin = await login(browser, ADMIN, ADMIN_PASS);
    const users = JSON.parse((await call(admin, 'GET', '/admin/users')).text);
    for (const name of [USER, USER2]) {
      const id = (Array.isArray(users) ? users : users.users).find((u) => u.username === name).id;
      expect((await call(admin, 'POST', '/admin/grants', JSON.stringify({ user_id: id, namespace: other, path: '/', permission: 'write' }))).status).toBeLessThan(300);
    }
    await admin.context().close();
    const reader = await login(browser, USER, PASS);
    const mover = await login(browser, USER2, PASS2);
    const file = `e2e-ren-${Date.now()}.md`;
    const marker = variant === 'empty' ? '' : 'first line';
    try {
      await make(reader, file, variant === 'empty' ? '' : '# Plan\n\nfirst line\n');
      await open(reader, file, marker);
      await roomIfAny(reader);
      // Asking whether it is still there costs no download of the note.
      const downloads = [];
      reader.on('response', (res) => {
        const u = new URL(res.url());
        if (u.pathname === '/api/note' && u.searchParams.get('ns') === other && res.status() === 200) downloads.push(res.url());
      });
      const r = await call(mover, 'POST', '/transfer', JSON.stringify({ mode: 'move', from: { ns: NS, path: file }, to: { ns: other, path: file } }));
      expect(r.status, r.text).toBe(200);
      await expect(reader.locator(GONE)).toContainText(`This note is now in ${other}`, { timeout: 15_000 });
      if (variant === 'edited') expect((await call(mover, 'PUT', note(file, other), '# Plan\n\nfirst line\nedited there\n')).status).toBe(200);
      await reader.waitForTimeout(12_000); // two checks of the open note
      await expect(reader.locator(GONE)).toContainText(`This note is now in ${other}`, { timeout: 1000 });
      expect(downloads.length).toBeLessThanOrEqual(variant === 'edited' ? 1 : 0);
    } finally {
      await call(mover, 'DELETE', note(file, other));
      await reader.context().close();
      await mover.context().close();
      fs.rmSync(path.join(NOTES_DIR, other), { recursive: true, force: true });
    }
  });
}

// The note does not stay where the message said it went. Until it is back at
// its old path, it is not edited here: nothing typed there would be saved.
for (const mode of ['live', 'basic']) {
  for (const then of ['moved again there', 'deleted there', 'moved back']) {
    test(`${mode}: the new workspace banner follows what happens next: ${then}`, async ({ browser }) => {
      test.skip(!ADMIN, 'needs the admin account');
      test.setTimeout(150_000);
      const other = `second_ws_${Date.now()}`;
      fs.mkdirSync(path.join(NOTES_DIR, other));
      fs.chmodSync(path.join(NOTES_DIR, other), 0o777);
      const admin = await login(browser, ADMIN, ADMIN_PASS);
      const users = JSON.parse((await call(admin, 'GET', '/admin/users')).text);
      for (const name of [USER, USER2]) {
        const id = (Array.isArray(users) ? users : users.users).find((u) => u.username === name).id;
        expect((await call(admin, 'POST', '/admin/grants', JSON.stringify({ user_id: id, namespace: other, path: '/', permission: 'write' }))).status).toBeLessThan(300);
      }
      await admin.context().close();
      const reader = await login(browser, USER, PASS);
      const mover = await login(browser, USER2, PASS2);
      const file = `e2e-ren-${Date.now()}.md`;
      const at = (f) => path.join(NOTES_DIR, NS, f);
      const transfer = async (from, to) => {
        const r = await call(mover, 'POST', '/transfer', JSON.stringify({ mode: 'move', from, to }));
        expect(r.status, r.text).toBe(200);
      };
      const editable = async (yes) => {
        if (mode === 'basic') await expect(reader.locator(BASIC)).toBeEditable({ editable: yes });
        else await expect(reader.locator(LIVE)).toHaveAttribute('contenteditable', String(yes));
      };
      const typeAfter = async (words, more) => { await caretAfter(reader, words); await reader.keyboard.type(more); };
      try {
        await make(reader, file, '# Plan\n\nfirst line\n');
        await open(reader, file, 'first line');
        if (mode === 'basic') {
          await reader.locator('.toolbar button', { hasText: /^Basic$/ }).click();
          await expect(reader.locator(BASIC)).toBeVisible({ timeout: 15_000 });
        } else await roomIfAny(reader);
        await transfer({ ns: NS, path: file }, { ns: other, path: file });
        const banner = reader.locator(GONE);
        await expect(banner).toContainText(`This note is now in ${other}: ${file}`, { timeout: 15_000 });
        await editable(false);
        await expect(banner.getByRole('button', { name: 'Dismiss' })).toHaveCount(0);
        await reader.waitForTimeout(6000);
        if (then === 'moved again there') {
          expect((await call(mover, 'POST', `/move?ns=${other}&from=${file}&to=later-${file}`)).status).toBe(200);
          await expect(banner).toContainText(`later-${file}`, { timeout: 30_000 });
          await editable(false);
          return;
        }
        if (then === 'deleted there') {
          expect((await call(mover, 'DELETE', note(file, other))).status).toBe(200);
          await expect(banner).toContainText('cannot tell where it went', { timeout: 30_000 });
          await expect(banner.getByRole('button', { name: 'Open it there' })).toHaveCount(0);
          await editable(false);
          // A file is at the old path again (a restore, git sync).
          await make(mover, file, '# Plan\n\nfirst line\n');
        } else await transfer({ ns: other, path: file }, { ns: NS, path: file });
        await expect(banner).toHaveCount(0, { timeout: 30_000 });
        await editable(true);
        if (mode === 'live' && await serverHas(reader, 'sharedEditing')) await inRoom(reader);
        await typeAfter('first line', ' and on');
        await expect.poll(() => onDisk(file), { timeout: 20_000 }).toContain('first line and on');
        // Missing for a moment while typing: sent when it is back.
        fs.renameSync(at(file), at(`${file}.aside`));
        // The server's mount may see the rename late: type once it says so.
        await expect(banner).toContainText('cannot tell where it went', { timeout: 20_000 });
        await typeAfter('and on', ' gaptext');
        await expect(banner).toContainText('Your latest edits were not saved', { timeout: 20_000 });
        fs.renameSync(at(`${file}.aside`), at(file));
        if (mode === 'live' && await serverHas(reader, 'sharedEditing')) {
          // It is in the note's room again, and that room has shut: like any
          // shared note that went missing, it says so and offers the text.
          await expect(banner).toContainText('This note is back', { timeout: 30_000 });
          await expect(banner).toContainText('Your latest edits were not saved');
          await editable(false);
          await reader.context().grantPermissions(['clipboard-read', 'clipboard-write']);
          await banner.getByRole('button', { name: 'Copy text' }).click();
          expect(await reader.evaluate(() => navigator.clipboard.readText())).toContain('and on gaptext');
          return;
        }
        await expect.poll(() => onDisk(file), { timeout: 30_000 }).toContain('and on gaptext');
        await expect(banner).toHaveCount(0);
        await expect(reader.getByTestId('unsaved-banner')).toHaveCount(0);
      } finally {
        fs.rmSync(at(`${file}.aside`), { force: true });
        await call(mover, 'DELETE', note(`later-${file}`, other));
        await call(mover, 'DELETE', note(file, other));
        await call(mover, 'DELETE', note(file));
        await reader.context().close();
        await mover.context().close();
        fs.rmSync(path.join(NOTES_DIR, other), { recursive: true, force: true });
      }
    });
  }
}

// What a person can do on the old screen after being told the note is in
// another workspace, and after it comes back.
async function twoWorkspaces(browser, file, content) {
  const other = `second_ws_${Date.now()}`;
  fs.mkdirSync(path.join(NOTES_DIR, other));
  fs.chmodSync(path.join(NOTES_DIR, other), 0o777);
  const admin = await login(browser, ADMIN, ADMIN_PASS);
  const users = JSON.parse((await call(admin, 'GET', '/admin/users')).text);
  for (const name of [USER, USER2]) {
    const id = (Array.isArray(users) ? users : users.users).find((u) => u.username === name).id;
    expect((await call(admin, 'POST', '/admin/grants', JSON.stringify({ user_id: id, namespace: other, path: '/', permission: 'write' }))).status).toBeLessThan(300);
  }
  await admin.context().close();
  const reader = await login(browser, USER, PASS);
  const mover = await login(browser, USER2, PASS2);
  await make(reader, file, content);
  const transfer = async (from, to) => {
    const r = await call(mover, 'POST', '/transfer', JSON.stringify({ mode: 'move', from: { ns: from, path: file }, to: { ns: to, path: file } }));
    expect(r.status, r.text).toBe(200);
  };
  const followed = async () => {
    await transfer(NS, other);
    await expect(reader.locator(GONE)).toContainText(`This note is now in ${other}`, { timeout: 20_000 });
  };
  const done = async () => {
    await call(mover, 'DELETE', note(file, other));
    await call(mover, 'DELETE', note(file));
    await reader.context().close();
    await mover.context().close();
    fs.rmSync(path.join(NOTES_DIR, other), { recursive: true, force: true });
  };
  return { other, reader, mover, transfer, followed, done };
}
const button = (page, name) => page.locator('.toolbar button', { hasText: new RegExp(`^${name}$`) });

for (const start of ['live', 'basic']) {
  test(`started in ${start}, mode switched while followed: Live edits again once the note is back`, async ({ browser }) => {
    test.skip(!ADMIN, 'needs the admin account');
    test.setTimeout(150_000);
    const file = `e2e-ren-${Date.now()}.md`;
    const w = await twoWorkspaces(browser, file, '# Plan\n\nfirst line\n');
    const { reader } = w;
    try {
      await open(reader, file, 'first line');
      await roomIfAny(reader);
      if (start === 'basic') {
        await button(reader, 'Basic').click();
        await expect(reader.locator(BASIC)).toBeVisible({ timeout: 15_000 });
      }
      await w.followed();
      if (start === 'live') {
        await button(reader, 'Basic').click();
        await expect(reader.locator(BASIC)).toBeVisible({ timeout: 15_000 });
      }
      await button(reader, 'Live').click();
      await expect(reader.locator(LIVE)).toContainText('first line', { timeout: 15_000 });
      await reader.waitForTimeout(3000); // a room for the old path would have answered
      await expect(reader.locator(LIVE)).toHaveAttribute('contenteditable', 'false');
      await w.transfer(w.other, NS);
      await expect(reader.locator(GONE)).toHaveCount(0, { timeout: 30_000 });
      await expect(reader.locator(LIVE)).toHaveAttribute('contenteditable', 'true', { timeout: 20_000 });
      await expect(reader.locator('.editor-readonly-bar')).toHaveCount(0);
      await caretAfter(reader, 'first line');
      await reader.keyboard.type(' and on');
      await expect.poll(() => onDisk(file), { timeout: 20_000 }).toContain('first line and on');
    } finally {
      await w.done();
    }
  });
}

test('the new workspace banner is not left on a note that came back while another was open', async ({ browser }) => {
  test.skip(!ADMIN, 'needs the admin account');
  test.setTimeout(150_000);
  const file = `e2e-ren-${Date.now()}.md`;
  const beside = `beside-${file}`;
  const w = await twoWorkspaces(browser, file, '# Plan\n\nfirst line\n');
  const { reader } = w;
  try {
    await make(reader, beside, 'another note\n');
    await open(reader, file, 'first line');
    await roomIfAny(reader);
    await w.followed();
    await open(reader, beside, 'another note');
    await w.transfer(w.other, NS);
    await open(reader, file, 'first line');
    await expect(reader.locator(LIVE)).toHaveAttribute('contenteditable', 'true', { timeout: 20_000 });
    await expect(reader.locator(GONE)).toHaveCount(0);
  } finally {
    await call(w.mover, 'DELETE', note(beside));
    await w.done();
  }
});

test('a followed note cannot be ticked in Preview', async ({ browser }) => {
  test.skip(!ADMIN, 'needs the admin account');
  test.setTimeout(150_000);
  const file = `e2e-ren-${Date.now()}.md`;
  const content = '# Plan\n\n- [ ] task one\n\n| a |\n| - |\n| [ ] cell |\n';
  const w = await twoWorkspaces(browser, file, content);
  const { reader } = w;
  try {
    await open(reader, file, 'task one');
    await roomIfAny(reader);
    await reader.locator('button[title="Preview only"]').click();
    const box = reader.locator('.preview-pane input[type=checkbox], li.task-item > input[type=checkbox]').first();
    await expect(box).toBeEnabled({ timeout: 15_000 });
    await w.followed();
    await expect(box).toBeDisabled();
    await expect(reader.locator('input.task-cell-checkbox')).toHaveCount(0);
    expect(onDisk(file, w.other)).toContain('- [ ] task one');
  } finally {
    await w.done();
  }
});

test('a followed drawing cannot be drawn on', async ({ browser }) => {
  test.skip(!ADMIN, 'needs the admin account');
  test.setTimeout(150_000);
  const file = `e2e-ren-${Date.now()}.excalidraw.md`;
  const w = await twoWorkspaces(browser, file, '');
  const { reader } = w;
  try {
    test.skip(!await serverHas(reader, 'excalidraw'), 'drawings are disabled on this server');
    await reader.evaluate((h) => { window.location.hash = h; }, `#${NS}/${file}`);
    const rectangle = reader.locator('.excalidraw label[title*="Rectangle"]');
    await expect(rectangle).toBeVisible({ timeout: 30_000 });
    await w.followed();
    await expect(rectangle).toHaveCount(0);
  } finally {
    await w.done();
  }
});
