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
test.afterEach(async ({ page }) => {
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
