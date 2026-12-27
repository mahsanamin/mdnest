// @vitest-environment jsdom
// T-211: Tab goes from the title of a sticky to its text. It went to Change
// colour, and what was typed next was lost.
import { it, expect } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import StickyCard from '../components/StickyCard.jsx';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('goes title, text, to-dos, then the color and delete buttons', () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const card = { id: 's1', color: 'yellow', title: '', body: '', items: [{ id: 'i1', text: 'milk', done: false }] };
  act(() => root.render(<StickyCard card={card} onCardChange={() => {}} onDelete={() => {}} />));
  const stops = [...host.querySelectorAll('button, input, textarea')];
  expect(stops.every((el) => el.tabIndex === 0)).toBe(true);
  expect(stops.map((el) => el.getAttribute('aria-label') || el.placeholder || el.textContent.trim())).toEqual([
    'Title', 'Notes…', 'milk', 'To do…', 'Remove item', '+ to-do', 'Change colour', 'Delete sticky',
  ]);
  act(() => root.unmount());
  host.remove();
});
