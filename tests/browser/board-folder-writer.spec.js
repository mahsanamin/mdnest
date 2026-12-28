// T-170: a person who may edit one folder works with its tasks on the board:
// tick, move, add. The rest of the workspace they may only read, and there the
// board offers nothing and the server refuses. What was written is read back
// from the note through the API, not from the screen.
// Made-up people, multi mode only (tests/e2e-collab-multi.sh).
import { test, expect } from '@playwright/test';

const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';
const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';
const q = encodeURIComponent;

test('a person who may edit one folder ticks, moves and adds tasks there, and nowhere else', async ({ page, request }) => {
  test.skip(!ADMIN, 'needs multi mode and an admin (tests/e2e-collab-multi.sh)');
  const id = Date.now().toString(36);
  const call = async (token, method, url, data) => {
    const r = await request.fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, data });
    return { status: r.status(), text: await r.text() };
  };
  const signIn = async (username, password) => (await (await request.post('/api/auth/login', { data: { username, password } })).json());
  const admin = (await signIn(ADMIN, ADMIN_PASS)).token;
  const alice = (await signIn(process.env.MDNEST_USER, process.env.MDNEST_PASSWORD)).token;
  const garden = `garden-${id}`;
  const attic = `attic-${id}`;
  const note = async (path) => (await call(alice, 'GET', `/api/note?ns=${NS}&path=${q(path)}`)).text;

  expect((await call(admin, 'PUT', '/api/admin/features', { key: 'taskBoard', on: true })).status).toBe(200);
  try {
    const bodies = { [`${garden}/Herbs.md`]: `# Herbs\n\n- [ ] Water ${id}\n\nSome prose.\n\n- [ ] Prune ${id}\n`, [`${attic}/Box.md`]: `# Box\n\n- [ ] Sort ${id}\n` };
    for (const [path, body] of Object.entries(bodies)) {
      expect((await call(alice, 'POST', `/api/note?ns=${NS}&path=${q(path)}`, body)).status).toBe(201);
    }
    const felix = `felix${id}`;
    const user = JSON.parse((await call(admin, 'POST', '/api/admin/invite', { email: `${felix}@e2e.local`, username: felix, password: 'tempPass123', role: 'collaborator' })).text);
    for (const [path, permission] of [['/', 'read'], [`/${garden}`, 'write']]) {
      expect((await call(admin, 'POST', '/api/admin/grants', { user_id: user.id, namespace: NS, path, permission })).status).toBeLessThan(300);
    }
    const first = await signIn(felix, 'tempPass123');
    await request.post('/api/auth/change-password-forced', { data: { tempToken: first.tempToken, newPassword: 'finalPass123' } });
    const token = (await signIn(felix, 'finalPass123')).token;

    await page.addInitScript(() => localStorage.setItem('mdnest_notes_first:null', '0'));
    await page.goto('/');
    await page.fill('input[name=username]', felix);
    await page.fill('input[name=password]', 'finalPass123');
    await page.click('button:has-text("Sign in")');
    await page.locator('.toolbar-view-board').click();
    const card = (text) => page.locator('.tb-card', { hasText: `${text} ${id}` });
    await expect(card('Sort')).toBeVisible({ timeout: 20_000 });

    // The other folder: to read only. Trying to drag its card moves nothing.
    await expect(card('Sort').getByRole('button', { name: /edit/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Board settings' })).toHaveCount(0);
    const drag = async (text, column) => {
      await card(text).scrollIntoViewIfNeeded();
      const from = await card(text).locator('.tb-card-head').boundingBox();
      const to = await page.locator(`.tb-column[data-column-id=${column}]`).boundingBox();
      await page.mouse.move(from.x + 20, from.y + 8);
      await page.mouse.down();
      await page.mouse.move(from.x + 40, from.y + 14, { steps: 4 });
      await page.mouse.move(to.x + to.width / 2, to.y + 60, { steps: 12 });
      await page.mouse.up();
    };
    const sent = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/(tasks|board)/.test(r.url())) sent.push(r.url()); });
    await drag('Sort', 'doing');
    await expect(page.locator('.tb-column[data-column-id=todo]').locator(card('Sort'))).toBeVisible();
    expect(sent).toEqual([]);

    // Their folder: move, tick, add.
    await drag('Water', 'doing');
    await expect.poll(() => note(`${garden}/Herbs.md`)).toMatch(new RegExp(`- \\[ \\] Water ${id}\\n\\s+- status: doing\\n`));
    await page.getByRole('button', { name: 'List', exact: true }).click();
    const row = (text) => page.locator('.tb-list-items li', { hasText: `${text} ${id}` });
    await expect(row('Sort').getByRole('checkbox')).toBeDisabled();
    await row('Prune').getByRole('checkbox').click();
    await expect.poll(() => note(`${garden}/Herbs.md`)).toContain(`- [x] Prune ${id}`);
    await page.getByRole('button', { name: '+ New task' }).click();
    const form = page.getByRole('dialog', { name: 'New task' });
    await expect(form.getByLabel('Note', { exact: true })).toHaveValue(`${garden}/tasks.md`);
    await form.getByLabel('Title').fill(`Buy seeds ${id}`);
    await form.getByRole('button', { name: 'Create' }).click();
    await expect(form).toHaveCount(0);
    expect(await note(`${garden}/tasks.md`)).toContain(`- [ ] Buy seeds ${id}\n`);
    expect(await note(`${garden}/Herbs.md`)).toContain('\nSome prose.\n');

    // A note outside the folder typed into the form: refused, said in the form.
    await page.getByRole('button', { name: '+ New task' }).click();
    await form.getByLabel('Title').fill('Not here');
    await form.getByLabel('Note', { exact: true }).fill(`${attic}/Box.md`);
    await form.getByRole('button', { name: 'Create' }).click();
    await expect(form.locator('.tb-error')).toBeVisible();

    // The same person past the web app: the server refuses it.
    const line = { line: 3, raw: `- [ ] Sort ${id}` };
    for (const [method, url, data] of [
      ['PATCH', `/api/tasks?ns=${NS}&path=${q(`${attic}/Box.md`)}`, { ...line, checked: true }],
      ['PATCH', `/api/tasks?ns=${NS}&path=${q(`${attic}/Box.md`)}`, { ...line, toColumn: 'doing' }],
      ['DELETE', `/api/tasks?ns=${NS}&path=${q(`${attic}/Box.md`)}`, line],
      ['POST', `/api/tasks?ns=${NS}&path=${q(`${garden}/Herbs.md`)}`, { note: `${attic}/Box.md`, title: 'Mine' }],
      ['PUT', `/api/board?ns=${NS}&path=${q(`${garden}/Herbs.md`)}`, { version: 1, columns: [{ id: 'mine', title: 'Mine' }], milestones: [{ id: 'm', title: 'Mine' }] }],
    ]) expect((await call(token, method, url, data)).status, `${method} ${url}`).toBe(403);
    expect(await note(`${attic}/Box.md`)).toBe(bodies[`${attic}/Box.md`]);
  } finally {
    for (const dir of [garden, attic]) await call(alice, 'DELETE', `/api/note?ns=${NS}&path=${q(dir)}`);
    await call(admin, 'DELETE', '/api/admin/features?key=taskBoard');
  }
});
