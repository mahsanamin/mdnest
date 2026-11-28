import { sanitizeSvg } from '../sanitize.js';

// The independent mascot branch supplies this exact catalogue. Until that
// branch is merged, show a small neutral face behind the same interface.
// An optional glob keeps the placeholder build valid without copying that branch.
const catalogues = import.meta.glob('./mascots/index.js', { eager: true });
const states = Object.freeze(['idle', 'thinking', 'answering', 'could-not-answer']);
const ids = ['owl', 'fox', 'hedgehog', 'octopus', 'blob', 'bookworm', 'moth', 'snail', 'bat', 'sprout', 'pebble', 'nestling'];
function placeholder(state) {
  const s = states.includes(state) ? state : 'idle';
  const mouth = s === 'answering' ? 'M23 39 Q32 48 41 39' : s === 'could-not-answer' ? 'M25 43 Q32 40 39 43' : 'M26 41 Q32 44 38 41';
  const eyesY = s === 'thinking' ? 27 : 31;
  return sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="27" fill="var(--surface-2)" stroke="var(--accent)" stroke-width="2"/><circle cx="23" cy="${eyesY}" r="3" fill="var(--text)"/><circle cx="41" cy="${eyesY}" r="3" fill="var(--text)"/><path d="${mouth}" fill="none" stroke="var(--text)" stroke-width="2.5" stroke-linecap="round"/></svg>`);
}
const fallback = {
  mascots: Object.freeze(ids.map((id) => Object.freeze({ id, name: id[0].toUpperCase() + id.slice(1), personality: 'A placeholder until the mascot set is available.', render: placeholder }))),
  mascotStates: states,
};
const catalogue = Object.values(catalogues)[0] || fallback;
export const mascots = catalogue.mascots;
export const mascotStates = catalogue.mascotStates;
