// Text that is not in its file yet, per note, and what is done about it.
//
// Every edit on the normal save path is recorded here with the version it was
// made on (base, etag) and forgotten once the server has it. So whatever
// takes the note off the screen (another note, another workspace, a link),
// the text is still here, and is saved from here. In memory only.
//
// A save that failed for a reason that passes (no network, a timeout, a 5xx)
// is tried again, 2 s later, then 4 s, up to every 30 s, and at once when the
// browser says the network is back. A save the server REFUSED (403: no longer
// allowed, 404: the note is gone) is never sent again: the note is `stuck`,
// and the app offers the person the text. PUT never re-creates a missing note,
// so a retry cannot bring a deleted or renamed one back.
//
// Every save carries the version it was made on. If someone saved a newer one
// meanwhile (409), both are merged by the same three-way merge the open note
// uses (sharedText.mergeThreeWay), which keeps both versions of a line that
// both changed.

const RETRY_MIN = 2000;
const RETRY_MAX = 30000;
const MERGE_TRIES = 3;

// Whether a failed save can go through later as it is.
export function canRetry(e) {
  const s = e && e.status;
  return !s || s >= 500 || s === 408 || s === 429;
}

export function retryDelay(tries) {
  return Math.min(RETRY_MAX, RETRY_MIN * 2 ** tries);
}

const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);

export class UnsavedNotes {
  // saveNote, getNote: the api. loadMerge(): resolves to mergeThreeWay.
  // isOpen(ns, path): the note is on screen, so the editor's own save path
  // writes it. retryOpen(): run that path now. savesDone(): resolves when the
  // saves already on their way are over. onChange(): what view() says may
  // have changed. onConflict(note): both sides changed the same line.
  constructor({ saveNote, getNote, loadMerge, isOpen, retryOpen, savesDone, onChange, onConflict }) {
    Object.assign(this, { saveNote, getNote, loadMerge, isOpen, retryOpen, savesDone, onChange, onConflict });
    this.notes = new Map();
    this.sending = new Map();
    this.refused = new Set();
    this.tries = 0;
    this.timer = null;
  }

  get(ns, path) { return this.notes.get(`${ns}\n${path}`) || null; }

  all() { return [...this.notes.values()]; }

  get size() { return this.notes.size; }

  // The text of a note as it is now, and the version it was made on. `room`:
  // the text also went to the note's shared room, whose saver writes it.
  put(ns, path, { base, etag, text, room = false }) {
    const before = this.get(ns, path);
    this.notes.set(`${ns}\n${path}`, {
      ns, path, base, etag, text, room, failed: !!before?.failed, stuck: before?.stuck || (this.refused.has(`${ns}\n${path}`) ? 403 : null),
    });
  }

  // This person may not write the note any more: send nothing for it from
  // here on, also not what is only handed over afterwards. Its text, if any,
  // is offered. Opening the note again (access came back) ends this.
  refuse(ns, path) {
    this.refused.add(`${ns}\n${path}`);
    const note = this.get(ns, path);
    if (note) { note.failed = true; note.stuck = 403; }
    this.onChange();
  }

  // Notes put aside before the page went away (signInEnd.js).
  restore(notes) {
    for (const n of notes) this.notes.set(`${n.ns}\n${n.path}`, { ...n, room: false, failed: true, stuck: n.stuck || null });
  }

  // The note answers again after a "not found". With the version this text was
  // made on: send it after all. Any other version may be another note: the text
  // is only offered, as changed (409) and no longer as gone.
  back(ns, path, etag) {
    const note = this.get(ns, path);
    if (note?.stuck !== 404 && note?.stuck !== 409) return;
    const same = note.etag === etag;
    if (!same && note.stuck === 409) return;
    note.stuck = same ? null : 409;
    this.onChange();
    if (same) this.retry();
  }

  // `sent` is on the server now, as part of `saved`.
  settle(ns, path, sent, saved, etag) {
    const note = this.get(ns, path);
    this.tries = 0;
    if (!note) return;
    if (note.text === sent) {
      this.notes.delete(`${ns}\n${path}`);
    } else {
      // Typed on since. That text is on top of what was just saved, unless
      // the save merged something in that it does not have.
      note.failed = false;
      if (saved === sent) { note.base = saved; note.etag = etag; }
    }
    this.onChange();
  }

  // Forget a note, or everything in a folder: it was saved another way,
  // deleted by this person, or given up on purpose.
  drop(ns, path) {
    for (const [key, n] of this.notes) if (n.ns === ns && inside(n.path, path)) this.notes.delete(key);
    this.onChange();
  }

