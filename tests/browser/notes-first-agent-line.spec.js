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

// T-195: a workspace agent that was asked shows as working to everyone in the
// chat, not only to the person who asked.
test('A second person sees a workspace agent working, and sees it stop', async ({ page, browser, request }) => {
  test.setTimeout(90_000);
  const config = await (await request.get('/api/config')).json();
  test.skip(!config.notesFirst || !config.chat || !config.agents?.enabled, 'Requires Notes First, chat and agents');
  const id = Date.now().toString(36);
  const handle = `Guide-${id}`, runner = `e2e_runner_${id}_123456`, folder = `working-${id}`, chat = `${folder}/room.md`;
  const qs = `ns=${NS}&path=${encodeURIComponent(chat)}`;
  const signIn = async (p) => {
    await p.goto('/');
    await p.fill('input[name=username]', process.env.MDNEST_USER || 'e2e');
    await p.fill('input[name=password]', process.env.MDNEST_PASSWORD || 'e2epass123');
    await p.click('button:has-text("Sign in")');
    await expect(p.locator('.ns-label, .ns-select').first()).toBeVisible();
  };
  const call = (path, body) => page.evaluate(async ([p, b]) => {
    const r = await fetch(p, { method: 'POST', body: b, headers: { Authorization: 'Bearer ' + localStorage.getItem('mdnest_token') } });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, [path, body]);
  await signIn(page);
  const context = await browser.newContext();
  try {
    expect((await call(`/api/note?ns=${NS}&path=${encodeURIComponent(folder + '/knowledge/a.md')}`, '# Example')).status).toBe(201);
    const definition = `---\nmdnest-agent: true\nhandle: ${handle}\nmode: login\ncli: claude\nknowledge: ${folder}/knowledge\ncan-write: false\n---\n\n## Prompt\nHelp.\n\n## Memory\n`;
    expect((await call(`/api/agents?ns=${NS}&path=${encodeURIComponent(`Agents/working-${id}/Guide.md`)}`, definition)).status).toBe(201);
    expect((await call(`/api/agents/runner?ns=${NS}`, JSON.stringify({ id: runner, clis: ['claude'] }))).status).toBe(200);
    expect((await call(`/api/chat/convert?${qs}&title=Room`)).status).toBe(201);

    const other = await context.newPage();
    await signIn(other);
    await other.goto(`/?notesFirst=1#!chats/${NS}/${chat}`);
    const line = other.getByTestId('chat-working');
    await expect(line).toHaveText('', { timeout: 20_000 });
    expect((await call(`/api/chat?${qs}`, `@${handle} what is here?`)).status).toBe(201);
    await expect(line).toHaveText(`${handle} has 1 question waiting`, { timeout: 10_000 });
    const { body: { call: job } } = await call(`/api/agents/claim?ns=${NS}`, JSON.stringify({ runner }));
    await expect(line).toHaveText(new RegExp(`^${handle} is answering`), { timeout: 10_000 });
    await other.screenshot({ path: test.info().outputPath('agent-answering.png') });
    expect((await call(`/api/agents/result?ns=${NS}`, JSON.stringify({ id: job.id, lease: job.lease, runner, answer: 'An example.' }))).status).toBe(200);
    await expect(line).toHaveText('', { timeout: 10_000 });
  } finally {
    await context.close();
    await api(page, 'DELETE', `/api/agents/runner?ns=${NS}`, JSON.stringify({ id: runner }));
    for (const p of [`Agents/working-${id}`, folder]) await api(page, 'DELETE', `/api/note?ns=${NS}&path=${encodeURIComponent(p)}`);
  }
});
