import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { Trash2, ArrowDownCircle, Copy, Pause, Play } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { androidCall, useAndroid } from '../../store/androidStore';
import { logcat, useLogcatVersion, type LogEntry } from '../../store/logcatStore';

const ROW = 18;
const ORDER: Record<string, number> = { V: 0, D: 1, I: 2, W: 3, E: 4, F: 5, A: 5 };
const COLOR: Record<string, string> = { V: 'text-jb-textDim', D: 'text-jb-blue', I: 'text-jb-green', W: 'text-jb-amber', E: 'text-jb-red', F: 'text-jb-purple', A: 'text-jb-purple' };
const fmt = (e: LogEntry) => `${e.t} ${e.pid}-${e.tid} ${e.level}/${e.tag}: ${e.msg}`;

export const LogcatView: React.FC = () => {
  const { notify } = useIDE();
  const a = useAndroid();
  const version = useLogcatVersion();
  const device = a.devices.find((d) => d.serial === a.selected && d.state === 'device');
  const serial = device?.serial ?? null;

  const [level, setLevel] = useState('V');
  const [tag, setTag] = useState('');
  const [search, setSearch] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [pkgInput, setPkgInput] = useState('');
  const [packages, setPackages] = useState<string[]>([]);
  const [follow, setFollow] = useState(true);
  const [paused, setPaused] = useState(false);
  const dTag = useDeferredValue(tag), dSearch = useDeferredValue(search);

  useEffect(() => { logcat.ensure(serial); }, [serial]);
  useEffect(() => {
    if (!serial) { setPackages([]); return; }
    androidCall(`/api/android/packages?serial=${encodeURIComponent(serial)}`).then((d) => setPackages(d.packages || [])).catch(() => { });
  }, [serial]);
  useEffect(() => { const t = setTimeout(() => logcat.setPackage(pkgInput.trim()), 400); return () => clearTimeout(t); }, [pkgInput]);

  const re = useMemo(() => { if (!useRegex || !dSearch) return null; try { return new RegExp(dSearch, 'i'); } catch { return 'bad' as const; } }, [useRegex, dSearch]);
  const frozen = useRef<LogEntry[] | null>(null);
  if (paused && !frozen.current) frozen.current = logcat.entries().slice();
  if (!paused) frozen.current = null;

  const rows = useMemo(() => {
    const src = frozen.current ?? logcat.entries();
    const min = ORDER[level] ?? 0;
    const inc: string[] = [], exc: string[] = [];
    for (const p of dTag.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) (p.startsWith('-') ? exc : inc).push(p.replace(/^-/, ''));
    const q = dSearch.toLowerCase();
    const out: LogEntry[] = [];
    for (const e of src) {
      if ((ORDER[e.level] ?? 0) < min) continue;
      const tl = e.tag.toLowerCase();
      if (inc.length && !inc.some((p) => tl.includes(p))) continue;
      if (exc.some((p) => tl.includes(p))) continue;
      if (dSearch) {
        if (re === 'bad') continue;
        if (re ? !(re.test(e.msg) || re.test(e.tag)) : !(e.msg.toLowerCase().includes(q) || tl.includes(q))) continue;
      }
      out.push(e);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, level, dTag, dSearch, re, paused]);

  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(300);
  useEffect(() => {
    const el = scroller.current; if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el); setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { const el = scroller.current; if (el && follow) el.scrollTop = el.scrollHeight; }, [rows.length, follow]);

  const start = Math.max(0, Math.floor(scrollTop / ROW) - 10);
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW) + 10);
  const st = logcat.status();
  const field = 'bg-jb-bg border border-jb-border rounded px-2 py-0.5 text-[11.5px] text-white outline-none focus:border-jb-blue';

  return (
    <div className="flex h-full w-full bg-jb-bg text-[12px] font-mono">
      <div className="w-9 border-r border-jb-border bg-jb-sidebar flex flex-col items-center py-2 gap-2 shrink-0 select-none">
        <button title="Clear logcat" onClick={() => logcat.clear()} className="p-1.5 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"><Trash2 className="w-3.5 h-3.5" /></button>
        <button title={paused ? 'Resume' : 'Pause view'} onClick={() => setPaused((p) => !p)} className="p-1.5 hover:bg-jb-hover rounded text-jb-textDim hover:text-white">{paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}</button>
        <button title="Scroll to end" onClick={() => { setFollow(true); const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }} className={`p-1.5 hover:bg-jb-hover rounded ${follow ? 'text-jb-blue' : 'text-jb-textDim'} hover:text-white`}><ArrowDownCircle className="w-3.5 h-3.5" /></button>
        <button title="Copy visible lines (last 5000)" onClick={() => navigator.clipboard.writeText(rows.slice(-5000).map(fmt).join('\n')).then(() => notify('Copied logcat lines', 2000)).catch(() => { })} className="p-1.5 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"><Copy className="w-3.5 h-3.5" /></button>
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex items-center gap-2 px-2 py-1 border-b border-jb-border bg-jb-sidebar font-sans flex-wrap">
          <span className="text-jb-textDim text-[11px] truncate max-w-[160px]">{device ? device.name : 'No device'}</span>
          <input list="jb-logcat-packages" value={pkgInput} onChange={(e) => setPkgInput(e.target.value)} placeholder="package (all)" className={`${field} w-44`} />
          <datalist id="jb-logcat-packages">{packages.map((p) => <option key={p} value={p} />)}</datalist>
          <select value={level} onChange={(e) => setLevel(e.target.value)} className={field} title="Minimum level">
            {[['V', 'Verbose'], ['D', 'Debug'], ['I', 'Info'], ['W', 'Warn'], ['E', 'Error'], ['F', 'Fatal']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <input value={tag} onChange={(e) => setTag(e.target.value)} placeholder="tag, -excluded" className={`${field} w-32`} title="Comma separated; prefix - to exclude" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="search" className={`${field} w-48 ${re === 'bad' ? 'border-jb-red' : ''}`} />
          <button onClick={() => setUseRegex((r) => !r)} title="Regular expression" className={`px-1.5 rounded text-[11px] border ${useRegex ? 'border-jb-blue text-jb-blue' : 'border-jb-border text-jb-textDim'}`}>.*</button>
          <span className="ml-auto text-[10.5px] text-jb-textDim">{rows.length} lines · {st}{logcat.dropped() ? ` · ${logcat.dropped()} dropped` : ''}</span>
        </div>
        <div ref={scroller} className="flex-1 overflow-auto select-text"
          onScroll={(e) => { const el = e.currentTarget; setScrollTop(el.scrollTop); setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 30); }}>
          {!serial ? (
            <div className="p-4 text-jb-textDim font-sans">Select a device or start an emulator to stream its log.</div>
          ) : (
            <div style={{ height: rows.length * ROW, position: 'relative', minWidth: '100%', width: 'max-content' }}>
              <div style={{ position: 'absolute', top: start * ROW, left: 0 }}>
                {rows.slice(start, end).map((e) => (
                  <div key={e.id} style={{ height: ROW, lineHeight: `${ROW}px` }} className={`whitespace-pre px-2 ${COLOR[e.level] ?? 'text-jb-text'}`}>
                    <span className="text-jb-textDim">{e.t} {String(e.pid).padStart(5)}-{String(e.tid).padEnd(5)} </span>
                    <span className="font-semibold">{e.level}</span> <span className="text-jb-cyan">{e.tag}</span>: {e.msg}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};