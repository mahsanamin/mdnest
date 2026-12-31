// Markdown typed in the Live editor, checked in the saved file: a link becomes
// a link, "- [ ] " in a list becomes a checkbox, the first letter on a new list
// line stays in front of the ones typed after it, and an empty line is saved as
// an empty line.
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

test('a typed image is an image, and is saved as one', async ({ page }) => {
  const editor = await open(page);
  await page.keyboard.type('An ![alt](pic.png) end', { delay: 20 });
  await expect(editor.locator('img[alt="alt"]')).toHaveCount(1);
  await saved(page).toBe('An ![alt](pic.png) end\n');
});

test('an image typed alone on a line reopens and saves unchanged', async ({ page }) => {
  await open(page);
  await page.keyboard.type('![alt](pic.png)', { delay: 20 });
  await saved(page).toBe('![alt](pic.png)\n');
  await page.goto('/');
  await page.goto(`/#${ns}/${file}`);
  await expect(page.locator('.live-editor-crepe-root .ProseMirror img').first()).toBeAttached({ timeout: 15_000 });
  await page.waitForTimeout(2500);
  expect(await note(page, 'GET')).toBe('![alt](pic.png)\n');
});

// The editor library reports a change 200 ms late, and the app asks the editor
// for anything unreported when another note is opened. Holding that report back makes
// the app's question always come first, which is when opening a note wrote it.
for (const [what, text] of [
  ['a picture', 'first\n\n![some alt](pic.png)\n'],
  ['a list', 'first\n\n- one\n- two\n'],
  ['code', '- one\n\n```\ncode\n```\n'],
]) {
  test(`opening a note that ends in ${what} and leaving at once writes nothing`, async ({ page }) => {
    await page.addInitScript(() => {
      const real = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...rest) => real(fn, ms === 200 ? 60_000 : ms, ...rest);
    });
    await open(page, text);
    await page.waitForTimeout(500);
    const first = file;
    file = `other-${Date.now()}.md`;
    await note(page, 'POST', '');
    await note(page, 'PUT', 'the other note\n');
    await page.evaluate((hash) => { window.location.hash = hash; }, `${ns}/${file}`);
    await expect(page.getByText('the other note', { exact: true })).toBeVisible();
    await note(page, 'DELETE');
    file = first;
    await page.waitForTimeout(1500);
    expect(await note(page, 'GET')).toBe(text);
  });
}

test('text added from outside and then removed here is saved without it', async ({ page }) => {
  await page.addInitScript(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = (fn, ms, ...rest) => real(fn, ms === 200 ? 60_000 : ms, ...rest);
  });
  const editor = await open(page, 'hello\n');
  await note(page, 'PUT', 'hello world\n');
  await expect(editor).toContainText('hello world', { timeout: 30_000 });
  await editor.locator('p').first().click();
  await page.keyboard.press('End');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Backspace');
  await expect(editor.locator('p').first()).toHaveText('hello');
  const first = file;
  file = `other-${Date.now()}.md`;
  await note(page, 'POST', '');
  await note(page, 'PUT', 'the other note\n');
  await page.evaluate((hash) => { window.location.hash = hash; }, `${ns}/${file}`);
  await expect(page.getByText('the other note', { exact: true })).toBeVisible();
  await note(page, 'DELETE');
  file = first;
  await saved(page).toBe('hello\n');
});

test('an edit elsewhere leaves the alt text, title and address of every image', async ({ page }) => {
  const images = [
    '![some alt](pic.png)',
    '![some alt](pic.png "My title")',
    '![some alt](images/pic.png)',
    '![2024](nope.png)',
    '![0.50](pic.png)',
    'see ![some alt](pic.png) here',
  ].join('\n\n');
  await open(page, `first\n\n${images}\n`);
  await page.keyboard.type(' word', { delay: 20 });
  await saved(page).toBe(`first word\n\n${images}\n`);
});

