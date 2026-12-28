// What a person sees when a superadmin turns a feature off while they use it:
// the truth about it, and nothing they typed or drew is lost (T-114 to T-122).
//
// Runs in tests/e2e-browser.sh (single mode). The flip goes through the API,
// so for the page under test it is somebody else's. The page's clock is ours,
// so the once-a-minute check of the settings does not take a minute.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const NS = 'testing_workspace';
const KEYS = ['chat', 'notesFirst', 'taskBoard', 'marp', 'marpThemes', 'excalidraw', 'agentApprovals'];

let admin;
let dir;

test.beforeEach(async ({ request }, testInfo) => {
  const r = await request.post('/api/auth/login', { data: { username: USER, password: PASS } });
  const headers = { Authorization: `Bearer ${(await r.json()).token}` };
  const url = (path) => `/api/note?ns=${NS}&path=${encodeURIComponent(path)}`;
  admin = {
    flip: async (key, on) => expect((await request.put('/api/admin/features', { headers, data: { key, on } })).ok()).toBe(true),
    reset: (key) => request.delete(`/api/admin/features?key=${key}`, { headers }),
    create: async (path, text) => expect((await request.post(url(path), { headers, data: text })).ok()).toBe(true),
    read: async (path) => (await request.get(url(path), { headers })).text(),
    remove: (path) => request.delete(url(path), { headers }),
    theme: (name, css) => request.put('/api/marp/themes', { headers, data: { name, css } }),
    dropTheme: (name) => request.delete(`/api/marp/themes?name=${name}`, { headers }),
    post: (path, text) => request.post(`/api/chat?ns=${NS}&path=${encodeURIComponent(path)}`, { headers, data: text }),
  };
  dir = `feature-off-${testInfo.workerIndex}-${Date.now()}`;
});

test.afterEach(async () => {
  for (const key of KEYS) expect((await admin.reset(key)).ok()).toBe(true);
  await admin.remove(dir);
});

async function signIn(page, url = '/') {
  await page.clock.install();
  await page.goto(url);
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.sidebar-user-row')).toBeAttached({ timeout: 20_000 });
}

const settingsCheck = (page) => page.clock.runFor(61_000);
const chatUrl = (path) => `/#!chats/${NS}/${path}`;

test('T-114: an open chat says that chats are off, and goes on by itself', async ({ page }) => {
  await admin.flip('chat', true);
  await admin.create(`${dir}/room.md`, '---\nmdnest-chat: true\n---\n');
  await admin.post(`${dir}/room.md`, 'hello there');
  await signIn(page, chatUrl(`${dir}/room.md`));
  await expect(page.locator('.chat-bubble', { hasText: 'hello there' })).toBeVisible();
  const box = page.locator('.chat-draft');
  await box.fill('half a sentence');

  // The tab also looks at the settings 5 s after it opened. Let that pass.
  await page.clock.runFor(6_000);

  // A short slip with the switch: this tab has not looked at the settings yet.
  await admin.flip('chat', false);
  await page.clock.runFor(8_000);
  await expect(page.getByTestId('chat-gone')).toContainText('Chats is turned off on this server');
  await expect(page.getByTestId('chat-gone')).toContainText('Nothing was deleted');
  await expect(page.getByText('This chat was deleted')).toHaveCount(0);
  await admin.flip('chat', true);
  await page.clock.runFor(8_000);
  await expect(page.getByTestId('chat-gone')).toHaveCount(0);
  await expect(box).toHaveValue('half a sentence');

  // Off for longer: the tab knows, still says so, and comes back.
  await admin.flip('chat', false);
  await settingsCheck(page);
  await expect(page.getByTestId('chats-off')).toContainText('Nothing was deleted');
  await admin.flip('chat', true);
  await settingsCheck(page);
  await expect(page.locator('.chat-bubble', { hasText: 'hello there' })).toBeVisible();
  await expect(box).toHaveValue('half a sentence');
});

test('T-116: a task form with typed text stays when the board is turned off', async ({ page }) => {
  await admin.flip('taskBoard', true);
  await signIn(page);
  await page.locator('.toolbar-view-board').click();
  await page.getByRole('button', { name: '+ New task' }).click();
  const form = page.getByRole('dialog', { name: 'New task' });
  await form.getByLabel('Title', { exact: true }).fill('Order the cake');
  await form.locator('summary').click();
  await form.getByLabel('Notes').fill('chocolate, for twelve');
  await admin.flip('taskBoard', false);
  await form.getByRole('button', { name: 'Create' }).click();
  await expect(form.locator('.tb-error')).toContainText('Task board is turned off on this server');

  await settingsCheck(page);
  await expect(form.getByTestId('board-off')).toContainText('Task board was turned off');
  // Seen from the top of a long form too, and a click beside the form keeps it.
  await form.evaluate((el) => { el.scrollTop = 0; });
  await expect(form.getByTestId('board-off')).toBeInViewport({ ratio: 1 });
  await page.mouse.click(5, 5);
  await expect(form.getByLabel('Title', { exact: true })).toHaveValue('Order the cake');
  await expect(form.getByLabel('Notes')).toHaveValue('chocolate, for twelve');
  await expect(form.getByRole('button', { name: 'Create' })).toBeDisabled();
  await form.getByRole('button', { name: 'Copy text' }).click();
  await expect(form.getByRole('button', { name: 'Copied' })).toBeVisible();

  // Closed by the person: now the board goes too.
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.tb-panel')).toHaveCount(0);
});

