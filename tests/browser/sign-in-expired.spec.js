// The sign-in ends while someone is typing: it expires, or the server stops
// accepting it. The first refused save used to clear the sign-in and reload,
// so the words were gone, nothing said why, and the next keys typed went into
// the Username field (T-105).
//
// Runs in both harnesses (single-user and team). The expired token is a real
// one: signed with the test server's own secret, with an `exp` a few seconds
// ahead. Without MDNEST_E2E_JWT_SECRET (set by both harnesses) that case skips.
import { test, expect } from '@playwright/test';
import { createHmac } from 'node:crypto';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const USER2 = process.env.MDNEST_USER2 || '';
const PASS2 = process.env.MDNEST_PASSWORD2 || '';
const SECRET = process.env.MDNEST_E2E_JWT_SECRET || '';
const NS = 'testing_workspace';
const LIVE = '.editor-wrapper .ProseMirror';
const BASIC = '.editor-wrapper textarea';
const FORM = 'input[name=username]';

async function signIn(page, u = USER, p = PASS) {
  await page.fill(FORM, u);
  await page.fill('input[name=password]', p);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}

async function setup(page, request) {
  await page.goto('/');
  await signIn(page);
  const token = await page.evaluate(() => localStorage.getItem('mdnest_token'));
  const file = `e2e-expired-${Date.now()}.md`;
  const call = (method, data) => request.fetch(`/api/note?ns=${NS}&path=${file}`, { method, data, headers: { Authorization: `Bearer ${token}` } });
  expect((await call('POST', '# Note\n\nstart here\n')).status()).toBe(201);
  return { token, file, read: async () => (await call('GET')).text(), remove: () => call('DELETE') };
}

// The app opens every note in Live; Basic is one click away.
async function pickMode(page, mode) {
  if (mode !== 'basic') return;
  await page.locator('.toolbar button', { hasText: /^Basic$/ }).click();
  await expect(page.locator(BASIC)).toBeVisible({ timeout: 15_000 });
}

async function open(page, file, mode) {
  await page.evaluate((h) => { window.location.hash = h; }, `#${NS}/${file}`);
  await expect.poll(() => text(page), { timeout: 20_000 }).toContain('start here');
  await pickMode(page, mode);
}
async function text(page) {
  if (await page.locator(BASIC).count()) return page.locator(BASIC).inputValue();
  return (await page.locator(LIVE).count()) ? page.locator(LIVE).innerText() : '';
}
async function caretAfter(page, words) {
  if (await page.locator(BASIC).count()) {
    await page.locator(BASIC).evaluate((el, t) => { const at = el.value.indexOf(t) + t.length; el.focus(); el.setSelectionRange(at, at); }, words);
  } else {
    await page.locator(`${LIVE} p`, { hasText: words }).first().click();
    await page.keyboard.press('End');
  }
}

const setToken = (page, t) => page.evaluate((v) => localStorage.setItem('mdnest_token', v), t);
const stored = (page) => page.evaluate(() => JSON.stringify({ ...sessionStorage }));

