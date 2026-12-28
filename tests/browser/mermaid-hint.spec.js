// The bar above a diagram in the Live editor: the hint is readable in full,
// however small the diagram or the screen is, and Copy is in the bar.
import { expect, test } from '@playwright/test';

const ns = process.env.MDNEST_TEST_NS || 'testing_workspace';
let file;

const note = (page, method, body) => page.evaluate(async ([method, url, body]) => {
  const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') }, body });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
}, [method, `/api/note?ns=${encodeURIComponent(ns)}&path=${encodeURIComponent(file)}`, body]);

test.afterEach(async ({ page }) => {
  await page.goto('/'); // leave the note first: an open one can be saved again
  await note(page, 'DELETE');
});

async function openDiagram(page) {
  await page.goto('/');
  await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
  await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible();
  file = `mermaid-hint-${Date.now()}.md`;
  await note(page, 'POST', '');
  await note(page, 'PUT', '# Trip\n\n```mermaid\ngraph TD\n  A[Go] --> B[Rest]\n```\n');
  await page.goto(`/#${ns}/${file}`);
  const block = page.locator('.mermaid-live-block');
  await expect(block.locator('.mermaid-live-preview svg')).toBeVisible({ timeout: 30_000 });
  return block;
}

test('the hint above a two-box diagram is not cut off', async ({ page }) => {
  const block = await openDiagram(page);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: test.info().outputPath(`w${width}.png`) });
    const cut = () => block.evaluate((el) => {
      const range = document.createRange(); // the words themselves, not their box
      range.selectNodeContents(el.querySelector('.mermaid-live-hint'));
      return Math.round(range.getBoundingClientRect().right - el.getBoundingClientRect().right);
    });
    await expect.poll(cut, { message: `past the frame at ${width}px` }).toBeLessThanOrEqual(-4);
  }
});

test('the Copy button is in the bar of its diagram and copies the source', async ({ page }) => {
  const block = await openDiagram(page);
  const bar = block.locator('.mermaid-live-toolbar');
  const copy = bar.getByRole('button', { name: 'Copy' });
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    const outside = async () => {
      const [b, c] = [await bar.boundingBox(), await copy.boundingBox()];
      return c.x < b.x || c.y < b.y || c.x + c.width > b.x + b.width || c.y + c.height > b.y + b.height;
    };
    await expect.poll(outside, { message: `outside the bar at ${width}px` }).toBe(false);
    await expect(copy).toHaveCSS('opacity', '1');
    // In the row with the other buttons, not on top of one of them.
    const over = await bar.evaluate((el) => {
      const rects = [...el.querySelectorAll('button')].map((x) => x.getBoundingClientRect());
      return rects.some((a, i) => rects.some((b, j) => i < j && a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1));
    });
    expect(over).toBe(false);
  }
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('A[Go] --> B[Rest]');
});
