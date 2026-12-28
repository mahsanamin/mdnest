import { useEffect, useRef } from 'react';

// Close an open menu on a press outside `ref` or on Escape.
export function useDismiss(open, ref, close) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) latest.current(); };
    const onKey = (e) => { if (e.key === 'Escape') latest.current(); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, ref]);
}
