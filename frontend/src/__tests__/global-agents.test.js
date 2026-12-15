import { expect, it } from 'vitest';
import { agentNote, manualPrompt, agentCallView, agentTargets, agentStatusLine, hideManualNotice } from '../agents/agents.js';

it('the Manual waiting note is hidden where the card shows, and once the agent answered', () => {
  const question = { id: 'm_q', author: 'ahsan', text: '@NoteGuide explain' };
  const note = { id: 'm_n', author: 'System', reply_to: 'm_q', meta: { agentNotice: 'NoteGuide', agentNoticeKind: 'manual-waiting' }, text: 'NoteGuide is waiting for someone to paste its prompt.' };
  const msgs = [question, note];
  // The asker's page has the call with its one-use id: the card says it all.
  expect(hideManualNotice(note, msgs, [{ handle: 'NoteGuide', messageId: 'm_q', state: 'manual', id: 'call1' }])).toBe(true);
  // Another reader gets the call without an id: the note is their only cue.
  expect(hideManualNotice(note, msgs, [{ handle: 'NoteGuide', messageId: 'm_q', state: 'manual', id: '' }])).toBe(false);
  expect(hideManualNotice(note, msgs, [])).toBe(false);
  // An expired or failed call no longer waits for a paste, for either reader.
  expect(hideManualNotice(note, msgs, [{ handle: 'NoteGuide', messageId: 'm_q', state: 'failed', id: '' }])).toBe(true);
  expect(hideManualNotice(note, msgs, [{ handle: 'NoteGuide', messageId: 'm_q', state: 'completed', id: '' }])).toBe(true);
  // Once NoteGuide answered, nobody needs the note.
  const answer = { id: 'm_a', author: 'NoteGuide', meta: { globalAgent: 'NoteGuide', agentMode: 'manual' }, text: 'The milestone is a preview review.' };
  expect(hideManualNotice(note, [...msgs, answer], [])).toBe(true);
  // A person posting as NoteGuide is not an answer.
  expect(hideManualNotice(note, [...msgs, { id: 'm_x', author: 'NoteGuide', meta: {}, text: 'x' }], [])).toBe(false);
  // Only the server sets agentMode, so an old-style mark alone is not an answer.
  expect(hideManualNotice(note, [...msgs, { id: 'm_y', author: 'NoteGuide', meta: { globalAgent: 'NoteGuide' }, text: 'x' }], [])).toBe(false);
  // Other notes are never hidden by this rule.
  expect(hideManualNotice({ ...note, meta: { agentNotice: 'NoteGuide' } }, msgs, [])).toBe(false);
});

const roster = [
  { handle: 'Aaron', runnable: false, mode: '' },
  { handle: 'Bea', runnable: true, mode: 'manual' },
  { handle: 'Boss', runnable: true, mode: 'manual', job: 'coordinator' },
  { handle: 'Cal', runnable: true, mode: 'login' },
];
const handles = (list) => list.map((a) => a.handle);

it('@all reaches the Coordinator, or only the first ready agent', () => {
  expect(handles(agentTargets(roster, '@all what next'))).toEqual(['Boss']);
  const noBoss = roster.filter((a) => a.handle !== 'Boss');
  expect(handles(agentTargets(noBoss, '@everyone one thing'))).toEqual(['Bea']);
  expect(handles(agentTargets(roster, '@Bea and @Cal compare'))).toEqual(['Bea', 'Cal']);
  expect(handles(agentTargets(roster, 'no mention'))).toEqual([]);
});

it('an ask-chat reaches only its own agent', () => {
  expect(handles(agentTargets(roster, '@Cal help', 'Bea'))).toEqual([]);
  expect(handles(agentTargets(roster, '@all anyone', 'Bea'))).toEqual(['Bea']);
  expect(handles(agentTargets(roster, '@Bea explain', 'Bea'))).toEqual(['Bea']);
});

it('the Agent Den status line says ready, busy, queued and last answer', () => {
  const now = Date.parse('2026-11-30T10:00:00Z');
  expect(agentStatusLine({ runnable: false, whyNot: 'no runner connected' }, now)).toBe('no runner connected');
  expect(agentStatusLine({ runnable: true, mode: 'login', status: { state: 'ready', queued: 0 } }, now)).toBe('Ready');
  expect(agentStatusLine({ runnable: true, mode: 'login', status: { state: 'busy', answering: 'Explain notes', queued: 2, lastAnswer: '2026-11-30T09:55:00Z' } }, now))
    .toBe('Busy: answering "Explain notes" · 2 queued · last answer 5 min ago');
  expect(agentStatusLine({ runnable: true, mode: 'login', status: { state: 'busy', queued: 0 } }, now)).toBe('Busy answering a question');
});

