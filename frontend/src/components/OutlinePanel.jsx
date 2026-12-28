import { useEffect, useRef, useState } from 'react';
import { activeIndex, outlineContent, scanOutline } from '../outline.js';

// The Outline tab of the side panel: the open note's headings, each a button
// that scrolls to it, with the section being read highlighted. It reads the
// headings the note already shows (Live editor or Preview), so it follows
// edits as they happen and never touches the note.
//
// getContainer: the split view holding both panes. Every change under it
// (typing, a re-render, a pane switch) re-reads the outline, a little later.
// getScroller: the pane to read and follow (outline.js outlineScroller).
// onPick: called after a heading was picked (a phone closes the drawer).
function OutlinePanel({ getContainer, getScroller, refreshKey, onPick }) {
  const [items, setItems] = useState([]);
  const [active, setActive] = useState(-1);
  const [hasPane, setHasPane] = useState(true);
  const itemsRef = useRef([]);
  const scrollerRef = useRef(null);
  const listRef = useRef(null);

  useEffect(() => {
    let scroller = null;
    let observer = null;
    let timer = 0;
    let frame = 0;
    let retry = 0;
    let attempts = 0;
    const measure = () => {
      frame = 0;
      if (!scroller) { setActive(-1); return; }
      const top = scroller.getBoundingClientRect().top;
      const tops = itemsRef.current.map((it) => it.el.getBoundingClientRect().top - top);
      const max = scroller.scrollHeight - scroller.clientHeight;
      setActive(activeIndex(tops, {
        atStart: scroller.scrollTop <= 1,
        atEnd: max > 1 && scroller.scrollTop >= max - 2,
      }));
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const scan = () => {
      timer = 0;
      const next = getScroller();
      if (next !== scroller) {
        scroller?.removeEventListener('scroll', onScroll);
        scroller = next;
        scrollerRef.current = next;
        scroller?.addEventListener('scroll', onScroll, { passive: true });
      }
      setHasPane(!!scroller);
      const list = scanOutline(outlineContent(scroller));
      itemsRef.current = list;
      setItems(list.map(({ text, level, indent }) => ({ text, level, indent })));
      measure();
    };
    const attach = () => {
      const container = getContainer();
      // The note's panes mount a moment after the note opens.
      if (!container) {
        if (attempts++ < 20) retry = setTimeout(attach, 150);
        return;
      }
      scan();
      observer = new MutationObserver(() => { if (!timer) timer = setTimeout(scan, 200); });
      observer.observe(container, { childList: true, subtree: true, characterData: true });
    };
    attach();
    return () => {
      clearTimeout(retry);
      clearTimeout(timer);
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      scroller?.removeEventListener('scroll', onScroll);
    };
  }, [getContainer, getScroller, refreshKey]);

  // Keep the highlighted entry in sight in a long outline.
  useEffect(() => {
    const el = listRef.current?.querySelector('.outline-item.active');
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);

  const go = (i) => {
    const it = itemsRef.current[i];
    if (!it?.el?.isConnected) return;
    it.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    setActive(i);
    onPick?.();
  };

  if (!hasPane) {
    return <div className="outline-empty" data-testid="outline-panel">The outline lists the headings shown in Preview and in the Live editor.</div>;
  }
  if (items.length === 0) {
    return <div className="outline-empty" data-testid="outline-panel">No headings in this note.</div>;
  }
  return (
    <nav className="outline-panel" aria-label="Outline" data-testid="outline-panel">
      <ul ref={listRef}>
        {items.map((it, i) => (
          <li key={i}>
            <button
              type="button"
              className={`outline-item outline-h${it.level}${i === active ? ' active' : ''}`}
              style={{ paddingLeft: 8 + it.indent * 14 }}
              aria-current={i === active ? 'location' : undefined}
              title={it.text}
              onClick={() => go(i)}
            >
              {it.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export default OutlinePanel;
