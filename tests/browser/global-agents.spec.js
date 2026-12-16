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
  await expect(page.getByTestId('toolbar-agent-den')).toHaveCount(0);
  await page.locator('.toolbar-more-btn').click();
  await expect(page.getByTestId('more-agent-den')).toHaveCount(0);
  await page.keyboard.press('Escape');
  const path = `__agent-off-${Date.now().toString(36)}.md`;
  paths.push(path);
  expect((await api(page, 'POST', `note?ns=${NS}&path=${path}`, 'Select this sample text.')).status).toBe(201);
  await page.goto(`/#${NS}/${path}`);
  await page.getByRole('button', { name: 'Basic', exact: true }).click();
  await expect(page.locator('.editor-textarea')).toHaveValue('Select this sample text.');
  await page.locator('.editor-textarea').evaluate((el) => { el.select(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
  await expect(page.getByRole('menuitem', { name: 'Ask an agent...', exact: true })).toHaveCount(0);
  await page.locator('[data-testid=toolbar-chats]').click();
  await expect(page.locator('.chat-list')).toBeVisible();
  // Even when the chat Agents panel is opened, it offers only Your session;
  // it must not fetch the off-mode workspace catalogue or its lazy chunk.
  const chat = `__agent-off-chat-${Date.now().toString(36)}.md`;
  paths.push(chat);
  expect((await api(page, 'POST', `chat/convert?ns=${NS}&path=${chat}&title=Off%20agents`)).status).toBe(201);
  await page.goto(`/#!chats/${NS}/${chat}`);
  await expect(page.getByTestId('chat-agents-toggle')).toBeVisible();
  await page.getByTestId('chat-agents-toggle').click();
  const dialog = page.getByRole('dialog', { name: 'Agents', exact: true });
  await expect(dialog.getByTestId('chat-add-workspace')).toContainText('No workspace agents here');
  await expect(dialog.getByRole('button', { name: 'Your session', exact: true })).toBeVisible();
  expect(requests.filter((url) => /\/api\/agents|\/assets\/Agents[^/]*\.(js|css)/i.test(url))).toEqual([]);
});

test('the knowledge picker says when the workspace has no folders', async ({ page }) => {
  await signIn(page);
  // The test workspace always has folders, so only this answer is replaced.
  await page.route(/\/api\/tree\?/, (route) => route.fulfill({ json: { name: NS, type: 'folder', children: [] } }));
  await page.getByRole('button', { name: 'Agent Den', exact: true }).click();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await page.getByRole('combobox', { name: 'Knowledge folders', exact: true }).click();
  await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(0);
  await expect(page.getByRole('listbox')).toContainText('This workspace has no folders yet.');
  await expect(page.getByRole('button', { name: 'Save agent', exact: true })).toBeDisabled();
});

test('a very large knowledge folder warns but can still be saved', async ({ page }, testInfo) => {
  await signIn(page);
  const id = Date.now().toString(36), handle = `Large-${id}`, folder = `KnowledgeLarge-${id}`;
  paths.push(`Agents/${handle}.md`);
  // Only the tree is replaced: 1,240 real notes would slow every other spec.
  const notes = Array.from({ length: 1240 }, (_, i) => ({ name: `n${i}.md`, type: 'file', path: `/${folder}/n${i}.md` }));
  await page.route(/\/api\/tree\?/, (route) => route.fulfill({ json: { name: NS, type: 'folder', children: [{ name: folder, type: 'folder', path: `/${folder}`, children: notes }] } }));
  await page.getByRole('button', { name: 'Agent Den', exact: true }).click();
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await page.getByLabel('Handle', { exact: true }).fill(handle);
  await page.getByRole('combobox', { name: 'Knowledge folders', exact: true }).click();
  await page.getByRole('listbox').getByRole('option').filter({ hasText: '1,240 notes' }).click();
  await expect(page.getByTestId('agents-knowledge-size')).toContainText('This folder holds 1,240 notes. The agent reads at most 8 notes per question');
  await page.getByTestId('agents-knowledge-size').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('agent-den-knowledge-large.png') });
  await page.getByRole('button', { name: 'Save agent', exact: true }).click();
  await expect(page.getByText('Agent saved.')).toBeVisible();
});

