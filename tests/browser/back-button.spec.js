// The browser's Back button goes to the screen before, and a reload stays on
// the same screen. Every move used to replace the one history entry the tab
// had, so Back left mdnest from anywhere (T-216).
//
// Moves are made the way a person makes them (the tree, the menus, the chat
// list): a link put in the address bar adds an entry by itself, in the
// browser, and would pass without the app doing anything.
//
// The Admin Panel and a workspace somebody lost are in admin-panel.spec.js,
// which needs a team install.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
const other = process.env.MDNEST_TEST_NS2 || 'zz_e2e_target';


test.beforeEach(() => { test.slow(); });

let api;
let id;
let made;

test.beforeEach(async ({ request }) => {
  const { token } = await (await request.post('/api/auth/login', { data: { username: USER, password: PASS } })).json();
  const headers = { Authorization: `Bearer ${token}` };
  const at = (path, where = ns) => `/api/note?${new URLSearchParams({ ns: where, path })}`;
  id = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  made = [];
  api = {
    note: async (name, text) => {
      const path = `Back-${id}-${name}.md`;
      expect((await request.post(at(path), { headers, data: text })).ok()).toBe(true);
      made.push(path);
      return path;
    },
    chat: async (name) => {
      const c = { ns, path: `Back-${id}-${name}.md`, title: `Back ${name} ${id}` };
      expect((await request.post(`/api/chat/convert?${new URLSearchParams(c)}`, { headers })).status()).toBe(201);
      made.push(c.path);
      return c;
    },
    read: async (path) => (await request.get(at(path), { headers })).text(),
    remove: (path) => request.delete(at(path), { headers }),
    flip: async (key, on) => expect((await request.put('/api/admin/features', { headers, data: { key, on } })).ok()).toBe(true),
    reset: (key) => request.delete(`/api/admin/features?key=${key}`, { headers }),
  };
});

test.afterEach(async ({ page }) => {
  await page.goto('about:blank'); // an open note could be saved again
  for (const path of made) await api.remove(path);
});

