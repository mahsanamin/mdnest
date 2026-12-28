// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import App from '../App.jsx';
import { readPassage } from '../components/NoteActions.jsx';

vi.mock('../components/LiveEditorCrepe.jsx', () => ({ default: () => null }));
const openers = [];
vi.mock('../components/ChatView.jsx', () => ({
  default: ({ listOnly, roomOnly, onSelectChat, onOpenNote, quote }) => listOnly
    ? <button id="choose" onClick={() => onSelectChat({ ns: 'notes', path: 'team.md' })}>{quote?.text}</button>
    : roomOnly ? <div id="room" ref={() => { openers.push(onOpenNote); }}>
      <button id="denied" onClick={() => onOpenNote('notes', 'locked.md')}>Locked</button>
      <button id="link" onClick={() => onOpenNote('notes', 'next.md')}>Next</button>
    </div> : null,
}));

let root, host, calls;
const find = selector => host.querySelector(selector);
const click = async selector => act(async () => { find(selector).click(); });
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  calls = [];
  localStorage.clear();
  localStorage.setItem('mdnest_token', 'test');
  history.replaceState(null, '', '/?notesFirst=1#notes/start.md');
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function start(config) {
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const { pathname, searchParams } = new URL(url, location.href);
    const path = searchParams.get('path');
    if (pathname === '/api/note') {
      calls.push([options.method || 'GET', path]);
      if (options.method === 'PUT') return Response.json({});
      return new Response(path, { status: path === 'locked.md' ? 404 : 200 });
    }
    return Response.json({
      '/api/config': { authMode: 'single', ...config },
      '/api/namespaces': ['notes'], '/api/tree': [{ type: 'file', path: 'start.md', name: 'start.md' }],
    }[pathname] || []);
  }));
  await act(async () => { root.render(<App />); });
}
it.each([{ chat: false, notesFirst: true }, { chat: true, notesFirst: false }])('requires both server switches %o', async config => {
  await start(config);
  expect(find('.editor-mode-toggle')).toBeTruthy();
  expect(find('.nf-tabs')).toBeNull();
});
it('is on by default once the server enables it, and a person can switch back for their browser', async () => {
  history.replaceState(null, '', '/#notes/start.md');
  await start({ chat: true, notesFirst: true });
  expect(find('[data-testid="nf-files"]').getAttribute('aria-pressed')).toBe('true');
  await click('.toolbar-more-btn');
  await click('.toolbar-more-settings');
  await click('.settings-tabs button');
  expect(find('[data-testid="nf-setting"]').checked).toBe(true);
  await click('[data-testid="nf-setting"]');
  expect(find('.nf-tabs')).toBeNull();
  expect(localStorage.getItem('mdnest_notes_first:null')).toBe('0');
  await click('[data-testid="nf-setting"]');
  expect(find('[data-testid="nf-files"]').getAttribute('aria-pressed')).toBe('true');
});
it('keeps the classic layout for a browser that chose it, and for one visit with ?notesFirst=0', async () => {
  localStorage.setItem('mdnest_notes_first:null', '0');
  history.replaceState(null, '', '/#notes/start.md');
  await start({ chat: true, notesFirst: true });
  expect(find('.nf-tabs')).toBeNull();
  act(() => root.unmount());
  root = createRoot(host);
  localStorage.removeItem('mdnest_notes_first:null');
  history.replaceState(null, '', '/?notesFirst=0#notes/start.md');
  await start({ chat: true, notesFirst: true });
  expect(find('.nf-tabs')).toBeNull();
});
it('keeps one editor and one room on denied links and flushes before leaving', async () => {
  await start({ chat: true, notesFirst: true });
  await click('[data-testid="nf-mode"] button:nth-child(2)');
  const editor = find('.editor-textarea');
  await click('[data-testid="nf-chats"]');
  await click('#choose');
  const room = find('#room');
  await click('[data-testid="nf-files"]');
  expect(find('.editor-textarea')).toBe(editor);
  await click('#denied');
  expect(find('#room')).toBe(room);
  expect(editor.value).toBe('start.md');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, 'my edit');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('#link');
  expect(calls.slice(-2)).toEqual([['PUT', 'start.md'], ['GET', 'next.md']]);
  expect(find('.editor-textarea').value).toBe('next.md');
  expect(find('#room')).toBe(room);
});
// The chat's message list is memoized on onOpenNote. A new function on every
// App render made each keystroke in the note re-render every chat message.
it('hands the room the same note opener while the note is edited', async () => {
  await start({ chat: true, notesFirst: true });
  await click('[data-testid="nf-mode"] button:nth-child(2)');
  const editor = find('.editor-textarea');
  await click('[data-testid="nf-chats"]');
  await click('#choose');
  await click('[data-testid="nf-files"]');
  openers.length = 0;
  for (const text of ['a', 'ab', 'abc']) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, text);
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  expect(openers.length).toBeGreaterThan(1);
  expect(new Set(openers).size).toBe(1);
  // Still the current behavior behind the stable function.
  await click('#link');
  expect(find('.editor-textarea').value).toBe('next.md');
});
it('offers only Discuss without agents or comments and passes the exact selection to the list', async () => {
  await start({ chat: true, notesFirst: true });
  await click('[data-testid="nf-mode"] button:nth-child(2)');
  const editor = find('.editor-textarea');
  await act(async () => {
    editor.focus();
    editor.setSelectionRange(1, 5);
    editor.dispatchEvent(new Event('select', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 200));
  });
  expect(find('.nf-actions').textContent).toBe('Discuss');
  await click('[data-testid="nf-selection-discuss"]');
  expect(find('#choose').textContent).toBe('tart');
  expect(find('#room')).toBeNull();
});
it('returns from a linked note to the same room on a phone', async () => {
  vi.stubGlobal('innerWidth', 390);
  await start({ chat: true, notesFirst: true });
  await click('[data-testid="toolbar-chats"]');
  await click('#choose');
  await click('#link');
  expect(find('#room')).toBeNull();
  await click('.nf-back');
  expect(find('.nf-full #room')).toBeTruthy();
});
it('captures exact text and repeated occurrence in Basic, excluding other inputs', () => {
  const input = document.createElement('textarea');
  input.className = 'editor-textarea';
  host.append(input);
  input.value = '# Heading\nsame same ';
  input.setSelectionRange(15, 20);
  expect(readPassage(host, input)).toMatchObject({ heading: 'Heading', selection: 'same ', rangeStart: 15, rangeEnd: 20 });
  expect(readPassage(document.createElement('div'), input)).toBeNull();
});

it('offers Live, Basic and Preview only while a note is open (T-258)', async () => {
  history.replaceState(null, '', '/?notesFirst=1#notes/');
  await start({ chat: true, notesFirst: true });
  expect(find('.toolbar-path-none')).toBeTruthy();
  expect(find('[data-testid="nf-mode"], [data-testid="nf-mode-select"]')).toBeNull();
  await act(async () => { location.hash = '#notes/start.md'; window.dispatchEvent(new Event('hashchange')); });
  expect([...find('[data-testid="nf-mode"]').children].map(b => b.textContent)).toEqual(['Live', 'Basic', 'Preview']);
});
