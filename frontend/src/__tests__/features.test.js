import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FEATURES, GROUPS, featureRows, enablePrompt } from '../features.js';
import { whatsNewPageUrl } from '../whatsNew.js';

const DOCS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs');

// The docs pages mdnest.dev publishes (its docs/index.json), each built from
// the docs/<slug>.md file of the same name in this repo.
const PUBLISHED = ['setup', 'user-guide', 'security', 'tasks', 'excalidraw', 'chat', 'api',
  'architecture', 'cli', 'mcp', 'agents', 'kubernetes', 'sso-setup', 'firebase-setup'];

// The website's heading ids (mdnest-website scripts/lib/markdown.mjs slugger):
// GitHub style, on the raw heading text, numbered when a heading repeats.
function headingIds(md) {
  const seen = new Map();
  const ids = new Set();
  let fence = null;
  for (const line of md.split('\n')) {
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const id = m[1].toLowerCase().trim()
      .replace(/<[^>]*>/g, '')
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const n = seen.get(id) || 0;
    seen.set(id, n + 1);
    ids.add(n ? `${id}-${n}` : id);
  }
  return ids;
}

describe('Features screen list', () => {
  it('every "Full guide" link points at a published page and a real heading', () => {
    for (const f of FEATURES) {
      expect(PUBLISHED, `${f.id}: page ${f.guide.doc}`).toContain(f.guide.doc);
      const file = resolve(DOCS_DIR, `${f.guide.doc}.md`);
      expect(existsSync(file), `${f.id}: ${file}`).toBe(true);
      if (f.guide.heading) {
        const ids = headingIds(readFileSync(file, 'utf8'));
        expect(ids.has(f.guide.heading), `${f.id}: #${f.guide.heading} is not a heading in docs/${f.guide.doc}.md`).toBe(true);
      }
    }
  });

  it('the heading id scheme matches the website for headings with marks and versions', () => {
    const ids = headingIds('## Stickies *(v4.5.0+)*\n```\n# not a heading\n```\n## Live Collaboration\n## Live Collaboration\n');
    expect([...ids]).toEqual(['stickies-v450', 'live-collaboration', 'live-collaboration-1']);
  });

  it('has unique ids, a known group, a name and a how-to for every feature', () => {
    const groups = GROUPS.map((g) => g.id);
    const ids = new Set();
    for (const f of FEATURES) {
      expect(ids.has(f.id), f.id).toBe(false);
      ids.add(f.id);
      expect(groups).toContain(f.group);
      expect(f.name).toBeTruthy();
      expect(f.how.length).toBeGreaterThan(20);
    }
  });

  it('covers the features people look for, not only the flagged ones', () => {
    const ids = FEATURES.map((f) => f.id);
    for (const id of ['notes', 'search', 'history', 'cli', 'mcp', 'chat', 'task-board', 'slides', 'drawings', 'pages', 'multi-user', 'collab', 'sso']) {
      expect(ids).toContain(id);
    }
  });

  it('labels team features "Needs team setup" and off-by-default ones "Optional"', () => {
    for (const f of FEATURES.filter((x) => x.group === 'team')) expect(f.label).toBe('Needs team setup');
    for (const id of ['task-board', 'drawings', 'mcp', 'pages']) {
      expect(FEATURES.find((f) => f.id === id).label).toBe('Optional');
    }
    expect(FEATURES.find((f) => f.id === 'approvals').label).toMatch(/experimental/);
    for (const f of FEATURES.filter((x) => x.group === 'core')) expect(f.label).toBeUndefined();
  });

  it('reads on and off from /api/config only', () => {
    const state = (cfg) => Object.fromEntries(featureRows(cfg).map((r) => [r.id, r.state]));
    const single = state({ authMode: 'single', chat: true });
    expect(single.notes).toBe('on');
    expect(single.chat).toBe('on');
    expect(single['task-board']).toBe('off');
    expect(single['multi-user']).toBe('off');
    expect(single.mcp).toBe('server');
    expect(single['git-backup']).toBe('server');

    const team = state({ authMode: 'multi', liveCollab: true, sharedEditing: true, userProvider: 'sso',
      taskBoard: true, marp: true, marpThemes: true, excalidraw: true, pages: { enabled: true }, agents: { enabled: true }, agentApprovals: true, notesFirst: true, chat: true });
    for (const id of ['multi-user', 'collab', 'shared-editing', 'sso', 'task-board', 'slides', 'slide-themes', 'drawings', 'pages', 'agents', 'approvals', 'notes-first']) {
      expect(team[id], id).toBe('on');
    }
    // Missing config (still loading) shows nothing as on except the core.
    expect(state(null)['task-board']).toBe('off');
  });

  it('says what else an on or off feature needs', () => {
    const rows = Object.fromEntries(featureRows({ authMode: 'single', marpThemes: true, agents: { enabled: true } }).map((r) => [r.id, r]));
    expect(rows['slide-themes'].needsText).toMatch(/Slides/);
    expect(rows.agents.needsText).toMatch(/Chats/);
    expect(rows.collab.needsText).toMatch(/Team accounts/);
    const ok = Object.fromEntries(featureRows({ authMode: 'multi', marp: true, marpThemes: true, chat: true, liveCollab: true }).map((r) => [r.id, r]));
    expect(ok['slide-themes'].needsText).toBe('');
    expect(ok.collab.needsText).toBe('');
  });

  it('gives an off feature a prompt that names its setting, and an on feature none', () => {
    const rows = featureRows({ authMode: 'single', chat: true });
    for (const r of rows) {
      if (r.state === 'on' || !r.enable) {
        expect(r.prompt, r.id).toBe('');
        continue;
      }
      for (const line of r.enable) expect(r.prompt, r.id).toContain(line);
      expect(r.prompt).toContain('./mdnest-server rebuild');
      expect(r.prompt).toContain(r.url);
      expect(r.prompt).not.toMatch(/[<>]/); // pastes cleanly
    }
    expect(enablePrompt(FEATURES.find((f) => f.id === 'task-board'))).toContain('ENABLE_TASK_BOARD=true');
  });

  it('links to What\'s new on every version', () => {
    expect(whatsNewPageUrl('4.8.21')).toBe('https://mdnest.dev/whats-new#from=4.8.21');
    expect(whatsNewPageUrl('4.8.21-dev')).toBe('https://mdnest.dev/whats-new#from=4.8.21-dev');
    expect(whatsNewPageUrl('')).toBe('https://mdnest.dev/whats-new');
  });
});
