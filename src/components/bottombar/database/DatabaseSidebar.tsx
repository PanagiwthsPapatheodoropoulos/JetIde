import React from 'react';
import { Database, Plus, RefreshCw } from 'lucide-react';
import { Conn, Engine, TableInfo } from './sqlUtils';

interface DatabaseSidebarProps {
  conns: Conn[];
  cur?: Conn;
  detecting: boolean;
  startingContainer: boolean;
  stoppingContainer: boolean;
  databases: string[];
  database: string;
  newEngine: Engine;
  newTarget: string;
  tables: TableInfo[];
  schemaErr: string;
  diag: string;
  view: 'query' | 'table';
  selectedTable: string | null;
  onSelectConn: (id: string) => void;
  onFullRefresh: () => void;
  onStartContainer: () => void;
  onStopContainer: () => void;
  onDatabaseChange: (db: string) => void;
  onChangeNewEngine: (e: Engine) => void;
  onChangeNewTarget: (t: string) => void;
  onAddManual: () => void;
  onRunDiagnostics: () => void;
  onSelectTable: (name: string) => void;
  onOpenInEditor: (name: string) => void;
}

export const DatabaseSidebar: React.FC<DatabaseSidebarProps> = ({
  conns,
  cur,
  detecting,
  startingContainer,
  stoppingContainer,
  databases,
  database,
  newEngine,
  newTarget,
  tables,
  schemaErr,
  diag,
  view,
  selectedTable,
  onSelectConn,
  onFullRefresh,
  onStartContainer,
  onStopContainer,
  onDatabaseChange,
  onChangeNewEngine,
  onChangeNewTarget,
  onAddManual,
  onRunDiagnostics,
  onSelectTable,
  onOpenInEditor,
}) => (
  <div className="w-64 border-r border-jb-border flex flex-col shrink-0">
    <div className="p-2 border-b border-jb-border space-y-1.5">
      <div className="flex items-center justify-between gap-1">
        <select
          value={cur?.id ?? ''}
          onChange={(e) => onSelectConn(e.target.value)}
          className="flex-1 min-w-0 bg-jb-bg border border-jb-border rounded px-1.5 py-1 text-white truncate text-[12px]"
        >
          {conns.length === 0 && <option value="">{detecting ? 'Detecting databases…' : 'No connection'}</option>}
          {conns.map((c) => (
            <option key={c.id} value={c.id}>{c.label}</option>
          ))}
        </select>
        <button
          onClick={onFullRefresh}
          title="Re-detect connections & reload schema"
          className="p-1 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white shrink-0"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {cur?.isDocker && (
        <div className={`flex items-center justify-between gap-1.5 px-2 py-1 rounded text-[11px] border ${
          cur.running === false
            ? 'bg-amber-950/30 border-amber-600/30 text-amber-300'
            : 'bg-emerald-950/40 border-emerald-600/30 text-emerald-300'
        }`}>
          <div className="flex items-center gap-1.5 min-w-0">
            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${cur.running === false ? 'bg-amber-400' : 'bg-emerald-400 animate-pulse'}`} />
            <span className="truncate">Docker: {cur.container || 'container'} {cur.running === false ? '(Stopped)' : '(Running)'}</span>
          </div>
          {cur.running === false ? (
            <button
              disabled={startingContainer}
              onClick={onStartContainer}
              className="px-2 py-0.5 rounded bg-amber-600/40 hover:bg-amber-600/60 text-white font-medium shrink-0 text-[10.5px] border border-amber-500/40 transition-colors"
              title="Start container"
            >
              {startingContainer ? 'Starting…' : 'Start'}
            </button>
          ) : (
            <button
              disabled={stoppingContainer}
              onClick={onStopContainer}
              className="px-2 py-0.5 rounded bg-red-600/40 hover:bg-red-600/60 text-white font-medium shrink-0 text-[10.5px] border border-red-500/40 transition-colors"
              title="Stop container in Docker Desktop"
            >
              {stoppingContainer ? 'Stopping…' : 'Stop'}
            </button>
          )}
        </div>
      )}

      {databases.length > 1 && (
        <select
          value={database}
          onChange={(e) => onDatabaseChange(e.target.value)}
          title="Database on this server"
          className="w-full bg-jb-bg border border-jb-border rounded px-1.5 py-1 text-white text-[11.5px]"
        >
          {!databases.includes(database) && <option value={database}>{database || '(default)'}</option>}
          {databases.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
      )}

      <div className="flex gap-1 pt-1">
        <select
          value={newEngine}
          onChange={(e) => onChangeNewEngine(e.target.value as Engine)}
          className="bg-jb-bg border border-jb-border rounded px-1 py-1 text-white text-[11px]"
        >
          <option value="postgres">pg</option>
          <option value="mysql">mysql</option>
          <option value="sqlite">sqlite</option>
        </select>
        <input
          value={newTarget}
          onChange={(e) => onChangeNewTarget(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && onAddManual()}
          placeholder="URL / user:pw@host:port/db / DB file"
          className="flex-1 min-w-0 bg-jb-bg border border-jb-border rounded px-1.5 py-1 text-white outline-none focus:border-jb-blue text-[11px]"
        />
        <button onClick={onAddManual} title="Add connection" className="px-1.5 rounded bg-jb-sidebar hover:bg-jb-hover shrink-0">
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <div className="flex-1 overflow-y-auto py-1">
      <div className="px-2.5 py-1 text-[11px] font-semibold text-jb-textDim tracking-wider uppercase">
        Tables ({tables.length})
      </div>
      {tables.length === 0 && (
        <div className="px-3 py-2 text-[11px] text-jb-textDim italic whitespace-pre-wrap">
          {schemaErr
            ? schemaErr
            : cur
              ? 'No tables found in this database'
              : detecting
                ? 'Looking for databases…'
                : 'No database detected.\nChecked: .env, application.yml/properties, Prisma, docker-compose, running Docker containers, local ports 5432/3306, *.db files.\nAdd one below.'}
        </div>
      )}
      {tables.length === 0 && (
        <div className="px-3 pb-2">
          <button onClick={onRunDiagnostics} className="text-[11px] px-2 py-0.5 rounded border border-jb-border hover:bg-jb-hover text-jb-textMuted hover:text-white">
            Run diagnostics
          </button>
          {diag && <pre className="mt-1.5 max-h-56 overflow-auto select-text text-[10px] leading-snug text-jb-textMuted whitespace-pre-wrap">{diag}</pre>}
        </div>
      )}
      {tables.map((t) => {
        const isSel = view === 'table' && selectedTable === t.name;
        return (
          <div
            key={t.name}
            onClick={() => onSelectTable(t.name)}
            onDoubleClick={() => onOpenInEditor(t.name)}
            className={`px-3 py-[4px] cursor-pointer flex items-center justify-between gap-1.5 truncate ${
              isSel ? 'bg-jb-blue/20 text-white font-medium' : 'hover:bg-jb-hover text-jb-textMuted hover:text-white'
            }`}
            title={`${t.type}: ${t.name} (${t.columns?.length || 0} columns) - click to browse, double-click to copy a SELECT into the editor`}
          >
            <div className="flex items-center gap-1.5 truncate min-w-0">
              <Database className={`w-3 h-3 shrink-0 ${isSel ? 'text-jb-blue' : 'text-jb-textDim'}`} />
              <span className="truncate">{t.name}</span>
            </div>
            {t.columns && t.columns.length > 0 && (
              <span className="text-[10px] text-jb-textDim shrink-0 font-mono">{t.columns.length}</span>
            )}
          </div>
        );
      })}
    </div>
  </div>
);
