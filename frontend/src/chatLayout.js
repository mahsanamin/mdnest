// Where a chat sits in Notes First, kept in this browser. The rules are in
// docs/dev/frontend.md ("Where a chat sits in Notes First").
//
// The layout (beside the main area, or full size) is one choice for the
// browser, saved next to the chat panel width. The last chat of each
// workspace is kept per account: the key carries the Notes First preference
// key, which names the signed-in account, so one person's chat is never
// offered to another person on a shared browser.

const LAYOUT_KEY = 'mdnest_chat_layout';

export function readLayoutChoice(storage = globalThis.localStorage) {
  try { return storage.getItem(LAYOUT_KEY) === 'beside'; } catch { return false; }
}

export function saveLayoutChoice(beside, storage = globalThis.localStorage) {
  try { storage.setItem(LAYOUT_KEY, beside ? 'beside' : 'full'); } catch { /* private window */ }
}

export function lastChatKey(account, ns) {
  return 'mdnest_last_chat:' + JSON.stringify([account, ns]);
}

export function readLastChat(account, ns, storage = globalThis.localStorage) {
  if (!account || !ns) return null;
  try { return storage.getItem(lastChatKey(account, ns)) || null; } catch { return null; }
}

export function saveLastChat(account, ns, path, storage = globalThis.localStorage) {
  if (!account || !ns) return;
  try {
    if (path) storage.setItem(lastChatKey(account, ns), path);
    else storage.removeItem(lastChatKey(account, ns));
  } catch { /* private window */ }
}

// Whether a chat was showing when the person last left a workspace, per
// account. Each workspace comes back the way it was left. null: never left
// with this kept (the switch then follows the workspace being left).
export function chatOpenKey(account, ns) {
  return 'mdnest_chat_open:' + JSON.stringify([account, ns]);
}

export function readChatOpen(account, ns, storage = globalThis.localStorage) {
  if (!account || !ns) return null;
  try {
    const v = storage.getItem(chatOpenKey(account, ns));
    return v === '1' ? true : v === '0' ? false : null;
  } catch { return null; }
}

export function saveChatOpen(account, ns, open, storage = globalThis.localStorage) {
  if (!account || !ns) return;
  try { storage.setItem(chatOpenKey(account, ns), open ? '1' : '0'); } catch { /* private window */ }
}
