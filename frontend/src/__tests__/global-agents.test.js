import { expect, it } from 'vitest';
import { agentNote, manualPrompt, agentCallView, agentTargets, agentStatusLine, hideManualNotice, knowledgeFolders, knowledgeOptions, splitKnowledge, joinKnowledge, addKnowledge, knowledgeWarning, KNOWLEDGE_NOTE_WARNING, searchesNotes, claudeModelProblem, claudeModelWarning, serveCommand, questionFor } from '../agents/agents.js';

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
  expect(agentStatusLine({ runnable: false, whyNot: 'no runner connected' }, now)).toBe('Not ready: no runner connected');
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

it('manual prompt names every knowledge folder, and is refused without one', () => {
  const prompt = manualPrompt({ ...agent, knowledge: 'Projects // Sales, EU' }, 'work', 'notes', 'Chats/team.md', 'Help');
  expect(prompt).toContain("notes under @work/notes/Projects or '@work/notes/Sales, EU'.");
  expect(prompt).toContain('mdnest list @work/notes/Projects\n');
  expect(prompt).toContain("mdnest list '@work/notes/Sales, EU'\n");
  for (const knowledge of ['', '/', '.', ' // ']) expect(() => manualPrompt({ ...agent, knowledge }, 'work', 'notes', 'Chats/team.md', 'Help')).toThrow('Choose a knowledge folder');
});

it('the knowledge picker lists folders with their note counts and searches any part of the path', () => {
  const tree = { children: [
    { type: 'folder', name: 'Projects', children: [{ type: 'folder', name: 'Alpha', children: [{ type: 'file', name: 'b.md' }, { type: 'file', name: 'photo.png' }] }, { type: 'file', name: 'a.md' }] },
    { type: 'folder', name: 'Shared', children: [] },
    { type: 'file', name: 'root.md' },
  ] };
  const folders = knowledgeFolders(tree);
  // Notes in subfolders count, other files do not.
  expect(folders.map((f) => [f.value, f.notes])).toEqual([['Projects', 2], ['Projects/Alpha', 1], ['Shared', 0]]);
  const found = (query, picked = []) => knowledgeOptions(folders, query, picked).map((o) => o.value);
  expect(found('')).toEqual(['Projects', 'Projects/Alpha', 'Shared']);
  expect(found('alp')).toEqual(['Projects/Alpha']);
  expect(found('proj alpha')).toEqual(['Projects/Alpha']);
  expect(found('jects/al')).toEqual(['Projects/Alpha']);
  expect(found('whole')).toEqual([]);
  expect(found('', ['Shared'])).toEqual(['Projects', 'Projects/Alpha']);
});

it('knowledge folders round-trip on one line and follow the server rules', () => {
  expect(splitKnowledge('Projects')).toEqual(['Projects']);
  const picked = ['Sales, EU', 'Q1 | Q2'];
  expect(splitKnowledge(joinKnowledge(picked))).toEqual(picked);
  expect(splitKnowledge('/ // . // Shared/ // Shared')).toEqual(['Shared']);
  expect(addKnowledge(['A'], 'B')).toEqual({ picked: ['A', 'B'], note: '' });
  expect(addKnowledge(['A'], 'A/B')).toEqual({ picked: ['A'], note: 'A/B is already inside A.' });
  expect(addKnowledge(['A'], 'A-b').picked).toEqual(['A', 'A-b']);
  expect(addKnowledge(['A/B', 'C', 'A/D'], 'A')).toEqual({ picked: ['C', 'A'], note: 'A already includes A/B, A/D.' });
  const five = ['A', 'B', 'C', 'D', 'E'];
  expect(addKnowledge(five, 'F')).toEqual({ picked: five, note: 'An agent can have at most 5 folders. Remove one first.' });
});

it('warns only past the number of notes the server can list', () => {
  const folders = [{ value: 'A', notes: KNOWLEDGE_NOTE_WARNING }, { value: 'B', notes: 984 }, { value: 'C', notes: 257 }];
  expect(KNOWLEDGE_NOTE_WARNING).toBe(256);
  expect(knowledgeWarning(folders, [])).toBe('');
  expect(knowledgeWarning(folders, ['A'])).toBe('');
  expect(knowledgeWarning(folders, ['C'])).toContain('This folder holds 257 notes.');
  expect(knowledgeWarning(folders, ['A', 'B'])).toBe('These folders hold 1,240 notes. The agent reads at most 8 notes per question, so it may miss things. Narrower folders give better answers.');
  // Claude in Login mode searches the folder itself, up to its own limit.
  expect(knowledgeWarning(folders, ['C'], true)).toBe('');
  expect(knowledgeWarning(folders, ['A', 'B'], true)).toContain('can search at most 1,000 notes per question');
  expect([{ mode: 'login', cli: 'claude' }, { mode: 'login', cli: 'codex' }, { mode: 'openrouter', cli: 'claude' }, { mode: 'manual' }].map(searchesNotes)).toEqual([true, false, false, false]);
});

it('a Claude model is refused only for the agent\'s own name or impossible characters', () => {
  const agent = { handle: 'Claudu', title: 'My helper' };
  for (const model of ['', 'sonnet', 'Opus', 'opus[1m]', 'claude-opus-5-5', 'chat', 'team/fast:v2']) expect(claudeModelProblem({ ...agent, model })).toBe('');
  for (const model of ['claudu', 'My Helper']) expect(claudeModelProblem({ ...agent, model })).toContain("the agent's name");
  for (const model of ['two words', '-flag', 'a'.repeat(101)]) expect(claudeModelProblem({ ...agent, model })).toContain('only letters, digits');
  expect(claudeModelWarning({ ...agent, model: 'chat' })).toContain('Use Test to check');
  for (const model of ['', 'haiku', 'claude-anything', 'Claudu']) expect(claudeModelWarning({ ...agent, model })).toBe('');
});

it('reasons lose their backticks on the page, and the runner command is complete', () => {
  expect(agentStatusLine({ runnable: false, whyNot: 'no runner is connected. Run `mdnest agent serve`.' })).toBe('Not ready: no runner is connected. Run mdnest agent serve.');
  expect(serveCommand('team notes', 'work')).toBe("mdnest agent serve '@work/team notes'");
  expect(serveCommand('notes', '', true)).toMatch(/^mdnest agent serve '?notes'? --trusted$/);
});

it('a question moves to another ask-chat without agent names that would not answer there', () => {
  const agents = [{ handle: 'NoteGuide' }, { handle: 'Claudu' }];
  expect(questionFor('@Claudu what is the plan?', agents)).toBe('what is the plan?');
  expect(questionFor('@NoteGuide, @claudu: compare @types/node', agents)).toBe('compare @types/node');
  expect(questionFor('Can @Claudu ask @pat, me@site.com?', agents)).toBe('Can Claudu ask @pat, me@site.com?');
  expect(questionFor(undefined, agents)).toBe('');
});
