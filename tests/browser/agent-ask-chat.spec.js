// An ask-chat belongs to one agent. The page says so before anyone types, only
// offers that agent, needs no @name, and takes a question for another agent to
// that agent's own chat.
import { test, expect } from '@playwright/test';

const NS = process.env.MDNEST_TEST_NS || 'testing_workspace';
const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';

async function api(page, method, resource, body) {
  return page.evaluate(async ([method, resource, body]) => {
    const res = await fetch(`/api/${resource}`, { method, headers: { Authorization: `Bearer ${localStorage.getItem('mdnest_token')}` }, body });
    return { status: res.status, text: await res.text() };
  }, [method, resource, body]);
}

let paths = [], id, guide, writer, folder;
const own = (handle) => `Chats/ask-${handle}-single.md`;
test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.fill('input[name=username]', USER);
  await page.fill('input[name=password]', PASS);
  await page.click('button:has-text("Sign in")');
  await expect(page.locator('.sidebar')).toBeVisible();
  id = Date.now().toString(36); guide = `Guide-${id}`; writer = `Writer-${id}`; folder = `__ask-chat-${id}`;
  paths = [folder, own(guide), own(writer)];
  expect((await api(page, 'POST', `note?ns=${NS}&path=${folder}/Plan.md`, '# Plan\n')).status).toBe(201);
  for (const handle of [guide, writer]) {
    paths.push(`Agents/${handle}.md`);
    const definition = `---\nmdnest-agent: true\nhandle: ${handle}\ntitle: ${handle}\nmascot: owl\nmode: manual\nknowledge: ${folder}\ncan-write: false\n---\n\n## Prompt\nHelp.\n\n## Memory\n`;
    expect((await api(page, 'POST', `note?ns=${NS}&path=Agents/${handle}.md`, definition)).status).toBe(201);
  }
  const opened = await api(page, 'POST', `agents/selection?ns=${NS}&path=${folder}/Plan.md&handle=${guide}`, JSON.stringify({ selection: 'Plan', question: 'Hello' }));
  expect(opened.status).toBe(200);
  expect(JSON.parse(opened.text).chat.path).toBe(own(guide));
  await page.goto(`/#!chats/${NS}/${own(guide)}`);
});
test.afterEach(async ({ page }) => {
  for (const path of paths) await api(page, 'DELETE', `note?ns=${NS}&path=${encodeURIComponent(path)}`).catch(() => {});
});

test('an ask-chat shows whose it is and offers no other agent', async ({ page }, testInfo) => {
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(page.getByTestId('chat-ask-banner')).toHaveText(`Private chat with ${guide}. Other agents do not answer here.`);
  await expect(box).toHaveAttribute('placeholder', `Ask ${guide}`);
  const row = page.locator('.chat-list-item').filter({ hasText: own(guide) });
  await expect(row).toContainText('Agent chat');
  await box.pressSequentially('@');
  const options = page.getByRole('listbox', { name: 'Mention someone' }).getByRole('option');
  await expect(options.filter({ hasText: guide })).toHaveCount(1);
  await expect(options.filter({ hasText: writer })).toHaveCount(0);
  await expect(options).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('ask-chat.png') });
  await box.fill('');
  await page.getByTestId('chat-agents-toggle').click();
  const panel = page.getByTestId('chat-agent');
  await expect(panel.getByTestId('chat-agent-row')).toHaveCount(1);
  await expect(panel.getByTestId('chat-agent-row')).toContainText(guide);
  await expect(panel.getByTestId('chat-agent-only')).toContainText(`This chat is only for ${guide}, so no other agent can be added.`);
  await expect(panel).not.toContainText(writer);
  await expect(panel.getByRole('button', { name: 'Your session' })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('ask-chat-panel.png') });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('chat-ask-banner')).toBeVisible();
  // The phone styles apply before the page handles the resize and drops the chat
  // list, which leaves the room 0px wide. Never painted, but a measurement can
  // land there, so wait for the phone layout.
  await expect(page.locator('.chat-list')).toHaveCount(0);
  expect(await page.locator('.chat-room').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('ask-chat-phone.png') });
});

test('a question without a mention reaches the agent, and one for another agent moves to its chat', async ({ page }, testInfo) => {
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.fill('What is the plan?');
  await box.press('Enter');
  const asked = page.locator('.chat-msg').filter({ hasText: 'What is the plan?' });
  await expect(asked.getByRole('button', { name: 'Copy prompt' })).toBeVisible();
  await expect(asked).toContainText(`@${guide}`);

  await box.fill(`@${writer} write a short summary`);
  await box.press('Enter');
  const note = page.locator('.chat-msg').filter({ hasText: `This chat is only for ${guide}.` });
  const button = note.getByRole('button', { name: `Ask ${writer} in its own chat`, exact: true });
  await expect(button).toBeInViewport({ ratio: 1 }); // not under "new messages"
  await page.screenshot({ path: testInfo.outputPath('ask-chat-elsewhere.png') });
  await button.click();
  await expect(page.getByTestId('chat-ask-banner')).toContainText(`Private chat with ${writer}.`);
  await expect(box).toHaveValue('write a short summary');
  // Filled in, not sent.
  expect((await api(page, 'GET', `note?ns=${NS}&path=${own(writer)}`)).text).not.toContain('write a short summary');
  await box.press('Enter');
  await expect(page.locator('.chat-msg').filter({ hasText: 'write a short summary' }).getByRole('button', { name: 'Copy prompt' })).toBeVisible();
});

test('a list chat that is not an ask-chat has no label and no line', async ({ page }) => {
  const chat = `${folder}/Team.md`;
  expect((await api(page, 'POST', `chat/convert?ns=${NS}&path=${chat}&title=Team`)).status).toBe(201);
  await page.goto(`/#!chats/${NS}/${chat}`);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveAttribute('placeholder', 'Message Team');
  await expect(page.getByTestId('chat-ask-banner')).toHaveCount(0);
  await expect(page.locator('.chat-list-item').filter({ hasText: chat })).not.toContainText('Agent chat');
});
