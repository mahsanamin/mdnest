// [[note]] links in the Live editor: a click or a tap shows a bar that opens
// the note, a link to no note looks broken and says so, and the file is not
// rewritten by any of it.
import { expect, test } from '@playwright/test';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
const TEXT = '# Trip\n\nTake the [[Packing list]] and the [[Nowhere]] one.\n';
let dir;

const note = (page, method, name, body) => page.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
  return r.text();
}, [method, `/api/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(name ? `${dir}/${name}` : dir)}`, body]);

test.afterEach(async ({ page }) => {
  await page.goto('/');
  await note(page, 'DELETE', '');
});

async function open(page) {
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeAttached();
  dir = `live-links-${test.info().workerIndex}-${Date.now()}`;
  for (const [name, text] of [['trip.md', TEXT], ['Packing list.md', '# Socks and hats\n']]) {
    await note(page, 'POST', name, '');
    await note(page, 'PUT', name, text);
  }
  await page.goto(`/#${ns}/${dir}/trip.md`);
  await page.reload();
  const editor = page.locator('.live-editor-crepe-root .ProseMirror');
  await expect(editor.locator('.wikilink-live')).toHaveCount(2, { timeout: 20_000 });
  return { editor, bar: page.locator('.wikilink-bar') };
}

test('a click shows a bar that opens the note, and the caret still goes there', async ({ page }) => {
  const { editor, bar } = await open(page);
  await expect(bar).toHaveCount(0);
  await editor.getByText('[[Packing list]]').click();
  await expect(bar).toBeVisible();
  expect(await editor.evaluate((el) => el.contains(document.getSelection().anchorNode))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await editor.getByText('[[Packing list]]').click();
  await bar.getByRole('button', { name: /Open/ }).click();
  await expect(editor.locator('h1')).toHaveText('Socks and hats');
  expect(await note(page, 'GET', 'trip.md')).toBe(TEXT);
});

test('Ctrl/Cmd+click opens the note at once, with no bar', async ({ page }) => {
  const { editor, bar } = await open(page);
  // Counts every bar that was ever on screen, however briefly.
  await page.evaluate(() => {
    window.__bars = 0;
    new MutationObserver(() => { window.__bars += document.querySelectorAll('.wikilink-bar').length; })
      .observe(document.body, { childList: true, subtree: true });
  });
  await editor.getByText('[[Packing list]]').click({ modifiers: ['ControlOrMeta'] });
  await expect(editor.locator('h1')).toHaveText('Socks and hats');
  await expect(bar).toHaveCount(0);
  expect(await page.evaluate(() => window.__bars)).toBe(0);
  expect(await note(page, 'GET', 'trip.md')).toBe(TEXT);
});

test('a link to no note looks broken and says so', async ({ page }) => {
  const { editor, bar } = await open(page);
  await expect(editor.locator('.wikilink-live-broken')).toHaveText('[[Nowhere]]');
  for (const modifiers of [[], ['ControlOrMeta']]) {
    await editor.getByText('[[Nowhere]]').click({ modifiers });
    await expect(bar).toContainText('There is no note called "Nowhere"');
    await expect(bar.getByRole('button', { name: /Open/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  expect(await note(page, 'GET', 'trip.md')).toBe(TEXT);
});

test('the keyboard reaches the bar, Escape goes back to the text', async ({ page }) => {
  const { editor, bar } = await open(page);
  await editor.getByText('Take the').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Home');
  for (let i = 0; i < 15; i += 1) await page.keyboard.press('ArrowRight'); // into [[Packing list]]
  await expect(bar).toHaveCount(0);
  const openButton = bar.getByRole('button', { name: /Open/ });
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(openButton).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(editor).toBeFocused();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(openButton).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editor.locator('h1')).toHaveText('Socks and hats');
  expect(await note(page, 'GET', 'trip.md')).toBe(TEXT);
});

test('Preview opens the note on a click, with no bar', async ({ page }) => {
  const { bar } = await open(page);
  await page.click('button[title="Preview only"]');
  await page.locator('.preview-pane a.wikilink').click();
  await expect(page.locator('.preview-pane h1')).toContainText('Socks and hats');
  await expect(bar).toHaveCount(0);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  test('a tap shows the bar inside the screen, and it opens the note', async ({ page }) => {
    const { editor, bar } = await open(page);
    await editor.getByText('[[Packing list]]').tap();
    await expect(bar).toBeVisible();
    const box = await bar.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await bar.getByRole('button', { name: /Open/ }).tap();
    await expect(editor.locator('h1')).toHaveText('Socks and hats');
  });
});
