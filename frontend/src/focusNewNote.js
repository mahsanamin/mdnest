// Put the cursor in the editor of a note that was just created, so typing
// works at once. The editor is not there yet when the note opens: the Live
// editor loads on demand, and both may be mounted again while the note
// settles. So this waits for one that can be typed in, focuses it, and stays
// until it has kept the focus for a moment. It gives up as soon as the person
// clicks or focuses something else.
const EDITOR = '.editor-textarea, .live-editor-wrapper .ProseMirror';

export function focusNewNote(getWrapper, { every = 50, settle = 1000, giveUp = 10000 } = {}) {
  const started = Date.now();
  let heldSince = 0;
  const stop = () => { clearInterval(timer); document.removeEventListener('pointerdown', stop, true); };
  const step = () => {
    const now = Date.now();
    const active = document.activeElement;
    const el = getWrapper()?.querySelector(EDITOR);
    if (now - started > giveUp || (active && active !== document.body && !el?.contains(active))) { stop(); return; }
    if (!el || el.readOnly || el.contentEditable === 'false') return;
    if (!el.contains(active)) { el.focus(); heldSince = now; return; }
    if (!heldSince) heldSince = now;
    if (now - heldSince > settle) stop();
  };
  const timer = setInterval(step, every);
  document.addEventListener('pointerdown', stop, true);
  return stop;
}
