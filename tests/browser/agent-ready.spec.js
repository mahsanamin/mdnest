// Agent Den: "saved" must not be mistaken for "works". A real `mdnest agent
// serve` runs here with a fake claude, so the state box and the Test button are
// driven by the same path a question takes. No provider is called.
import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const NS = 'zz_e2e_target'; // no other spec connects a runner here
const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const CLI = resolve(__dirname, '../../mdnest');

async function api(page, method, resource, body) {
  return page.evaluate(async ([method, resource, body]) => {
    const res = await fetch(`/api/${resource}`, { method, headers: { Authorization: `Bearer ${localStorage.getItem('mdnest_token')}` }, body });
    return { status: res.status, text: await res.text() };
  }, [method, resource, body]);
}
const den = (page) => page.getByRole('dialog', { name: 'Agent Den', exact: true });

let paths = [], dir = '', runner = null;
test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.sidebar')).toBeVisible();
});
test.afterEach(async ({ page }) => {
  if (runner && runner.exitCode === null) {
    const closed = new Promise((done) => { runner.once('close', done); });
    runner.kill('SIGTERM');
    await closed;
  }
  runner = null;
  for (const path of paths) await api(page, 'DELETE', `note?ns=${NS}&path=${encodeURIComponent(path)}`).catch(() => {});
  paths = [];
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = '';
});

// A claude that passes the runner's checks and knows every model but "no-such".
const FAKE = `#!${process.execPath}
const args = process.argv.slice(2), has = (flag) => args.includes(flag);
const say = (value, code = 0) => { console.log(typeof value === 'string' ? value : JSON.stringify(value)); process.exit(code); };
if (has('--version')) say('2.1.400 (Claude Code)');
if (has('--help')) say('--restricted --safe-mode --tools --disallowedTools --permission-mode --permission-prompts --settings --strict-mcp-config --mcp-config --disable-slash-commands --setting-sources --no-session-persistence --max-budget-usd --max-turns --system-prompt --append-system-prompt --output-format --model');
if (has('auth')) say({ loggedIn: true });
if (has('--system-prompt')) say({ result: 'OK', is_error: false });
if (args[args.indexOf('--model') + 1] === 'no-such') say({ is_error: true, api_error_status: 404, result: 'model not found' }, 1);
process.stdin.resume(); process.stdin.on('end', () => say({ result: 'I explain the plan. I can read Plan.md.', is_error: false }));
`;
async function startRunner(baseURL, token) {
  dir = await mkdtemp(join(tmpdir(), 'mdnest-agent-ready-'));
  await mkdir(join(dir, 'home/.config/mdnest/servers'), { recursive: true });
  await mkdir(join(dir, 'bin'));
  await writeFile(join(dir, 'home/.config/mdnest/servers/e2e'), `url=${baseURL}\ntoken=${token}\n`, { mode: 0o600 });
  await writeFile(join(dir, 'bin/claude'), FAKE, { mode: 0o700 });
  runner = spawn('bash', [CLI, 'agent', 'serve', `@e2e/${NS}`], { env: { ...process.env, HOME: join(dir, 'home'), PATH: `${join(dir, 'bin')}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: '', MDNEST_AGENT_SKILLS: '0' }, stdio: 'ignore' });
}

test('a saved Login agent says what is missing, and Test shows the answer or the error', async ({ page, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  const id = Date.now().toString(36), handle = `Ready-${id}`, folder = `__agent-ready-${id}`;
  paths.push(`Agents/${handle}.md`, folder);
  expect((await api(page, 'POST', `note?ns=${NS}&path=${folder}/Plan.md`, '# Plan\n')).status).toBe(201);
  await page.goto(`/#${NS}/${folder}/Plan.md`);
  await expect(page.locator('.toolbar-path')).toContainText('Plan.md', { timeout: 20_000 });
  await page.getByTestId('toolbar-agent-den').click();
  await den(page).getByRole('button', { name: 'Create agent', exact: true }).click();
  await den(page).getByLabel('Handle', { exact: true }).fill(handle);
  await den(page).getByLabel('Run mode').selectOption('login');
  // No runner: the command is there before the agent is even saved.
  const state = den(page).getByTestId('agent-state');
  await expect(state.locator('code')).toHaveText(/^mdnest agent serve .*zz_e2e_target'?$/);
  await expect(state.getByRole('button', { name: 'Copy command' })).toBeVisible();
  await den(page).getByRole('combobox', { name: 'Knowledge folders', exact: true }).fill(folder);
  await den(page).getByRole('option').filter({ hasText: folder }).click();

  // The agent's own name is not a model.
  const model = den(page).getByLabel('Model', { exact: true }), save = den(page).getByRole('button', { name: 'Save agent', exact: true });
  await expect(model).toHaveValue('');
  await model.selectOption({ label: 'Other...' });
  await den(page).getByLabel('Full model name').fill(handle);
  await expect(den(page).getByText("That is the agent's name, not a model.")).toBeVisible();
  await save.click();
  await expect(den(page).getByRole('alert')).toContainText("that is the agent's name, not a model");
  await model.selectOption('');
  await save.click();

  // Saved, still in the editor, and honest about it.
  await expect(den(page).getByText('Agent saved.')).toBeVisible();
  await expect(state).toContainText('Not ready: no runner is connected. Someone with admin access needs to run mdnest agent serve.');
  const test1 = den(page).getByRole('button', { name: `Test ${handle}`, exact: true });
  await test1.click();
  await expect(state).toContainText('Test failed: no runner is connected.');
  await state.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('agent-no-runner.png') });

  await startRunner(baseURL, await page.evaluate(() => localStorage.getItem('mdnest_token')));
  await expect(state.locator('.agent-status')).toHaveText('Ready', { timeout: 40_000 });
  await expect(state.locator('code')).toHaveCount(0);
  await test1.click();
  await expect(state).toContainText(/Answered in \d+ s/, { timeout: 30_000 });
  await expect(state).toContainText('I explain the plan. I can read Plan.md.');
  await page.screenshot({ path: testInfo.outputPath('agent-test-answer.png') });

  // A model Claude refuses: allowed, warned about, and not ready once tried.
  await model.selectOption({ label: 'Other...' });
  await den(page).getByLabel('Full model name').fill('no-such');
  await expect(den(page).getByText('Claude may not know this model. Use Test to check.')).toBeVisible();
  await expect(test1).toBeDisabled();
  await save.click();
  await expect(test1).toBeEnabled();
  await expect(state).not.toContainText('I explain the plan.');
  await test1.click();
  const why = 'its model "no-such" is not one Claude knows. An admin can change it in the Agent Den.';
  await expect(state).toContainText(`: ${why}`, { timeout: 30_000 });
  await expect(state.locator('.agent-status')).toHaveText(`Not ready: ${why}`);
  await page.screenshot({ path: testInfo.outputPath('agent-test-refused.png') });

  // The card says the same, and has its own Test.
  await den(page).getByRole('button', { name: 'Back to agents', exact: true }).click();
  const card = den(page).getByRole('article').filter({ hasText: `@${handle}` });
  await expect(card.locator('.agent-status')).toHaveText(`Not ready: ${why}`);
  await card.getByRole('button', { name: `Test ${handle}`, exact: true }).click();
  await expect(card).toContainText(/Test failed.*no-such/, { timeout: 30_000 });
  await page.screenshot({ path: testInfo.outputPath('agent-card-not-ready.png') });
  // Nothing was written but the definition.
  const tree = await api(page, 'GET', `tree?ns=${NS}`);
  expect(tree.text).not.toContain('Chats');
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await den(page).evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('agent-card-phone.png') });
});

