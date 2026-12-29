import { test, expect } from '@playwright/test';

// The chat layout rules in docs/dev/frontend.md ("Where a chat sits in Notes
// First"), walked move by move. The row numbers are the table in the task
// that wrote the rules down: every row, the moves nobody had walked before, at
// a wide and a narrow width.

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
const other = process.env.MDNEST_TEST_NS2 || 'zz_e2e_target';
const file = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
let loads = 0;

// Each test walks many moves in a row.
test.describe.configure({ timeout: 120_000 });

async function signIn(page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/');
  const config = await page.evaluate(async () => (await fetch('/api/config')).json());
  test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
  const headers = { Authorization: 'Bearer ' + await page.evaluate(() => localStorage.getItem('mdnest_token')) };
  const list = await (await page.request.get('/api/namespaces', { headers })).json();
  const names = (Array.isArray(list) ? list : list.namespaces || []).map(n => typeof n === 'string' ? n : n.name);
  test.skip(!names.includes(other), 'Requires a second workspace (' + other + ')');
  return { config, headers };
}

// Two chats in the first workspace, one chat and one note in the second.
// Everything is deleted again in cleanup().
async function seed(page, headers) {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const made = [];
  const chat = async (where, name) => {
    const c = { ns: where, path: `Layout-${name}-${id}.md`, title: `Layout ${name} ${id}` };
    const params = new URLSearchParams(c);
    expect((await page.request.post('/api/chat/convert?' + params, { headers })).status()).toBe(201);
    made.push(c);
    return c;
  };
  const a = await chat(ns, 'A');
  const a2 = await chat(ns, 'A2');
  const b = await chat(other, 'B');
  const note = { ns: other, path: `layout-note-${id}.md` };
  expect((await page.request.post('/api/note?' + new URLSearchParams(note), {
    headers, data: '# Layout note\n\nA note in the second workspace.\n',
  })).ok()).toBe(true);
  made.push(note);
  const cleanup = async () => {
    for (const m of made) await page.request.delete('/api/note?' + new URLSearchParams({ ns: m.ns, path: m.path }), { headers });
  };
  return { id, a, a2, b, note, cleanup };
}

function ui(page) {
  const room = page.locator('.nf-room');
  return {
    room,
    heading: page.locator('.chat-room-title h2'),
    main: page.locator('.main'),
    path: page.locator('.toolbar-path'),
    welcome: page.locator('.nf-welcome'),
    errors: page.locator('[data-testid="notice-bar"].error'),
    chatsTab: page.getByTestId('nf-chats'),
    filesTab: page.getByTestId('nf-files'),
    beside: page.getByRole('button', { name: 'Beside note', exact: true }),
    expand: page.getByTestId('chat-expand'),
    close: page.locator('.chat-room-header').getByRole('button', { name: 'Close chat' }),
    item: title => page.locator('.chat-list-item', { hasText: title }),
    switchTo: where => page.locator('.sidebar .ns-select').selectOption(where),
  };
}

// A workspace remembers the note last picked in its file tree; a workspace
// switch opens it again.
async function rememberNote(page, where, path) {
  await page.goto(`/?notesFirst=1&load=${++loads}#${where}`);
  await page.locator('.sidebar .tree-row', { hasText: path }).click();
  await expect(page.locator('.toolbar-path')).toContainText(path, { timeout: 20_000 });
}

// A full page load each time: a change of the hash alone is handled as a
// link inside the app, which is not the move being set up here.
async function openNote(page, where, path) {
  await page.goto(`/?notesFirst=1&load=${++loads}#${where}/${path}`);
  await expect(page.locator('.toolbar-path')).toContainText(path, { timeout: 20_000 });
}