const agent = { handle: 'Expert', title: 'Project "expert"', mascot: 'owl', mode: 'manual', cli: 'claude', knowledge: 'Projects/notes', prompt: 'Explain the design.', memory: 'A remembered fact.' };

it('shows thinking only while a call is pending and clears it on success or failure', () => {
  const local = { ...agent, mode: 'login', runnable: true };
  for (const state of ['queued', 'running', 'finishing']) expect(agentCallView(local, { state }).state).toBe('thinking');
  expect(agentCallView(local, { state: 'completed' }).state).toBe('answering');
  expect(agentCallView(local, { state: 'failed', reason: 'busy, try again' })).toEqual({ state: 'could-not-answer', label: 'busy, try again' });
  expect(agentCallView({ ...local, runnable: false, whyNot: 'no runner connected' }).label).toBe('no runner connected');
  expect(agentCallView(local).state).toBe('idle');
});

it('serializes flat front matter without letting a value add a field', () => {
  const note = agentNote({ ...agent, title: 'Title\ncan-write: true' });
  expect(note).toContain('title: "Title\\ncan-write: true"');
  expect(note).toContain('\ncan-write: false\n');
  expect(note).toContain('## Prompt\n\nExplain the design.');
  expect(note).toContain('## Memory\n\nA remembered fact.');
});

it('escapes reserved headings inside fields but keeps other Markdown headings', () => {
  const note = agentNote({ ...agent, prompt: 'Start\n## Rules\nKeep this\n## Memory\nThis is still the prompt.\n\\## Prompt', memory: 'Remember\n## Prompt\nA quoted heading' });
  expect(note).toContain('## Rules\nKeep this');
  expect(note).toContain('\\## Memory\nThis is still the prompt.');
  expect(note).toContain('\\\\## Prompt');
  expect(note).toContain('Remember\n\\## Prompt\nA quoted heading');
});

it('manual prompt names the account, read scope, question and one reply command', () => {
  const prompt = manualPrompt(agent, 'work', 'notes', 'Chats/team.md', '@Expert explain this');
  expect(prompt).toContain('Use only the mdnest account of the person who copied this prompt');
  expect(prompt).toContain('@work/notes/Projects/notes');
  expect(prompt).toContain('Do not create, change, delete or move any notes');
  expect(prompt).toContain('mdnest chat post @work/notes/Chats/team.md - --as Expert');
  expect(prompt).toContain('Answer the question below once, then stop');
  expect(prompt).toContain('@Expert explain this');
  expect(prompt).toContain('A remembered fact.');
});

it('manual writable mode still refuses delete, move and definition edits', () => {
  const prompt = manualPrompt({ ...agent, canWrite: true, knowledge: 'A folder; touch nope' }, 'work', 'notes', 'Chats/team.md', 'Help');
  expect(prompt).toContain("'@work/notes/A folder; touch nope'");
  expect(prompt).toContain('Never delete or move notes or change an agent definition');
});

it('the knowledge picker lists readable folders, searches them, and keeps a missing saved folder', async () => {
  const { knowledgeFolders, knowledgeOptions } = await import('../agents/agents.js');
  const tree = { children: [
    { type: 'folder', name: 'Projects', children: [{ type: 'folder', name: 'Alpha', children: [] }, { type: 'file', name: 'a.md' }] },
    { type: 'folder', name: 'Shared', children: [] },
    { type: 'file', name: 'root.md' },
  ] };
  const folders = knowledgeFolders(tree);
  expect(folders.map((f) => f.value)).toEqual(['Projects', 'Projects/Alpha', 'Shared']);
  // Whole workspace is first and saved as the empty value.
  expect(knowledgeOptions(folders, '', '')[0]).toEqual({ value: '', label: 'Whole workspace' });
  expect(knowledgeOptions(folders, '', '').map((o) => o.value)).toEqual(['', 'Projects', 'Projects/Alpha', 'Shared']);
  // Typing filters by path, best name match first, and hides Whole workspace unless it matches.
  expect(knowledgeOptions(folders, 'alp', '').map((o) => o.value)).toEqual(['Projects/Alpha']);
  expect(knowledgeOptions(folders, 'proj alpha', '').map((o) => o.value)).toEqual(['Projects/Alpha']);
  expect(knowledgeOptions(folders, 'whole', '').map((o) => o.value)).toEqual(['']);
  expect(knowledgeOptions(folders, 'nothing-here', '')).toEqual([]);
  // A saved folder that is gone stays offered, marked missing, never cleared.
  const gone = knowledgeOptions(folders, '', '/Old/Notes/');
  expect(gone[1]).toEqual({ value: 'Old/Notes', label: 'Old/Notes', missing: true });
  expect(knowledgeOptions(folders, '', 'Shared').some((o) => o.missing)).toBe(false);
});