test('T-117: the last strokes of a drawing are saved when drawings are turned off', async ({ page }) => {
  await admin.flip('excalidraw', true);
  const path = `${dir}/sketch.excalidraw.md`;
  await admin.create(path, '');
  await signIn(page, `/#${NS}/${path}`);
  const canvas = page.locator('.excalidraw canvas.interactive');
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  await page.clock.pauseAt(new Date(Date.now() + 10_000));
  // The minute check of the settings is asked but not answered yet, and then
  // the clock stands still. So the canvas's own half-second wait never ends,
  // and only the save before closing can write this shape.
  let answer;
  const held = new Promise((done) => { answer = done; });
  let asked = false;
  await page.route('**/api/config', async (route) => { asked = true; await held; await route.continue(); });
  await settingsCheck(page);
  await expect.poll(() => asked).toBe(true);
  await page.locator('label[title*="Rectangle"]').click();
  const box = await canvas.boundingBox();
  const x = box.x + box.width * 0.55;
  const y = box.y + box.height * 0.45;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 160, y + 120, { steps: 10 });
  await page.clock.runFor(50);
  await page.mouse.up();
  await page.clock.runFor(50);
  expect(await admin.read(path)).not.toContain('"type": "rectangle"');
  await admin.flip('excalidraw', false);
  answer();
  await expect(canvas).toHaveCount(0);
  await expect.poll(() => admin.read(path)).toContain('"type": "rectangle"');
});

test('T-119: an open deck follows the Shared slide themes switch both ways', async ({ page }) => {
  await admin.flip('marp', true);
  await admin.flip('marpThemes', true);
  expect((await admin.theme('switchtest', '/* @theme switchtest */ section { background: rgb(1, 2, 3); }')).ok()).toBe(true);
  try {
    await admin.create(`${dir}/deck.md`, '---\nmarp: true\ntheme: switchtest\n---\n\n# One\n');
    await signIn(page, `/#${NS}/${dir}/deck.md`);
    const themed = () => page.evaluate(() => {
      const css = [...document.querySelectorAll('iframe')].map((f) => f.srcdoc || f.contentDocument?.documentElement.outerHTML || '').join('')
        + document.documentElement.outerHTML + [...document.querySelectorAll('*')].map((e) => e.shadowRoot?.innerHTML || '').join('');
      return /rgb\(1, ?2, ?3\)/.test(css);
    });
    await expect(page.locator('.marp-deck-frame')).toBeVisible({ timeout: 20_000 });
    await expect.poll(themed).toBe(true);
    await admin.flip('marpThemes', false);
    await settingsCheck(page);
    await expect.poll(themed).toBe(false);
    await admin.flip('marpThemes', true);
    await settingsCheck(page);
    await expect.poll(themed).toBe(true);
  } finally {
    await admin.flip('marpThemes', true);
    await admin.dropTheme('switchtest');
  }
});

test('T-118: a line says that a feature in use went off, and nothing for one that is not', async ({ page }) => {
  await admin.flip('marp', true);
  await admin.flip('taskBoard', true);
  await admin.create(`${dir}/talk.md`, '---\nmarp: true\n---\n\n# One\n');
  await signIn(page, `/#${NS}/${dir}/talk.md`);
  await expect(page.locator('.marp-deck, .marp-slide, iframe').first()).toBeVisible({ timeout: 20_000 });
  const line = page.getByTestId('notice-bar');
  await admin.flip('taskBoard', false);
  await settingsCheck(page);
  await expect(page.locator('.toolbar-view-board')).toHaveCount(0);
  await expect(line).toHaveCount(0);
  await admin.flip('marp', false);
  await page.clock.runFor(60_000);
  await expect(line).toContainText('Slides was turned off for this server. Your notes are kept.');
  await page.clock.runFor(8_000);
  await expect(line).toHaveCount(0);
});

test('T-120: a link to a chat says that chats are off', async ({ page }) => {
  await admin.create(`${dir}/room.md`, '---\nmdnest-chat: true\n---\n');
  await admin.flip('chat', false);
  await signIn(page, chatUrl(`${dir}/room.md`));
  const off = page.getByTestId('chats-off');
  await expect(off).toContainText('Chats is turned off on this server');
  await expect(off).toContainText('this chat is kept');
  await expect(off).toContainText('from the Features screen');
  expect(page.url()).toContain(`#!chats/${NS}/`);
  await off.getByRole('button', { name: 'Back to notes' }).click();
  await expect(off).toHaveCount(0);
});