test('an image typed inside code stays text', async ({ page }) => {
  const editor = await open(page);
  await page.keyboard.type('Code `![a](b.png)` end', { delay: 20 });
  await saved(page).toBe('Code `![a](b.png)` end\n');
  await expect(editor.locator('img[alt]')).toHaveCount(0);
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

test('"- [ ] " on a new line of a list is a checkbox', async ({ page }) => {
  const editor = await open(page);
  await page.keyboard.type('- pack bags', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('book train', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('- [ ] buy tickets', { delay: 20 });
  await page.keyboard.press('Enter');
  await page.keyboard.type('- [x] find passport', { delay: 20 });
  await expect(editor.locator('.label.unchecked')).toHaveCount(1);
  await expect(editor.locator('.label.checked')).toHaveCount(1);
  await saved(page).toBe('* pack bags\n* book train\n* [ ] buy tickets\n* [x] find passport\n');
});

// No delay between the keys: a new list line is drawn while the next letters
// are already coming in.
for (const [kind, before, at, line] of [
  ['bullets', '* one\n', 'one', (w) => `* ${w}`],
  ['numbers', '1. one\n', 'one', (w, i) => `${i + 2}. ${w}`],
  ['a nested list', '* top\n  * one\n', 'one', (w) => `  * ${w}`],
]) {
  test(`letters typed at once keep their order in ${kind}`, async ({ page }) => {
    await open(page, before, at);
    const words = ['second', 'third', 'fourth', 'fifth'];
    for (const word of words) {
      await page.keyboard.press('Enter');
      await page.keyboard.type(word);
    }
    await saved(page).toBe(`${before}${words.map(line).join('\n')}\n`);
  });
}

test('letters typed at once keep their order in checkboxes', async ({ page }) => {
  // The line above: a note with only tasks opens as a task board.
  await open(page, 'Line\n\n* [ ] one\n', 'one');
  for (const word of ['second', 'third', 'fourth']) {
    await page.keyboard.press('Enter');
    await page.keyboard.type(`- [ ] ${word}`);
  }
  await saved(page).toBe('Line\n\n* [ ] one\n* [ ] second\n* [ ] third\n* [ ] fourth\n');
});

test('ticking a box still works', async ({ page }) => {
  const editor = await open(page, 'Line\n\n* [ ] one\n', 'Line');
  await editor.locator('.label.unchecked').click();
  await saved(page).toBe('Line\n\n* [x] one\n');
});

test('empty lines are saved as empty lines, not as a tag', async ({ page }) => {
  const editor = await open(page);
  await page.keyboard.type('one');
  for (const word of ['two', 'three']) {
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('Enter');
    await page.keyboard.type(word);
  }
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await saved(page).toBe('one\n\ntwo\n\nthree\n');
  // They stay on screen after the save, with the caret in the last one.
  await page.waitForTimeout(2500);
  await expect(editor.locator('p')).toHaveCount(9);
  await page.keyboard.type('end');
  await saved(page).toBe('one\n\ntwo\n\nthree\n\nend\n');
});

test('an empty list line and an empty checkbox are saved without a tag', async ({ page }) => {
  await open(page, '* one\n', 'one');
  await page.keyboard.press('Enter');
  await saved(page).toBe('* one\n*\n');
  await page.keyboard.type('- [ ] ');
  await saved(page).toBe('* one\n* [ ]\n');
});

test('a <br> that is in the file stays as it was written', async ({ page }) => {
  const body = 'a\n\n<br />\n\nb\n\n<br>\n\n| x      | y |\n| ------ | - |\n| <br /> | 2 |\n\n<br/>\n';
  await open(page, body, 'a');
  await page.waitForTimeout(2500);
  expect(await note(page, 'GET')).toBe(body); // opening alone writes nothing
  await page.keyboard.type(' more');
  await saved(page).toBe(body.replace('a', 'a more'));
  // Typing on its line makes it an ordinary line.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('text');
  await saved(page).toBe(body.replace('a', 'a more').replace('<br />', 'text'));
});

test('a column with no colons stays that way, and its header is not centered', async ({ page }) => {
  const body = 'a\n\n| head | right |\n| ---- | ----: |\n| 1    |     2 |\n';
  const editor = await open(page, body, 'a');
  await expect(editor.locator('th')).toHaveCount(2);
  const aligns = await editor.locator('th, td').evaluateAll((cells) => cells.map((c) => getComputedStyle(c).textAlign));
  expect(aligns).toEqual(['start', 'right', 'start', 'right']);
  await page.keyboard.type(' more');
  await saved(page).toBe(body.replace('a', 'a more'));
});

test('a change from outside leaves the empty line under the caret', async ({ page }) => {
  const editor = await open(page, 'one\n\nlast\n', 'one');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(1500);
  await note(page, 'PUT', 'one\n\nlast\n\nfrom outside\n');
  await expect(editor.getByText('from outside')).toBeVisible({ timeout: 30_000 });
  await page.keyboard.type('mine');
  await saved(page).toBe('one\n\nmine\n\nlast\n\nfrom outside\n');
});
