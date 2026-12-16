import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// This design sheet is tested directly from disk, with no app or server.
const preview = pathToFileURL(resolve(__dirname, '../agent-mascots-preview.html')).href;

test('offline mascot sheet shows all states, sizes and both themes', async ({ page }) => {
  const errors = [];
  const externalRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (!request.url().startsWith('file:')) externalRequests.push(request.url());
  });
  await page.goto(preview);
  await expect(page.locator('.mascot-card')).toHaveCount(12);
  await expect(page.locator('.theme-panel')).toHaveCount(24);
  const contract = await page.locator('.state-grid figure').evaluateAll(figures => figures.map(figure => ({
    state: figure.dataset.state,
    sizes: [...figure.querySelectorAll('svg')].map(svg => ({
      width: svg.getBoundingClientRect().width,
      height: svg.getBoundingClientRect().height,
      state: svg.dataset.state,
      visible: [...svg.querySelectorAll('.mn-state')]
        .filter(group => getComputedStyle(group).display !== 'none')
        .map(group => group.classList[1]),
    })),
  })));
  expect(contract).toHaveLength(96);
  for (const figure of contract) {
    expect(figure.sizes.map(size => size.width)).toEqual([96, 20, 32]);
    expect(figure.sizes.map(size => size.height)).toEqual([96, 20, 32]);
    for (const size of figure.sizes) {
      expect(size.state).toBe(figure.state);
      expect(size.visible).toEqual([`mn-${figure.state === 'could-not-answer' ? 'unsure' : figure.state}`]);
    }
  }
  // Both the body accents and text are light in dark mode. Pupils must sit on
  // a background-token face patch, not directly on a colored body.
  const faceCoverage = await page.locator('.roster svg').evaluateAll(svgs => svgs.map(svg => {
    const patches = [...svg.querySelectorAll('[fill="var(--bg)"]')];
    const onPatch = point => patches.some(patch => patch.isPointInFill(point));
    const eyes = [...svg.querySelectorAll('.mn-state circle:not(.mn-dot)')];
    const unsureLines = [...svg.querySelectorAll('.mn-unsure path')];
    return {
      id: svg.dataset.mascot,
      covered: eyes.every(eye => {
        const x = eye.cx.baseVal.value, y = eye.cy.baseVal.value, r = eye.r.baseVal.value;
        return [[x, y], [x - r, y], [x + r, y], [x, y - r], [x, y + r]]
          .every(([px, py]) => onPatch(new DOMPoint(px, py)));
      }) && unsureLines.every(line => Array.from({ length: 25 }, (_, i) =>
        line.getPointAtLength(line.getTotalLength() * i / 24)).every(onPatch)),
    };
  }));
  expect(faceCoverage.filter(face => !face.covered)).toEqual([]);
  const faceColors = await page.locator('#owl .editor-size svg').evaluateAll(svgs => svgs.map(svg => getComputedStyle(svg.querySelector('.mn-idle')).fill));
  expect(faceColors[0]).not.toBe(faceColors[4]);
  const dots = page.locator('.mn[data-state="thinking"] .mn-dot');
  await expect(dots.first()).toHaveCSS('animation-name', 'mn-think');
  await page.getByLabel('Pause motion').check();
  await expect(dots.first()).toHaveCSS('animation-play-state', 'paused');
  await page.getByLabel('Pause motion').uncheck();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await dots.evaluateAll(nodes => nodes.every(node => getComputedStyle(node).animationName === 'none'))).toBe(true);
  expect(errors).toEqual([]);
  expect(externalRequests).toEqual([]);
});

test('theme controls keep both comparisons correct and the sheet fits a phone', async ({ page }, testInfo) => {
  await page.goto(preview);
  await page.getByLabel('Pause motion').check();
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const theme of ['light', 'dark']) {
    await page.getByRole('button', { name: theme === 'light' ? 'Light' : 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.locator(`.theme-${theme}:visible`)).toHaveCount(12);
    await expect(page.locator(`.theme-${theme === 'dark' ? 'light' : 'dark'}:visible`)).toHaveCount(0);
    if (process.env.MDNEST_MASCOT_SCREENSHOTS === '1') {
      await page.screenshot({ path: testInfo.outputPath(`agent-mascots-${theme}.png`), fullPage: true });
      await page.locator('.roster').screenshot({ path: testInfo.outputPath(`agent-mascots-${theme}-roster.png`) });
    }
  }
  await page.getByRole('button', { name: 'Side by side' }).click();
  for (const width of [375, 760, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.setViewportSize({ width: 375, height: 900 });
  if (process.env.MDNEST_MASCOT_SCREENSHOTS === '1') {
    await page.screenshot({ path: testInfo.outputPath('agent-mascots-phone.png'), fullPage: false });
  }
});
