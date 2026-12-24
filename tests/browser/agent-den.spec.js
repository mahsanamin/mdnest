// Agent Den: the toolbar entry to a workspace's agent catalogue. Beside
// Chats | Pages | Stickies on desktop, in the ⋯ menu on a phone, and absent
// with Agents off. Each test only reads; nothing is created on the server.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const FILE = process.env.MDNEST_SEED_FILE || 'e2e-seed.md';
const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';

async function signIn(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  await page.goto(`/#${NS}/${FILE}`);
  await expect(page.locator('.toolbar-path')).toContainText(FILE, { timeout: 20_000 });
}
const den = (page) => page.getByTestId('toolbar-agent-den');
const dialog = (page) => page.getByRole('dialog', { name: 'Agent Den', exact: true });

// Toolbar controls that visibly collide (same rule as toolbar-fit.spec.js).
async function overlaps(page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll('.toolbar button, .toolbar .toolbar-path-base')].filter((e) => e.getBoundingClientRect().width);
    const hit = [];
    for (let i = 0; i < els.length; i++) {
      for (let j = i + 1; j < els.length; j++) {
        const x = els[i], y = els[j];
        if (x.contains(y) || y.contains(x)) continue;
        const a = x.getBoundingClientRect(), b = y.getBoundingClientRect();
        if (a.right > b.left + 1 && b.right > a.left + 1 && a.bottom > b.top + 1 && b.bottom > a.top + 1) hit.push(`${x.className} ∩ ${y.className}`);
      }
    }
    return hit;
  });
}

for (const scheme of ['dark', 'light']) {
  test(`desktop ${scheme}: beside the panel group, labelled, keyboard opens it and focus returns`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page);
    await expect(den(page)).toBeVisible({ timeout: 15_000 });
    await expect(den(page)).toHaveAccessibleName('Agent Den');
    await expect(den(page)).toHaveAttribute('title', `Agents in ${NS}`);
    await expect(den(page).locator('.toolbar-den-label')).toHaveText('Agent Den');
    // Directly before the Chats | Pages | Stickies group, after the path.
    const denBox = await den(page).boundingBox(), group = await page.locator('.toolbar-panel-group').boundingBox();
    expect(group.x).toBeGreaterThanOrEqual(denBox.x + denBox.width - 1);
    expect(Math.abs((denBox.y + denBox.height / 2) - (group.y + group.height / 2))).toBeLessThan(3);
    // The old sidebar entry is gone.
    await expect(page.locator('.sidebar-agents-btn')).toHaveCount(0);
    await expect(page.locator('.sidebar').getByRole('button', { name: /^Agents$/ })).toHaveCount(0);
    expect(await overlaps(page)).toEqual([]);
    // The icon's outline uses the button's own text colour, so it keeps the
    // label's contrast in both themes.
    const colours = await den(page).evaluate((b) => ({ text: getComputedStyle(b).color, icon: getComputedStyle(b.querySelector('svg')).color }));
    expect(colours.icon).toBe(colours.text);
    // Keyboard: focus shows, Enter opens, Escape closes, focus comes back.
    await den(page).focus();
    await expect(den(page)).toBeFocused();
    expect(await den(page).evaluate((b) => getComputedStyle(b).outlineStyle)).not.toBe('none');
    await page.screenshot({ path: testInfo.outputPath(`agent-den-desktop-${scheme}.png`) });
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByTestId('agents-namespace')).toHaveText(`Agents in ${NS}`);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(den(page)).toBeFocused();
  });
}

for (const scheme of ['dark', 'light']) {
  test(`phone ${scheme}: lives in the ⋯ menu with its label, 44px target, focus returns to ⋯`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 375, height: 812 });
    await signIn(page);
    await expect(den(page)).toBeHidden();
    expect(await overlaps(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.locator('.toolbar-more-btn').click();
    const item = page.getByTestId('more-agent-den');
    await expect(item).toBeVisible();
    await expect(item).toHaveText('Agent Den');
    await expect(item.locator('svg.agent-den-icon')).toBeVisible();
    const box = await item.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: testInfo.outputPath(`agent-den-phone-menu-${scheme}.png`) });
    await item.click();
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).getByTestId('agents-namespace')).toHaveText(`Agents in ${NS}`);
    await page.screenshot({ path: testInfo.outputPath(`agent-den-phone-dialog-${scheme}.png`) });
    await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('.toolbar-more-btn')).toBeFocused();
  });
}

