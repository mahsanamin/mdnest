// Card order decides what a paged column shows you.
//
// Columns paint 100 cards at a time, and tasks arrive in note order — so an
// overdue task in a late-alphabet file was on page 64 with no way to know.
// Sorting by urgency fixes that, but the DEFAULT stays note order: most boards
// are small enough that paging never applies, and silently reshuffling them
// would be its own kind of broken.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';

const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';

const noteCall = (page, method, path, body) => page.evaluate(async ([m, u, b]) => {
  const r = await fetch(u, { method: m, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body: b });
  return r.status;
}, [method, `/api/note?ns=${encodeURIComponent(NS)}&path=${encodeURIComponent(path)}`, body]);

async function openBoard(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  const btn = page.locator('.toolbar-view-board');
  const ok = await btn.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true).catch(() => false);
  if (!ok) test.skip(true, 'task board disabled (ENABLE_TASK_BOARD)');
  await btn.click();
  await expect(page.locator('.tb-panel')).toBeVisible({ timeout: 30_000 });
}

const firstCards = (page, n) =>
  page.locator('.tb-column').first().locator('.tb-card').evaluateAll(
    (els, count) => els.slice(0, count).map((e) => e.innerText), n);

test('the default order is note order, and it is what the server sent', async ({ page }) => {
  test.setTimeout(120_000);
  await openBoard(page);
  const sort = page.locator('.tb-filter-sort');
  await expect(sort).toBeVisible();
  await expect(sort, 'the default must not have changed').toHaveValue('note');

  // The first cards should match the API's own order (path, then line).
  const shown = await firstCards(page, 3);
  const api = await page.evaluate(async () => {
    const t = localStorage.getItem('mdnest_token');
    const ns = document.querySelector('.ns-select')?.value || document.querySelector('.ns-label')?.textContent.trim();
    const r = await fetch(`/api/tasks?ns=${encodeURIComponent(ns)}`, { headers: { Authorization: 'Bearer ' + t } });
    return (await r.json()).tasks;
  });
  const firstCol = await page.locator('.tb-column').first().locator('.tb-column-title').innerText();
  const expected = api.filter((t) => !t.checked).slice(0, 3).map((t) => t.text);
  if (expected.length && firstCol.toLowerCase().includes('to do')) {
    for (let i = 0; i < expected.length; i++) {
      expect(shown[i], 'default order drifted from the note order the server sends').toContain(expected[i]);
    }
  }
});

test('sorting by urgency brings an overdue task onto the first page', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });

  // More than one page (100 cards) of tasks with no date, and an overdue one
  // after them all.
  const id = Date.now();
  const note = `__sort-${id}.md`;
  const overdue = `Overdue ${id}`;
  const plain = Array.from({ length: 110 }, (_, i) => `- [ ] Plain ${id} ${i}`).join('\n');
  expect(await noteCall(page, 'POST', note, `# Sort\n\n${plain}\n- [ ] ${overdue}\n  - due: 2001-01-01\n`)).toBe(201);
  try {
    const sel = page.locator('.ns-select');
    if (await sel.count()) await sel.selectOption(NS);
    await page.locator('.toolbar-view-board').click();
    await expect(page.locator('.tb-panel')).toBeVisible({ timeout: 30_000 });
    const col = page.locator('.tb-column').first();
    await expect.poll(async () => parseInt(await col.locator('.tb-column-count').innerText(), 10)).toBeGreaterThan(110);

    // In note order it is nowhere near the first page.
    const before = await firstCards(page, 100);
    expect(before).toHaveLength(100);
    expect(before.some((c) => c.includes(overdue)), 'the overdue task is already on page one').toBe(false);

    await page.locator('.tb-filter-sort').selectOption('urgency');
    await expect.poll(async () => (await firstCards(page, 5)).some((c) => c.includes(overdue)),
      { message: 'urgency sort did not surface the soonest-due task' }).toBe(true);
    await page.locator('.tb-filter-sort').selectOption('note');
  } finally {
    await noteCall(page, 'DELETE', note);
  }
});

test('the sort choice is remembered', async ({ page }) => {
  test.setTimeout(120_000);
  await openBoard(page);
  await page.locator('.tb-filter-sort').selectOption('urgency');
  expect(await page.evaluate(() => localStorage.getItem('mdnest_taskboard_sort'))).toBe('urgency');
  await page.reload();
  // The board has a URL now (#!board/...), so it is still open after the reload.
  await expect(page.locator('.tb-panel')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.tb-filter-sort')).toHaveValue('urgency');
  // put it back so the other specs see the default
  await page.locator('.tb-filter-sort').selectOption('note');
});