// Signed in, with one note open. The page before mdnest in this tab is
// /api/config, so a Back that leaves mdnest is easy to see.
async function start(page, path, { phone = false, classic = false } = {}) {
  await page.setViewportSize(phone ? { width: 390, height: 844 } : { width: 1280, height: 850 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.toolbar').first()).toBeVisible({ timeout: 20_000 });
  await page.goto('/api/config');
  await page.goto(`/?notesFirst=${classic ? 0 : 1}#${ns}/${path}`);
  await onNote(page, path);
  return config;
}

const onNote = (page, path) => expect(page.locator('.toolbar-path')).toContainText(path, { timeout: 20_000 });
const address = (page) => page.evaluate(() => decodeURIComponent(location.hash));
const errors = (page) => page.locator('[data-testid="notice-bar"].error');
const heading = (page) => page.locator('.chat-room-title h2');
const board = (page) => page.locator('.tb-panel');

async function pick(page, path) {
  if (await page.locator('.toolbar-hamburger').isVisible()) await page.locator('.toolbar-hamburger').click();
  await page.locator('.sidebar .tree-row', { hasText: path }).click();
  await onNote(page, path);
}
async function menu(page, name) {
  await page.locator('.toolbar-more-btn').first().click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}
async function openChat(page, chat) {
  if (await page.locator('.toolbar-hamburger').isVisible()) await page.locator('.toolbar-hamburger').click();
  await page.getByTestId('nf-chats').click();
  await page.locator('.chat-list-item', { hasText: chat.title }).click();
  await expect(heading(page)).toHaveText(chat.title);
}
const needsChat = (config) => test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');

test('Back and Forward go through the notes, the board and the workspaces', async ({ page }) => {
  const a = await api.note('groceries', '# Groceries\n\nflour\n');
  const b = await api.note('weekend', '# Weekend plan\n\nshed\n');
  await start(page, a);
  await pick(page, b);
  await page.goBack();
  await onNote(page, a);
  await expect(page.locator('.editor-wrapper')).toContainText('flour');
  expect(await address(page)).toBe(`#${ns}/${a}`);
  await page.goForward();
  await onNote(page, b);

  await menu(page, 'Task board');
  await expect(board(page)).toBeVisible();
  await page.goBack();
  await expect(board(page)).toHaveCount(0);
  await onNote(page, b);
  await page.goForward();
  await expect(board(page)).toBeVisible();
  await page.goBack();
  await expect(board(page)).toHaveCount(0);

  const workspaces = page.locator('.sidebar .ns-select');
  test.skip(!(await workspaces.locator(`option[value="${other}"]`).count()), 'Requires a second workspace');
  await workspaces.selectOption(other);
  await expect.poll(() => address(page)).toContain(`#${other}`);
  await page.goBack();
  await onNote(page, b);
  await expect(workspaces).toHaveValue(ns);
  expect(await address(page)).toBe(`#${ns}/${b}`);
  await expect(errors(page)).toHaveCount(0);
});

// T-242: the workspace list can be used before the first load is complete. A
// workspace picked then was written over the only entry, so Back left mdnest.
test('a workspace picked while the page still loads is a Back step', async ({ page }) => {
  const a = await api.note('early', '# Early\n');
  await start(page, a);
  const workspaces = page.locator('.sidebar .ns-select');
  test.skip(!(await workspaces.locator(`option[value="${other}"]`).count()), 'Requires a second workspace');
  for (const [from, first] of [['/', `#${ns}`], [`/#${ns}/${a}`, `#${ns}/${a}`]]) {
    await page.evaluate((w) => localStorage.removeItem(`mdnest_last_path:${w}`), ns);
    await page.goto('/api/config');
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route('**/api/config', async (route) => {
      if (route.request().resourceType() !== 'document') await held;
      await route.continue();
    });
    await page.goto(from);
    await expect(workspaces).toHaveValue(ns, { timeout: 20_000 });
    await workspaces.selectOption(other);
    await expect.poll(() => address(page)).toBe(`#${other}`);
    release();
    // The Chats button waits for the held answer: the load is complete.
    await expect(page.getByTestId('toolbar-chats')).toBeVisible();
    await expect(workspaces).toHaveValue(other);
    await page.goBack();
    await expect(workspaces).toHaveValue(ns);
    await expect.poll(() => address(page)).toBe(first);
    await page.goForward();
    await expect(workspaces).toHaveValue(other);
    await expect(errors(page)).toHaveCount(0);
    await page.unroute('**/api/config');
  }
});

for (const phone of [true, false]) {
  test(`classic layout, ${phone ? 'phone' : 'wide'}: Back from a chat shows the note, Back again the note before`, async ({ page }) => {
    const a = await api.note('one', '# One\n');
    const b = await api.note('two', '# Two\n');
    const chat = await api.chat('talk');
    const config = await start(page, a, { phone, classic: true });
    test.skip(!config.chat, 'Requires chat');
    await pick(page, b);
    if (phone) await page.locator('.toolbar-hamburger').click();
    await page.locator('.sidebar .tree-row', { hasText: chat.path }).click();
    await expect.poll(() => address(page)).toBe(`#!chats/${ns}/${chat.path}`);
    await page.goBack();
    await onNote(page, b);
    await expect.poll(() => address(page)).toBe(`#${ns}/${b}`);
    await page.goBack();
    await onNote(page, a);
    await page.goForward();
    await onNote(page, b);
    await expect(errors(page)).toHaveCount(0);
  });
}

test('closing the board with its own button does not leave a Back step that reopens it', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n');
  await start(page, a);
  await pick(page, b);
  await menu(page, 'Task board');
  await expect(board(page)).toBeVisible();
  await page.locator('.tb-back').first().click();
  await expect(board(page)).toHaveCount(0);
  await expect.poll(() => address(page)).toBe(`#${ns}/${b}`);
  await page.goBack();
  await onNote(page, a);
  await expect(board(page)).toHaveCount(0);
});

test('Back from the milestones shows the board view that was there before', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  await start(page, a);
  await menu(page, 'Task board');
  await expect(board(page)).toBeVisible();
  await page.getByRole('button', { name: 'Milestones', exact: true }).click();
  await expect.poll(() => address(page)).toBe(`#!milestones/${ns}`);
  await page.goBack();
  await expect.poll(() => address(page)).toBe(`#!board/${ns}/${a}`);
  await expect(page.getByRole('button', { name: '+ New task' })).toBeVisible();
  await page.goBack();
  await onNote(page, a);
  await expect(board(page)).toHaveCount(0);
});

