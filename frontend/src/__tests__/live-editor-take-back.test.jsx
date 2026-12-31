// @vitest-environment jsdom
//
// The real Live editor, with the app's copy kept in step as App.jsx keeps it:
// an edit that takes the text back to what an earlier copy held is still an edit.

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

async function open(content, { settle = 400 } = {}) {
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
  await wait(settle);
  return app;
}

const act_ = (app, edit) => act(async () => edit(app.view()));
const remove = (words) => (view) => {
  let at = -1;
  view.state.doc.descendants((node, pos) => { if (at < 0 && node.isText && node.text.includes(words)) at = pos + node.text.indexOf(words); });
  view.dispatch(view.state.tr.delete(at, at + words.length));
};
const add = (words) => (view) => view.dispatch(view.state.tr.insertText(words, view.state.doc.child(0).nodeSize - 1));
// The editor reports, and the app hands the new text back.
const report = async (app) => { await wait(500); if (app.saved.length) await app.show(app.saved.at(-1)); };

describe('taking an edit back', () => {
  it.each([
    ['plain text', 'hello\n'],
    ['a note with front matter', '---\nk: 1\n---\nhello\n'],
  ])('saves the deletion of a saved letter in %s', async (_, content) => {
    const app = await open(content);
    await act_(app, add('a'));
    await report(app);
    await act_(app, remove('a'));
    await report(app);
    expect(app.saved.at(-1)).toBe(content);
    expect(app.saved).toHaveLength(2);
  });

  it('saves a second round of the same edit', async () => {
    const app = await open('hello\n');
    for (let i = 0; i < 2; i += 1) {
      await act_(app, add('a'));
      await report(app);
      await act_(app, remove('a'));
      await report(app);
    }
    expect(app.saved).toEqual(['helloa\n', 'hello\n', 'helloa\n', 'hello\n']);
  });

  it('still reports nothing for the text the app itself put in', async () => {
    const app = await open('hello\n');
    await act_(app, add('a'));
    await report(app);
    await app.show('- restored\n');
    await wait(500);
    expect(app.saved).toEqual(['helloa\n']);
  });
});
