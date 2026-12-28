// The top edge in Notes First: the sidebar header, the bar over the note and
// the chat header are one calm row (docs/dev/frontend.md, "The top bar in
// Notes First"). Each test makes its own files and removes them.
import { expect, test } from '@playwright/test';
import { chooseMode } from './note-mode.js';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
const HEIGHT = 52;
let made;
let headers;

const url = (route, params) => `/api/${route}?` + new URLSearchParams({ ns, ...params });

test.beforeEach(async ({ page }) => {
  made = [];
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeAttached();
  headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
});

test.afterEach(async ({ page }) => {
  await page.goto('about:blank'); // an open note can be saved again
  for (const path of made) await page.request.delete(url('note', { path }), { headers });
});

async function makeNote(page, name = 'Launch plan.md') {
  const dir = 'top-bar-' + Date.now();
  made.push(dir);
  const path = `${dir}/Projects/Kiosk/${name}`;
  const data = '# Launch plan\n\nText.\n\n## Goals\n\nMore text.\n';
  expect((await page.request.post(url('note', { path }), { headers, data })).ok()).toBe(true);
  return path;
}

async function makeChat(page) {
  const title = 'Bar chat ' + Date.now().toString(36);
  const path = title + '.md';
  made.push(path);
  expect((await page.request.post(url('chat/convert', { path, title }), { headers })).status()).toBe(201);
  return title;
}

async function open(page, path, width) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/?notesFirst=1&w=${width}#${ns}/${path}`);
  await expect(page.locator('.toolbar-path-base')).toHaveText(path.split('/').pop(), { timeout: 20_000 });
}

const box = (locator) => locator.evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { top: r.top, height: r.height };
});
const whole = (locator) => expect.poll(() => locator.evaluate((el) => {
  const outer = el.closest('.toolbar-path').getBoundingClientRect();
  const r = el.getBoundingClientRect();
  return el.scrollWidth <= el.clientWidth && r.left >= outer.left - 1 && r.right <= outer.right + 1;
}), { message: 'the name is not cut' }).toBe(true);

test('one height for every header, alone and beside a chat, in every mode', async ({ page }) => {
  const path = await makeNote(page);
  const title = await makeChat(page);
  for (const width of [2560, 1280]) {
    await open(page, path, width);
    for (const mode of ['Live', 'Basic', 'Preview']) {
      await chooseMode(page, mode);
      expect(await box(page.locator('.toolbar'))).toEqual({ top: 0, height: HEIGHT });
      // Preview keeps no second row of its own.
      await expect(page.locator('.preview-toolbar')).toHaveCount(0);
    }
    await page.getByTestId('nf-chats').click();
    await page.locator('.chat-list-item', { hasText: title }).click();
    const beside = page.getByRole('button', { name: 'Beside note', exact: true });
    if (width === 2560) await beside.click();
    await expect(page.locator('.nf-split')).toBeVisible();
    for (const header of ['.sidebar-header', '.toolbar', '.chat-room-header']) {
      expect(await box(page.locator(header)), `${header} at ${width}`).toEqual({ top: 0, height: HEIGHT });
    }
    await whole(page.locator('.toolbar-path-base'));
    await whole(page.locator('.toolbar-path-parent'));
    await expect(page.locator('.toolbar-path')).toHaveAttribute('title', path);
    await page.screenshot({ path: test.info().outputPath(`bar-${width}.png`) });
  }
});