// The same session, ending in `seconds`, as the server itself would sign it.
function expiringToken(token, seconds) {
  const [head, body] = token.split('.');
  const claims = { ...JSON.parse(Buffer.from(body, 'base64url')), exp: Math.floor(Date.now() / 1000) + seconds };
  const signed = `${head}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
  return `${signed}.${createHmac('sha256', SECRET).update(signed).digest('base64url')}`;
}

for (const mode of ['live', 'basic']) {
  for (const how of ['expires', 'is revoked']) {
    test(`${mode}: the sign-in ${how} while typing: the text is saved after signing in again`, async ({ page, request }) => {
      test.setTimeout(120_000);
      test.skip(how === 'expires' && !SECRET, 'needs the secret of the test server');
      const s = await setup(page, request);
      try {
        if (how === 'expires') {
          await setToken(page, expiringToken(s.token, 12));
          await page.reload();
          await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
        }
        await open(page, s.file, mode);
        await caretAfter(page, 'start here');
        await page.waitForTimeout(how === 'expires' ? 0 : 1500);
        if (how === 'is revoked') await setToken(page, `${s.token}x`);
        // Typing on, past the moment the page goes to the sign-in form.
        const words = ' kept words and more of them than the page has time for';
        let typed = '';
        const until = Date.now() + 40_000;
        while (!(await page.locator(FORM).count()) && Date.now() < until) {
          typed += words;
          await page.keyboard.type(words, { delay: 25 });
        }
        await page.keyboard.type('late keys', { delay: 25 });
        await expect(page.locator('.login-notice')).toHaveText('Your sign-in has expired. Sign in to go on. Your text is kept.');
        expect(await page.locator(FORM).inputValue()).toBe('');
        expect(await stored(page)).not.toContain(s.token.slice(0, 40));

        await signIn(page);
        await expect.poll(s.read, { timeout: 30_000 }).toContain('start here kept words and more');
        await expect.poll(() => text(page), { timeout: 20_000 }).toContain('start here kept words');
        await expect(page.locator('[data-testid=save-status]:visible')).toHaveCount(0, { timeout: 15_000 });
        expect(await page.evaluate(() => sessionStorage.getItem('mdnest_kept_text'))).toBe(null);
        // Saved once, not once per way it could have been.
        const file = await s.read();
        expect(file.split('start here').length - 1).toBe(1);
        expect(typed).toContain(/start here(.*)/.exec(file)[1].trimEnd());
      } finally {
        await s.remove();
      }
    });
  }
}

test('no unsaved text: the form says why, and promises nothing', async ({ page, request }) => {
  const s = await setup(page, request);
  try {
    await open(page, s.file);
    await setToken(page, `${s.token}x`);
    await expect(page.locator('.login-notice')).toHaveText('Your sign-in has expired. Sign in to go on.', { timeout: 40_000 });
  } finally {
    await s.remove();
  }
});

test('text that cannot be put aside keeps the page open, to copy it', async ({ page, context, request }) => {
  test.setTimeout(60_000);
  const s = await setup(page, request);
  try {
    await open(page, s.file);
    await page.evaluate(() => { Storage.prototype.setItem = function setItem() { throw new Error('QuotaExceededError'); }; });
    await page.evaluate((v) => { localStorage.mdnest_token = v; }, `${s.token}x`);
    await caretAfter(page, 'start here');
    await page.keyboard.type(' only here', { delay: 20 });
    const banner = page.locator('[data-testid=signin-over-banner]');
    await expect(banner).toBeVisible({ timeout: 20_000 });
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await banner.locator('button', { hasText: 'Copy text' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('start here only here');
    expect(await text(page)).toContain('start here only here');
  } finally {
    await s.remove();
  }
});

test('another account signing in next gets none of it', async ({ page, request }) => {
  test.setTimeout(120_000);
  test.skip(!USER2, 'needs a second account (tests/e2e-collab-multi.sh)');
  const s = await setup(page, request);
  try {
    // In Basic, so the words are only in this tab: in Live they are already in
    // the note's shared room, where everyone who may open the note sees them.
    await open(page, s.file, 'basic');
    await setToken(page, `${s.token}x`);
    await caretAfter(page, 'start here');
    await page.keyboard.type(' not for bob', { delay: 20 });
    await expect(page.locator('.login-notice')).toContainText('Your text is kept.', { timeout: 20_000 });
    await signIn(page, USER2, PASS2);
    await page.waitForTimeout(3000);
    expect(await stored(page)).not.toContain('not for bob');
    await expect.poll(() => text(page), { timeout: 20_000 }).toContain('start here');
    expect(await text(page)).not.toContain('not for bob');
    expect(await s.read()).not.toContain('not for bob');
  } finally {
    await s.remove();
  }
});