for (const phone of [true, false]) {
  test(`${phone ? 'phone' : 'wide'}: Back from a chat shows the note under it`, async ({ page }) => {
    const a = await api.note('one', '# One\n');
    const b = await api.note('two', '# Two\n\nunder the chat\n');
    const chat = await api.chat('talk');
    needsChat(await start(page, a, { phone }));
    await pick(page, b);
    await openChat(page, chat);
    await page.goBack();
    await expect(heading(page)).toHaveCount(0);
    await onNote(page, b);
    await expect(page.locator('.editor-wrapper')).toBeVisible();
    await page.goForward();
    await expect(heading(page)).toHaveText(chat.title);
    // Closed with its own button: Back goes to the note before, not to the chat.
    await page.locator('.chat-room-header').getByRole('button', { name: phone ? 'Back' : 'Close chat', exact: true }).click();
    await expect(heading(page)).toHaveCount(0);
    await page.waitForTimeout(300);
    await page.goBack();
    await onNote(page, a);
    await expect(heading(page)).toHaveCount(0);
  });
}

for (const phone of [false, true]) {
  test(`${phone ? 'phone' : 'wide'}: a note link pasted over a full-size chat is one Back step`, async ({ page }) => {
    const a = await api.note('one', '# One\n');
    const b = await api.note('two', '# Two\n');
    const chat = await api.chat('talk');
    needsChat(await start(page, a, { phone }));
    await openChat(page, chat);
    await expect(page.locator('.toolbar-path')).toBeHidden();
    await page.evaluate((hash) => { location.hash = hash; }, `#${ns}/${b}`);
    await onNote(page, b);
    const room = page.locator('.nf-room');
    if (phone) await expect(room).toHaveCount(0);
    else await expect(room).toHaveClass(/nf-split/);
    await page.goBack();
    // The chat again. Where both fit, the note before shows beside it.
    await expect(heading(page)).toHaveText(chat.title);
    await expect.poll(() => address(page)).toBe(`#${ns}/${a}`);
    if (!phone) {
      await onNote(page, a);
      await expect(room).toHaveClass(/nf-split/);
    }
    await page.goBack();
    await expect(room).toHaveCount(0);
    await onNote(page, a);
    await expect(errors(page)).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/api\/config/);
  });
}

test('a chat stays open after a reload, and Back then closes it', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const chat = await api.chat('talk');
  needsChat(await start(page, a));
  await menu(page, 'Task board');
  await expect(board(page)).toBeVisible();
  await openChat(page, chat);
  await page.reload();
  await expect(heading(page)).toHaveText(chat.title, { timeout: 20_000 });
  await page.goBack();
  await expect(heading(page)).toHaveCount(0);
  await expect(board(page)).toBeVisible();
  await page.goBack();
  await onNote(page, a);
  await expect(board(page)).toHaveCount(0);
});

test('phone: Back closes Settings and stays on the note', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  await start(page, a, { phone: true });
  await menu(page, 'Settings');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();
  await page.goBack();
  await expect(settings).toHaveCount(0);
  await onNote(page, a);
  // Closed with its button: no step is left behind, so Back leaves mdnest.
  await menu(page, 'Settings');
  await settings.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(settings).toHaveCount(0);
  await page.waitForTimeout(300);
  await page.goBack();
  await expect(page).toHaveURL(/\/api\/config$/);
});

