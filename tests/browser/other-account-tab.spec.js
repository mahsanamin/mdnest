// Another tab of the same browser signs in as somebody else. The sign-in is
// kept per browser, so this tab, with the first person's note on screen, used
// to send its saves as the second person (T-158). It must stop instead and
// keep the text for the person to copy.
//
// Needs two accounts, so it runs in tests/e2e-collab-multi.sh only.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const USER2 = process.env.MDNEST_USER2 || '';
const PASS2 = process.env.MDNEST_PASSWORD2 || '';
const NS = 'testing_workspace';
const LIVE = '.editor-wrapper .ProseMirror';
const BASIC = '.editor-wrapper textarea';
const BANNER = '[data-testid=other-account-banner]';

test.skip(!USER2, 'needs a second account (tests/e2e-collab-multi.sh)');

async function tokenOf(request, username, password) {
  const r = await request.post('/api/auth/login', { data: { username, password } });
  return (await r.json()).token;
}

const claims = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));

// Everything this page sends that carries a sign-in, as [who, method, path].
function watch(page) {
  const sent = [];
  page.on('request', (r) => {
    const auth = r.headers().authorization;
    if (auth) sent.push([claims(auth.slice(7)).sub, r.method(), new URL(r.url()).pathname]);
  });
  return sent;
}

async function setup(page, request) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
  const alice = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const file = `e2e-other-account-${Date.now()}.md`;
  const call = (method, data) => request.fetch(`/api/note?ns=${NS}&path=${file}`, { method, data, headers: { Authorization: `Bearer ${alice}` } });
  expect((await call('POST', '# Note\n\nstart here\n')).status()).toBe(201);
  await page.evaluate((h) => { window.location.hash = h; }, `#${NS}/${file}`);
  await expect(page.locator(LIVE)).toContainText('start here', { timeout: 20_000 });
  return { file, alice, read: async () => (await call('GET')).text(), remove: () => call('DELETE') };
}

// The other tab: signs out and in again as `token`'s person.
async function otherTabSignsIn(context, token) {
  const other = await context.newPage();
  await other.goto('/api/config');
  await other.evaluate((t) => localStorage.setItem('mdnest_token', t), token);
  await other.close();
}

for (const mode of ['live', 'basic']) {
  test(`${mode}: another tab signs in as someone else: this tab saves nothing as them`, async ({ page, context, request }) => {
    test.setTimeout(90_000);
    const s = await setup(page, request);
    try {
      if (mode === 'basic') {
        await page.locator('.toolbar button', { hasText: /^Basic$/ }).click();
        await expect(page.locator(BASIC)).toBeVisible({ timeout: 15_000 });
      }
      const sent = watch(page);
      await otherTabSignsIn(context, await tokenOf(request, USER2, PASS2));
      if (mode === 'basic') {
        await page.locator(BASIC).evaluate((el) => { const at = el.value.indexOf('start here') + 10; el.focus(); el.setSelectionRange(at, at); });
      } else {
        await page.locator(`${LIVE} p`, { hasText: 'start here' }).first().click();
        await page.keyboard.press('End');
      }
      await page.keyboard.type(' words of the first person', { delay: 20 });
      await page.waitForTimeout(4000);
      expect(sent.filter(([who]) => who === USER2)).toEqual([]);
      expect(await s.read()).not.toContain('words of the first person');

      // It says so, and the text can be copied.
      const banner = page.locator(BANNER);
      await expect(banner).toContainText(USER2);
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await banner.locator('button', { hasText: 'Copy text' }).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('start here words of the first person');

      // Going away sends nothing either, and the second person gets no
      // text of the first.
      page.on('dialog', (d) => d.accept());
      await page.reload();
      await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
      await expect(banner).toHaveCount(0);
      await page.waitForTimeout(2000);
      expect(await s.read()).not.toContain('words of the first person');
      expect(await page.evaluate(() => JSON.stringify({ ...sessionStorage }))).not.toContain('words of the first person');
    } finally {
      await s.remove();
    }
  });
}

test('the first person signs in again: their text comes back', async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const s = await setup(page, request);
  try {
    await page.locator('.toolbar button', { hasText: /^Basic$/ }).click();
    await expect(page.locator(BASIC)).toBeVisible({ timeout: 15_000 });
    await otherTabSignsIn(context, await tokenOf(request, USER2, PASS2));
    await expect(page.locator(BANNER)).toBeVisible();
    await page.locator(BASIC).evaluate((el) => { const at = el.value.indexOf('start here') + 10; el.focus(); el.setSelectionRange(at, at); });
    await page.keyboard.type(' to be continued', { delay: 20 });
    await otherTabSignsIn(context, s.alice);
    page.on('dialog', (d) => d.accept());
    await page.locator(BANNER).locator('button', { hasText: 'Reload' }).click();
    await expect.poll(s.read, { timeout: 30_000 }).toContain('start here to be continued');
  } finally {
    await s.remove();
  }
});

// The same person signing in again is not somebody else.
test('another tab signs in again as the same person: this tab goes on', async ({ page, context, request }) => {
  const s = await setup(page, request);
  try {
    await otherTabSignsIn(context, await tokenOf(request, USER, PASS));
    await page.locator(`${LIVE} p`, { hasText: 'start here' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' and on', { delay: 20 });
    await expect.poll(s.read, { timeout: 20_000 }).toContain('start here and on');
    await expect(page.locator(BANNER)).toHaveCount(0);
  } finally {
    await s.remove();
  }
});
