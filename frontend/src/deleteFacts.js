import { getChat, getNote, getNoteAtCommit, getNoteHistory, getTree, getUnsaved } from './api.js';
import { chatDeleteConsequences, isChatDoc } from './chat.js';
import { nodeAt } from './itemNames.js';

// What a delete or a restore takes away, found out before the person is
// asked. The rule for every sentence here: promise that something can be
// brought back only after checking that its text is in the version history.

const NO_HISTORY = 'This workspace has no version history, so it cannot be brought back.';
// How many of the newest versions are compared with the text on the server. A
// note restored a moment ago equals an older one.
const COMPARED = 5;

const when = (unixTs) => new Date(unixTs * 1000).toLocaleString();

// savedState says whether the note's current text can be found in History:
// { state, text, last }, where last is the newest version and state is
//   none     the workspace has no history
//   saved    it is the newest version
//   older    it is an older version (restored, and not synced since)
//   unsaved  it is in no version
export async function savedState(ns, path, note = getNote(ns, path)) {
  // Asked first because it can say "no history here"; the history request
  // answers 404 for that, which the browser logs as an error.
  const [{ text, etag }, unsaved] = await Promise.all([note, getUnsaved(ns, path)]);
  const commits = unsaved && await getNoteHistory(ns, path);
  if (!commits) return { state: 'none', text, etag };
  let last = null;
  for (const c of commits.slice(0, COMPARED)) {
    // null: the commit that deleted the note, which has no text.
    const old = await getNoteAtCommit(ns, path, c.commit).catch(() => null);
    if (old === null) continue;
    if (old === text) return { state: last ? 'older' : 'saved', text, etag, last: last || c };
    last ||= c;
  }
  return { state: 'unsaved', text, etag, last };
}

const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// What this tab still holds unsaved when saving failed (offline, or refused).
// `mine` is that text, or null.
const stuckHere = (s, mine) => typeof mine === 'string' && !!mine.trim() && mine.trim() !== s.text.trim();
const STUCK = 'What you typed last could not be saved, so it is only in this tab, and it will be gone for good.';

export async function noteDeleteFacts(ns, path, mine = null) {
  const name = path.split('/').pop();
  const gone = `"${name}" will be deleted.`;
  if (/\.page\.md$/i.test(path)) {
    return { lost: true, lines: [gone, 'The HTML page it shows is deleted with it, for good.'] };
  }
  // A chat gets the same warning as in the chats view: deleting it ends the
  // conversation for everyone in it, agents included.
  // The text says whether it is a chat; asking the chat service about a plain
  // note is refused. If the text cannot be read, savedState below reports it.
  const reading = getNote(ns, path);
  const isChat = isChatDoc((await reading.catch(() => null))?.text);
  const chat = isChat ? await getChat(ns, path, Number.MAX_SAFE_INTEGER).catch(() => null) : null;
  if (chat && !chat.canDelete) {
    return {
      refused: true,
      lines: [`"${chat.title || name}" is a chat. Only its owner${chat.owner ? ` (${chat.owner})` : ''} or a workspace admin can delete it.`],
    };
  }
  if (chat) return { title: `Delete the chat "${chat.title || name}" for everyone?`, lost: true, lines: chatDeleteConsequences(chat.count) };

  let s;
  try {
    s = await savedState(ns, path, reading);
  } catch {
    return { lost: true, lines: [gone, 'mdnest could not check the version history, so take it that the note cannot be brought back.'] };
  }
  // A chat the chat service did not answer for (chat is switched off).
  if (isChatDoc(s.text)) {
    return { lost: true, copy: s.text, lines: [gone, 'It is a chat, and a deleted chat cannot be brought back here.'] };
  }
  if (stuckHere(s, mine)) return { lost: true, copy: mine, lines: [gone, STUCK] };
  if (s.state === 'saved') {
    return { lines: [gone, 'You can bring it back: its text is in the version history. Right-click a folder and choose Deleted notes.'] };
  }
  if (s.state === 'older') {
    return { lines: [gone, `You can bring it back: right-click a folder and choose Deleted notes. That gives the version saved at ${when(s.last.unix_ts)}; the text it has now is an older one, in its History.`] };
  }
  // An empty note has no text to lose.
  if (!s.text.trim()) return { lines: [gone, 'It is empty.'] };
  if (s.state === 'none') return { lost: true, copy: s.text, lines: [gone, NO_HISTORY] };
  return {
    lost: true,
    copy: s.text,
    lines: [gone, s.last
      ? `Its latest text is not in the version history yet, so that text will be gone for good. Only the version saved at ${when(s.last.unix_ts)} can be brought back, from Deleted notes.`
      : 'It is not in the version history yet, so it cannot be brought back.'],
  };
}

function countIn(node, out = { notes: 0, pages: 0 }) {
  for (const c of node?.children || []) {
    if (c.type === 'folder') countIn(c, out);
    else if (/\.page\.md$/i.test(c.name)) out.pages += 1;
    else out.notes += 1;
  }
  return out;
}

export async function folderDeleteFacts(ns, path) {
  const name = path.split('/').pop();
  const { notes, pages } = countIn(nodeAt((await getTree(ns)).children, path));
  const inside = [notes && plural(notes, 'note'), pages && plural(pages, 'HTML page')].filter(Boolean).join(' and ');
  const lines = [inside
    ? `The folder "${name}" and everything in it will be deleted: ${inside}, and any images or other files.`
    : `The folder "${name}" will be deleted. It has no notes in it.`];
  let lost = pages > 0;
  let unsaved;
  try {
    unsaved = await getUnsaved(ns, path);
  } catch {
    return { lost: true, lines: [...lines, 'mdnest could not check the version history, so take it that nothing here can be brought back.'] };
  }
  if (!unsaved) {
    lost = true;
    lines.push('This workspace has no version history, so nothing in it can be brought back.');
  } else if (unsaved.count > 0) {
    lost = true;
    const names = unsaved.paths.slice(0, 5).map((p) => p.slice(path.length).replace(/^\//, ''));
    const more = unsaved.count - names.length;
    lines.push(`${plural(unsaved.count, 'file has', 'files have')} text that is not in the version history yet, and that text will be gone for good: ${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`);
    if (notes) lines.push('The other notes can be brought back one by one from Deleted notes, except chats.');
  } else if (notes) {
    lines.push('Its notes can be brought back one by one: right-click a folder and choose Deleted notes. Chats cannot.');
  }
  if (pages) lines.push(`${plural(pages, 'HTML page is', 'HTML pages are')} deleted for good.`);
  return { lines, lost };
}

// Restoring an older version writes over the current text.
export async function restoreFacts(ns, path, { others = [], mine = null } = {}) {
  const lines = [];
  if (others.length) {
    lines.push(`${others.join(', ')} ${others.length === 1 ? 'has' : 'have'} this note open. It changes for everyone.`);
  }
  const s = await savedState(ns, path);
  if (stuckHere(s, mine)) return { etag: s.etag, lost: true, copy: mine, lines: [...lines, STUCK] };
  if (s.state === 'saved' || s.state === 'older') {
    return { etag: s.etag, lines: [...lines, 'The text the note has now is in the version history too, so you can go back to it from here.'] };
  }
  if (!s.text.trim()) return { etag: s.etag, lines: [...lines, 'The note is empty now, so no text is lost.'] };
  return {
    etag: s.etag,
    lost: true,
    copy: s.text,
    lines: [...lines, 'The text the note has now is not in the version history yet. Restoring writes over it, and that text will be gone for good.'],
  };
}
