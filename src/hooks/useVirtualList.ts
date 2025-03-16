import { useCallback, useEffect, useState } from 'react';

/** Fixed row height windowing. Attach `ref` to the scrolling container, render rows [start, end) between two spacer divs. */
export function useVirtualList(count: number, rowH: number, overscan = 10) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState({ top: 0, h: 600 });
  useEffect(() => {
    if (!el) return;
    const read = () => {
      const top = Math.floor(el.scrollTop / rowH) * rowH;                  // re-render per row boundary, not per scroll event
      setView((v) => (v.top === top && v.h === el.clientHeight ? v : { top, h: el.clientHeight }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    el.addEventListener('scroll', read, { passive: true });
    return () => { ro.disconnect(); el.removeEventListener('scroll', read); };
  }, [el, rowH]);
  const start = Math.max(0, Math.floor(view.top / rowH) - overscan);
  const end = Math.min(count, Math.ceil((view.top + view.h) / rowH) + overscan);
  const scrollToIndex = useCallback((i: number) => {
    if (!el) return;
    const top = i * rowH;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowH > el.scrollTop + el.clientHeight) el.scrollTop = top + rowH - el.clientHeight;
  }, [el, rowH]);
  return { ref: setEl, start, end, padTop: start * rowH, padBottom: Math.max(0, (count - end) * rowH), scrollToIndex };
}
