import { test, expect } from '@playwright/test';

const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';
const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';

async function signIn(page) {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.sidebar')).toBeVisible();
}
async function api(page, method, resource, body) {
  return page.evaluate(async ([method, resource, body]) => {
    const res = await fetch(`/api/${resource}`, { method, headers: { Authorization: `Bearer ${localStorage.getItem('mdnest_token')}` }, body });
    return { status: res.status, text: await res.text() };
  }, [method, resource, body]);
}

let paths = [];
let runners = [];
test.afterEach(async ({ page }) => {
  for (const id of runners) await api(page, 'DELETE', `agents/runner?ns=${NS}`, JSON.stringify({ id })).catch(() => {});
  runners = [];
  for (const path of paths) await api(page, 'DELETE', `note?ns=${NS}&path=${encodeURIComponent(path)}`).catch(() => {});
  paths = [];
});

test('agents off loads no agent code or catalogue, even when opening a chat', async ({ page }) => {
  const requests = [];
  page.on('request', (r) => requests.push(r.url()));
  await page.route('**/api/config', async (route) => {
    const response = await route.fetch();
    const config = await response.json();
    await route.fulfill({ response, json: { ...config, agents: { enabled: false } } });
  });
  await signIn(page);
  await expect(page.getByRole('button', { name: 'Agents', exact: true })).toHaveCount(0);
  await page.locator('[data-testid=toolbar-chats]').click();
  await expect(page.locator('.chat-list')).toBeVisible();
  expect(requests.filter((url) => /\/api\/agents|\/assets\/Agents[^/]*\.(js|css)/i.test(url))).toEqual([]);
});

test('admin creates an agent, sees it in mentions, and copies a manual prompt', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await signIn(page);
  const id = Date.now().toString(36);
  const handle = `Expert-${id}`;
  paths.push(`Agents/${handle}.md`);
  await expect(page.locator('.sidebar .chat-btn', { hasText: 'Agents' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Agents' })).toBeVisible();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByText("Everyone who can use this agent can see its prompt and memory. Don't put secrets here.")).toBeVisible();
  await page.getByLabel('Handle', { exact: true }).fill(handle);
  const title = 'Test "project" \\ expert';
  const prompt = 'Explain our project from the notes.\n## Rules\nCite the notes.\n## Memory\nThis heading is part of the prompt.';
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'fox', exact: true }).click();
  await page.getByRole('button', { name: 'Save agent', exact: true }).click();
  await expect(page.getByText('Agent saved.')).toBeVisible();
  await page.getByRole('button', { name: `Edit ${handle}`, exact: true }).click();
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(title);
  await expect(page.getByRole('textbox', { name: 'Prompt', exact: true })).toHaveValue(prompt);
  await page.getByRole('button', { name: 'Save agent', exact: true }).click();
  await expect(page.getByText('Agent saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  const path = `__global-agent-${id}.md`;
  paths.push(path);
  expect((await api(page, 'POST', `chat/convert?ns=${NS}&path=${path}&title=Agent%20test`)).status).toBe(201);
  await page.goto(`/#${NS}/${path}`);
  await expect(page.locator('.chat-room')).toBeVisible({ timeout: 20000 });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`@${handle.slice(0, -1)}`);
  const option = page.getByRole('option', { name: new RegExp(handle) });
  await expect(option).toContainText('agent');
  await expect(option.locator('.agent-mascot')).toBeVisible();
  await option.click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`@${handle} explain the project`);
  await page.getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Copy prompt', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Copy prompt', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('global-agents-manual.png'), fullPage: true });
});

test('a login call shows thinking and clears it when the fake runner posts one answer', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await signIn(page);
  const id = Date.now().toString(36);
  const handle = `Local-${id}`, runner = `e2e_runner_${id}_123456`;
  const folder = `__agent-runner-${id}`, definition = `Agents/runner-${id}/Expert.md`;
  paths.push(folder, `Agents/runner-${id}`); runners.push(runner);
  expect((await api(page, 'POST', `note?ns=${NS}&path=${encodeURIComponent(folder + '/knowledge/Project.md')}`, '# Demo project\n\nOnly example data.\n')).status).toBe(201);
  const content = `---\nmdnest-agent: true\nhandle: ${handle}\ntitle: Local demo\nmascot: fox\nmode: login\ncli: claude\nknowledge: ${folder}/knowledge\ncan-write: false\n---\n\n## Prompt\nExplain the demo.\n\n## Memory\n`;
  expect((await api(page, 'POST', `agents?ns=${NS}&path=${encodeURIComponent(definition)}`, content)).status).toBe(201);
  expect((await api(page, 'POST', `agents/runner?ns=${NS}`, JSON.stringify({ id: runner, clis: ['claude'] }))).status).toBe(200);
  const chat = `${folder}/chat.md`;
  expect((await api(page, 'POST', `chat/convert?ns=${NS}&path=${encodeURIComponent(chat)}&title=Runner%20test`)).status).toBe(201);
  const asks = [];
  page.on('request', (request) => { if (new URL(request.url()).pathname === '/api/agents/ask') asks.push(request.url()); });
  // The backend's read-only permission is covered through real multi-user auth
  // in Go. Here force that response to pin the composer's reader-only branch.
  await page.route('**/api/chat?*', async (route) => {
    if (route.request().method() !== 'GET' || new URL(route.request().url()).pathname !== '/api/chat') { await route.continue(); return; }
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), canPost: false } });
  });
  await page.goto(`/#${NS}/${chat}`);
  await expect(page.locator('.chat-room')).toBeVisible({ timeout: 20000 });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`@${handle} explain this project`);
  await page.getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
  await expect(page.locator('.agent-call[data-state="thinking"]')).toBeVisible();
  expect(asks).toHaveLength(1);
  await expect(page.locator('.agent-state-thinking')).toBeVisible();
  const claimed = await api(page, 'POST', `agents/claim?ns=${NS}`, JSON.stringify({ runner }));
  expect(claimed.status).toBe(200);
  const call = JSON.parse(claimed.text).call;
  expect(call.agent.handle).toBe(handle);
  expect(call.context.knowledge[0].content).toContain('Only example data.');
  expect((await api(page, 'POST', `agents/result?ns=${NS}`, JSON.stringify({ id: call.id, lease: call.lease, runner, answer: 'The demo project contains only example data.' }))).status).toBe(200);
  await expect(page.locator('.chat-bubble', { hasText: 'The demo project contains only example data.' })).toBeVisible();
  await expect(page.locator('.agent-call[data-state="thinking"]')).toHaveCount(0);
  await expect(page.locator('.agent-state-answering').first()).toBeVisible();
  const again = await api(page, 'POST', `agents/result?ns=${NS}`, JSON.stringify({ id: call.id, lease: call.lease, runner, answer: 'Duplicate answer.' }));
  expect(again.status).toBe(404);
  await page.screenshot({ path: testInfo.outputPath('global-agents-login.png'), fullPage: true });
});
