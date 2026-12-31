// @vitest-environment jsdom
//
// The real Live editor: what it hands the app when the note is left (the
// flush), after the text on screen came from somewhere else.

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { EditorView } from '@milkdown/prose/view';
import LiveEditorCrepe from '../components/LiveEditorCrepe.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} };
  globalThis.IntersectionObserver ||= class { observe() {} unobserve() {} disconnect() {} };
  window.matchMedia ||= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  document.elementFromPoint ||= () => null;
  Range.prototype.getClientRects ||= () => [];
  Range.prototype.getBoundingClientRect ||= () => new DOMRect();
});

let root;
let host;
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const wait = (ms) => act(() => new Promise((done) => setTimeout(done, ms)));

async function open(content) {
  const app = { saved: [], flush: null, merge: null, editor: null };
  const props = {
    content,
    ns: 'space',
    currentPath: 'note.md',
    onChange: (text) => app.saved.push(text),
    registerFlush: (fn) => { app.flush = fn; },
    registerOutsideMerge: (fn) => { app.merge = fn; },
    onEditorReady: null,
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  app.show = (next) => act(async () => root.render(<LiveEditorCrepe {...props} content={next} />));
  const seenFirst = vi.spyOn(EditorView.prototype, 'update');
  const seen = vi.spyOn(EditorView.prototype, 'updateState');
  await app.show(content);
  for (let i = 0; i < 200 && !app.merge; i++) await wait(20);
  await wait(100);
  const view = [...seenFirst.mock.contexts, ...seen.mock.contexts].find((v) => host.contains(v.dom));
  if (!view) throw new Error('no editor view');
  seen.mockRestore();
  seenFirst.mockRestore();
  app.view = () => view;
  // The empty update that follows opening, as the comment highlighter sends.
  await act(async () => app.view().dispatch(app.view().state.tr));
  await wait(400);
  return app;
}

// Edits as a person makes them, then the note is left before any report.
async function leave(app, edit) {
  await act(async () => edit(app.view()));
  await act(async () => app.flush());
}
const remove = (words) => (view) => {
  let at = -1;
  view.state.doc.descendants((node, pos) => { if (at < 0 && node.isText && node.text.includes(words)) at = pos + node.text.indexOf(words); });
  view.dispatch(view.state.tr.delete(at, at + words.length));
};
const add = (words) => (view) => view.dispatch(view.state.tr.insertText(words, view.state.doc.child(0).nodeSize - 1));

describe('what leaving a note saves', () => {
  it.each([
    ['nothing was done, ending in a picture', 'first\n\n![some alt](pic.png)\n'],
    ['nothing was done, ending in a list', 'first\n\n- one\n- two\n'],
    ['nothing was done, ending in code', '- one\n\n```\ncode\n```\n'],
  ])('writes nothing when %s', async (_, content) => {
    const app = await open(content);
    await act(async () => app.flush());
    expect(app.saved).toEqual([]);
  });

  it('saves an edit back to the loaded text after an outside change', async () => {
    const app = await open('hello\n');
    await act(async () => app.merge('hello\n', 'hello world\n', () => 'hello world\n'));
    await act(async () => app.flush());
    expect(app.saved).toEqual([]);
    await leave(app, remove(' world'));
    expect(app.saved).toEqual(['hello\n']);
  });

  // Waiting lets the editor library's own report run first: it sees no change,
  // so leaving is what saves.
  it('saves it when the person waits before leaving', async () => {
    const app = await open('hello\n');
    await act(async () => app.merge('hello\n', 'hello world\n', () => 'hello world\n'));
    await act(async () => remove(' world')(app.view()));
    await wait(500);
    await act(async () => app.flush());
    expect(app.saved).toEqual(['hello\n']);
  });

  it('saves it after a restore from history', async () => {
    const app = await open('hello\n');
    await app.show('hello world\n');
    await act(async () => app.flush());
    expect(app.saved).toEqual([]);
    await leave(app, remove(' world'));
    expect(app.saved).toEqual(['hello\n']);
  });

  it('saves it after text was appended from outside and then removed', async () => {
    const app = await open('hello\n');
    await act(async () => app.merge('hello\n', 'hello\n\nappended\n', () => 'hello\n\nappended\n'));
    await wait(400);
    await leave(app, (view) => view.dispatch(view.state.tr.delete(view.state.doc.child(0).nodeSize, view.state.doc.content.size)));
    expect(app.saved.map((t) => t.trim())).toEqual(['hello']);
  });

  it('writes nothing over an outside change to a note written another way', async () => {
    const app = await open('- one\n\n![some alt](pic.png)\n');
    await act(async () => app.merge('- one\n\n![some alt](pic.png)\n', '- two\n\n![some alt](pic.png)\n', () => ''));
    await act(async () => app.view().dispatch(app.view().state.tr));
    await act(async () => app.flush());
    expect(app.saved).toEqual([]);
  });

  it('saves the person\'s own edit made before an outside change', async () => {
    const app = await open('hello\n\nsecond\n');
    await act(async () => add(' mine')(app.view()));
    await act(async () => app.merge('hello\n\nsecond\n', 'hello\n\nsecond theirs\n', () => ''));
    await leave(app, remove(' mine'));
    expect(app.saved.at(-1)).toBe('hello\n\nsecond theirs\n');
  });

  it('keeps an image\'s alt text in an edit', async () => {
    const app = await open('first\n\n![some alt](pic.png)\n');
    await leave(app, add(' word'));
    expect(app.saved).toEqual(['first word\n\n![some alt](pic.png)\n']);
  });
});
