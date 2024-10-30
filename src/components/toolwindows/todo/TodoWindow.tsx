import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ListChecks, RefreshCw } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { postJson } from '../../../utils/api';
import { getFileIcon } from '../../icons/FileIcons';

interface Hit { filePath: string; relPath: string; line: number; lineContent: string }
const TAGS = ['TODO', 'FIXME', 'BUG', 'HACK', 'XXX'] as const;
const LIMIT = 2000;
// only inside a comment: after //  #  /*  *  <!--  --
const PATTERN = String.raw`(?://|#|/\*|\*|<!--|--)[^\n]*?\b(TODO|FIXME|BUG|HACK|XXX)\b`;
const TAG_RE = /\b(TODO|FIXME|BUG|HACK|XXX)\b/;
const COLOR: Record<string, string> = { TODO: 'text-jb-blue', FIXME: 'text-jb-red', BUG: 'text-jb-red', HACK: 'text-jb-amber', XXX: 'text-jb-amber' };

export const TodoWindow: React.FC = () => {
  const { workspacePath, openFile } = useIDE();
  const [hits, setHits] = useState<Hit[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [q, setQ] = useState('');
  const [off, setOff] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!workspacePath) { setHits([]); return; }
    setLoading(true); setErr('');
    try {
      const d = await postJson<{ matches: Hit[] }>('/api/fs/grep', { workspacePath, query: PATTERN, isRegex: true, isCaseSensitive: true, limit: LIMIT });
      setHits(d.matches || []);
    } catch (e: any) { setErr(e.message); setHits([]); } finally { setLoading(false); }
  }, [workspacePath]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    let t: any;
    const on = () => { clearTimeout(t); t = setTimeout(() => void load(), 1500); };
    window.addEventListener('jetide:fs-change', on);
    window.addEventListener('jetide:git-refresh', on);
    return () => { clearTimeout(t); window.removeEventListener('jetide:fs-change', on); window.removeEventListener('jetide:git-refresh', on); };
  }, [load]);

  const tagOf = (h: Hit) => TAG_RE.exec(h.lineContent)?.[1] ?? 'TODO';
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const h of hits) c[tagOf(h)] = (c[tagOf(h)] || 0) + 1;
    return c;
  }, [hits]);

  const groups = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const m = new Map<string, Hit[]>();
    for (const h of hits) {
      if (off.has(tagOf(h))) continue;
      if (needle && !`${h.relPath} ${h.lineContent}`.toLowerCase().includes(needle)) continue;
      (m.get(h.relPath) ?? m.set(h.relPath, []).get(h.relPath)!).push(h);
    }
    for (const list of m.values()) list.sort((a, b) => a.line - b.line);
    return [...m].sort((a, b) => a[0].localeCompare(b[0]));
  }, [hits, q, off]);

  const open = (h: Hit) => {
    void openFile(h.filePath, h.filePath.split(/[\\/]/).pop() || h.filePath).then(() =>
      setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line: h.line, column: 1 } })), 80));
  };

  return (
    <div className="w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden font-sans">
      <div className="h-9 px-3 border-b border-jb-border flex items-center justify-between bg-jb-sidebar shrink-0">
        <span className="flex items-center gap-1.5 font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted">
          <ListChecks className="w-3.5 h-3.5" />TODO <span className="text-jb-textDim normal-case font-normal">({hits.length}{hits.length >= LIMIT ? '+' : ''})</span>
        </span>
        <button onClick={() => void load()} aria-label="Rescan TODO comments" className="p-1 text-jb-textDim hover:text-white rounded" title="Rescan">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>
      <div className="p-2 space-y-1.5 border-b border-jb-border shrink-0">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by text or file" aria-label="Filter TODO items"
          className="w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-[12px] text-white outline-none focus:border-jb-blue" />
        <div className="flex flex-wrap gap-1">
          {TAGS.map((t) => (
            <button key={t} aria-pressed={!off.has(t)} onClick={() => setOff((p) => { const n = new Set(p); if (n.has(t)) n.delete(t); else n.add(t); return n; })}
              className={`px-1.5 py-0.5 rounded text-[10.5px] font-semibold border ${off.has(t) ? 'border-jb-border text-jb-textDim' : `border-jb-border ${COLOR[t]} bg-jb-hover`}`}>
              {t} {counts[t] || 0}
            </button>
          ))}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto py-1">
        {err && <div className="p-3 text-jb-red text-[12px]">{err}</div>}
        {!err && !loading && groups.length === 0 && <div className="p-4 text-center text-jb-textDim text-[12px]">{hits.length ? 'Nothing matches the filter' : 'No TODO / FIXME comments found'}</div>}
        {groups.map(([rel, list]) => (
          <div key={rel}>
            <div className="flex items-center gap-1.5 px-2 py-1 text-[11.5px] text-jb-textMuted bg-jb-sidebar/60 sticky top-0">
              <span className="shrink-0">{getFileIcon(rel.split('/').pop() || rel)}</span>
              <span className="truncate" title={rel}>{rel}</span>
              <span className="ml-auto text-jb-textDim">{list.length}</span>
            </div>
            {list.map((h) => {
              const m = TAG_RE.exec(h.lineContent);
              const text = m ? h.lineContent.slice(m.index + m[0].length).replace(/^[\s:()-]+/, '') : h.lineContent;
              return (
                <div key={`${h.filePath}:${h.line}`} role="button" tabIndex={0} onClick={() => open(h)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(h); } }}
                  className="flex items-baseline gap-2 pl-6 pr-2 py-[3px] cursor-pointer hover:bg-jb-hover text-[12px]">
                  <span className={`font-bold text-[10.5px] shrink-0 ${COLOR[m?.[1] ?? 'TODO']}`}>{m?.[1] ?? 'TODO'}</span>
                  <span className="truncate flex-1 text-jb-text" title={h.lineContent}>{text || '(no text)'}</span>
                  <span className="font-mono text-[11px] text-jb-textDim shrink-0">:{h.line}</span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};
