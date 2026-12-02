import React, { useEffect, useRef, useState } from 'react';

interface VirtualRowsProps<T> {
  items: T[];
  rowHeight: number;
  overscan?: number;
  threshold?: number;
  maxHeight?: number;
  className?: string;
  renderRow: (item: T, index: number) => React.ReactNode;
}

/**
 * Lightweight fixed-height list virtualizer.
 * For small lists (`items.length < threshold`), renders directly without an inner scroll container.
 */
export function VirtualRows<T>({
  items,
  rowHeight,
  overscan = 6,
  threshold = 60,
  maxHeight = 280,
  className = '',
  renderRow,
}: VirtualRowsProps<T>) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(maxHeight);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || items.length < threshold) return;
    setViewportH(el.clientHeight || maxHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect?.height;
      if (h && h > 0) setViewportH(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [items.length, threshold, maxHeight]);

  if (items.length < threshold) {
    return <div className={className}>{items.map((item, i) => renderRow(item, i))}</div>;
  }

  const totalH = items.length * rowHeight;
  const start = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const visibleCount = Math.ceil(viewportH / rowHeight) + overscan * 2;
  const end = Math.min(items.length, start + visibleCount);

  return (
    <div
      ref={hostRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      style={{ maxHeight, overflowY: 'auto', position: 'relative' }}
      className={className}
    >
      <div style={{ height: totalH, position: 'relative' }}>
        <div style={{ transform: `translateY(${start * rowHeight}px)` }}>
          {items.slice(start, end).map((item, i) => renderRow(item, start + i))}
        </div>
      </div>
    </div>
  );
}
