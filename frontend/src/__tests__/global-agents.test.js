import { expect, it } from 'vitest';
import { agentNote, manualPrompt, agentCallView } from '../agents/agents.js';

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
