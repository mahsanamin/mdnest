// Where the person is, and which moves become a step of the browser's Back
// button. The rule is in docs/dev/frontend.md, "Back, Forward and reload".
//
// A place is the address (hashRoute.js) plus what is in front of it without
// an address of its own: a Notes First chat (`room`), the full Pages view
// (`pages`), and a screen that fills a phone (`screen`). Those three live in
// the browser's history entry, so a copied address does not change and an old
// link means what it always meant. `n` numbers the entries this tab added,
// which is how Back is told from Forward, and `prev` is the place an entry
// was opened from.

const KEY = 'mdnest';

const layers = (p) => ({ room: p?.room || null, pages: !!p?.pages, screen: p?.screen || null });

// The place of the entry the browser is on. `known` is false for an entry
// the app did not write: a pasted link, a link clicked in a note.
export function readPlace(win = window) {
  const s = win.history.state?.[KEY];
  return { url: win.location.hash, ...layers(s), n: s?.n ?? 0, prev: s?.prev || null, known: typeof s?.n === 'number' };
}

export function writePlace(place, { push = false } = {}, win = window) {
  const { url, n, prev } = place;
  const state = { ...win.history.state, [KEY]: { ...layers(place), n, prev: prev ? { url: prev.url, ...layers(prev) } : null } };
  win.history[push ? 'pushState' : 'replaceState'](state, '', url || win.location.pathname + win.location.search);
}

export function samePlace(a, b) {
  if (!a || !b || a.url !== b.url) return false;
  const [x, y] = [layers(a), layers(b)];
  return x.room === y.room && x.pages === y.pages && x.screen === y.screen;
}

// How much is open in front of the note.
function depth(p) {
  const parts = p.url.startsWith('#!') ? p.url.slice(2).split('/') : null;
  let d = parts ? 1 : 0;
  if (parts?.[0] === 'milestones') d += parts[2] ? 2 : 1;
  if (parts?.[0] === 'chats' && parts[1]) d += 1;
  const l = layers(p);
  return d + (l.room ? 1 : 0) + (l.pages ? 1 : 0) + (l.screen ? 1 : 0);
}

// What to do with the history when the screen went from `from` to `to`:
//   none     nothing changed
//   back     something was closed and the entry before shows just that: step
//            back to it, so the closed thing is not one Back away
//   push     the person moved: a new step
//   replace  the app corrected itself (a rename, a note that is gone)
export function stepFor(from, to, moved) {
  if (samePlace(from, to)) return 'none';
  if (from?.prev && samePlace(from.prev, to) && depth(to) < depth(from)) return 'back';
  return moved ? 'push' : 'replace';
}
