// What is half written in the Comments panel: a new comment, a reply, an edit.
// Kept in the browser, one entry per person and note, so it survives an ended
// sign-in or a reload, and another account on this browser is not shown it
// (T-159). The in-memory copy covers browsers where storage throws.

const PREFIX = 'mdnest_comment_draft:';
const memory = new Map();

export function commentDraftKey(who, ns, path) {
  return PREFIX + JSON.stringify([who ?? null, ns, path]);
}

export function readCommentDraft(key) {
  // This page's copy is the newest: storage may be full and hold an older one.
  if (memory.has(key)) return memory.get(key);
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) return JSON.parse(raw);
  } catch { /* storage unavailable: use the in-memory copy */ }
  return memory.get(key) || {};
}

// {text, anchor, replyTo, reply, editId, edit}; an entry with none of it goes.
export function writeCommentDraft(key, draft) {
  const empty = !draft.text && !draft.replyTo && !draft.editId;
  if (empty) memory.delete(key); else memory.set(key, draft);
  // With no name to file it under, it stays in this page.
  if (key.startsWith(`${PREFIX}[null,`)) return;
  try {
    if (empty) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(draft));
  } catch { /* storage unavailable: the in-memory copy still holds it */ }
}

// A note or folder has a new place, and so has what was being written on it.
export function moveCommentDrafts(ns, from, toNs, to) {
  let keys = [...memory.keys()];
  try {
    keys = [...new Set([...keys, ...Object.keys(localStorage).filter((k) => k.startsWith(PREFIX))])];
  } catch { /* storage is blocked */ }
  for (const key of keys) {
    const [who, at, path] = JSON.parse(key.slice(PREFIX.length));
    if (at !== ns || (path !== from && !path.startsWith(`${from}/`))) continue;
    const draft = readCommentDraft(key);
    writeCommentDraft(key, {});
    writeCommentDraft(commentDraftKey(who, toNs, to + path.slice(from.length)), draft);
  }
}

// Signing out removes them, like unsaved note text (signInEnd.forgetText).
export function forgetCommentDrafts() {
  memory.clear();
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
  } catch { /* storage is blocked */ }
}