// T-213: the address changed and the chat stayed on the screen.
for (const width of [1440, 390]) {
  test(`The address of a note shows the note when a chat fills the screen (${width})`, async ({ page }) => {
    const { headers } = await signIn(page, width);
    const s = await seed(page, headers);
    const u = ui(page);
    const paste = (hash) => page.evaluate((h) => { location.hash = h; }, hash);
    const inView = async (path) => {
      await expect(u.main).toBeVisible({ timeout: 20_000 });
      await expect(u.path).toContainText(path, { timeout: 20_000 });
      if (width > 1000) await expect(u.room).toHaveClass(/nf-split/);
      else await expect(page.getByTestId('nf-back')).toBeVisible();
    };
    try {
      await page.goto(`/?notesFirst=1&load=${++loads}#!chats/${ns}/${s.a.path}`);
      await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
      await expect(u.main).toBeHidden();
      await paste(`#${ns}/${file}`);
      await inView(file);
      // For this once: the layout choice is still full size.
      expect(await page.evaluate(() => localStorage.getItem('mdnest_chat_layout'))).not.toBe('beside');

      // The address of a chat still opens the chat.
      await paste(`#${ns}/${s.a2.path}`);
      await expect(u.heading).toHaveText(s.a2.title, { timeout: 20_000 });
      // A note of another workspace.
      await paste(`#${other}/${s.note.path}`);
      await expect(u.main).toBeVisible({ timeout: 20_000 });
      await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    } finally {
      await s.cleanup();
    }
  });
}

test('Every row of the layout table holds at a wide window', async ({ page }) => {
  const { headers } = await signIn(page);
  const s = await seed(page, headers);
  const u = ui(page);
  try {
    // The second workspace remembers its note, the way a person who worked
    // there before would have it.
    await rememberNote(page, other, s.note.path);
    await rememberNote(page, ns, file);

    // Row 10: a note, no chat. Chats shows the list and leaves the note alone.
    await u.chatsTab.click();
    await expect(u.item(s.a.title)).toBeVisible();
    await expect(u.main).toBeVisible();
    await expect(u.welcome).toHaveCount(0);

    // The first chat ever opens full size, then "Beside note" is the choice.
    await u.item(s.a.title).click();
    await expect(u.heading).toHaveText(s.a.title);
    await expect(u.room).toHaveClass(/nf-focus/);
    await u.beside.click();
    await expect(u.room).toHaveClass(/nf-split/);

    // Row 6: the Chats tab keeps the layout.
    await u.chatsTab.click();
    await expect(u.room).toHaveClass(/nf-split/);
    await expect(u.main).toBeVisible();

    // Row 7: another chat from the list, still beside.
    await u.item(s.a2.title).click();
    await expect(u.heading).toHaveText(s.a2.title);
    await expect(u.room).toHaveClass(/nf-split/);
    await u.item(s.a.title).click();
    await expect(u.heading).toHaveText(s.a.title);
    await expect(u.room).toHaveClass(/nf-split/);

    // Row 8: the Files tab keeps the layout.
    await u.filesTab.click();
    await expect(u.filesTab).toHaveAttribute('aria-pressed', 'true');
    await expect(u.room).toHaveClass(/nf-split/);

    // Row 5: a reload keeps the chat and the layout.
    await page.reload();
    await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);

    // Row 9: close the chat, then Chats brings it back beside the note.
    await u.close.click();
    await expect(u.room).toHaveCount(0);
    await u.chatsTab.click();
    await expect(u.heading).toHaveText(s.a.title);
    await expect(u.room).toHaveClass(/nf-split/);
    await expect(u.chatsTab).toHaveAttribute('aria-pressed', 'true');
    await expect(u.item(s.a2.title)).toBeVisible();

    // Row 1: switch workspace. Nothing was opened there yet, so the panel
    // is empty and the note of that workspace shows. No error.
    await u.switchTo(other);
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    await expect(u.room).toHaveCount(0);
    await expect(u.errors).toHaveCount(0);

    // Row 2: Chats shows the list on the left, the note stays.
    await u.chatsTab.click();
    await expect(u.item(s.b.title)).toBeVisible();
    await expect(u.main).toBeVisible();
    await expect(u.welcome).toHaveCount(0);

    // Row 3: the chat picked opens where the choice says, beside the note.
    await u.item(s.b.title).click();
    await expect(u.heading).toHaveText(s.b.title);
    await expect(u.room).toHaveClass(/nf-split/);
    await expect(u.main).toBeVisible();

    // Row 4: back to the first workspace, its chat is back beside its note.
    await u.switchTo(ns);
    await expect(u.path).toContainText(file, { timeout: 20_000 });
    await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);

    // Row 1 again, now that the second workspace has a last chat.
    await u.switchTo(other);
    await expect(u.heading).toHaveText(s.b.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);
    await expect(u.path).toContainText(s.note.path);

    // A new browser tab keeps the choice.
    const tab = await page.context().newPage();
    await tab.setViewportSize({ width: 1440, height: 900 });
    await openNote(tab, ns, file);
    const t = ui(tab);
    await t.chatsTab.click();
    await t.item(s.a2.title).click();
    await expect(t.heading).toHaveText(s.a2.title);
    await expect(t.room).toHaveClass(/nf-split/);
    await tab.close();
  } finally {
    await s.cleanup();
  }
});

