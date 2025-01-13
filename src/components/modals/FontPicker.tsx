import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { listFonts } from '../../utils/fonts';

const primary = (family: string) => family.split(',')[0].replace(/['"]/g, '').trim();
const FALLBACK = ', Consolas, monospace';

export const FontPicker: React.FC<{ family: string; size: string; onFamily: (v: string) => void; onSize: (v: string) => void }> = ({ family, size, onFamily, onSize }) => {
  const [fonts, setFonts] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { void listFonts().then(setFonts); }, []);
  useEffect(() => {
    if (!open) return;
    const d = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', d);
    return () => document.removeEventListener('mousedown', d);
  }, [open]);

  const shown = useMemo(() => fonts.filter((f) => f.toLowerCase().includes(q.toLowerCase())), [fonts, q]);
  const n = Math.min(40, Math.max(8, parseFloat(size) || 13.5));
  const set = (v: number) => onSize(String(Math.min(40, Math.max(8, Math.round(v * 2) / 2))));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <div className="relative" ref={box}>
          <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Font Family</label>
          <button onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white text-[13px] hover:border-jb-blue" style={{ fontFamily: family }}>
            <span className="truncate">{primary(family)}</span><ChevronDown className="w-3.5 h-3.5 text-jb-textDim shrink-0" />
          </button>
          {open && (
            <div className="absolute z-50 mt-1 w-full bg-jb-menu border border-jb-border rounded shadow-2xl">
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search fonts…" className="w-full bg-jb-bg border-b border-jb-border px-3 py-1.5 text-[12px] text-white outline-none" />
              <div className="max-h-64 overflow-y-auto py-1">
                {shown.map((f) => (
                  <div key={f} onClick={() => { onFamily(`'${f}'${FALLBACK}`); setOpen(false); }} style={{ fontFamily: `'${f}', monospace` }}
                    className={`px-3 py-1 cursor-pointer text-[13px] ${primary(family) === f ? 'bg-jb-active text-white' : 'hover:bg-jb-selection hover:text-white'}`}>{f}</div>
                ))}
                {shown.length === 0 && <div className="px-3 py-2 text-jb-textDim text-[12px]">No matching fonts</div>}
              </div>
            </div>
          )}
        </div>
        <div>
          <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Font Size</label>
          <div className="flex items-center gap-2">
            <button onClick={() => set(n - 0.5)} className="p-1.5 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover"><Minus className="w-3.5 h-3.5" /></button>
            <input type="number" step={0.5} min={8} max={40} value={size} onChange={(e) => onSize(e.target.value)} className="w-16 text-center bg-jb-bg border border-jb-border rounded px-2 py-1.5 text-white outline-none focus:border-jb-blue" />
            <button onClick={() => set(n + 0.5)} className="p-1.5 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover"><Plus className="w-3.5 h-3.5" /></button>
            <span className="text-jb-textDim text-[12px]">px</span>
          </div>
          <input type="range" min={8} max={32} step={0.5} value={n} onChange={(e) => onSize(e.target.value)} className="w-full mt-2 accent-jb-blue" />
        </div>
      </div>
      <div>
        <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Preview</label>
        <pre className="bg-jb-bg border border-jb-border rounded p-3 overflow-x-auto text-jb-text" style={{ fontFamily: family, fontSize: `${n}px`, lineHeight: 1.6 }}>{`public static void main(String[] args) {\n    System.out.println("Hello, JetIDE! 0O1lI {}[]() => !=");\n}`}</pre>
      </div>
    </div>
  );
};