test('admin creates an agent, sees it in mentions, and copies a manual prompt', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  await signIn(page);
  const id = Date.now().toString(36);
  const handle = `Expert-${id}`;
  const metadataRunner = `metadata_${id}_123456`;
  runners.push(metadataRunner);
  expect((await api(page, 'POST', `agents/runner?ns=${NS}`, JSON.stringify({ id: metadataRunner, clis: [], forwardedEnv: ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL'] }))).status).toBe(200);
  paths.push(`Agents/${handle}.md`);
  // A folder to pick as the knowledge folder by searching for it.
  const folder = `KnowledgePick-${id}/Reference`;
  const second = `KnowledgePick-${id}/Second`;
  paths.push(`${folder}/readme.md`, `${second}/other.md`, folder, second, `KnowledgePick-${id}`);
  expect((await api(page, 'POST', `note?ns=${NS}&path=${encodeURIComponent(`${second}/other.md`)}`, '# Second\n')).status).toBe(201);
  expect((await api(page, 'POST', `note?ns=${NS}&path=${encodeURIComponent(`${folder}/readme.md`)}`, '# Reference\n')).status).toBe(201);
  await page.getByRole('button', { name: 'Agent Den', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Agent Den' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Agent Den' })).toContainText('uses these credentials from its environment');
  await expect(page.getByRole('dialog', { name: 'Agent Den' })).toContainText('ANTHROPIC_AUTH_TOKEN, ANTHROPIC_BASE_URL');
  await page.getByRole('button', { name: 'Create agent', exact: true }).click();
  await expect(page.getByText("Everyone who can use this agent can see its job and memory. Don't put secrets here.")).toBeVisible();
  await page.getByLabel('Handle', { exact: true }).fill(handle);
  const title = 'Test "project" \\ expert';
  const prompt = 'Explain our project from the notes.\n## Rules\nCite the notes.\n## Memory\nThis heading is part of the prompt.';
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByRole('textbox', { name: 'Job', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'fox', exact: true }).click();
  // A folder is required: Save stays off until one is picked.
  const save = page.getByRole('button', { name: 'Save agent', exact: true });
  await expect(save).toBeDisabled();
  await expect(page.getByText('Pick at least one knowledge folder to save.')).toBeVisible();
  await save.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('agent-den-save-blocked.png') });
  const knowledge = page.getByRole('combobox', { name: 'Knowledge folders', exact: true });
  await expect(page.getByText('It only uses notes the person asking can read.')).toBeVisible();
  // The list opens on focus and on click, before anything is typed.
  const folderList = page.getByRole('listbox');
  await knowledge.focus();
  await expect(folderList.getByRole('option').filter({ hasText: folder })).toHaveText(`${folder} 1 note`);
  await expect(folderList.getByRole('option', { name: /readme/ })).toHaveCount(0);
  await expect(folderList).not.toContainText('Whole workspace');
  await expect(knowledge).toHaveAttribute('placeholder', `Search folders in ${NS}`);
  await knowledge.press('Escape');
  await expect(folderList).toHaveCount(0);
  await knowledge.click();
  await expect(folderList.getByRole('option').first()).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('agent-den-knowledge-open.png') });
  await knowledge.fill(`pick-${id} refer`);
  await expect(folderList.getByRole('option')).toHaveText([`${folder} 1 note`]);
  await knowledge.press('Enter');
  const picked = page.getByRole('list', { name: 'Picked folders' }).getByRole('listitem');
  await expect(picked).toHaveCount(1);
  await knowledge.fill(`pick-${id} second`);
  await knowledge.press('Enter');
  await expect(picked).toHaveCount(2);
  await expect(picked.first()).toContainText(folder);
  await expect(picked.last()).toContainText(second);
  await page.screenshot({ path: testInfo.outputPath('agent-den-knowledge-picked.png') });
  await expect(save).toBeEnabled();
  await page.getByRole('button', { name: 'Save agent', exact: true }).click();
  await expect(page.getByText('Agent saved.')).toBeVisible();
  const savedNote = await api(page, 'GET', `note?ns=${NS}&path=${encodeURIComponent(`Agents/${handle}.md`)}`);
  expect(savedNote.text).toContain(`knowledge: "${folder} // ${second}"`);
  await page.getByRole('button', { name: 'Back to agents', exact: true }).click();
  await page.getByRole('button', { name: `Edit ${handle}`, exact: true }).click();
  await expect(page.getByRole('list', { name: 'Picked folders' }).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByLabel('Title', { exact: true })).toHaveValue(title);
  await expect(page.getByRole('textbox', { name: 'Job', exact: true })).toHaveValue(prompt);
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
  await expect(option.locator('.agent-mascot svg[data-mascot="fox"]')).toBeVisible();
  await expect(option.locator('.agent-mascot svg .mn-state')).toHaveCount(4);
  await option.click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(`@${handle} explain the project`);
  await page.getByRole('textbox', { name: 'Message', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Copy prompt', exact: true })).toBeVisible();
  // A Manual mention is never met with silence. The asker sees the card; the
  // one-line note saved in the chat (for other readers and the CLI) stays
  // hidden here so the asker is not told twice.
  await expect(page.locator('.agent-call').first()).toContainText(`${handle} needs you to copy its prompt`);
  const note = await api(page, 'GET', `chat?ns=${NS}&path=${encodeURIComponent(path)}`);
  expect(note.text).toContain(`${handle} is waiting for someone to paste its prompt.`);
  await page.waitForTimeout(3500); // one chat poll, so the note has arrived
  await expect(page.locator('.chat-bubble', { hasText: 'is waiting for someone to paste its prompt' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Copy prompt', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('global-agents-manual.png'), fullPage: true });
});

for (const mode of ['basic', 'live', 'preview']) {
  test(`ask from a ${mode} note selection opens and reuses the ask-chat`, async ({ page }, testInfo) => {
    test.setTimeout(90_000);
    await signIn(page);
    const id = `${mode}-${Date.now().toString(36)}`;
    const handle = `Ask-${id}`, path = `__agent-selection-${id}/Source.md`;
    paths.push(`__agent-selection-${id}`, `Agents/${handle}.md`, `Chats/ask-${handle}-single.md`);
    const text = '# Project\n\n## Review\n\nReview the preview on Friday.\n';
    expect((await api(page, 'POST', `note?ns=${NS}&path=${encodeURIComponent(path)}`, text)).status).toBe(201);
    expect((await api(page, 'POST', `agents?ns=${NS}&path=Agents/${handle}.md`, `---\nmdnest-agent: true\nhandle: ${handle}\nmode: manual\nknowledge: __agent-selection-${id}\n---\n\n## Prompt\nExplain the selected text.\n\n## Memory\n`)).status).toBe(201);
    await page.evaluate(([ns, path, mode]) => {
      localStorage.setItem('mdnest_editor_mode', mode === 'basic' ? 'basic' : 'live');
      localStorage.setItem('mdnest_view_mode', mode === 'preview' ? 'preview' : 'editor');
    }, [NS, path, mode]);
    await page.goto(`/#${NS}/${path}`);
    if (mode === 'preview') await page.getByTitle('Preview only', { exact: true }).click();
    else await page.getByRole('button', { name: mode === 'basic' ? 'Basic' : 'Live', exact: true }).click();
    const surface = mode === 'basic' ? page.locator('.editor-textarea') : mode === 'live' ? page.locator('.milkdown .ProseMirror') : page.locator('.preview-pane');
    if (mode === 'basic') await expect(surface).toHaveValue(text);
    else await expect(surface).toContainText('Review the preview on Friday.');
    await expect(surface).toBeVisible();
    const select = async () => surface.evaluate((el) => {
      const excerpt = 'Review the preview on Friday.';
      if (el.tagName === 'TEXTAREA') {
        const at = el.value.indexOf(excerpt); el.focus(); el.setSelectionRange(at, at + excerpt.length);
      } else {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const at = node.textContent.indexOf(excerpt);
          if (at < 0) continue;
          const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + excerpt.length);
          const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); break;
        }
      }
      el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 450, clientY: 300 }));
    });
    for (let ask = 0; ask < 2; ask++) {
      await select();
      await page.getByRole('menuitem', { name: 'Ask an agent...', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Ask an agent' });
      await expect(dialog).toContainText('Review the preview on Friday.');
      await dialog.getByRole('combobox', { name: 'Agent', exact: true }).selectOption(handle);
      await dialog.getByRole('textbox', { name: 'Question', exact: true }).fill(`Explain the review ${ask + 1}.`);
      await dialog.getByRole('button', { name: 'Ask', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('side-panel').locator('.chat-room')).toBeVisible();
      await expect(page.getByTestId('side-panel').locator('.chat-room')).toContainText(`Explain the review ${ask + 1}.`);
      await expect(page.getByTestId('side-panel').locator('.chat-room')).toContainText(path);
      await expect(page.getByTestId('side-panel').locator('.chat-room')).toContainText('Review');
    }
    const chat = await api(page, 'GET', `note?ns=${NS}&path=Chats/ask-${handle}-single.md`);
    expect(chat.status).toBe(200);
    expect(chat.text).toContain('Explain the review 1.'); expect(chat.text).toContain('Explain the review 2.');
    await page.screenshot({ path: testInfo.outputPath(`ask-selection-${mode}.png`), fullPage: true });
  });
}

test('Agent Den creates a Coordinator from a job preset and saves its job id', async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page);
  const id = Date.now().toString(36), handle = `Coord-${id}`;
  const path = `Agents/${handle}.md`, folder = `__coord-${id}`;
  paths.push(path, folder);
  expect((await api(page, 'POST', `note?ns=${NS}&path=${folder}/plan.md`, '# Plan\n')).status).toBe(201);
  await page.getByRole('button', { name: 'Agent Den', exact: true }).click();
  const den = page.getByRole('dialog', { name: 'Agent Den', exact: true });
  await den.getByRole('button', { name: 'Create agent', exact: true }).click();
  await den.getByRole('radio', { name: 'Coordinator' }).click();
  await expect(den.getByRole('radio', { name: 'Coordinator' })).toHaveAttribute('aria-checked', 'true');
  await expect(den.getByRole('textbox', { name: 'Job', exact: true })).toHaveValue(/You coordinate this chat/);
  await expect(den.getByText('Plans the work, gives tasks to the other agents, tracks them and reports to people.')).toBeVisible();
  await den.getByLabel('Handle', { exact: true }).fill(handle);
  await den.getByRole('combobox', { name: 'Knowledge folders', exact: true }).fill(folder);
  await den.getByRole('option').filter({ hasText: folder }).click();
  await den.getByRole('button', { name: 'Save agent', exact: true }).click();
  await expect(den.getByText('Agent saved.')).toBeVisible();
  const note = await api(page, 'GET', `agents?ns=${NS}&handle=${handle}`);
  expect(note.status).toBe(200);
  expect(JSON.parse(note.text).job).toBe('coordinator');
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
  expect((await api(page, 'POST', `agents/runner?ns=${NS}`, JSON.stringify({ id: runner, clis: ['claude', 'codex'], trusted: true }))).status).toBe(200);
  await page.getByTestId('toolbar-agent-den').click();
  await expect(page.getByRole('dialog', { name: 'Agent Den', exact: true }).getByTestId('trusted-runner')).toContainText("runs with this machine's full user access; only turn this on where everyone who can use the agents is trusted");
  await page.getByRole('dialog', { name: 'Agent Den', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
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
  expect(claimed.status, claimed.text).toBe(200);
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
