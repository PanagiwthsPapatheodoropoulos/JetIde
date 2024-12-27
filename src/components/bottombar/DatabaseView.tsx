import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Database, Play, Plus } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { promptDialog } from '../../utils/dialogs';

type Engine = 'sqlite' | 'postgres' | 'mysql';
interface Conn { id: string; label: string; engine: Engine; target: string; secret?: boolean }
interface Result { columns: string[]; rows: unknown[][]; message?: string; ms?: number; truncated?: boolean }

const quoteIdent = (e: Engine, name: string): string => {
  const q = (p: string) => /^[A-Za-z_]\w*$/.test(p) ? p : e === 'mysql' ? '`' + p.replace(/`/g, '``') + '`' : '"' + p.replace(/"/g, '""') + '"';
  return e === 'sqlite' ? q(name) : name.split('.').map(q).join('.');
};

const redact = (url: string) => url.replace(/(:\/\/[^@/]*):[^@/]*@/, '$1:***@');

export const DatabaseView: React.FC = () => {
  const { workspacePath } = useIDE();
  const storeKey = `jetide_db_${workspacePath}`;
  const [detected, setDetected] = useState<Conn[]>([]);
  const [manual, setManual] = useState<Conn[]>([]);
  const [selId, setSelId] = useState('');
  const [sql, setSql] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [result, setResult] = useState<Result | null>(null);
  const [tables, setTables] = useState<Array<{ name: string; type: string }>>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [newEngine, setNewEngine] = useState<Engine>('postgres');
  const [newTarget, setNewTarget] = useState('');

  useEffect(() => {
    try {
      const saved: Conn[] = JSON.parse(localStorage.getItem(storeKey) || '[]');
      setManual(saved.map((c) => ({ ...c, target: redact(c.target) })));
    } catch { setManual([]); }
  }, [storeKey]);
  useEffect(() => {
    if (!workspacePath) return;
    fetch(`/api/dev/db/detect?path=${encodeURIComponent(workspacePath)}`).then((r) => r.json()).then((d) => d.success && setDetected(d.connections)).catch(() => {});
  }, [workspacePath]);
  const conns = useMemo(() => [...detected, ...manual], [detected, manual]);
  const cur = conns.find((c) => c.id === selId) ?? conns[0];

  const withSecret = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    try { return await action(); }
    catch (e: any) {
      if (e?.status !== 409 || !e?.data?.needSecret || !cur) throw e;
      const pw = await promptDialog(`Password for ${cur.label}:`, '', { secret: true });
      if (pw == null) throw new Error('Password entry cancelled');
      const targetWithPw = cur.target.replace('***', encodeURIComponent(pw));
      await postJson('/api/dev/db/connect', { id: cur.id, target: targetWithPw });
      return await action();
    }
  }, [cur]);

  const loadSchema = useCallback(() => {
    if (!cur) { setTables([]); return; }
    withSecret(() =>
      postJson<{ tables: Array<{ name: string; type: string }> }>('/api/dev/db/schema', { id: cur.id, engine: cur.engine, target: cur.target })
    ).then((d) => setTables(d.tables)).catch((e) => { setTables([]); setErr(e.message); });
  }, [cur, withSecret]);
  useEffect(() => { setErr(''); loadSchema(); }, [loadSchema]);

  const exec = async () => {
    if (!cur || !sql.trim() || busy) return;
    setBusy(true); setErr('');
    try {
      setResult(await withSecret(() =>
        postJson<Result>('/api/dev/db/query', { id: cur.id, engine: cur.engine, target: cur.target, sql, readOnly })
      ));
      if (!readOnly) loadSchema();
    }
    catch (e: any) { setErr(e.message); setResult(null); } finally { setBusy(false); }
  };
  const addManual = () => {
    if (!newTarget.trim()) return;
    const raw = newTarget.trim();
    const id = `manual:${newEngine}:${Date.now()}`;
    postJson('/api/dev/db/connect', { id, target: raw }).catch(() => {});
    const c: Conn = {
      id,
      label: `${newEngine} · ${raw.replace(/\/\/[^@/]*@/, '//')}`,
      engine: newEngine,
      target: redact(raw),
    };
    const next = [...manual.filter((m) => m.id !== c.id), c];
    setManual(next); setSelId(c.id); setNewTarget('');
    try { localStorage.setItem(storeKey, JSON.stringify(next)); } catch {}
  };

  return (
    <div className="flex h-full w-full bg-jb-bg text-[12.5px] select-none font-sans">
      <div className="w-56 border-r border-jb-border flex flex-col shrink-0">
        <div className="p-2 border-b border-jb-border space-y-1.5">
          <select value={cur?.id ?? ''} onChange={(e) => setSelId(e.target.value)} className="w-full bg-jb-bg border border-jb-border rounded px-1.5 py-1 text-white">
            {conns.length === 0 && <option value="">No connection</option>}
            {conns.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <div className="flex gap-1">
            <select value={newEngine} onChange={(e) => setNewEngine(e.target.value as Engine)} className="bg-jb-bg border border-jb-border rounded px-1 py-1 text-white"><option value="postgres">pg</option><option value="mysql">mysql</option><option value="sqlite">sqlite</option></select>
            <input value={newTarget} onChange={(e) => setNewTarget(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addManual()} placeholder="URL or file path" className="flex-1 min-w-0 bg-jb-bg border border-jb-border rounded px-1.5 py-1 text-white outline-none focus:border-jb-blue" />
            <button onClick={addManual} title="Add connection" className="px-1.5 rounded bg-jb-sidebar hover:bg-jb-hover"><Plus className="w-3.5 h-3.5" /></button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto py-1">
          {tables.map((t) => (
            <div key={t.name} onClick={() => setSql(`SELECT * FROM ${quoteIdent(cur?.engine ?? 'sqlite', t.name)} LIMIT 100;`)} className="px-3 py-[3px] cursor-pointer hover:bg-jb-hover flex items-center gap-1.5 truncate" title={t.type}>
              <Database className="w-3 h-3 text-jb-textDim shrink-0" /><span className="truncate">{t.name}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex items-start gap-2 p-2 border-b border-jb-border">
          <textarea value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void exec(); } }}
            rows={3} placeholder="SQL - Ctrl+Enter to run" className="flex-1 bg-jb-bg border border-jb-border rounded px-2 py-1 font-mono text-[12px] text-white outline-none focus:border-jb-blue resize-none select-text" />
          <div className="flex flex-col gap-1.5">
            <button disabled={!cur || busy} onClick={exec} className="flex items-center gap-1 px-2.5 py-1 rounded bg-jb-blue text-white disabled:opacity-40"><Play className="w-3 h-3 fill-white" />{busy ? '…' : 'Run'}</button>
            <label className="flex items-center gap-1 text-[11px] text-jb-textMuted cursor-pointer"><input type="checkbox" className="accent-jb-blue" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />read-only</label>
          </div>
        </div>
        <div className="flex-1 overflow-auto select-text">
          {err && <div className="p-3 text-jb-red whitespace-pre-wrap font-mono text-[12px]">{err}</div>}
          {result?.message && <div className="p-3 text-jb-green">{result.message}</div>}
          {result && result.columns.length > 0 && (
            <table className="text-[12px] font-mono border-collapse">
              <thead className="sticky top-0 bg-jb-sidebar"><tr>{result.columns.map((c) => <th key={c} className="px-2 py-1 text-left font-semibold text-jb-textMuted border-b border-jb-border whitespace-nowrap">{c}</th>)}</tr></thead>
              <tbody>{result.rows.map((r, i) => <tr key={i} className="hover:bg-jb-hover">{r.map((v, j) => <td key={j} className={`px-2 py-0.5 border-b border-jb-border/30 whitespace-nowrap max-w-[420px] truncate ${v == null ? 'text-jb-textDim italic' : ''}`}>{v == null ? 'NULL' : String(v)}</td>)}</tr>)}</tbody>
            </table>
          )}
          {result && <div className="px-3 py-1 text-[11px] text-jb-textDim">{result.rows.length} row(s){result.truncated ? ' (truncated to 1000)' : ''} · {result.ms} ms</div>}
        </div>
      </div>
    </div>
  );
};