// Markdown typed in the Live editor, checked in the saved file: a link becomes
// a link, and text that only looks like one does not.
import { expect, test } from '@playwright/test';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
let file;

const note = (page, method, body) => page.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
  return r.text();
}, [method, `/api/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(file)}`, body]);

test.afterEach(async ({ page }) => {
  await page.goto('/'); // leave the note first: an open one can be saved again
  await note(page, 'DELETE');
});

// Open a new note holding `text` in the Live editor, caret at the end of the
// last line of `at` (the first paragraph when not given).
async function open(page, text, at) {
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  file = `live-typing-${test.info().workerIndex}-${Date.now()}.md`;
  await note(page, 'POST', '');
  if (text) await note(page, 'PUT', text);
  await page.goto(`/#${ns}/${file}`);
  const editor = page.locator('.live-editor-crepe-root .ProseMirror');
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await (at ? editor.getByText(at, { exact: true }) : editor.locator('p').first()).click();
  await page.keyboard.press('End');
  return editor;
}
const saved = (page) => expect.poll(() => note(page, 'GET'), { timeout: 15_000 });

test('a typed link is a link, and what follows it is not', async ({ page }) => {
  const editor = await open(page);
  await page.keyboard.type('See [maps](https://example.com) then.', { delay: 20 });
  await expect(editor.locator('a')).toHaveText('maps');
  await expect(editor.locator('a')).toHaveAttribute('href', 'https://example.com');
  await saved(page).toBe('See [maps](https://example.com) then.\n');
});

test('a typed link keeps bold text, a title and brackets in the address', async ({ page }) => {
  await open(page);
  await page.keyboard.type('A [very **big** map](https://example.com/a_(b)) and [t](notes/x.md "My title") end', { delay: 20 });
  await saved(page).toBe('A [very **big** map](https://example.com/a_\\(b\\)) and [t](notes/x.md "My title") end\n');
});

test('text that only looks like a link stays text', async ({ page }) => {
  const editor = await open(page);
  await page.keyboard.type('Code `[a](b)` and [x] text (note) and [[Trip]](x) end', { delay: 20 });
  await expect(editor.locator('a')).toHaveCount(0);
  await saved(page).toMatch(/^Code `\[a\]\(b\)` and \\?\[x\] text \(note\) and \[\[Trip\]\]\\?\(x\) end\n$/);
});

test('a typed image is not turned into a link', async ({ page }) => {
  const editor = await open(page);
  await page.keyboard.type('An ![alt](pic.png) end', { delay: 20 });
  await expect(editor.locator('a')).toHaveCount(0);
  await saved(page).toMatch(/alt.*pic\.png.* end\n$/);
});

test('a code block keeps the brackets, typed or pasted', async ({ page }) => {
  const editor = await open(page, '```js\nfirst\n```\n\nafter\n', 'after');
  await editor.locator('.cm-line').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' [a](b)', { delay: 20 });
  await page.evaluate(() => navigator.clipboard.writeText(' [c](d)'));
  await page.keyboard.press('ControlOrMeta+V');
  await saved(page).toBe('```js\nfirst [a](b) [c](d)\n```\n\nafter\n');
});

test('pasted text with a box and brackets does not become a link', async ({ page }) => {
  const editor = await open(page);
  await page.evaluate(() => navigator.clipboard.writeText('say [x] text (note)'));
  await page.keyboard.press('ControlOrMeta+V');
  await expect(editor).toContainText('say [x] text (note)');
  await expect(editor.locator('a')).toHaveCount(0);
});
