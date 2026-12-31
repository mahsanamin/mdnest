import { describe, expect, it } from 'vitest';
import { isPersonsChange } from '../person-change.js';

const tr = (docChanged, meta = {}) => ({ docChanged, getMeta: (key) => meta[key] });

describe('whose change a transaction is', () => {
  it.each([
    ['typing', true, tr(true)],
    ['a caret move', false, tr(false)],
    ['an outside change', false, tr(true, { addToHistory: false })],
    ['what the editor adds after typing', true, tr(true, { appendedTransaction: tr(true) })],
    ['what it adds after an empty transaction', false, tr(true, { appendedTransaction: tr(false) })],
    ['what it adds after an outside change', false, tr(true, { appendedTransaction: tr(true, { addToHistory: false }) })],
    ['an appended transaction that changes nothing', false, tr(false, { appendedTransaction: tr(true) })],
  ])('%s: %s', (_, persons, transaction) => {
    expect(isPersonsChange(transaction)).toBe(persons);
  });
});
