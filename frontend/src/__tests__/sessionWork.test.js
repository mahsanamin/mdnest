import { expect, it } from 'vitest';
import { sessionWork } from '../sessionWork.js';

const work = (...lines) => sessionWork(lines.map((text, n) => ({ text, n, author: 'Someone' })), 'docs');

it('keeps supporting links separate and promotes only explicitly reported results', () => {
  const value = work('Check [[Guide.md]] https://example.org/pr/1',
    'Work outcome: [Ready](https://example.org/pr/1)\nSee https://example.org/ticket',
    'Work outcome: Approved\nDecision: [[Guide.md]]', 'More details at https://example.org/pr/1');
  expect(value.outcomes.map(i => i.title)).toEqual(['Guide.md', 'Approved', 'Ready']);
  expect(value.outcomes.at(-1).n).toBe(1);
  expect(value.links.map(i => i.href)).toEqual(['https://example.org/ticket']);
});

it('honours a discard and a subsequent report, without indexing code, unsafe paths or credentials', () => {
  const first = 'Work outcome: https://example.org/release';
  const drop = 'Work discarded: [Old](https://example.org/release)';
  expect(work(first, drop).outcomes).toEqual([]);
  expect(work(first, drop, first).outcomes[0].n).toBe(2);
  expect(work('```\nWork outcome: Example\n```\n> Work outcome: quoted\n[[../hidden.md]] [x](javascript:alert) https://user:password@example.org')).toEqual(work());
});
