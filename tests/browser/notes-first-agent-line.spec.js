// T-190: the Notes First chat shows what its agents are doing. The server knew
// and the classic chat showed it, but the Notes First message box had no line.
import { expect, test } from '@playwright/test';

const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';

async function api(page, method, path, body) {
  return page.evaluate(async ([m, p, b]) => {
    const r = await fetch(p, { method: m, body: b, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') } });
    return r.status;
  }, [method, path, body]);
}

for (const [name, width, height] of [['desktop', 1280, 800], ['phone', 390, 844]]) {
  test(`Notes First shows what an agent is doing (${name})`, async ({ page, request }) => {
    test.setTimeout(90_000);
    const config = await (await request.get('/api/config')).json();
    test.skip(!config.notesFirst || !config.chat, 'Requires Notes First and chat');
    await page.setViewportSize({ width, height });
    await page.goto('/?notesFirst=1');
    await page.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
    await page.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
    await page.click('button:has-text("Sign in")');
    await expect(page.locator('.ns-label, .ns-select').first()).toBeVisible();
    const folder = `presence-${name}-${Date.now()}`;
    const chat = `${folder}/room.md`;
    const qs = `ns=${NS}&path=${encodeURIComponent(chat)}`;
    try {
      expect(await api(page, 'POST', `/api/chat/convert?${qs}&title=Presence`)).toBe(201);
      await page.goto(`/?notesFirst=1#!chats/${NS}/${chat}`);
      const box = page.getByLabel('Message', { exact: true });
      await expect(box).toBeVisible({ timeout: 20_000 });
      const line = page.getByTestId('chat-working');
      await expect(line).toHaveCount(1);
      await expect(line).toHaveText('');
      const boxTop = (await box.boundingBox()).y;

      expect(await api(page, 'POST', `/api/chat/status?${qs}&as=coda`, 'laying out the menu cards')).toBe(200);
      await expect(line).toHaveText('coda says: laying out the menu cards', { timeout: 10_000 });
      await expect(line).toBeInViewport();
      // The line keeps its place when empty, so the box does not jump.
      expect((await box.boundingBox()).y).toBe(boxTop);
      const [l, b] = [await line.boundingBox(), await box.boundingBox()];
      expect(l.y + l.height).toBeLessThanOrEqual(b.y);
      // It starts where the message box starts.
      const card = await page.locator('.nf-composer').boundingBox();
      expect(Math.abs(l.x - card.x)).toBeLessThanOrEqual(1);
      if (process.env.MDNEST_SHOTS) await page.screenshot({ path: `${process.env.MDNEST_SHOTS}/${name}-presence.png` });

      // Handed a message, then silent: a fact about the message, not "thinking".
      await api(page, 'POST', `/api/chat?${qs}&as=coda`, 'cards are ready');
      await expect(line).toHaveText('', { timeout: 10_000 });
      await api(page, 'GET', `/api/chat?${qs}&after=0&format=text&exclude=scout`);
      await expect(line).toHaveText('scout has new messages', { timeout: 10_000 });
      // Waiting again.
      await api(page, 'GET', `/api/chat?${qs}&after=99&format=text&exclude=scout`);
      await expect(line).toHaveText('scout is ready for messages', { timeout: 10_000 });
    } finally {
      await api(page, 'DELETE', `/api/note?ns=${NS}&path=${encodeURIComponent(folder)}`);
    }
  });
}
