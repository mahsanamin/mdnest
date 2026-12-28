// A chat, a slide deck and a drawing keep their bytes when their feature is
// off. The Live editor rewrites a note's whole body on the first edit: a
// chat's messages lose their ids and types, a deck loses its image layout and
// a drawing's text gets escaped, and turning the feature back on does not
// bring that back. So they open in the Basic editor, feature on or off.
import { test, expect } from '@playwright/test';

const USER = process.env.MDNEST_USER || 'e2e';
const PASS = process.env.MDNEST_PASSWORD || 'e2epass123';
const NS = 'testing_workspace';

const NOTES = [
  { kind: 'chat', name: 'room.md', body: '---\ntitle: Room\nmdnest-chat: true\n---\n\n# Room\n\n#### bot_one · 2026-01-05T10:00:00Z\n<!-- mdnest:msg id="m_6ea54a782c6f3ec234c2832a" type="task" reply_to="" meta="null" -->\nHello snake_case\n- a\n- b\n' },
  { kind: 'slide deck', name: 'deck.md', body: '---\nmarp: true\ntheme: default\n---\n\n# One\n\n---\n\n# Two\n\n![bg right:40%](a.png)\n' },
  { kind: 'drawing', name: 'sketch.excalidraw.md', body: '---\n\nexcalidraw-plugin: parsed\ntags: [excalidraw]\n\n---\n\n# Excalidraw Data\n\n## Text Elements\nHello_world ^abc12345\n\n%%\n## Drawing\n```json\n{"type":"excalidraw","version":2,"elements":[],"appState":{}}\n```\n%%\n' },
];

let auth, folder;
test.beforeEach(async ({ request }) => {
  const r = await request.post('/api/auth/login', { data: { username: USER, password: PASS } });
  auth = { Authorization: `Bearer ${(await r.json()).token}` };
  folder = `raw-notes-${Date.now().toString(36)}`;
});
test.afterEach(async ({ request }) => {
  await request.delete(`/api/note?ns=${NS}&path=${folder}`, { headers: auth });
});

for (const note of NOTES) {
  test(`a ${note.kind} keeps its text when its feature is off`, async ({ page, request }) => {
    const url = `/api/note?ns=${NS}&path=${folder}/${note.name}`;
    expect((await request.post(url, { headers: auth, data: note.body })).ok()).toBe(true);

    await page.route('**/api/config', async (route) => {
      const res = await route.fetch();
      const cfg = await res.json();
      for (const key of ['chat', 'notesFirst', 'marp', 'marpThemes', 'excalidraw']) delete cfg[key];
      await route.fulfill({ response: res, json: cfg });
    });
    // Live is what the person last chose for ordinary notes.
    await page.addInitScript(() => localStorage.setItem('mdnest_editor_mode', 'live'));
    await page.goto(`/#${NS}/${folder}/${note.name}`);
    await page.fill('input[name=username]', USER);
    await page.fill('input[name=password]', PASS);
    await page.click('button:has-text("Sign in")');

    // Type at the end of the first heading, whichever editor opened.
    const editor = page.locator('.editor-textarea, .editor-wrapper .ProseMirror h1').first();
    await expect(editor).toBeVisible({ timeout: 20_000 });
    const heading = note.body.match(/^# .+$/m)[0];
    if (await editor.evaluate((el) => el.tagName === 'TEXTAREA')) {
      await editor.evaluate((el, at) => { el.focus(); el.setSelectionRange(at, at); }, note.body.indexOf(heading) + heading.length);
    } else {
      await editor.click();
      await page.keyboard.press('End');
    }
    await page.keyboard.type(' edited');
    const saved = async () => (await request.get(url, { headers: auth })).text();
    await expect.poll(saved, { timeout: 15_000 }).toContain(`${heading} edited`);
    // Nothing but the typed word changed.
    expect((await saved()).trim()).toBe(note.body.replace(heading, `${heading} edited`).trim());
    // The Live button says why it is not available.
    await expect(page.getByRole('button', { name: 'Live', exact: true })).toBeDisabled();
  });
}