test('Back closes a small dialog first, and never throws typed text away', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n');
  await start(page, a);
  await pick(page, b);
  await menu(page, 'Rename');
  const rename = page.getByTestId('name-dialog');
  await expect(rename).toBeVisible();
  await page.goBack();
  await expect(rename).toHaveCount(0);
  await onNote(page, b);
  await expect.poll(() => address(page)).toBe(`#${ns}/${b}`);

  await menu(page, 'Task board');
  await page.getByRole('button', { name: '+ New task' }).click();
  const form = page.getByRole('dialog', { name: 'New task' });
  await form.getByRole('textbox').first().fill('Half a task');
  await page.goBack();
  await page.waitForTimeout(500);
  await expect(form.getByRole('textbox').first()).toHaveValue('Half a task');
  expect(await address(page)).toBe(`#!board/${ns}/${b}`);
  // A link opened while the form holds text waits too.
  await page.evaluate((h) => { location.hash = h; }, `#${ns}/${a}`);
  await page.waitForTimeout(500);
  await expect(form.getByRole('textbox').first()).toHaveValue('Half a task');
  await expect.poll(() => address(page)).toBe(`#!board/${ns}/${b}`);
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(form).toHaveCount(0);
  await page.waitForTimeout(200);
  await page.goBack();
  await onNote(page, b);
  await expect(board(page)).toHaveCount(0);
});

const editor = (page) => page.locator('.editor-wrapper .ProseMirror').first();
async function type(page, words) {
  await editor(page).locator('p', { hasText: 'start here' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(words);
}

test('text typed just before Back is saved', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n\nstart here\n');
  await start(page, a);
  await pick(page, b);
  await type(page, ' typed then back');
  await page.goBack();
  await onNote(page, a);
  await expect.poll(() => api.read(b), { timeout: 20_000 }).toContain('start here typed then back');
});

test('Back while saves are failing keeps the text and saves it later', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n\nstart here\n');
  await start(page, a);
  await pick(page, b);
  const broken = (route) => (route.request().method() === 'PUT' ? route.fulfill({ status: 502, body: 'bad gateway' }) : route.fallback());
  await page.route('**/api/note?**', broken);
  await type(page, ' kept words');
  await page.goBack();
  await onNote(page, a);
  await page.goForward();
  await onNote(page, b);
  await expect(editor(page)).toContainText('start here kept words');
  await page.unroute('**/api/note?**', broken);
  await expect.poll(() => api.read(b), { timeout: 40_000 }).toContain('start here kept words');
});

test('Back with the network off stays on the note, with the text, until it is back', async ({ page, context }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n\nstart here\n');
  await start(page, a);
  await pick(page, b);
  try {
    await context.setOffline(true);
    await type(page, ' offline words');
    await page.evaluate(() => history.back());
    await expect(errors(page)).toContainText('Could not open', { timeout: 15_000 });
    await onNote(page, b);
    await expect(editor(page)).toContainText('start here offline words');
    await expect.poll(() => address(page)).toBe(`#${ns}/${b}`);
  } finally {
    await context.setOffline(false);
  }
  await expect.poll(() => api.read(b), { timeout: 40_000 }).toContain('start here offline words');
  // The step is still there.
  await page.goBack();
  await onNote(page, a);
});

test('Back when the sign-in has ended puts the text aside and saves it after signing in', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n\nstart here\n');
  await start(page, a);
  await pick(page, b);
  await page.route('**/api/**', (route) => (/\/api\/(config|auth)/.test(route.request().url())
    ? route.fallback() : route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"unauthorized"}' })));
  await type(page, ' ended words');
  await page.evaluate(() => history.back());
  await expect(page.locator('input[name=username]')).toBeVisible({ timeout: 20_000 });
  await page.unroute('**/api/**');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect.poll(() => api.read(b), { timeout: 40_000 }).toContain('start here ended words');
});

test('what the app corrects by itself adds no step', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n');
  await start(page, a);
  await pick(page, b);
  await menu(page, 'Rename');
  const dialog = page.getByTestId('name-dialog');
  await dialog.locator('input').fill(`Back-${id}-renamed.md`);
  await dialog.locator('input').press('Enter');
  made.push(`Back-${id}-renamed.md`);
  await onNote(page, `Back-${id}-renamed.md`);
  await page.goBack();
  await onNote(page, a);
  await page.goForward();
  await onNote(page, `Back-${id}-renamed.md`);
  await expect(errors(page)).toHaveCount(0);
});