test('Full size is kept as a choice too, and Files after Expand puts the chat beside again', async ({ page }) => {
  const { headers } = await signIn(page);
  const s = await seed(page, headers);
  const u = ui(page);
  try {
    await rememberNote(page, other, s.note.path);
    await rememberNote(page, ns, file);
    await u.chatsTab.click();
    await u.item(s.a.title).click();
    await u.beside.click();
    await expect(u.room).toHaveClass(/nf-split/);
    await u.expand.click();
    await expect(u.room).toHaveClass(/nf-focus/);
    await expect(u.main).toBeHidden();

    // Full size stays full size across a workspace switch and a new chat.
    await u.switchTo(other);
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    await expect(u.room).toHaveCount(0);
    await u.chatsTab.click();
    await expect(u.main).toBeVisible();
    await u.item(s.b.title).click();
    await expect(u.heading).toHaveText(s.b.title);
    await expect(u.room).toHaveClass(/nf-focus/);
    await u.switchTo(ns);
    await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-focus/);

    // Expand, then Files: the note comes back with the chat beside it, and
    // that is the choice from now on.
    await u.filesTab.click();
    await expect(u.room).toHaveClass(/nf-split/);
    await expect(u.main).toBeVisible();
    await page.reload();
    await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);
    await u.switchTo(other);
    await expect(u.heading).toHaveText(s.b.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);
  } finally {
    await s.cleanup();
  }
});

test('With nothing in the main area, Chats offers one line and New chat, and a chat opens full until a note opens', async ({ page }) => {
  const { headers } = await signIn(page);
  const s = await seed(page, headers);
  const u = ui(page);
  try {
    await rememberNote(page, ns, file);
    await u.chatsTab.click();
    await u.item(s.a.title).click();
    await u.beside.click();
    await expect(u.room).toHaveClass(/nf-split/);

    // No note open in the second workspace.
    await page.goto(`/?notesFirst=1&load=${++loads}#${other}`);
    await expect(u.chatsTab).toBeVisible({ timeout: 20_000 });
    await u.chatsTab.click();
    await expect(u.welcome).toBeVisible();
    await expect(u.welcome).toContainText('Pick a chat on the left or start a new one.');
    await expect(u.welcome.getByRole('button', { name: /New chat/ })).toBeVisible();
    // No second list of the chats already on the left.
    await expect(u.welcome.locator('.nf-recent')).toHaveCount(0);
    await expect(u.welcome.getByText(s.b.title)).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('chats-empty-main.png') });

    // Nothing to sit beside: the chat is full size.
    await u.item(s.b.title).click();
    await expect(u.heading).toHaveText(s.b.title);
    await expect(u.room).toHaveClass(/nf-focus/);

    // Opening a note puts it beside, because that is the choice.
    await u.filesTab.click();
    await page.locator('.sidebar .tree-row', { hasText: s.note.path }).click();
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);
    await expect(u.heading).toHaveText(s.b.title);
  } finally {
    await s.cleanup();
  }
});

