import { expect, it } from 'vitest';
import { JOB_PRESETS, SOFTWARE_TEAM, jobById, applyJob } from '../chatRoles.js';

it('has the five job presets, each with a one-line description and job text', () => {
  expect(JOB_PRESETS.map((j) => j.label)).toEqual(['Coordinator', 'Researcher', 'Writer', 'Reviewer', 'Helper']);
  for (const j of JOB_PRESETS) {
    expect(j.description).toMatch(/^[^\n]+\.$/);
    expect(j.job.length).toBeGreaterThan(20);
    expect(j.job).not.toMatch(/[<>]/);
  }
  expect(jobById('coordinator').description).toBe('Plans the work, gives tasks to the other agents, tracks them and reports to people.');
  expect(jobById('researcher').description).toBe('Finds facts in the notes and cites them; does not change notes.');
});

it('keeps the software team roles as their own group, so existing crews keep working', () => {
  expect(SOFTWARE_TEAM.map((j) => j.label)).toEqual(['Main Leader', 'Spec Expert', 'Analyzer', 'Lead Coder', 'Coder', 'Lead QA', 'QA']);
  expect(jobById('lead-coder').name).toBe('lead-coder');
});

it('picking a job fills an untouched name and job, and keeps typed text', () => {
  expect(applyJob({ name: '', job: '', prevId: '' }, 'researcher')).toEqual({ name: 'researcher', job: jobById('researcher').job });
  expect(applyJob({ name: 'mine', job: 'My own words', prevId: 'researcher' }, 'writer')).toEqual({ name: 'mine', job: 'My own words' });
  const r = jobById('researcher');
  expect(applyJob({ name: r.name, job: r.job, prevId: 'researcher' }, 'writer')).toEqual({ name: 'writer', job: jobById('writer').job });
  expect(applyJob({ name: 'researcher', job: r.job, prevId: 'researcher' }, '')).toEqual({ name: '', job: '' });
});
