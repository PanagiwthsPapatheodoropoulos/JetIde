import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { LANE_VARS, LANE_W, ROW_H, Row } from './gitGraph';

export const GraphCell: React.FC<{ row: Row; hash: string; lanes: number }> = ({ row, hash, lanes }) => {
  const x = (i: number) => 10 + i * LANE_W;
  const col = (i: number) => ({ stroke: `rgb(var(${LANE_VARS[i % LANE_VARS.length]}))` });
  const mid = ROW_H / 2;
  const els: React.ReactNode[] = [];

  // Top half: lines coming into this row from previous row
  row.before.forEach((h, i) => {
    if (!h) return;
    const stroke = col(i);
    if (i === row.lane) {
      els.push(<line key={`b${i}`} x1={x(i)} y1={0} x2={x(i)} y2={mid} style={stroke} strokeWidth={1.8} />);
    } else if (h === hash) {
      // Merging into this commit from another lane -> smooth cubic bezier curve
      const x1 = x(i), y1 = 0;
      const x2 = x(row.lane), y2 = mid;
      els.push(
        <path
          key={`bm${i}`}
          d={`M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`}
          fill="none"
          style={stroke}
          strokeWidth={1.8}
        />
      );
    } else {
      // Unrelated branch passing through vertically
      els.push(<line key={`bp${i}`} x1={x(i)} y1={0} x2={x(i)} y2={ROW_H} style={stroke} strokeWidth={1.8} />);
    }
  });

  // Bottom half: lines going from this commit to parent lanes in next row
  row.parentLanes.forEach((t, k) => {
    const stroke = col(t);
    const x1 = x(row.lane), y1 = mid;
    const x2 = x(t), y2 = ROW_H;
    if (x1 === x2) {
      els.push(<line key={`p${k}`} x1={x1} y1={y1} x2={x2} y2={y2} style={stroke} strokeWidth={1.8} />);
    } else {
      els.push(
        <path
          key={`p${k}`}
          d={`M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`}
          fill="none"
          style={stroke}
          strokeWidth={1.8}
        />
      );
    }
  });

  const svgW = Math.max(LANE_W + 14, lanes * LANE_W + 12);

  return (
    <svg width={svgW} height={ROW_H} className="shrink-0" strokeLinecap="round">
      {els}
      <circle
        cx={x(row.lane)}
        cy={mid}
        r={3.8}
        style={{ fill: `rgb(var(${LANE_VARS[row.lane % LANE_VARS.length]}))` }}
        stroke="rgb(var(--jb-bg))"
        strokeWidth={1.2}
      />
    </svg>
  );
};

export const Dropdown: React.FC<{ label: string; active?: boolean; children: (close: () => void) => React.ReactNode }> = ({ label, active, children }) => {
  const [pos, setPos] = useState<{ x: number; y: number; up: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!pos) return;
    const off = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest('[data-gl-menu]') && !btn.current?.contains(e.target as Node)) setPos(null);
    };
    document.addEventListener('mousedown', off);
    return () => document.removeEventListener('mousedown', off);
  }, [pos]);
  return (
    <>
      <button
        ref={btn}
        onClick={() => {
          const r = btn.current!.getBoundingClientRect();
          setPos((p) => (p ? null : { x: r.left, y: r.bottom, up: r.bottom > window.innerHeight / 2 }));
        }}
        className={`flex items-center gap-1 px-2 py-0.5 rounded text-[12px] hover:bg-jb-hover max-w-[150px] ${active ? 'text-jb-blue' : 'text-jb-textMuted'}`}
      >
        <span className="truncate">{label}</span><ChevronDown className="w-3 h-3 shrink-0" />
      </button>
      {pos && (
        <div
          data-gl-menu
          style={{ position: 'fixed', left: pos.x, ...(pos.up ? { bottom: window.innerHeight - btn.current!.getBoundingClientRect().top + 2 } : { top: pos.y + 2 }) }}
          className="z-[300] min-w-[180px] max-w-[320px] max-h-64 overflow-y-auto bg-jb-menu border border-jb-border rounded shadow-2xl py-1 text-[12px]"
        >
          {children(() => setPos(null))}
        </div>
      )}
    </>
  );
};

export const Opt: React.FC<{ on: () => void; active?: boolean; children: React.ReactNode }> = ({ on, active, children }) => (
  <div onClick={on} className={`px-3 py-1 cursor-pointer truncate ${active ? 'bg-jb-active text-white' : 'hover:bg-jb-selection hover:text-white'}`}>{children}</div>
);
