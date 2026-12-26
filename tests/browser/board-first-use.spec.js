// The task board as somebody sees it who has never used it (T-090, T-093 to
// T-096): what fits on the screen and what lines up, which jsdom cannot tell.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';

async function openBoard(page) {
  await page.addInitScript(() => localStorage.setItem('mdnest_taskboard_scope', 'workspace'));
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  await page.goto(`/#!board/${NS}`);
  await expect(page.locator('.tb-panel')).toBeVisible();
}
async function newTask(page) {
  const button = page.getByRole('button', { name: '+ New task' });
  if (!(await button.isVisible())) await page.getByRole('button', { name: 'Board options' }).click();
  await button.click();
  const form = page.getByRole('dialog', { name: 'New task' });
  await expect(form).toBeVisible();
  return form;
}

for (const [name, width, height] of [['a laptop', 1280, 950], ['a small laptop', 1280, 700], ['a phone', 390, 780]]) {
  test(`the task form keeps its buttons in view on ${name} (T-093)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openBoard(page);
    const form = await newTask(page);
    const create = form.getByRole('button', { name: 'Create' });
    await expect(form.getByLabel('Assignee')).toBeInViewport({ ratio: 1 });
    await expect(create).toBeInViewport({ ratio: 1 });
    await form.locator('summary').click();
    for (const top of [0, 100_000]) {
      await form.evaluate((el, y) => { el.scrollTop = y; }, top);
      await expect(create).toBeInViewport({ ratio: 1 });
    }
    // At the end of the form nothing hides behind the buttons.
    const notes = await form.getByLabel('Notes').boundingBox();
    const foot = await form.locator('.tb-editor-foot').boundingBox();
    expect(notes.y + notes.height).toBeLessThanOrEqual(foot.y);
    // What went wrong is said in view, from anywhere in the form.
    await create.click();
    await expect(form.getByText('A title is required')).toBeInViewport({ ratio: 1 });
  });
}

for (const [name, width] of [['a laptop', 1280], ['a phone', 390]]) {
  test(`Board settings: the headings stand over their boxes on ${name} (T-094)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await openBoard(page);
    const button = page.getByRole('button', { name: 'Board settings' });
    if (!(await button.isVisible())) await page.getByRole('button', { name: 'Board options' }).click();
    await button.click();
    const dialog = page.getByRole('dialog', { name: 'Board settings' });
    for (const [heading, label] of [['Name', 'Name of column 1'], ['Status word', 'Status word of column 1']]) {
      const h = await dialog.locator('.tb-col-head span', { hasText: heading }).boundingBox();
      const box = await dialog.getByLabel(label, { exact: true }).boundingBox();
      expect(Math.abs(h.x - box.x), heading).toBeLessThanOrEqual(2);
      expect(h.y + h.height, heading).toBeLessThanOrEqual(box.y);
      expect(box.width, heading).toBeGreaterThan(80);
    }
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), 'no sideways scrolling').toBeLessThanOrEqual(0);
  });
}

test('a List row has its details on one line, with buttons big enough to hit (T-095)', async ({ page, request }) => {
  const { token } = await (await request.post('/api/auth/login', { data: { username: USER, password: PASS } })).json();
  const headers = { Authorization: `Bearer ${token}` };
  const path = `first-use-${Date.now()}.md`;
  const url = `/api/note?ns=${NS}&path=${path}`;
  const text = `Book the venue ${path}`;
  expect((await request.post(url, { headers, data: `# Plan\n\nProse.\n\n- [ ] ${text}\n  - status: doing\n  - due: 2020-01-02\n  - assignee: noah\n` })).status()).toBe(201);
  try {
    await openBoard(page);
    await page.locator('.tb-mode-toggle button', { hasText: 'List' }).click();
    const row = page.locator('.tb-list-items li', { hasText: text });
    await expect(row.locator('.tb-list-meta')).toContainText('2020-01-02 overdue');
    await expect(row.locator('.tb-list-meta')).toContainText('noah');
    await expect(row.locator('.tb-list-meta')).toContainText('Doing');
    const middle = async (l) => { const b = await l.boundingBox(); return b.y + b.height / 2; };
    const title = await middle(row.locator('.tb-list-text'));
    for (const l of [row.locator('.tb-due'), row.getByRole('button', { name: 'Edit task' })]) expect(Math.abs((await middle(l)) - title)).toBeLessThan(8);
    for (const name of ['Edit task', 'Delete task']) {
      const b = await row.getByRole('button', { name }).boundingBox();
      expect(Math.min(b.width, b.height), name).toBeGreaterThanOrEqual(28);
    }
    // On a phone the two buttons stay together.
    await page.setViewportSize({ width: 390, height: 780 });
    expect(Math.abs((await middle(row.getByRole('button', { name: 'Edit task' }))) - (await middle(row.getByRole('button', { name: 'Delete task' }))))).toBeLessThan(2);
  } finally {
    await request.delete(url, { headers });
  }
});
