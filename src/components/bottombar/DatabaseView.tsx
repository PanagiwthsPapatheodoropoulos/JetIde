import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { OnMount } from '@monaco-editor/react';
import { Play, RefreshCw } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { promptDialog } from '../../utils/dialogs';
import { MONACO_THEME, syncMonacoTheme } from '../../theme/themeManager';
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

  const handleSelectConn = (id: string) => {
    setSelId(id);
    try { localStorage.setItem(selKey, id); } catch {}
  };

  const handleDatabaseChange = (db: string) => {
    databaseRef.current = db;
    setDatabase(db);
    seqRef.current.query++; seqRef.current.table++;
    lastReadQueryRef.current = ''; queryHashRef.current = ''; tableHashRef.current = '';
    setSelectedTable(null); setTableResult(null); setQueryResult(null); setQueryErr(''); setTableErr(''); setView('query');
    setStaged([]);
    void loadSchema(db);
  };

  const loadKeys = async (table: string) => {
    const my = ++keysSeq.current;
    setKeys(null);
    try {
      const d = await call<TableKeys>('/api/dev/db/keys', { table });
      if (my === keysSeq.current) setKeys({ pk: d.pk || [], fks: d.fks || [] });
    } catch { if (my === keysSeq.current) setKeys(null); }
  };

  // ---- queries ----
  const runQuery = useCallback(async (text: string, quiet = false) => {
    if (!curRef.current || !text.trim()) return;
    const my = ++seqRef.current.query;
    const ro = readOnlyRef.current;
    if (!quiet) { setBusy(true); setQueryErr(''); }
    try {
      const res = await call<Result>('/api/dev/db/query', { sql: text, readOnly: ro });
      if (my !== seqRef.current.query) return;
      lastReadQueryRef.current = ro ? text : '';             // a write is NEVER re-run by live refresh
      const h = hashResult(res);
      if (!quiet || h !== queryHashRef.current) { queryHashRef.current = h; setQueryResult(res); }
      setQueryErr((p) => (p ? '' : p));
      if (!ro && !quiet) void loadSchema();
    } catch (e: any) {
      if (my !== seqRef.current.query) return;
      const msg = e?.message || 'Query failed';
      setQueryErr((p) => (p === msg ? p : msg));
      if (!quiet) setQueryResult(null);
    } finally {
      if (!quiet && my === seqRef.current.query) setBusy(false);
    }
  }, [call, loadSchema]);

  const runTable = useCallback(async (name: string, col: string | null, dir: 'ASC' | 'DESC', pageNum: number, quiet = false) => {
    const active = curRef.current;
    if (!active) return;
    const my = ++seqRef.current.table;
    if (!quiet) { setBusy(true); setTableErr(''); }
    try {
      const f = filterRef.current;
      const where = f ? `${quoteIdent(active.engine, f.col)} = ${sqlLit(active.engine, f.val)}` : undefined;
      const res = await call<Result>('/api/dev/db/query', { sql: buildTableSql(active.engine, name, col, dir, pageNum, where), readOnly: true });
      if (my !== seqRef.current.table) return;
      const h = hashResult(res);
      if (!quiet || h !== tableHashRef.current) { tableHashRef.current = h; setTableResult(res); }
      setTableErr((p) => (p ? '' : p));
    } catch (e: any) {
      if (my !== seqRef.current.table) return;
      const msg = e?.message || 'Query failed';
      setTableErr((p) => (p === msg ? p : msg));
      if (!quiet) setTableResult(null);
    } finally {
      if (!quiet && my === seqRef.current.table) setBusy(false);
    }
  }, [call]);

  /** UPDATE ... WHERE <primary key>. Only available with "read-only" unticked and a table that has a primary key. */
  const commitEdit = async () => {
    const ed = editing;
    const active = curRef.current;
    setEditing(null);
    if (!ed || !active || !selectedTable || !tableResult || !keys?.pk.length) return;
    const col = tableResult.columns[ed.c];
    const row = tableResult.rows[ed.r];
    const old = row[ed.c];
    const sig = `${pkSig(selectedTable, tableResult.columns, row)}\u0003${col}`;
    if ((old == null ? 'NULL' : String(old)) === ed.value) { setStaged((prev) => prev.filter((s) => s.key !== sig)); return; }   // edited back to the original
    const pkIdx = keys.pk.map((p) => tableResult.columns.indexOf(p));
    if (pkIdx.some((i) => i < 0)) { setTableErr('The primary key column is not part of the result'); return; }
    const q = (n: string) => quoteIdent(active.engine, n);
    const where = keys.pk.map((p, i) => (row[pkIdx[i]] == null ? `${q(p)} IS NULL` : `${q(p)} = ${sqlLit(active.engine, String(row[pkIdx[i]]))}`)).join(' AND ');
    const val = ed.value === 'NULL' ? 'NULL' : sqlLit(active.engine, ed.value);
    const updateSql = `UPDATE ${q(selectedTable)} SET ${q(col)} = ${val} WHERE ${where}`;
    if (stageEdits) {
      setStaged((prev) => [...prev.filter((s) => s.key !== sig), { key: sig, table: selectedTable, sql: updateSql, kind: 'update', col, value: ed.value }]);
      return;
    }
    try {
      await call('/api/dev/db/query', { sql: updateSql, readOnly: false });
      tableHashRef.current = '';
      await runTable(selectedTable, sortCol, sortDir, page);
    } catch (e: any) { setTableErr(e?.message || 'Update failed'); }
  };

  /** Click the x on a row: stages a DELETE (click again to unstage). Always staged, never immediate. */
  const stageDelete = (rowIdx: number) => {
    const active = curRef.current;
    if (!active || !selectedTable || !tableResult || !keys?.pk.length) return;
    const row = tableResult.rows[rowIdx];
    const pkIdx = keys.pk.map((p) => tableResult.columns.indexOf(p));
    if (pkIdx.some((i) => i < 0)) { setTableErr('The primary key column is not part of the result'); return; }
    const q = (n: string) => quoteIdent(active.engine, n);
    const where = keys.pk.map((p, i) => (row[pkIdx[i]] == null ? `${q(p)} IS NULL` : `${q(p)} = ${sqlLit(active.engine, String(row[pkIdx[i]]))}`)).join(' AND ');
    const sig = `${pkSig(selectedTable, tableResult.columns, row)}\u0003*`;
    const delSql = `DELETE FROM ${q(selectedTable)} WHERE ${where}`;
    setStaged((prev) => (prev.some((s) => s.key === sig)
      ? prev.filter((s) => s.key !== sig)
      : [...prev, { key: sig, table: selectedTable, sql: delSql, kind: 'delete' }]));
  };

  /** Submit: every staged statement runs in one transaction on the server; if one fails nothing is changed. */
  const submitStaged = async () => {
    if (!staged.length) return;
    setBusy(true);
    setTableErr('');
    try {
      await call('/api/dev/db/transaction', { statements: staged.map((s) => s.sql) });
      setStaged([]);
      tableHashRef.current = '';
      if (selectedTable) await runTable(selectedTable, sortCol, sortDir, page);
    } catch (e: any) {
      setTableErr(`Transaction rolled back, nothing was changed: ${e?.message || 'failed'}`);
    } finally {
      setBusy(false);
    }
  };

  const exec = useCallback(() => {
    setView('query');
    void runQuery(sql);
  }, [sql, runQuery]);
  const execRef = useRef(exec);
  execRef.current = exec;

  const handleSelectTable = (name: string, filter: { col: string; val: string } | null = null) => {
    setView('table');
    setSelectedTable(name);
    setSortCol(null);
    setSortDir('ASC');
    setPage(0);
    setEditing(null);
    filterRef.current = filter;
    setTableFilter(filter);
    tableHashRef.current = '';
    void loadKeys(name);
    void runTable(name, null, 'ASC', 0);
  };

  const openInEditor = (name: string) => {                   // explicit user action only
    const active = curRef.current;
    if (active) setSql(buildTableSql(active.engine, name, null, 'ASC', 0));
  };

  const handleSort = (column: string) => {
    if (!selectedTable) return;
    const next: 'ASC' | 'DESC' = sortCol === column && sortDir === 'ASC' ? 'DESC' : 'ASC';
    setSortCol(column); setSortDir(next); setPage(0);
    void runTable(selectedTable, column, next, 0);
  };

  const handlePageChange = (nextPage: number) => {
    if (!selectedTable || nextPage < 0) return;
    setPage(nextPage);
    void runTable(selectedTable, sortCol, sortDir, nextPage);
  };

  const handleRefresh = () => {
    if (view === 'table' && selectedTable) void runTable(selectedTable, sortCol, sortDir, page);
    else if (sql.trim()) void runQuery(sql);
  };

  // ---- live refresh: re-runs what is ON SCREEN, never touches the editor, skips identical data, never overlaps ----
  const liveBusyRef = useRef(false);
  useEffect(() => {
    if (!autoRefresh) return;
    const tick = async () => {
      if (document.hidden || liveBusyRef.current || busyRef.current) return;
      liveBusyRef.current = true;
      try {
        if (viewRef.current === 'table' && selectedTable) await runTable(selectedTable, sortCol, sortDir, page, true);
        else if (viewRef.current === 'query' && lastReadQueryRef.current && readOnlyRef.current) await runQuery(lastReadQueryRef.current, true);
      } finally { liveBusyRef.current = false; }
    };
    const timer = setInterval(() => void tick(), 3000);
    return () => clearInterval(timer);
  }, [autoRefresh, selectedTable, sortCol, sortDir, page, runTable, runQuery]);

  const addManual = () => {
    if (!newTarget.trim()) return;
    const raw = normalizeManual(newEngine, newTarget.trim());
    const id = `manual:${newEngine}:${Date.now()}`;
    postJson('/api/dev/db/connect', { id, target: raw }).catch(() => {});
    const c: Conn = { id, label: `${newEngine} · ${raw.replace(/\/\/[^@/]*@/, '//')}`, engine: newEngine, target: redact(raw) };
    const next = [...manual, c];
    setManual(next); handleSelectConn(c.id); setNewTarget('');
    try { localStorage.setItem(storeKey, JSON.stringify(next)); } catch {}
  };

  // ---- Monaco: registered once per editor instance, disposed with it ----
  const providerRef = useRef<{ dispose(): void } | null>(null);
  useEffect(() => () => { providerRef.current?.dispose(); providerRef.current = null; }, []);
  const handleEditorDidMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => execRef.current());
    const model = editor.getModel();
    if (model && model.getLanguageId() !== 'sql') monaco.editor.setModelLanguage(model, 'sql');   // harmless if "sql" is unknown: the provider no longer depends on it
    providerRef.current?.dispose();
    const provider = registerSqlCompletions(monaco, editor, () => tablesRef.current, () => curRef.current?.engine ?? 'sqlite');
    providerRef.current = provider;
    editor.onDidDispose(() => { provider.dispose(); if (providerRef.current === provider) providerRef.current = null; });   // tied to the editor, not to a React effect
  };

  const result = view === 'table' ? tableResult : queryResult;
  const activeErr = view === 'table' ? tableErr : queryErr;
  const sortable = view === 'table' && !!selectedTable;
  const rowDeleted = (r: unknown[]) =>
    view === 'table' && !!selectedTable && !!result && !!keys?.pk.length && stagedMap.has(`${pkSig(selectedTable, result.columns, r)}\u0003*`);

  return (
    <div className="flex h-full w-full bg-jb-bg text-[12.5px] select-none font-sans">
      <DatabaseSidebar
        conns={conns}
        cur={cur}
        detecting={detecting}
        startingContainer={startingContainer}
        stoppingContainer={stoppingContainer}
        databases={databases}
        database={database}
        newEngine={newEngine}
        newTarget={newTarget}
        tables={tables}
        schemaErr={schemaErr}
        diag={diag}
        view={view}
        selectedTable={selectedTable}
        onSelectConn={handleSelectConn}
        onFullRefresh={handleFullRefresh}
        onStartContainer={handleStartContainer}
        onStopContainer={handleStopContainer}
        onDatabaseChange={handleDatabaseChange}
        onChangeNewEngine={setNewEngine}
        onChangeNewTarget={setNewTarget}
        onAddManual={addManual}
        onRunDiagnostics={runDiagnostics}
        onSelectTable={handleSelectTable}
        onOpenInEditor={openInEditor}
      />

      {/* Main Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex items-start gap-2 p-2 border-b border-jb-border bg-jb-sidebar/40">
          <div className="flex-1 h-[72px] border border-jb-border rounded bg-jb-bg relative">
            <Editor
              height="100%"
              language="sql"
              path={MODEL_PATH}
              theme={MONACO_THEME}
              beforeMount={(m) => syncMonacoTheme(m)}
              value={sql}
              onChange={(val) => setSql(val || '')}
              onMount={handleEditorDidMount}
              options={{
                minimap: { enabled: false },
                lineNumbers: 'off',
                glyphMargin: false,
                folding: false,
                lineDecorationsWidth: 4,
                lineNumbersMinChars: 0,
                fontSize: 12,
                fontFamily: '"JetBrains Mono", Consolas, monospace',
                scrollBeyondLastLine: false,
                wordWrap: 'on',
                automaticLayout: true,
                fixedOverflowWidgets: true,
                suggestOnTriggerCharacters: true,
                quickSuggestions: { other: true, comments: false, strings: false },
                suggest: {
                  showKeywords: true,
                  showSnippets: true,
                  showClasses: true,
                  showFields: true,
                  insertMode: 'replace',
                },
                wordBasedSuggestions: 'currentDocument',
                acceptSuggestionOnEnter: 'on',
                tabCompletion: 'on',
                tabSize: 2,
              }}
            />
          </div>
          <div className="flex flex-col gap-1 shrink-0">
            <div className="flex items-center gap-1">
              <button
                disabled={!cur || busy}
                onClick={exec}
                title="Execute Query (Ctrl+Enter)"
                className="flex items-center gap-1 px-2.5 py-1 rounded bg-jb-blue text-white font-medium hover:bg-jb-blue/90 disabled:opacity-40 text-[11px]"
              >
                <Play className="w-3 h-3 fill-white" />
                {busy ? '…' : 'Run'}
              </button>
              <button
                onClick={handleRefresh}
                title="Refresh what is shown"
                className="p-1 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white border border-jb-border"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin text-jb-blue' : ''}`} />
              </button>
            </div>
            <div className="flex items-center gap-3 pt-0.5">
              <label className="flex items-center gap-1 text-[11px] text-jb-textMuted cursor-pointer">
                <input type="checkbox" className="accent-jb-blue" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
                read-only
              </label>
              <label className="flex items-center gap-1 text-[11px] text-jb-textMuted cursor-pointer" title="Untick read-only to edit cells (double-click) or delete rows (x). Staged changes are applied together in one transaction when you press Submit.">
                <input type="checkbox" className="accent-jb-blue" checked={stageEdits} onChange={(e) => setStageEdits(e.target.checked)} />
                stage edits
              </label>
              <label className="flex items-center gap-1 text-[11px] text-jb-textMuted cursor-pointer" title="Re-runs the table you are browsing, or your last read-only query, every 3s. Your editor text is never touched.">
                <input type="checkbox" className="accent-jb-blue" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} />
                <span className={autoRefresh ? 'text-emerald-400 font-medium' : ''}>live 3s</span>
              </label>
            </div>
          </div>
        </div>

        <ResultsTable
          activeErr={activeErr}
          result={result}
          view={view}
          sortable={sortable}
          sortCol={sortCol}
          sortDir={sortDir}
          page={page}
          readOnly={readOnly}
          busy={busy}
          database={database}
          selectedTable={selectedTable}
          tableFilter={tableFilter}
          keys={keys}
          editing={editing}
          setEditing={setEditing}
          staged={staged}
          stagedMap={stagedMap}
          pkSig={pkSig}
          rowDeleted={rowDeleted}
          onSort={handleSort}
          onStageDelete={stageDelete}
          onCommitEdit={commitEdit}
          onSelectTable={handleSelectTable}
          onSubmitStaged={() => void submitStaged()}
          onClearStaged={() => setStaged([])}
          onClearFilter={() => { filterRef.current = null; setTableFilter(null); setPage(0); void runTable(selectedTable!, sortCol, sortDir, 0); }}
          onPageChange={handlePageChange}
        />
      </div>
    </div>
  );
};
