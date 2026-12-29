import { describe, expect, it } from 'vitest';
import { MAX_OWN_AGENTS, deleteAgent, hideAgent, moveAgent, parseSavedAgents, saveAgent, serializeSavedAgents } from '../savedAgents.js';

const ids = (list) => list.map((a) => a.id);
const again = (list) => parseSavedAgents(serializeSavedAgents(list));
const mine = { id: 'own-1', name: 'menu-checker', job: 'Check the menu "twice".' };

describe('saved agents (T-198)', () => {
  it('starts with the 12 built-in ones, also when the saved value is unreadable', () => {
    expect(parseSavedAgents(undefined)).toHaveLength(12);
    for (const bad of ['{', '{}', 'null', '[null, 3, {"id":"gone"}, {"id":"own-2"}]']) expect(ids(parseSavedAgents(bad))).toEqual(ids(parseSavedAgents('')));
  });
  it('an own agent comes first, and is changed or deleted by its id', () => {
    let list = again(saveAgent(mine)(parseSavedAgents('')));
    expect(list[0]).toMatchObject({ ...mine, own: true });
    list = again(saveAgent({ ...mine, name: 'menu-2' })(list));
    expect(list).toHaveLength(13);
    expect(list[0]).toMatchObject({ name: 'menu-2', label: 'menu-2' });
    expect(again(deleteAgent('own-1')(list))).toHaveLength(12);
    expect(deleteAgent('coordinator')(list)).toHaveLength(13);
  });
  it('keeps the order and what is hidden', () => {
    let list = parseSavedAgents('');
    const [a, b, c] = ids(list);
    list = again(hideAgent(b, true)(moveAgent(c, a)(list)));
    expect(ids(list).slice(0, 3)).toEqual([c, a, b]);
    expect(list[2].hidden).toBe(true);
    list = moveAgent(c, b)(list);
    expect(ids(list).slice(0, 3)).toEqual([a, b, c]);
  });
  it('a built-in one that is new in a release is added at the end', () => {
    const list = parseSavedAgents('');
    expect(ids(parseSavedAgents(serializeSavedAgents(list.slice(1)))).at(-1)).toBe(list[0].id);
  });
  it('refuses more than the limit, but still changes one that is there', () => {
    let list = parseSavedAgents('');
    for (let i = 0; i < MAX_OWN_AGENTS; i++) list = saveAgent({ id: 'own-' + i, name: 'a' + i, job: 'x' })(list);
    expect(() => saveAgent({ id: 'own-x', name: 'x', job: 'x' })(list)).toThrow(/up to 50/);
    expect(saveAgent({ id: 'own-3', name: 'new', job: 'x' })(list).find((a) => a.id === 'own-3').name).toBe('new');
  });
});
