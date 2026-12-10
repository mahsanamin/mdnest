// [TOC] on a line of its own is drawn as a list of links to the note's
// headings, in Preview and in the Live editor. A click scrolls to the
// heading (the right one of two with the same text), and the Live editor
// saves the [TOC] line exactly as it was written.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';

async function signIn(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}

async function api(page, method, path, body) {
  return page.evaluate(async ([ns, m, p, b]) => {
    const r = await fetch(`/api/note?ns=${ns}&path=${encodeURIComponent(p)}`, {
      method: m, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body: b,
    });
    return r.text();
  }, [NS, method, path, body]);
}

async function put(page, path, body) {
  await api(page, 'POST', path, '');
  await api(page, 'PUT', path, body);
}

const filler = Array.from({ length: 40 }, (_, i) => `Paragraph ${i} with enough words to take a line.`).join('\n\n');
const NOTE_BODY = `[TOC]\n\n# Report\n\n## Scope & aims\n\n${filler}\n\n## Results\n\n${filler}\n\n## Scope & aims\n\nThe second one.\n\n${filler}\n`;

// The heading is on screen, near the top of the pane it scrolls in.
function nearTop(locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.top < window.innerHeight / 2;
  });
}

for (const mode of ['preview', 'live']) {
  test(`[TOC] lists the headings and scrolls to the second of two (${mode})`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.addInitScript((m) => {
      localStorage.setItem('mdnest_view_mode', m === 'preview' ? 'preview' : 'editor');
      if (m === 'live') localStorage.setItem('mdnest_editor_mode', 'live');
    }, mode);
    await signIn(page);
    const note = `__toc-${mode}-${Date.now()}.md`;
    await put(page, note, NOTE_BODY);
    const scope = mode === 'preview' ? '.preview-pane' : '.ProseMirror';
    try {
      await page.goto(`/#${NS}/${note}`);
      const toc = page.locator(`${scope} nav.note-toc`);
      await expect(toc).toBeVisible({ timeout: 20_000 });
      await expect(toc.locator('a.toc-link')).toHaveText(['Report', 'Scope & aims', 'Results', 'Scope & aims']);
      await expect(toc.locator(':scope > ul > li > ul > li')).toHaveCount(3);

      await toc.locator('a.toc-link').nth(3).click();
      const second = page.locator(`${scope} h2`, { hasText: 'Scope & aims' }).nth(1);
      await expect.poll(() => nearTop(second), { timeout: 10_000 }).toBe(true);

      if (mode === 'live') {
        // A heading added in the editor joins the list, and the saved note
        // still holds the literal [TOC] line.
        await page.locator('.ProseMirror p', { hasText: 'The second one.' }).click();
        await page.keyboard.press('End');
        await page.keyboard.press('Enter');
        await page.keyboard.type('## Added later');
        await expect(toc.locator('a.toc-link')).toHaveText(['Report', 'Scope & aims', 'Results', 'Scope & aims', 'Added later'], { timeout: 10_000 });
        await expect.poll(async () => (await api(page, 'GET', note)).includes('## Added later'), { timeout: 15_000 }).toBe(true);
        const saved = await api(page, 'GET', note);
        expect(saved.startsWith('[TOC]\n\n# Report\n')).toBe(true);
        expect(saved).not.toContain('\\[TOC');
      }
    } finally {
      await api(page, 'DELETE', note);
    }
  });
}

// The toolbar's Outline opens the side panel on the note's headings: a click
// scrolls to the right one of two with the same text, and the entry for the
// section being read is highlighted as the note scrolls.
for (const mode of ['preview', 'live']) {
  test(`Outline panel lists, follows and highlights the headings (${mode})`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((m) => {
      localStorage.setItem('mdnest_view_mode', m === 'preview' ? 'preview' : 'editor');
      if (m === 'live') localStorage.setItem('mdnest_editor_mode', 'live');
      localStorage.setItem('mdnest_stickies_open', '0');
    }, mode);
    await signIn(page);
    const note = `__outline-${mode}-${Date.now()}.md`;
    await put(page, note, NOTE_BODY);
    const scope = mode === 'preview' ? '.preview-pane' : '.ProseMirror';
    try {
      await page.goto(`/#${NS}/${note}`);
      await expect(page.locator(`${scope} h1`, { hasText: 'Report' })).toBeVisible({ timeout: 20_000 });
      const button = page.getByTestId('toolbar-outline');
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('side-panel-title')).toHaveText('Outline');
      const items = page.locator('[data-testid=outline-panel] .outline-item');
      await expect(items).toHaveText(['Report', 'Scope & aims', 'Results', 'Scope & aims']);
      await expect(items.first()).toHaveClass(/active/);

      await items.nth(3).click();
      const second = page.locator(`${scope} h2`, { hasText: 'Scope & aims' }).nth(1);
      await expect.poll(() => nearTop(second), { timeout: 10_000 }).toBe(true);
      await expect(items.nth(3)).toHaveClass(/active/, { timeout: 5_000 });

      // Scrolling by hand moves the highlight.
      await page.locator(`${scope} h2`, { hasText: 'Results' }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
      await expect(items.nth(2)).toHaveClass(/active/, { timeout: 5_000 });
      await expect(items.nth(3)).not.toHaveClass(/active/);

      // Clicked again, the button closes the panel.
      await button.click();
      await expect(page.getByTestId('side-panel')).toHaveCount(0);
    } finally {
      await api(page, 'DELETE', note);
    }
  });
}
