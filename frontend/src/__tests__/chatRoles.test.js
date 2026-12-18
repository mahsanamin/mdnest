import { describe, it, expect } from 'vitest';
import { SOFTWARE_TEAM, JOB_PRESETS, applyJob, jobById, jobLine } from '../chatRoles.js';
import { agentInstructions } from '../chat.js';

describe('software team jobs (the former role templates)', () => {
  it('keeps the seven roles, each with a short job and a valid agent name', () => {
    expect(SOFTWARE_TEAM.map((r) => r.label)).toEqual(['Main Leader', 'Spec Expert', 'Analyzer', 'Lead Coder', 'Coder', 'Lead QA', 'QA']);
    for (const r of [...SOFTWARE_TEAM, ...JOB_PRESETS]) {
      expect(r.name).toMatch(/^[\w.-]+$/);
      expect(r.job.length).toBeLessThanOrEqual(240); // one or two lines
      expect(r.job).not.toMatch(/[<>]/); // pasted into an agent
    }
  });
  it('picking a job fills empty fields', () => {
    expect(applyJob({ name: '', job: '', prevId: '' }, 'lead-coder'))
      .toEqual({ name: 'lead-coder', job: jobById('lead-coder').job });
  });
  it('switching jobs replaces the previous defaults but keeps what the person typed', () => {
    const a = applyJob({ name: '', job: '', prevId: '' }, 'coder');
    const b = applyJob({ ...a, prevId: 'coder' }, 'qa');
    expect(b).toEqual({ name: 'qa-1', job: jobById('qa').job });
    const typed = applyJob({ name: 'codxu', job: 'Fix the login bug.', prevId: 'coder' }, 'qa');
    expect(typed).toEqual({ name: 'codxu', job: 'Fix the login bug.' });
  });
  it('clearing the job clears untouched defaults', () => {
    const a = applyJob({ name: '', job: '', prevId: '' }, 'analyzer');
    expect(applyJob({ ...a, prevId: 'analyzer' }, '')).toEqual({ name: '', job: '' });
  });
  it('a lead job in the full prompt still has no angle brackets and tells helpers how to leave', () => {
    const s = agentInstructions('mini', 'notes', 'Chats/team.md', 'lead-coder', jobById('lead-coder').job);
    expect(s).not.toMatch(/[<>]/);
    expect(s).toContain('Your job in this chat:\n  You lead the coding.');
    expect(s).toMatch(/Leave only when your lead or a human says you are done/);
  });
  it('jobLine keeps the first sentence', () => {
    expect(jobLine('Plans the work.\nThen more.')).toBe('Plans the work.');
    expect(jobLine('no full stop')).toBe('no full stop');
    expect(jobLine('')).toBe('');
  });
});
