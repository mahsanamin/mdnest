// What is half written in the Comments panel: a new comment, a reply, an edit.
// Kept in the browser, one entry per person and note, so it survives an ended
// sign-in or a reload, and another account on this browser is not shown it
// (T-159). A draft that storage does not take stays in this page's memory.

const PREFIX = 'mdnest_comment_draft:';
const memory = new Map();

export function commentDraftKey(who, ns, path) {
  return PREFIX + JSON.stringify([who ?? null, ns, path]);
}

export function readCommentDraft(key) {
  // In memory only what storage did not take, so another tab's later draft is
  // not hidden by an older copy of this page's.
  if (memory.has(key)) return memory.get(key);
  try {
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch {
    return {};
  }
}

// {text, anchor, replyTo, reply, editId, edit}; an entry with none of it goes.
export function writeCommentDraft(key, draft) {
  const empty = !draft.text && !draft.replyTo && !draft.editId;
  memory.delete(key);
  try {
    if (empty) { localStorage.removeItem(key); return; }
    // With no account to file it under, it stays in this page.
    if (!key.startsWith(`${PREFIX}[null,`)) { localStorage.setItem(key, JSON.stringify(draft)); return; }
  } catch { /* storage is full or blocked */ }
  if (!empty) memory.set(key, draft);
}

// What was typed before the account was known is filed under it once it is.
export function claimCommentDraft(key) {
  const [who, ns, path] = JSON.parse(key.slice(PREFIX.length));
  const early = commentDraftKey(null, ns, path);
  const draft = who === null ? null : memory.get(early);
  if (!draft) return;
  memory.delete(early);
  writeCommentDraft(key, { ...readCommentDraft(key), ...draft });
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