  // The note (or the folder it is in) has a new place, and so has its text.
  move(ns, from, toNs, to) {
    for (const [key, n] of [...this.notes]) {
      if (n.ns !== ns || !inside(n.path, from)) continue;
      this.notes.delete(key);
      const path = to + n.path.slice(from.length);
      this.notes.set(`${toNs}\n${path}`, { ...n, ns: toNs, path, stuck: null });
      this.schedule();
    }
    this.onChange();
  }

  // A save is taking long: say so, without another attempt beside it.
  late(ns, path) {
    const note = this.get(ns, path);
    if (note && !note.failed) { note.failed = true; this.onChange(); }
  }

  failed(ns, path, e) {
    const note = this.get(ns, path);
    if (!note) return;
    note.failed = true;
    note.room = false; // the room may not have got it either
    // 401: the sign-in ended, and the text goes on after the next one
    // (signInEnd.js).
    if (e?.status === 409 || canRetry(e)) this.schedule();
    else if (e.status !== 401) note.stuck = e.status;
    this.onChange();
  }

  schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => this.retry(), retryDelay(this.tries));
    this.tries += 1;
  }

  retry() {
    clearTimeout(this.timer);
    this.timer = null;
    this.retryOpen();
    this.deliverLeft();
  }

  // The network is back.
  retryNow() {
    this.tries = 0;
    if (this.size) this.retry();
  }

  // Save the notes that are not on screen any more.
  deliverLeft() {
    for (const n of this.all()) if (!n.stuck && !this.isOpen(n.ns, n.path)) this.deliver(n.ns, n.path);
  }

  // Save one of them now. Resolves when the attempt is over, whatever came of
  // it, so a note can be opened again after it.
  deliver(ns, path) {
    const key = `${ns}\n${path}`;
    if (!this.sending.has(key)) {
      this.sending.set(key, this._deliver(ns, path).finally(() => this.sending.delete(key)));
    }
    return this.sending.get(key);
  }

  async _deliver(ns, path) {
    await this.savesDone();
    const note = this.get(ns, path);
    if (!note || note.stuck || this.isOpen(ns, path)) return;
    const { text: sent, room } = note;
    let { base, etag, text } = note;
    let conflicts = 0;
    try {
      for (let i = 0; ; i += 1) {
        try {
          const r = await this.saveNote(ns, path, text, etag);
          this.settle(ns, path, sent, text, r.etag);
          break;
        } catch (e) {
          if (e.status !== 409) throw e;
          const now = room ? null : await this.getNote(ns, path);
          // The room's saver wrote first, with this text in it; or an earlier
          // attempt did arrive and only its answer was lost.
          if (!now || now.text === text) { this.settle(ns, path, sent, text, now?.etag); break; }
          if (i === MERGE_TRIES) throw e;
          const report = {};
          text = (await this.loadMerge())(base, text, now.text, report);
          conflicts += report.conflicts || 0;
          ({ text: base, etag } = now);
        }
      }
      if (conflicts) this.onConflict(note);
    } catch (e) {
      this.failed(ns, path, e);
    }
  }

  // The note is being opened and the server holds `text`: what to show, which
  // is that text with whatever is still unsaved put back into it.
  async reopen(ns, path, text, etag) {
    this.refused.delete(`${ns}\n${path}`);
    const note = this.get(ns, path);
    if (!note) return text;
    const report = {};
    const shown = note.text === text ? text : (await this.loadMerge())(note.base, note.text, text, report);
    if (shown === text) this.drop(ns, path);
    else {
      Object.assign(note, { base: text, etag, text: shown, stuck: null, room: false });
      if (report.conflicts) this.onConflict(note);
      this.onChange();
    }
    return shown;
  }

  // What the screen says, with (ns, path) open. `room`: the open note's
  // shared room has text that is not saved.
  view(ns, path, room = false, goneShown = false) {
    const open = this.get(ns, path);
    const left = this.all().filter((n) => n !== open && n.failed && !n.stuck);
    let label = null;
    if (open?.stuck) label = 'Not saved';
    else if (room || open?.failed) label = 'Not saved, trying again';
    else if (left.length === 1) label = `${left[0].path.split('/').pop()} is not saved, trying again`;
    else if (left.length > 1) label = `${left.length} notes are not saved, trying again`;
    // A note that is gone while still open has its own notice. Without that
    // notice on screen, the text is offered here: it is never out of reach.
    const stuck = this.all().find((n) => n.stuck && !(goneShown && n === open && n.stuck === 404)) || null;
    return { label, stuck };
  }
}

// Why a stuck note's text cannot be saved, for the sentence that offers it.
export function stuckReason(status) {
  if (status === 403) return 'you can no longer change this note';
  if (status === 404) return 'the note was moved or deleted';
  if (status === 409) return 'the note changed while it could not be reached';
  if (status === 413) return 'the note is too large';
  return 'the server refused them';
}