test('a phone shows one row, the whole name, and the rest in the menu', async ({ page }) => {
  const path = await makeNote(page);
  await makeChat(page);
  await open(page, path, 390);
  expect(await box(page.locator('.toolbar'))).toEqual({ top: 0, height: HEIGHT });
  await whole(page.locator('.toolbar-path-base'));
  await expect(page.getByTestId('toolbar-chats')).toBeInViewport({ ratio: 1 });
  expect(await page.locator('.toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const button of await page.locator('.toolbar button:visible').all()) {
    expect((await box(button)).height, await button.getAttribute('title')).toBeGreaterThanOrEqual(40);
  }
  await page.locator('.toolbar-more-btn').click();
  const menu = page.locator('.toolbar-more-menu');
  for (const name of ['Outline', 'Stickies', 'Show in tree', 'Rename', 'Delete']) {
    await expect(menu.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  await page.screenshot({ path: test.info().outputPath('phone-menu.png') });
});

test('every control says what it is, and none is offered twice', async ({ page }) => {
  const path = await makeNote(page);
  await open(page, path, 1280);
  const bare = await page.locator('.sidebar-header, .toolbar').evaluateAll((bars) => bars
    .flatMap((bar) => [...bar.querySelectorAll('button, select')])
    .filter((el) => !el.title).map((el) => el.outerHTML.slice(0, 120)));
  expect(bare).toEqual([]);
  // The sidebar has the Chats tab; the bar does not repeat it.
  await expect(page.getByTestId('toolbar-chats')).toHaveCount(0);

  await page.locator('.toolbar-more-btn').click();
  const inBar = await page.locator('.toolbar .bar-tools > button').evaluateAll((els) => els.map((el) => el.textContent.trim()));
  const inMenu = await page.locator('.toolbar-more-menu [role=menuitem]').evaluateAll((els) => els.map((el) => el.textContent.trim()));
  expect(inBar.filter((label) => label && inMenu.includes(label))).toEqual([]);
  expect(new Set(inMenu).size).toBe(inMenu.length);
  await page.keyboard.press('Escape');
  await expect(page.locator('.toolbar-more-menu')).toHaveCount(0);

  // Preview's own actions join the menu, and work from there.
  await page.getByTestId('nf-mode').getByRole('button', { name: 'Preview' }).click();
  await page.locator('.toolbar-more-btn').click();
  await expect(page.getByRole('menuitem', { name: 'Export PDF' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Collapse all sections' }).click();
  await expect(page.locator('.preview-pane').getByText('More text.')).toBeHidden();
  await page.locator('.toolbar-more-btn').click();
  await page.getByRole('menuitem', { name: 'Expand all sections' }).click();
  await expect(page.locator('.preview-pane').getByText('More text.')).toBeVisible();
});

test('a long name keeps its room: the tools shrink first', async ({ page }) => {
  const path = await makeNote(page, 'A rather long name for the spring launch plan.md');
  await open(page, path, 1280);
  await whole(page.locator('.toolbar-path-base'));
  await page.setViewportSize({ width: 960, height: 900 });
  await whole(page.locator('.toolbar-path-base'));
  await expect(page.getByTestId('toolbar-outline').locator('.bar-label')).toBeHidden();
  await page.setViewportSize({ width: 2000, height: 900 });
  await expect(page.getByTestId('toolbar-outline').locator('.bar-label')).toBeVisible();
});

test('features that are off leave no entry, no gap and no empty group', async ({ page }) => {
  const path = await makeNote(page);
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), taskBoard: false, excalidraw: false, marp: false, pages: { enabled: false } } });
  });
  for (const width of [1280, 390]) {
    await open(page, path, width);
    await page.locator('.toolbar-more-btn').click();
    const menu = page.locator('.toolbar-more-menu');
    await expect(menu.getByRole('menuitem', { name: 'Settings' })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: /Task board|Pages/ })).toHaveCount(0);
    // A line only ever stands between two groups with entries.
    const groups = await menu.getByRole('group').evaluateAll((els) => els.map((el) => ({
      items: el.querySelectorAll('[role=menuitem]').length, lines: el.querySelectorAll('[role=separator]').length })));
    expect(groups.every((g) => g.items > 0)).toBe(true);
    expect(groups.map((g) => g.lines)).toEqual(groups.map((_, i) => (i ? 1 : 0)));
  }
});

// "Live" is the editor's button, so the connection has words of its own. The
// server's side of the socket is played here: this stack has no accounts.
for (const answers of [true, false]) {
  test(`the connection sign says ${answers ? 'Connected' : 'Not connected'} and keeps the bar one row`, async ({ page }) => {
    const path = await makeNote(page);
    await page.route('**/api/config', async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), liveCollab: true } });
    });
    await page.routeWebSocket(/\/api\/ws/, (ws) => {
      if (!answers) { ws.close(); return; }
      ws.onMessage((text) => {
        const m = JSON.parse(text);
        if (m.type === 'join') ws.send(JSON.stringify({ type: 'joined', ns: m.ns, path: m.path, seq: m.seq }));
      });
    });
    const words = answers ? 'Connected' : 'Not connected';
    for (const width of [1280, 390]) {
      await open(page, path, width);
      const sign = page.locator('.toolbar .ws-status');
      await expect(sign).toHaveAttribute('aria-label', words, { timeout: 15_000 });
      await expect(sign).toHaveAttribute('title', answers ? /see your changes/ : /Changes save normally/);
      expect(await box(page.locator('.toolbar'))).toEqual({ top: 0, height: HEIGHT });
      expect(await page.locator('.toolbar').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(page.locator('.toolbar-more-btn')).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: test.info().outputPath(`sign-${width}.png`) });
    }
    await page.locator('.toolbar-more-btn').click();
    await expect(page.locator('.toolbar-more-status')).toHaveText(words);
  });
}
