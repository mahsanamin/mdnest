// The central Marp theme catalog (Admin > Marp Themes), fetched once and
// shared by every deck: a global catalog, not scoped to any namespace. The
// admin theme editor calls clearMarpThemeCache() after a change so the next
// deck render picks it up.
//
// Kept out of MarpDeck.jsx on purpose: this module must not import the Marp
// engine. The admin panel needs clearMarpThemeCache and is in the entry
// bundle, so importing it from MarpDeck.jsx pulled all of marp-core into
// the first page load of every user (__tests__/marp-entry-bundle.test.js).
import { getMarpThemes } from './api.js';

let themeCache = null;
let themePromise = null;
const listeners = new Set();

export function clearMarpThemeCache() {
  themeCache = null;
  themePromise = null;
  for (const fn of listeners) fn();
}

// onThemesCleared runs fn after every clear, so a deck that is already open
// loads the catalog again. Returns the function that stops it.
export function onThemesCleared(fn) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// cachedThemes returns the catalog if it has loaded, else null.
export function cachedThemes() {
  return themeCache;
}

export function loadThemes() {
  if (themeCache) return Promise.resolve(themeCache);
  if (!themePromise) {
    // An answer that arrives after a clear is for the state before it.
    const asked = getMarpThemes()
      .then((t) => (Array.isArray(t) ? t : []), () => [])
      .then((t) => { if (themePromise === asked) themeCache = t; return t; });
    themePromise = asked;
  }
  return themePromise;
}