test('an old definition with a bad model opens and shows it as not valid', async ({ page }) => {
  // The server refuses this on save, so it only comes from a file on disk.
  await page.route(/\/api\/agents\?ns=/, async (route) => {
    const response = await route.fetch();
    const agent = { path: 'Agents/Claudu.md', handle: 'Claudu', title: 'Claudu', mascot: 'owl', mode: 'login', cli: 'claude', model: 'Claudu', knowledge: 'Docs', prompt: '', memory: '', runnable: false, whyNot: 'its model "Claudu" is not one Claude knows. An admin can change it in the Agent Den.', etag: '"x"' };
    await route.fulfill({ response, json: { ...await response.json(), agents: [agent, { ...agent, path: 'Agents/Remote.md', handle: 'Remote', mode: 'openrouter', model: 'gone' }], models: ['fast', 'smart'] } });
  });
  await page.getByTestId('toolbar-agent-den').click();
  await den(page).getByRole('button', { name: 'Edit Claudu', exact: true }).click();
  const model = den(page).getByLabel('Model', { exact: true });
  await expect(model.locator('option:checked')).toHaveText('Claudu (not valid)');
  await expect(model.locator('option')).toHaveText(["Default (the CLI's own model)", 'Claudu (not valid)', 'sonnet', 'opus', 'haiku', 'Other...']);
  await model.selectOption('sonnet');
  await expect(model.locator('option')).toHaveCount(5);
  // OpenRouter offers the server's own list.
  await den(page).getByLabel('Run mode').selectOption('openrouter');
  await expect(model.locator('option')).toHaveText(['Choose a model', 'fast', 'smart']);
  page.once('dialog', (d) => d.accept());
  await den(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await den(page).getByRole('button', { name: 'Edit Remote', exact: true }).click();
  await expect(model.locator('option:checked')).toHaveText('gone (not valid)');
});
