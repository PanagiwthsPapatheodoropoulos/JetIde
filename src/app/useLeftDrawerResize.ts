import React, { useState } from 'react';

export function useLeftDrawerResize() {
  const [leftDrawerWidth, setLeftDrawerWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('jetide_left_drawer_width');
      if (saved) {
        const val = parseInt(saved, 10);
        if (!isNaN(val) && val >= 140) return val;
      }
    } catch {}
    return 280;
  });

  const isLeftDraggingRef = React.useRef(false);

  const startLeftResize = (e: React.MouseEvent) => {
    e.preventDefault();
    isLeftDraggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isLeftDraggingRef.current) return;
      const minWidth = 140;
      const maxWidth = Math.floor(window.innerWidth * 0.75);
      const stripeWidth = document.querySelector('aside')?.getBoundingClientRect().width ?? 40;
      const newWidth = Math.max(minWidth, Math.min(maxWidth, moveEvent.clientX - stripeWidth));
      // NOTE: no manual window "resize" dispatch here. Monaco runs with
      // `automaticLayout: true` (ResizeObserver on the container), so dispatching a
      // resize event on every mousemove only forced extra layout work.
      setLeftDrawerWidth(newWidth);
    };

    const handleMouseUp = () => {
      isLeftDraggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      setLeftDrawerWidth((w) => {
        try {
          localStorage.setItem('jetide_left_drawer_width', String(w));
        } catch {}
        return w;
      });
      window.dispatchEvent(new Event('resize'));
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  return { leftDrawerWidth, startLeftResize };
}
