import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { OnMount } from '@monaco-editor/react';
import { Play, RefreshCw } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { promptDialog } from '../../utils/dialogs';
import { MONACO_THEME } from '../../theme/themeManager';
import {
  buildTableSql,
  Conn,
  Engine,
  hashResult,
  MODEL_PATH,
  normalizeManual,
  quoteIdent,
  reconcile,
  redact,
  Result,
  SchemaResponse,
  sleep,
  sqlLit,
  StagedChange,
  TableInfo,
  TableKeys,
} from './database/sqlUtils';
import { registerSqlCompletions } from './database/sqlCompletions';
import { DatabaseSidebar } from './database/DatabaseSidebar';
import { ResultsTable } from './database/ResultsTable';

// ----------------------------------------------------------------------------------------------------------------
export const DatabaseView: React.FC = () => {
  const { workspacePath } = useIDE();
  const storeKey = `jetide_db_${workspacePath}`;
  const selKey = `jetide_db_sel_${workspacePath}`;

  const [detected, setDetected] = useState<Conn[]>([]);
  const [manual, setManual] = useState<Conn[]>([]);
  const [detecting, setDetecting] = useState(true);
  const [selId, setSelId] = useState('');

  // The editor buffer is the USER's: nothing but typing / explicit actions ever writes it.
  const [sql, setSql] = useState('');
  const [readOnly, setReadOnly] = useState(true);
  const [view, setView] = useState<'query' | 'table'>('query');
  const [queryResult, setQueryResult] = useState<Result | null>(null);
  const [tableResult, setTableResult] = useState<Result | null>(null);
  const [queryErr, setQueryErr] = useState('');
  const [tableErr, setTableErr] = useState('');
  const [schemaErr, setSchemaErr] = useState('');
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [databases, setDatabases] = useState<string[]>([]);
  const [database, setDatabase] = useState('');
  const [busy, setBusy] = useState(false);
  const [newEngine, setNewEngine] = useState<Engine>('postgres');
  const [newTarget, setNewTarget] = useState('');
  const [diag, setDiag] = useState('');
  const runDiagnostics = async () => {
    setDiag('Running…');
    try {
      const d = await (await fetch(`/api/dev/db/diagnose?path=${encodeURIComponent(workspacePath)}`)).json();
      setDiag(JSON.stringify(d, null, 2));
    } catch (e: any) { setDiag(`Diagnostics failed: ${e?.message || e}`); }
  };

  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'ASC' | 'DESC'>('ASC');
  const [page, setPage] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [startingContainer, setStartingContainer] = useState(false);
  const [stoppingContainer, setStoppingContainer] = useState(false);
  // edits / deletes waiting for "Submit" (applied together in ONE transaction)
  const [stageEdits, setStageEdits] = useState(true);
  const [staged, setStaged] = useState<StagedChange[]>([]);

  const mountedRef = useRef(true);
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  // ---- manual connections (passwords are never stored) ----
  useEffect(() => {
    try {
      const saved: Conn[] = JSON.parse(localStorage.getItem(storeKey) || '[]');
      setManual(saved.map((c) => ({ ...c, target: redact(c.target) })));
    } catch { setManual([]); }
  }, [storeKey]);

  // ---- detection polling: identity-stable, in-flight guarded, paused while the window is hidden ----
  const fetchingRef = useRef(false);
  const fetchConnections = useCallback(async (force = false) => {
    if (fetchingRef.current || (!force && document.hidden)) return;
    fetchingRef.current = true;
    try {
      const q = workspacePath ? `?path=${encodeURIComponent(workspacePath)}` : '';
      const d = await (await fetch(`/api/dev/db/detect${q}`)).json();
      if (mountedRef.current && d.success && Array.isArray(d.connections)) setDetected((prev) => reconcile(prev, d.connections as Conn[]));
    } catch {} finally {
      fetchingRef.current = false;
      if (mountedRef.current) setDetecting(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    setDetected([]);
    setDetecting(true);
    setSelId('');
    void fetchConnections(true);
    const interval = setInterval(() => void fetchConnections(), 8000);
    const onFocus = () => void fetchConnections(true);
    window.addEventListener('focus', onFocus);
    window.addEventListener('jetide:backend-up', onFocus);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('jetide:backend-up', onFocus);
    };
  }, [fetchConnections]);

  const conns = useMemo(() => [...detected, ...manual], [detected, manual]);

  useEffect(() => {
    if (!conns.length || (selId && conns.some((c) => c.id === selId))) return;
    let saved = '';
    try { saved = localStorage.getItem(selKey) || ''; } catch {}
    const pick = conns.find((c) => c.id === saved) || conns.find((c) => c.isDocker && c.running !== false) || conns.find((c) => c.isDocker) || conns[0];
    setSelId(pick.id);
  }, [conns, selId, selKey]);

  const cur = conns.find((c) => c.id === selId);
  const curRef = useRef<Conn | undefined>(cur);
  curRef.current = cur;
  const readOnlyRef = useRef(readOnly); readOnlyRef.current = readOnly;
  const viewRef = useRef(view); viewRef.current = view;
  const busyRef = useRef(busy); busyRef.current = busy;
  const tablesRef = useRef<TableInfo[]>(tables); tablesRef.current = tables;
  const databaseRef = useRef(database);

  // ---- keys / inline editing / FK traversal ----
  const [keys, setKeys] = useState<TableKeys | null>(null);
  const [editing, setEditing] = useState<{ r: number; c: number; value: string } | null>(null);
  const [tableFilter, setTableFilter] = useState<{ col: string; val: string } | null>(null);
  const filterRef = useRef<{ col: string; val: string } | null>(null);
  const keysSeq = useRef(0);
  /** Stable identity of a row (table + primary-key values); '' when the table has no primary key. */
  const pkSig = (table: string, columns: string[], row: unknown[]): string =>
    keys?.pk.length ? `${table}\u0002${keys.pk.map((p) => JSON.stringify(row[columns.indexOf(p)] ?? null)).join('\u0001')}` : '';
  const stagedMap = useMemo(() => new Map(staged.map((s) => [s.key, s] as const)), [staged]);

  // request sequencing: a slow answer for a previous table / connection can never overwrite a newer one
  const seqRef = useRef({ query: 0, table: 0, schema: 0 });
  const queryHashRef = useRef('');
  const tableHashRef = useRef('');
  const lastReadQueryRef = useRef('');       // what live refresh re-runs: the last EXECUTED read-only query, never the editor text
  const unlockedRef = useRef<Set<string>>(new Set());

  // ---- passwords: asked at most once per connection, never mutate polled objects ----
  const withSecret = useCallback(async <T,>(active: Conn, action: () => Promise<T>): Promise<T> => {
    const unlock = async () => {
      const pw = await promptDialog(`Password for ${active.label}:`, '', { secret: true });
      if (pw == null) throw new Error('Password entry cancelled');
      await postJson('/api/dev/db/connect', { id: active.id, target: active.target.replace('***', encodeURIComponent(pw)) });
      unlockedRef.current.add(active.id);
    };
    if (active.secret && active.target.includes('***') && !unlockedRef.current.has(active.id)) await unlock();
    try {
      return await action();
    } catch (e: any) {
      if (e?.status !== 409 || !e?.data?.needSecret) throw e;
      await unlock();
      return action();
    }
  }, []);

  const call = useCallback(<T,>(path: string, extra: Record<string, unknown>): Promise<T> => {
    const active = curRef.current;
    if (!active) return Promise.reject(new Error('No connection selected'));
    return withSecret(active, () =>
      postJson<T>(path, { id: active.id, engine: active.engine, target: active.target, database: databaseRef.current || undefined, ...extra }));
  }, [withSecret]);

  // ---- schema ----
  const loadSchema = useCallback(async (requestedDb?: string): Promise<'ok' | 'retry' | 'fail'> => {
    const active = curRef.current;
    if (!active) { setTables([]); return 'fail'; }
    const my = ++seqRef.current.schema;
    try {
      const d = await call<SchemaResponse>('/api/dev/db/schema', { database: requestedDb ?? (databaseRef.current || undefined) });
      if (my !== seqRef.current.schema) return 'ok';
      setTables(d.tables || []);
      setDatabases(d.databases || []);
      setSchemaErr('');
      const used = d.database ?? '';
      if (used !== databaseRef.current) { databaseRef.current = used; setDatabase(used); }
      return 'ok';
    } catch (e: any) {
      if (my !== seqRef.current.schema) return 'ok';
      setTables([]);
      setSchemaErr(e?.message || 'Could not read the schema');
      return e?.message === 'Password entry cancelled' ? 'fail' : 'retry';
    }
  }, [call]);

  /** After "Start": the database needs a few seconds before it accepts connections. */
  const loadSchemaWithRetry = useCallback(async (attempts: number) => {
    for (let i = 0; i < attempts; i++) {
      const r = await loadSchema();
      if (r !== 'retry' || !mountedRef.current) return;
      await sleep(1500);
    }
  }, [loadSchema]);

  const resetForConnection = useCallback(() => {
    const s = seqRef.current; s.query++; s.table++; s.schema++;
    databaseRef.current = '';
    lastReadQueryRef.current = ''; queryHashRef.current = ''; tableHashRef.current = '';
    setDatabase(''); setDatabases([]); setTables([]);
    setSelectedTable(null); setSortCol(null); setSortDir('ASC'); setPage(0);
    setQueryResult(null); setTableResult(null); setQueryErr(''); setTableErr(''); setSchemaErr(''); setView('query');
    setStaged([]); setKeys(null);
  }, []);

  // Reset ONLY when the connection id changes (never on poll churn); reload the schema when a stopped container comes up.
  const lastConnRef = useRef<{ id: string; running?: boolean } | null>(null);
  const curId = cur?.id;
  const curRunning = cur?.running;
  useEffect(() => {
    if (!curId) { lastConnRef.current = null; return; }
    const prev = lastConnRef.current;
    lastConnRef.current = { id: curId, running: curRunning };
    if (!prev || prev.id !== curId) {
      resetForConnection();
      if (curRunning === false) setSchemaErr('Container is stopped. Press Start to bring it up.');
      else void loadSchema();
    } else if (prev.running === false && curRunning !== false) {
      setSchemaErr('');
      void loadSchemaWithRetry(8);
    }
  }, [curId, curRunning, resetForConnection, loadSchema, loadSchemaWithRetry]);

  const handleFullRefresh = useCallback(async () => {
    await fetchConnections(true);
    if (curRef.current?.running !== false) await loadSchema();
  }, [fetchConnections, loadSchema]);

  const handleStartContainer = async () => {
    const container = curRef.current?.container;
    if (!container) return;
    setStartingContainer(true);
    setSchemaErr('');
    try {
      await postJson('/api/dev/db/container-action', { container, action: 'start' });
      await fetchConnections(true);                // the running false -> true transition above reloads the schema with retries
    } catch (e: any) {
      setSchemaErr(`Failed to start container: ${e.message}`);
    } finally {
      setStartingContainer(false);
    }
  };

  const handleStopContainer = async () => {
    const container = curRef.current?.container;
    if (!container) return;
    setStoppingContainer(true);
    setSchemaErr('');
    try {
      await postJson('/api/dev/db/container-action', { container, action: 'stop' });
      await fetchConnections(true);
    } catch (e: any) {
      setSchemaErr(`Failed to stop container: ${e.message}`);
    } finally {
      setStoppingContainer(false);
    }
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