test('Back skips a note that is gone, without an error or a loop', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n');
  const c = await api.note('three', '# Three\n');
  await start(page, a);
  await pick(page, b);
  await pick(page, c);
  await api.remove(b);
  await page.goBack();
  await onNote(page, a);
  await expect(errors(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/api\/config$/);
});

test('Back to a first note that is gone stays on the open note, and the next Back leaves', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n\nstill here\n');
  await start(page, a);
  await pick(page, b);
  await api.remove(a);
  await page.goBack();
  await expect.poll(() => address(page)).toBe(`#${ns}/${b}`);
  await onNote(page, b);
  await expect(editor(page)).toContainText('still here');
  await expect(errors(page)).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/api\/config$/);
});

test('Back skips a chat that is gone', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n');
  const chat = await api.chat('talk');
  needsChat(await start(page, a));
  await openChat(page, chat);
  await page.getByTestId('nf-files').click();
  await pick(page, b);
  if (await heading(page).count()) await page.locator('.chat-room-header').getByRole('button', { name: 'Close chat' }).click();
  await api.remove(chat.path);
  await page.goBack();
  await page.goBack();
  await onNote(page, a);
  await expect(heading(page)).toHaveCount(0);
  await expect(errors(page)).toHaveCount(0);
});

test('Back past a board and a chat that were switched off meanwhile', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const b = await api.note('two', '# Two\n');
  const chat = await api.chat('talk');
  needsChat(await start(page, a));
  try {
    await openChat(page, chat);
    await page.locator('.chat-room-header').getByRole('button', { name: 'Close chat' }).click();
    await openChat(page, chat);
    await page.getByTestId('nf-files').click();
    await pick(page, b);
    if (await heading(page).count()) await page.locator('.chat-room-header').getByRole('button', { name: 'Close chat' }).click();
    await expect(heading(page)).toHaveCount(0);
    await menu(page, 'Task board');
    await expect(board(page)).toBeVisible();
    await page.locator('.tb-back').first().click();
    await expect(board(page)).toHaveCount(0);
    await menu(page, 'Task board');
    await page.locator('.sidebar .tree-row', { hasText: a }).click();
    await expect.poll(() => address(page)).toBe(`#!board/${ns}/${a}`);
    await page.locator('.tb-back').first().click();
    await onNote(page, a);
    await api.flip('taskBoard', false);
    await api.flip('chat', false);
    await page.reload(); // reads the switches again
    await onNote(page, a);
    // The board over this note is the same screen now, so it is not a stop.
    await page.goBack();
    await onNote(page, b);
    await expect(board(page)).toHaveCount(0);
    // However many entries there were for the note and its chat: Back ends on
    // the note, then outside, and never shows an error.
    for (let i = 0; i < 8 && !page.url().includes('/api/config'); i += 1) {
      await page.goBack();
      await page.waitForTimeout(400);
      if (page.url().includes('/api/config')) break;
      await expect(board(page)).toHaveCount(0);
      await expect(heading(page)).toHaveCount(0);
      await expect(errors(page)).toHaveCount(0);
    }
    expect(page.url()).toContain('/api/config');
  } finally {
    await api.reset('taskBoard');
    await api.reset('chat');
  }
});

test('a single-user install has no Admin Panel address', async ({ page }) => {
  const a = await api.note('one', '# One\n');
  const config = await start(page, a);
  test.skip(config.authMode === 'multi', 'single-user installs only');
  await page.evaluate(() => { location.hash = '#!admin/people'; });
  await expect.poll(() => address(page)).toBe(`#${ns}/${a}`);
  await onNote(page, a);
  await page.goto('/?again=1#!admin/people');
  await expect(page.locator('.toolbar').first()).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => address(page)).toContain(`#${ns}`);
  await expect(page.locator('.admin-panel')).toHaveCount(0);
  await expect(errors(page)).toHaveCount(0);
});
