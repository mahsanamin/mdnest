// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { activeIndex, outlineContent, outlineScroller, scanOutline } from '../outline.js';
import OutlinePanel from '../components/OutlinePanel.jsx';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const pane = (html, cls = 'preview-pane') => {
  const el = document.createElement('div');
  el.className = cls;
  el.innerHTML = html;
  return el;
};

describe('scanOutline', () => {
  it('nests by level, numbers repeated texts, skips empty headings and reads the visible text', () => {
    const root = pane(`
      <h1>Plan</h1><h3>Scope &amp; goals?</h3><h2>Steps</h2><h3>Done</h3>
      <h2><span class="heading-toggle">▾</span>Steps<button class="heading-copy">📋</button></h2>
      <h4> </h4><pre><code># not a heading</code></pre><h3>2.1 A/B – test</h3>`);
    expect(scanOutline(root).map(({ el, ...rest }) => rest)).toEqual([
      { text: 'Plan', level: 1, occurrence: 0, indent: 0 },
      { text: 'Scope & goals?', level: 3, occurrence: 0, indent: 1 },
      { text: 'Steps', level: 2, occurrence: 0, indent: 1 },
      { text: 'Done', level: 3, occurrence: 0, indent: 2 },
      { text: 'Steps', level: 2, occurrence: 1, indent: 1 },
      { text: '2.1 A/B – test', level: 3, occurrence: 0, indent: 2 },
    ]);
    expect(scanOutline(null)).toEqual([]);
  });
});

describe('activeIndex', () => {
  it('is the last heading that reached the top', () => {
    expect(activeIndex([-300, -20, 40, 400])).toBe(2);
    expect(activeIndex([-300, -20, 90, 400])).toBe(1);
  });
  it('is the first one at the very top, the last one at the very end, none without headings', () => {
    expect(activeIndex([120, 500], { atStart: true })).toBe(0);
    expect(activeIndex([120, 500])).toBe(-1);
    expect(activeIndex([-900, -400, 200], { atEnd: true })).toBe(2);
    expect(activeIndex([], { atStart: true })).toBe(-1);
  });
});

describe('outlineScroller', () => {
  const wrappers = (liveHtml, { hidden = false, preview = true } = {}) => {
    const editor = document.createElement('div');
    if (hidden) editor.style.display = 'none';
    if (liveHtml !== null) editor.append(pane(liveHtml, 'live-editor-wrapper'));
    const previewWrapper = preview ? document.createElement('div') : null;
    previewWrapper?.append(pane('<h1>Preview</h1>'));
    return [editor, previewWrapper];
  };
  it('follows the Live editor when it shows headings', () => {
    expect(outlineScroller(...wrappers('<h1>Live</h1>')).className).toBe('live-editor-wrapper');
    // The Crepe root is what scrolls in the real editor.
    expect(outlineScroller(...wrappers('<div class="live-editor-crepe-root"><div class="ProseMirror"><h1>Live</h1></div></div>')).className).toBe('live-editor-crepe-root');
  });
  it('falls back to Preview: Basic editor, a hidden editor, or a Live editor without headings', () => {
    expect(outlineScroller(...wrappers(null)).className).toBe('preview-pane');
    expect(outlineScroller(...wrappers('<h1>Live</h1>', { hidden: true })).className).toBe('preview-pane');
    expect(outlineScroller(...wrappers('<p>text</p>')).className).toBe('preview-pane');
    // Headings in the editor's menus are not the note's.
    expect(outlineScroller(...wrappers('<div class="ProseMirror"><p>x</p></div><div class="menu"><h6>Text</h6></div>')).className).toBe('preview-pane');
  });
  it('reads the Live editor document, not its menus', () => {
    const live = pane('<div class="ProseMirror"><h1>Note</h1></div><div class="menu"><h6>Text</h6></div>', 'live-editor-wrapper');
    expect(scanOutline(outlineContent(live)).map((i) => i.text)).toEqual(['Note']);
    expect(outlineContent(null)).toBeNull();
  });
  it('has nothing to follow in Basic alone', () => {
    expect(outlineScroller(...wrappers(null, { preview: false }))).toBeNull();
  });
});

describe('OutlinePanel', () => {
  let host, root, container, scroller;
  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    scroller = pane('<h1>Intro</h1><p>a</p><h2>Same</h2><p>b</p><h2>Same</h2><p>c</p>');
    container.append(scroller);
    document.body.append(container);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    container.remove();
    vi.useRealTimers();
  });
  const render = (getScroller = () => scroller) => act(async () => {
    root.render(<OutlinePanel getContainer={() => container} getScroller={getScroller} refreshKey="ns/a.md" />);
  });
  const entries = () => [...host.querySelectorAll('.outline-item')];

  it('lists the headings, indented by level, and a click scrolls to that very heading', async () => {
    await render();
    expect(entries().map((b) => b.textContent)).toEqual(['Intro', 'Same', 'Same']);
    expect(entries()[1].style.paddingLeft).toBe('22px');
    const second = scroller.querySelectorAll('h2')[1];
    second.scrollIntoView = vi.fn();
    scroller.querySelectorAll('h2')[0].scrollIntoView = vi.fn();
    await act(async () => entries()[2].click());
    expect(second.scrollIntoView).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
    expect(scroller.querySelectorAll('h2')[0].scrollIntoView).not.toHaveBeenCalled();
    expect(entries()[2].classList.contains('active')).toBe(true);
    expect(entries()[2].getAttribute('aria-current')).toBe('location');
  });

  it('follows edits to the note', async () => {
    await render();
    await act(async () => {
      scroller.insertAdjacentHTML('beforeend', '<h2>Added later</h2>');
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(entries().map((b) => b.textContent)).toEqual(['Intro', 'Same', 'Same', 'Added later']);
  });

  it('highlights the section being read as the pane scrolls', async () => {
    const tops = { Intro: -500, Same: -10 };
    const hs = scroller.querySelectorAll('h1, h2');
    hs[0].getBoundingClientRect = () => ({ top: tops.Intro });
    hs[1].getBoundingClientRect = () => ({ top: tops.Same });
    hs[2].getBoundingClientRect = () => ({ top: 600 });
    scroller.getBoundingClientRect = () => ({ top: 0 });
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000 });
    Object.defineProperty(scroller, 'clientHeight', { value: 500 });
    scroller.scrollTop = 400;
    await render();
    await act(async () => {
      scroller.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(entries().map((b) => b.classList.contains('active'))).toEqual([false, true, false]);
  });

  it('says why it is empty', async () => {
    scroller.innerHTML = '<p>no headings</p>';
    await render();
    expect(host.textContent).toBe('No headings in this note.');
    await render(() => null);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(host.textContent).toContain('Preview and in the Live editor');
  });
});
