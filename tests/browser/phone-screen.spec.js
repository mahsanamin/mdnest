// What a phone shows around a note: the drawer, the top bar, its ⋯ menu and
// the empty first screen. Each test makes its own folder and removes it.
import { expect, test } from '@playwright/test';
import { chooseMode } from './note-mode.js';
import { answerName } from './name-dialog.js';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
let dir;

const api = (page, method, route, path, body) => page.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
}, [method, `/api/${route}?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(path)}`, body]);

test.beforeEach(async ({ page }) => {
  dir = null;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?notesFirst=1');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.toolbar-hamburger')).toBeVisible();
});

test.afterEach(async ({ page }) => {
  if (!dir) return;
  await page.goto('/'); // leave the note first: an open one can be saved again
  await api(page, 'DELETE', 'note', dir);
});

async function openNote(page, name, body) {
  dir = 'phone-screen-' + Date.now();
  await api(page, 'POST', 'note', `${dir}/${name}`, '');
  await api(page, 'PUT', 'note', `${dir}/${name}`, body);
  await page.goto(`/?notesFirst=1#${ns}/${dir}/${name}`);
  await expect(page.locator('.toolbar-path-base')).toHaveText(name);
}

test('every button in the drawer header can be tapped', async ({ page }) => {
  await page.locator('.toolbar-hamburger').click();
  const drawer = page.locator('.sidebar.sidebar-open');
  await expect(drawer).toBeInViewport({ ratio: 1 });
  const edge = await drawer.evaluate((el) => el.getBoundingClientRect().right);
  const buttons = page.locator('.sidebar-tree-controls .tree-control-btn');
  expect(edge).toBeGreaterThan(340); // most of the screen, not the desktop width
  await expect(buttons).toHaveCount(2);
  for (const b of await buttons.all()) {
    const box = await b.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(edge);
  }
  await buttons.last().click();
  await page.getByRole('menuitem', { name: 'Show full names' }).click();
  await buttons.last().click();
  await expect(page.getByRole('menuitem', { name: 'Shorten long names' })).toBeVisible();
});

test('the folder menu of the drawer is not cut off at the edge of the drawer', async ({ page }) => {
  await page.locator('.toolbar-hamburger').click();
  await expect(page.locator('.sidebar.sidebar-open')).toBeInViewport({ ratio: 1 });
  await page.getByTestId('tree-options').click();
  const menu = page.locator('.context-menu');
  // Every corner of the menu can be tapped, once it stopped growing.
  await expect.poll(() => menu.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [[r.left + 10, r.top + 10], [r.right - 10, r.top + 10], [r.left + 10, r.bottom - 10], [r.right - 10, r.bottom - 10]]
      .every(([x, y]) => el.contains(document.elementFromPoint(x, y)));
  }), { timeout: 5000 }).toBe(true);
});

test('the name of the open note is readable, and what made room for it is in the ⋯ menu', async ({ page }) => {
  await openNote(page, 'Weekend plan.md', '# Weekend plan\n');
  const name = page.locator('.toolbar-path-base');
  await expect(name).toBeInViewport({ ratio: 1 });
  await expect.poll(() => name.evaluate((el) => el.scrollWidth <= el.clientWidth), { message: 'the name is not cut' }).toBe(true);
  await page.screenshot({ path: test.info().outputPath('bar.png') });

  const menu = page.locator('.toolbar-more-menu');
  await page.locator('.toolbar-more-btn').click();
  await expect(menu.getByRole('menuitem', { name: /^(Light|Dark) mode$/ })).toBeVisible();
  await menu.getByRole('menuitem', { name: 'Stickies' }).click();
  const stickies = page.getByRole('dialog', { name: 'Stickies' });
  await expect(stickies).toBeVisible();
  await stickies.getByRole('button', { name: 'Close' }).click();
  await expect(stickies).toHaveCount(0);
  await expect(name).toBeVisible();
});

test('the outline opens from the ⋯ menu and closes on the heading that was picked', async ({ page }) => {
  const filler = 'A line of text.\n\n'.repeat(40);
  await openNote(page, 'Long.md', `# First part\n\n${filler}## Second part\n\n${filler}## Third part\n\n${filler}`);
  await chooseMode(page, 'Preview');
  const heading = page.locator('.preview-pane h2', { hasText: 'Second part' });
  await expect(heading).toBeAttached();
  await expect(heading).not.toBeInViewport();

  await page.locator('.toolbar-more-btn').click();
  await page.locator('.toolbar-more-menu').getByRole('menuitem', { name: 'Outline' }).click();
  const outline = page.getByTestId('outline-panel');
  await expect(outline.getByRole('button')).toHaveText(['First part', 'Second part', 'Third part']);
  await page.screenshot({ path: test.info().outputPath('outline.png') });
  await outline.getByRole('button', { name: 'Second part' }).click();
  await expect(outline).toHaveCount(0);
  await expect(heading).toBeInViewport();
});

test('with no note open, the screen can create one and open the list, and ☰ is at the left', async ({ page }) => {
  await page.goto(`/?notesFirst=1#${ns}/`);
  const start = page.locator('.empty-start');
  await expect(start.getByRole('button', { name: 'New note' })).toBeInViewport({ ratio: 1 });
  expect((await page.locator('.toolbar-hamburger').boundingBox()).x).toBeLessThan(40);
  await page.screenshot({ path: test.info().outputPath('start.png') });

  await start.getByRole('button', { name: 'Show notes' }).click();
  await expect(page.locator('.sidebar.sidebar-open')).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Back to note' }).click();

  dir = `phone-start-${Date.now()}.md`; // the one file this test makes
  await start.getByRole('button', { name: 'New note' }).click();
  await answerName(page, dir);
  await expect(page.locator('.toolbar-path-base')).toHaveText(dir);
});

test('on a low screen the ⋯ menu scrolls to its last entry', async ({ page }) => {
  await openNote(page, 'Low.md', '# Low\n');
  await page.setViewportSize({ width: 390, height: 560 });
  await page.locator('.toolbar-more-btn').click();
  const menu = page.locator('.toolbar-more-menu');
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.locator('.toolbar-more-features').click();
  await expect(page.getByRole('dialog', { name: /Features/ })).toBeVisible();
});
