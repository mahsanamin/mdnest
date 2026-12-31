// An image's size set in the Live editor shows in Preview too. GitHub issue
// 195: the Live editor (Milkdown's image block) keeps the size as a scale in
// the alt text, `![0.50](photo.png)`, and Preview drew the image at full
// size with "0.50" as its alt text.
//
// Checked here: the drawn width in Preview, for a small image and for one
// wider than the pane; the same width as the Live editor in split view; what
// does not count as a size (an image inside a line of text, an alt text that
// is not what the editor writes); the PDF export; and the note file, which
// must not change.
import { test, expect } from '@playwright/test';
import zlib from 'node:zlib';

const NS = 'testing_workspace';
const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const BASE = `e2e-image-size-${Date.now()}`;
const NOTE = `${BASE}/sized.md`;

// A plain one-color PNG of the asked size, so the widths below are known.
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const b of body) crc = CRC[(crc ^ b) & 0xff] ^ (crc >>> 8);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const sum = Buffer.alloc(4); sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, body, sum]);
}
function png(width, height) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4);
  head[8] = 8; head[9] = 2; // 8 bits, RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x66)]);
  const rows = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// pic.png is 300 x 240: half of it is still taller than the 100px the Live
// editor never goes under. wide.png is wider than any pane.
const BODY = [
  '![0.50](pic.png)',
  'In a line ![0.50](pic.png) of text.',
  '![2.5](pic.png)',
  '![0.50](wide.png)',
  'End marker.',
].join('\n\n') + '\n';

async function login(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.ns-label, .ns-select')).toBeVisible({ timeout: 20_000 });
}
async function auth(request) {
  const response = await request.post('/api/auth/login', { data: { username: USER, password: PASS } });
  expect(response.ok()).toBeTruthy();
  return { Authorization: 'Bearer ' + (await response.json()).token };
}
const noteURL = (path) => `/api/note?ns=${NS}&path=${encodeURIComponent(path)}`;
// The server may add a hidden note-ID marker on the first read; that is not
// a change to what the person wrote.
const noMarker = (t) => t.replace(/<!-- mdnest:[0-9a-f-]+ -->/g, '').replace(/\s+$/, '');

test.beforeEach(async ({ request }) => {
  const headers = await auth(request);
  expect((await request.post(noteURL(NOTE), { headers, data: BODY })).ok()).toBeTruthy();
  for (const [name, buffer] of [['pic.png', png(300, 240)], ['wide.png', png(2400, 600)]]) {
    const up = await request.post(`/api/upload?ns=${NS}&path=${NOTE}`, { headers, multipart: { file: { name, mimeType: 'image/png', buffer } } });
    expect(up.ok()).toBeTruthy();
  }
});
test.afterEach(async ({ request }) => {
  const headers = await auth(request);
  await request.delete(noteURL(BASE), { headers }).catch(() => {});
});

// Every image of the pane once all have loaded: drawn width, alt text, and
// the width of the paragraph it sits in.
async function images(page, scope, count) {
  const imgs = page.locator(`${scope} img`);
  await expect(imgs).toHaveCount(count, { timeout: 20_000 });
  await expect.poll(() => imgs.evaluateAll((all) => all.every((i) => i.complete && i.naturalWidth > 0)), { timeout: 20_000 }).toBe(true);
  return imgs.evaluateAll((all) => all.map((i) => ({
    width: i.getBoundingClientRect().width,
    alt: i.getAttribute('alt'),
    room: i.parentElement.clientWidth,
  })));
}

test('Preview draws an image at the size set in the Live editor', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => { localStorage.setItem('mdnest_view_mode', 'preview'); });
  await login(page);
  await page.goto(`/#${NS}/${NOTE}`);
  const [half, inLine, realAlt, wide] = await images(page, '.preview-pane', 4);

  // Half of 300, and the size is not read out as the picture's description.
  expect(Math.abs(half.width - 150)).toBeLessThan(1.5);
  expect(half.alt).toBe('');
  // Inside a line of text the Live editor does not size it either.
  expect(Math.abs(inLine.width - 300)).toBeLessThan(1.5);
  expect(inLine.alt).toBe('0.50');
  // "2.5" is not what the editor writes (two decimals), so it is alt text.
  expect(Math.abs(realAlt.width - 300)).toBeLessThan(1.5);
  expect(realAlt.alt).toBe('2.5');
  // Wider than the pane: half of the width it would have had, the pane's.
  expect(wide.room).toBeGreaterThan(300);
  expect(Math.abs(wide.width - wide.room / 2)).toBeLessThan(2);

  const headers = await auth(request);
  expect(noMarker(await (await request.get(noteURL(NOTE), { headers })).text())).toBe(noMarker(BODY));
});

test('split view shows the image at one size in Live and in Preview', async ({ page, request }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    localStorage.setItem('mdnest_view_mode', 'split');
    localStorage.setItem('mdnest_editor_mode', 'live');
  });
  await login(page);
  await page.goto(`/#${NS}/${NOTE}`);
  const [half] = await images(page, '.preview-pane', 4);
  // The Live editor sets the height when the image has loaded.
  const live = page.locator('.editor-wrapper .milkdown-image-block img').first();
  await expect.poll(() => live.evaluate((i) => Math.round(i.getBoundingClientRect().width)), { timeout: 20_000 }).toBe(150);
  expect(Math.abs(half.width - 150)).toBeLessThan(1.5);

  const headers = await auth(request);
  expect(noMarker(await (await request.get(noteURL(NOTE), { headers })).text())).toBe(noMarker(BODY));
});