test('The task board, Stickies, Outline and Pages give the chat back where it was', async ({ page }) => {
  const { config, headers } = await signIn(page);
  const s = await seed(page, headers);
  const u = ui(page);
  try {
    await rememberNote(page, ns, file);
    await u.chatsTab.click();
    await u.item(s.a.title).click();
    await u.beside.click();
    await expect(u.room).toHaveClass(/nf-split/);

    // Stickies open over the screen (T-192): the chat never leaves.
    await page.getByTestId('toolbar-stickies').click();
    const stickies = page.getByRole('dialog', { name: 'Stickies' });
    await expect(stickies).toBeVisible();
    await expect(u.room).toHaveClass(/nf-split/);
    await page.keyboard.press('Escape');
    await expect(stickies).toHaveCount(0);

    const outline = page.getByTestId('toolbar-outline');
    if (await outline.count()) {
      await outline.click();
      await expect(u.room).toHaveCount(0);
      await u.chatsTab.click();
      await expect(u.room).toHaveClass(/nf-split/);
    }

    if (config.pages?.enabled) {
      await page.locator('.toolbar-more-btn').click();
      await page.getByTestId('more-pages').click();
      await expect(page.getByRole('dialog', { name: 'Pages' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(u.room).toHaveClass(/nf-split/);
      await expect(u.heading).toHaveText(s.a.title);
    }

    if (config.taskBoard) {
      const board = page.locator('.tb-panel');
      await page.locator('.toolbar-more-btn').click();
      await page.getByTestId('more-board').click();
      await expect(board).toBeVisible({ timeout: 30_000 });
      await expect(u.room).toHaveClass(/nf-split/);
      // Row 10 over the board: Chats leaves the board alone.
      await u.close.click();
      await expect(u.room).toHaveCount(0);
      await u.filesTab.click();
      await u.chatsTab.click();
      await expect(board).toBeVisible();
      await expect(u.welcome).toHaveCount(0);
      await u.item(s.a2.title).click();
      await expect(u.heading).toHaveText(s.a2.title);
      await expect(u.room).toHaveClass(/nf-split/);
      await expect(board).toBeVisible();
    }
  } finally {
    await s.cleanup();
  }
});

test('A remembered chat that is gone, unreadable or another account\'s opens nothing and shows no error', async ({ page }) => {
  const { headers } = await signIn(page);
  const s = await seed(page, headers);
  const u = ui(page);
  try {
    await rememberNote(page, ns, file);
    await rememberNote(page, other, s.note.path);
    await u.chatsTab.click();
    await u.item(s.b.title).click();
    await u.beside.click();
    await expect(u.room).toHaveClass(/nf-split/);
    await u.switchTo(ns);
    await expect(u.path).toContainText(file, { timeout: 20_000 });
    await u.chatsTab.click();
    await u.item(s.a.title).click();
    await expect(u.room).toHaveClass(/nf-split/);

    // The second workspace's last chat is deleted somewhere else.
    expect((await page.request.delete('/api/note?' + new URLSearchParams({ ns: other, path: s.b.path }), { headers })).ok()).toBe(true);
    await u.switchTo(other);
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    await page.waitForTimeout(1000);
    await expect(u.room).toHaveCount(0);
    await expect(u.errors).toHaveCount(0);

    // A remembered path that is no longer a chat this account can read.
    await u.chatsTab.click();
    await u.switchTo(ns);
    await expect(u.path).toContainText(file, { timeout: 20_000 });
    await u.chatsTab.click();
    await u.item(s.a.title).click();
    await expect(u.room).toHaveClass(/nf-split/);
    await page.evaluate(([where, path]) => {
      for (const k of Object.keys(localStorage)) {
        if (k.startsWith('mdnest_last_chat:') && k.endsWith(JSON.stringify(where) + ']')) localStorage.setItem(k, path);
        // As if the chat had been open there when it was left.
        if (k.startsWith('mdnest_chat_open:') && k.endsWith(JSON.stringify(where) + ']')) localStorage.setItem(k, '1');
      }
    }, [other, s.note.path]);
    await u.switchTo(other);
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    await page.waitForTimeout(1000);
    await expect(u.room).toHaveCount(0);
    await expect(u.errors).toHaveCount(0);

    // Another account's last chat on this browser is never opened.
    const c = { ns: other, path: `Layout-C-${s.id}.md`, title: `Layout C ${s.id}` };
    expect((await page.request.post('/api/chat/convert?' + new URLSearchParams(c), { headers })).status()).toBe(201);
    try {
      await page.evaluate(([where, path]) => {
        for (const k of Object.keys(localStorage)) {
          if (k.startsWith('mdnest_last_chat:') && k.endsWith(JSON.stringify(where) + ']')) localStorage.removeItem(k);
          if (k.startsWith('mdnest_chat_open:') && k.endsWith(JSON.stringify(where) + ']')) localStorage.setItem(k, '1');
        }
        localStorage.setItem('mdnest_last_chat:' + JSON.stringify(['mdnest_notes_first:"someone-else"', where]), path);
      }, [other, c.path]);
      await u.switchTo(ns);
      await expect(u.path).toContainText(file, { timeout: 20_000 });
      await u.chatsTab.click();
      await u.item(s.a.title).click();
      await expect(u.room).toHaveClass(/nf-split/);
      await u.switchTo(other);
      await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
      await page.waitForTimeout(1000);
      await expect(u.room).toHaveCount(0);
    } finally {
      await page.request.delete('/api/note?' + new URLSearchParams({ ns: c.ns, path: c.path }), { headers });
    }
  } finally {
    await s.cleanup();
  }
});

// Rule 4: each workspace comes back the way it was left, whatever was
// looked at in between (T-082).
test('Each workspace comes back the way I left it', async ({ page }) => {
  const { headers } = await signIn(page);
  const s = await seed(page, headers);
  const u = ui(page);
  try {
    await rememberNote(page, other, s.note.path);
    await rememberNote(page, ns, file);
    await u.chatsTab.click();
    await u.item(s.a.title).click();
    await u.beside.click();
    await expect(u.room).toHaveClass(/nf-split/);

    // Into the other workspace, where the chat is closed before leaving.
    await u.switchTo(other);
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    if (await u.room.count()) await u.close.click();
    await expect(u.room).toHaveCount(0);

    // Back: the first workspace had its chat open beside the note.
    await u.switchTo(ns);
    await expect(u.path).toContainText(file, { timeout: 20_000 });
    await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);

    // The other workspace was left with no chat open, and stays that way.
    await u.switchTo(other);
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    await page.waitForTimeout(1000);
    await expect(u.room).toHaveCount(0);

    // And back again.
    await u.switchTo(ns);
    await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-split/);
  } finally {
    await s.cleanup();
  }
});

test('A narrow window and a phone show one pane, keep the choice and apply it again when wide', async ({ page }) => {
  const { headers } = await signIn(page);
  const s = await seed(page, headers);
  const u = ui(page);
  try {
    await rememberNote(page, other, s.note.path);
    await rememberNote(page, ns, file);
    await u.chatsTab.click();
    await u.item(s.a.title).click();
    await u.beside.click();
    await expect(u.room).toHaveClass(/nf-split/);

    // Narrow desktop window: one pane, no layout button.
    await page.setViewportSize({ width: 900, height: 900 });
    await expect(u.room).toHaveClass(/nf-focus/);
    await expect(u.beside).toHaveCount(0);
    await expect(u.expand).toHaveCount(0);
    // Switching workspace with a chat open: still one pane, and the other
    // workspace has no last chat yet.
    await u.switchTo(other);
    await expect(u.path).toContainText(s.note.path, { timeout: 20_000 });
    await expect(u.room).toHaveCount(0);
    await u.chatsTab.click();
    await u.item(s.b.title).click();
    await expect(u.heading).toHaveText(s.b.title);
    await expect(u.room).toHaveClass(/nf-focus/);
    await u.switchTo(ns);
    await expect(u.heading).toHaveText(s.a.title, { timeout: 20_000 });
    await expect(u.room).toHaveClass(/nf-focus/);

    // Wide again: the choice applies.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(u.room).toHaveClass(/nf-split/);
    await expect(u.main).toBeVisible();

    // A phone: one pane too, and the choice is still there afterwards.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(u.room).toHaveClass(/nf-full/);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(u.room).toHaveClass(/nf-split/);
  } finally {
    await s.cleanup();
  }
});