test('the first open, while the dialog code still loads, returns focus to Agent Den', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await expect(den(page)).toBeVisible({ timeout: 15_000 });
  // A mouse click is the first open: the lazy chunk loads behind a fallback.
  await den(page).click();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(den(page)).toBeFocused();
});

// The dialog must bring its own button styles: the chat's stylesheet is only
// on the page once a chat was opened.
test('on a fresh page, with no chat opened, the dialog buttons are styled', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.reload();
  await expect(den(page)).toBeVisible({ timeout: 20_000 });
  await den(page).click();
  const look = (button) => button.evaluate((b) => {
    const probe = b.ownerDocument.body.appendChild(b.ownerDocument.createElement('i'));
    probe.style.background = 'var(--surface-2)';
    const token = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const s = getComputedStyle(b);
    return { tokenBackground: s.backgroundColor === token, border: s.borderTopStyle, padded: parseFloat(s.paddingLeft) >= 8 };
  });
  const styled = { tokenBackground: true, border: 'solid', padded: true };
  expect(await look(dialog(page).getByRole('button', { name: 'Close', exact: true }))).toEqual(styled);
  await dialog(page).getByRole('button', { name: 'Create agent', exact: true }).click();
  expect(await look(dialog(page).getByRole('button', { name: 'Cancel', exact: true }))).toEqual(styled);
  expect(await look(dialog(page).getByRole('radio', { name: 'Coordinator' }))).toEqual(styled);
  await page.screenshot({ path: testInfo.outputPath('agent-den-buttons.png') });
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
});

test('switching workspace retargets the tooltip and the catalogue', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  const select = page.locator('select.ns-select');
  test.skip(!(await select.count()), 'one workspace only');
  const other = (await select.locator('option').allTextContents()).find((n) => n !== NS);
  test.skip(!other, 'one workspace only');
  await select.selectOption(other);
  await expect(den(page)).toHaveAttribute('title', `Agents in ${other}`, { timeout: 15_000 });
  await den(page).click();
  await expect(dialog(page).getByTestId('agents-namespace')).toHaveText(`Agents in ${other}`);
  await dialog(page).getByRole('button', { name: 'Close', exact: true }).click();
  await select.selectOption(NS);
  await expect(den(page)).toHaveAttribute('title', `Agents in ${NS}`, { timeout: 15_000 });
});

test('with the side panel open the bar stays one row and Agent Den is still reachable', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  await page.getByTestId('toolbar-stickies').click();
  await expect(page.getByTestId('side-panel')).toBeVisible();
  expect(await overlaps(page)).toEqual([]);
  await expect(den(page)).toBeVisible();
  await den(page).click();
  await expect(dialog(page)).toBeVisible();
  // The dialog covers the panel; closing it leaves the panel where it was.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('side-panel')).toBeVisible();
  // A small laptop with a wide panel: Agent Den moves into ⋯ with the view switch.
  await page.evaluate(() => { try { localStorage.setItem('mdnest_chat_panel_width', '2000'); } catch { /* private mode */ } });
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.reload();
  await expect(page.locator('.toolbar-path')).toContainText(FILE, { timeout: 20_000 });
  await expect(page.getByTestId('side-panel')).toBeVisible();
  await page.waitForTimeout(400);
  const rows = await page.evaluate(() => {
    const tb = document.querySelector('.toolbar');
    const kids = [...tb.children].filter((c) => c.getBoundingClientRect().width);
    const top = Math.min(...kids.map((c) => c.getBoundingClientRect().top));
    return kids.filter((c) => c.getBoundingClientRect().top > top + 20).map((c) => c.className);
  });
  expect(rows, 'controls pushed onto a second row').toEqual([]);
  expect(await overlaps(page)).toEqual([]);
  if (await den(page).isHidden()) {
    await page.locator('.toolbar-more-btn').click();
    await expect(page.getByTestId('more-agent-den')).toBeVisible();
    await page.keyboard.press('Escape');
  }
});

test('the model field shows for the modes that use it', async ({ page }) => {
  await signIn(page);
  await den(page).click();
  await dialog(page).getByRole('button', { name: 'Create agent' }).click();
  const model = dialog(page).getByLabel('Model', { exact: true }), mode = dialog(page).getByLabel('Run mode');
  await expect(model).toHaveCount(0); // Manual
  await mode.selectOption('login');
  await expect(model).toHaveValue('');
  await dialog(page).getByLabel('CLI').selectOption('codex');
  await expect(model).toHaveCount(0);
  await mode.selectOption('openrouter');
  await expect(model).toContainText('No models are set up on this server');
});