test('the PDF export keeps the size', async ({ page, context }) => {
  test.setTimeout(90_000);
  // The export opens a window and prints it; the test only reads the window.
  await context.addInitScript(() => { window.print = () => {}; });
  await page.addInitScript(() => { localStorage.setItem('mdnest_view_mode', 'preview'); });
  await login(page);
  // The classic layout has Export PDF as a button above the preview.
  await page.goto(`/?notesFirst=0#${NS}/${NOTE}`);
  await images(page, '.preview-pane', 4);
  const [sheet] = await Promise.all([page.waitForEvent('popup'), page.locator('.preview-export-btn', { hasText: 'Export PDF' }).click()]);
  const [half, inLine] = await images(sheet, 'body', 4);
  expect(Math.abs(half.width - 150)).toBeLessThan(1.5);
  expect(Math.abs(inLine.width - 300)).toBeLessThan(1.5);
  await sheet.close();
});

// The address comes from the note, and the one Preview builds for a file of
// the namespace carries the sign-in token. Neither a quote in a Markdown
// image nor a raw <img> may get that token to another host.
test('a note cannot send the sign-in token to another host', async ({ page, request }) => {
  test.setTimeout(90_000);
  const other = 'https://other.example';
  const body = [
    `![a](<pic.png" srcset="${other}/a>)`,
    `![0.50](pic.png"srcset="${other}/b)`,
    `![c](pic.png 't" srcset="${other}/c')`,
    `<img src="${other}/d">`,
    `<img src="pic.png" srcset="${other}/e 1x">`,
    'End marker.',
  ].join('\n\n') + '\n';
  const headers = await auth(request);
  expect((await request.post(noteURL(`${BASE}/hostile.md`), { headers, data: body })).ok()).toBeTruthy();
  const sent = [];
  await page.route(`${other}/**`, (route) => {
    sent.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(() => { localStorage.setItem('mdnest_view_mode', 'preview'); });
  await login(page);
  await page.goto(`/#${NS}/${BASE}/hostile.md`);
  await expect(page.locator('.preview-pane img')).toHaveCount(5, { timeout: 20_000 });
  // The two raw <img> addresses are asked for, so the watch above works.
  await expect.poll(() => sent.filter((u) => /\/[de]$/.test(u)).length).toBe(2);
  expect(sent.filter((u) => u.includes('token'))).toEqual([]);
  expect(sent.filter((u) => /\/[abc]/.test(u))).toEqual([]);
});

// Raw HTML around an image can make the parser read the image's markup as
// part of another attribute. The token is added after parsing, so it is never
// in that markup: not on the page, not in a request, not in the PDF export.
test('raw HTML around an image cannot take the sign-in token', async ({ page, context, request }) => {
  test.setTimeout(120_000);
  const O = 'https://other.example';
  const bodies = [
    `<div><img src='${O}/a?q=\n\n![a](pic.png)\n\n<div>'></div>`,
    `<div><img srcset='${O}/b?q=\n\n![a](pic.png)\n\n<div>'></div>`,
    `<div><p style='background:url("${O}/c?q=\n\n![a](pic.png)\n\n<div>")'>x</p></div>`,
    `x <?><img src='${O}/d?q= ?> ![a](pic.png) <b title="'>">`,
    `<img src="${O}/e?q=\n![a](pic.png)`,
    `<div><img src='${O}/f?q=\n![a](pic.png)\n'></div>`,
    `<?><style>\n\n![a](pic.png)\n\n</style>`,
    `<?><img src='${O}/g?q=\n\n![a](pic.png)\n\n<?>'>`,
  ];
  const headers = await auth(request);
  const sent = [];
  await context.route(`${O}/**`, (route) => {
    sent.push(route.request().url());
    return route.abort();
  });
  await context.addInitScript(() => { window.print = () => {}; });
  await page.addInitScript(() => { localStorage.setItem('mdnest_view_mode', 'preview'); });
  await login(page);
  for (const [n, body] of bodies.entries()) {
    const path = `${BASE}/around${n}.md`;
    expect((await request.post(noteURL(path), { headers, data: `Start marker ${n}.\n\n${body}\n` })).ok()).toBeTruthy();
    await page.goto(`/?notesFirst=0#${NS}/${path}`);
    await expect(page.locator('.preview-pane')).toContainText(`Start marker ${n}.`, { timeout: 20_000 });
    const [sheet] = await Promise.all([page.waitForEvent('popup'), page.locator('.preview-export-btn', { hasText: 'Export PDF' }).click()]);
    await sheet.waitForLoadState('load');
    await sheet.close();
  }
  await page.waitForTimeout(1000);
  // The other host is asked for something, so the watch above works.
  expect(sent.length).toBeGreaterThan(0);
  expect(sent.filter((u) => u.includes('token'))).toEqual([]);
});
