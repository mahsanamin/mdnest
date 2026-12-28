// T-089: people who may open one folder of a workspace see that folder's tasks
// on the workspace board, and learn nothing about the rest: no other task, no
// name of another note, no count that includes one.
// Two made-up people, multi mode only (tests/e2e-collab-multi.sh): Noah may
// read one folder, Mia the whole workspace.
import { test, expect } from '@playwright/test';

const ADMIN = process.env.MDNEST_ADMIN_USER || '';
const ADMIN_PASS = process.env.MDNEST_ADMIN_PASSWORD || '';
const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';
const q = encodeURIComponent;

test('a person with one folder sees its tasks on the workspace board, and nothing else', async ({ request, browser }) => {
  test.skip(!ADMIN, 'needs multi mode and an admin (tests/e2e-collab-multi.sh)');
  const id = Date.now().toString(36);
  const call = async (token, method, url, data) => {
    const r = await request.fetch(url, { method, headers: { Authorization: `Bearer ${token}` }, data });
    return { status: r.status(), text: await r.text() };
  };
  const signIn = async (username, password) => (await (await request.post('/api/auth/login', { data: { username, password } })).json());
  const admin = (await signIn(ADMIN, ADMIN_PASS)).token;
  const alice = (await signIn(process.env.MDNEST_USER, process.env.MDNEST_PASSWORD)).token;
  const person = async (first, path) => {
    const username = `${first}${id}`;
    expect((await call(admin, 'POST', '/api/admin/invite', { email: `${username}@e2e.local`, username, password: 'tempPass123', role: 'collaborator' })).status).toBeLessThan(300);
    const list = JSON.parse((await call(admin, 'GET', '/api/admin/users')).text);
    const user = (Array.isArray(list) ? list : list.users).find((u) => u.username === username);
    expect((await call(admin, 'POST', '/api/admin/grants', { user_id: user.id, namespace: NS, path, permission: 'read' })).status).toBeLessThan(300);
    const r = await signIn(username, 'tempPass123');
    if (r.status === 'change_password_required') {
      await request.post('/api/auth/change-password-forced', { data: { tempToken: r.tempToken, newPassword: 'finalPass123' } });
    }
    return username;
  };

  const open = `campaigns-${id}`;
  const closed = `salaries-${id}`;
  // The multi-user stack boots with the board off: a superadmin turns it on.
  expect((await call(admin, 'PUT', '/api/admin/features', { key: 'taskBoard', on: true })).status).toBe(200);
  const before = (await call(alice, 'GET', `/api/board?ns=${NS}`)).text;
  try {
    for (const [dir, name, tasks] of [[open, 'Plan.md', ['Book the venue', 'Print the flyers']], [closed, 'Raises.md', ['Raise for Omar']]]) {
      await call(alice, 'POST', `/api/folder?ns=${NS}&path=${q(dir)}`);
      const body = `# ${name}\n\nSome prose.\n\n${tasks.map((t) => `- [ ] ${t} ${id}\n  - milestone: ms-${id}\n`).join('')}`;
      expect((await call(alice, 'POST', `/api/note?ns=${NS}&path=${q(`${dir}/${name}`)}`, body)).status).toBe(201);
    }
    const board = JSON.parse(before);
    board.defaultNote = `${closed}/Raises.md`;
    board.milestones = [...(board.milestones || []), { id: `ms-${id}`, title: `Launch ${id}` }];
    expect((await call(alice, 'PUT', `/api/board?ns=${NS}`, board)).status).toBe(200);

    // A browser of their own for each person. Clearing the first person's
    // storage makes the app reload, which cancels the test's own page load.
    const openBoard = async (username, onResponse) => {
      const page = await (await browser.newContext()).newPage();
      if (onResponse) page.on('response', onResponse);
      await page.addInitScript(() => localStorage.setItem('mdnest_notes_first:null', '0'));
      await page.goto('/');
      await page.fill('input[name=username]', username);
      await page.fill('input[name=password]', 'finalPass123');
      await page.click('button:has-text("Sign in")');
      await page.locator('.toolbar-view-board').click();
      await expect(page.locator('.tb-board')).toBeVisible({ timeout: 20_000 });
      return page;
    };

    const noah = await person('noah', `/${open}`);
    const mia = await person('mia', '/');

    // Everything the server sends Noah's board is watched, not only the screen.
    const sent = [];
    const page = await openBoard(noah, async (r) => {
      if (/\/api\/(tasks|board)/.test(r.url())) sent.push(await r.text().catch(() => ''));
    });
    await expect(page.locator('.tb-scope-toggle .active')).toHaveText('Workspace');
    await expect(page.locator('.tb-card-text')).toHaveText([`Book the venue ${id}`, `Print the flyers ${id}`]);
    await expect(page.locator('.tb-column[data-column-id=todo] .tb-column-count')).toHaveText('2');
    await expect(page.locator('.tb-error')).toHaveCount(0);
    await page.getByRole('button', { name: 'Milestones', exact: true }).click();
    await expect(page.locator(`.tb-ms-card[data-milestone="ms-${id}"] .tb-milestone-count`)).toContainText('0/2');
    expect(sent.length).toBeGreaterThan(0);
    for (const text of sent) {
      expect(text).not.toContain(closed);
      expect(text).not.toContain('Raise for Omar');
    }

    // Mia may read everything, and does.
    await page.context().close();
    const miaPage = await openBoard(mia);
    await expect(miaPage.locator('.tb-card-text', { hasText: `Raise for Omar ${id}` })).toBeVisible();
    await expect(miaPage.locator('.tb-card-text', { hasText: `Book the venue ${id}` })).toBeVisible();
    await miaPage.context().close();
  } finally {
    await call(alice, 'PUT', `/api/board?ns=${NS}`, { defaultNote: '', milestones: [], ...JSON.parse(before) });
    for (const dir of [open, closed]) await call(alice, 'DELETE', `/api/note?ns=${NS}&path=${q(dir)}`);
    await call(admin, 'DELETE', '/api/admin/features?key=taskBoard');
  }
});
