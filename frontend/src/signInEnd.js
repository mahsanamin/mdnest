// The end of a sign-in while the page is open: it expired, or the server
// stopped accepting it. The page reloads to the sign-in form, so text that is
// not saved yet is put aside first and handed back after signing in again.
//
// Where: this tab's sessionStorage (`mdnest_kept_text`), written only while
// the page is going away. What: for each unsaved note its workspace, path,
// the version it was typed on, and the text, plus a mark of the account. The
// mark is a salted hash, never the name or the token. How long: the entry is
// removed the moment it is read, which is the next signed-in load in this
// tab, whether it is used or (another account) refused. Signing out removes
// it, and closing the tab does.
//
// The sticky cards the server does not have yet go the same way, under
// `mdnest_kept_stickies`.

const KEPT = 'mdnest_kept_text';
const EXPIRED = 'mdnest_signin_expired';
const STICKIES = 'mdnest_kept_stickies';

// A 53-bit string hash (cyrb53). Not cryptography: crypto.subtle is async and
// missing on plain http, and this only has to tell two accounts apart.
function hash(str) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

// Whose session token this is: the account id, or the name where there are no
// ids (single-user mode). Not verified, only compared with itself.
export function accountOf(token) {
  try {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(part));
    const who = claims.user_id ?? claims.sub;
    return who === undefined || who === null ? null : String(who);
  } catch {
    return null;
  }
}

// Put the notes aside for `account`. False when the browser would not store
// them (too big, storage blocked): then the page must not go away by itself.
export function keepText(account, notes) {
  return keep(KEPT, account, notes.map(({ ns, path, base, etag, text, stuck }) => ({ ns, path, base, etag, text, stuck })));
}

// cards null: the board is not known, so keep what was put aside before.
export function keepStickies(account, cards) {
  if (cards === null) return true;
  return keep(STICKIES, account, cards);
}

function keep(key, account, items) {
  try {
    if (!items.length) { sessionStorage.removeItem(key); return true; }
    if (!account) return false;
    const salt = Math.random().toString(36).slice(2);
    sessionStorage.setItem(key, JSON.stringify({ salt, who: hash(salt + account), items }));
    return true;
  } catch {
    try { sessionStorage.removeItem(key); } catch { /* storage is blocked */ }
    return false;
  }
}

// The notes put aside for `account`, once. Anybody else's are dropped.
export function takeText(account) {
  try { sessionStorage.removeItem(EXPIRED); } catch { /* storage is blocked */ }
  return take(KEPT, account);
}

export function takeStickies(account) {
  return take(STICKIES, account);
}

function take(key, account) {
  try {
    const raw = sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const kept = raw && JSON.parse(raw);
    return kept && account && kept.who === hash(kept.salt + account) ? kept.items || [] : [];
  } catch {
    return [];
  }
}

export function forgetText() {
  try {
    sessionStorage.removeItem(KEPT);
    sessionStorage.removeItem(STICKIES);
    sessionStorage.removeItem(EXPIRED);
  } catch { /* storage is blocked */ }
}

export function markExpired() {
  try { sessionStorage.setItem(EXPIRED, '1'); } catch { /* the form then says nothing */ }
}

// What the sign-in form says above its fields, if anything.
export function signInNotice() {
  try {
    if (!sessionStorage.getItem(EXPIRED)) return '';
    return `Your sign-in has expired. Sign in to go on.${sessionStorage.getItem(KEPT) || sessionStorage.getItem(STICKIES) ? ' Your text is kept.' : ''}`;
  } catch {
    return '';
  }
}
