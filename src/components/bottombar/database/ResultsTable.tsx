import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { PAGE_SIZE, Result, StagedChange, TableKeys } from './sqlUtils';

interface ResultsTableProps {
  activeErr: string;
  result: Result | null;
  view: 'query' | 'table';
  sortable: boolean;
  sortCol: string | null;
  sortDir: 'ASC' | 'DESC';
  page: number;
  readOnly: boolean;
  busy: boolean;
  database: string;
  selectedTable: string | null;
  tableFilter: { col: string; val: string } | null;
  keys: TableKeys | null;
  editing: { r: number; c: number; value: string } | null;
  setEditing: React.Dispatch<React.SetStateAction<{ r: number; c: number; value: string } | null>>;
  staged: StagedChange[];
  stagedMap: Map<string, StagedChange>;
  pkSig: (table: string, columns: string[], row: unknown[]) => string;
  rowDeleted: (r: unknown[]) => boolean;
  onSort: (col: string) => void;
  onStageDelete: (rowIdx: number) => void;
  onCommitEdit: () => void;
  onSelectTable: (name: string, filter?: { col: string; val: string } | null) => void;
  onSubmitStaged: () => void;
  onClearStaged: () => void;
  onClearFilter: () => void;
  onPageChange: (nextPage: number) => void;
}

export const ResultsTable: React.FC<ResultsTableProps> = ({
  activeErr,
  result,
  view,
  sortable,
  sortCol,
  sortDir,
  page,
  readOnly,
  busy,
  database,
  selectedTable,
  tableFilter,
  keys,
  editing,
  setEditing,
  staged,
  stagedMap,
  pkSig,
  rowDeleted,
  onSort,
  onStageDelete,
  onCommitEdit,
  onSelectTable,
  onSubmitStaged,
  onClearStaged,
  onClearFilter,
  onPageChange,
}) => (
  <>
    <div className="flex-1 overflow-auto select-text relative">
      {activeErr && (
        <div className="p-3 text-jb-red whitespace-pre-wrap font-mono text-[12px] bg-red-950/20 border-b border-red-900/40">{activeErr}</div>
      )}
      {result?.message && <div className="p-3 text-jb-green font-mono text-[12px]">{result.message}</div>}

      {result && result.columns.length > 0 && (
        <table className="text-[12px] font-mono border-collapse min-w-full">
          <thead className="sticky top-0 bg-jb-sidebar z-10 shadow-sm">
            <tr>
              <th className="px-2 py-1 text-center font-normal text-jb-textDim border-b border-jb-border w-10">#</th>
              {result.columns.map((c) => {
                const isSorted = sortable && sortCol === c;
                return (
                  <th
                    key={c}
                    onClick={() => sortable && onSort(c)}
                    className={`px-2.5 py-1 text-left font-semibold border-b border-jb-border whitespace-nowrap group ${
                      sortable ? 'cursor-pointer hover:bg-jb-hover/80 text-white' : 'text-jb-textMuted'
                    }`}
                    title={sortable ? `Click to sort by ${c}` : undefined}
                  >
                    <div className="inline-flex items-center gap-1.5">
                      <span>{c}</span>
                      {sortable && (
                        <span className="text-jb-textDim group-hover:text-jb-blue">
                          {isSorted ? (
                            sortDir === 'ASC' ? <ArrowUp className="w-3 h-3 text-jb-blue" /> : <ArrowDown className="w-3 h-3 text-jb-blue" />
                          ) : (
                            <ArrowUpDown className="w-3 h-3 opacity-30 group-hover:opacity-100" />
                          )}
                        </span>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r, i) => (
              <tr key={i} className={`group hover:bg-jb-hover/50 border-b border-jb-border/20 ${rowDeleted(r) ? 'line-through opacity-50 bg-red-950/30' : ''}`}>
                <td className="relative px-2 py-0.5 text-center text-[10.5px] text-jb-textDim select-none border-r border-jb-border/30">
                  {(view === 'table' ? page * PAGE_SIZE : 0) + i + 1}
                  {view === 'table' && !readOnly && !!keys?.pk.length && (
                    <button
                      onClick={() => onStageDelete(i)}
                      title={rowDeleted(r) ? 'Unstage delete' : 'Delete row (staged until Submit)'}
                      className="absolute right-0.5 top-0 opacity-0 group-hover:opacity-100 text-jb-red hover:text-white no-underline"
                    >✕</button>
                  )}
                </td>
                {r.map((v, j) => {
                  const colName = result.columns[j];
                  const fk = view === 'table' && v != null ? keys?.fks.find((f) => f.col === colName) : undefined;
                  const canEdit = view === 'table' && !readOnly && !!keys?.pk.length;
                  const isEd = editing?.r === i && editing?.c === j;
                  const sig = canEdit && selectedTable ? `${pkSig(selectedTable, result.columns, r)}\u0003${colName}` : '';
                  const st = sig ? stagedMap.get(sig) : undefined;
                  const shown = st ? (st.value ?? '') : v == null ? 'NULL' : String(v);
                  return (
                    <td
                      key={j}
                      onDoubleClick={() => { if (canEdit) setEditing({ r: i, c: j, value: shown }); }}
                      title={canEdit ? 'Double-click to edit (type NULL for SQL NULL)' : undefined}
                      className={`px-2.5 py-0.5 whitespace-nowrap max-w-[460px] truncate ${st ? 'bg-amber-500/25 text-amber-100' : v == null ? 'text-jb-textDim italic' : 'text-jb-text'}`}
                    >
                      {isEd ? (
                        <input
                          autoFocus
                          value={editing!.value}
                          onChange={(e) => setEditing({ ...editing!, value: e.target.value })}
                          onKeyDown={(e) => { if (e.key === 'Enter') void onCommitEdit(); else if (e.key === 'Escape') setEditing(null); }}
                          onBlur={() => setEditing(null)}
                          className="bg-jb-panel border border-jb-blue rounded px-1 text-white outline-none w-full min-w-[120px]"
                        />
                      ) : (
                        <>
                          {shown}
                          {fk && (
                            <button
                              onClick={(e) => { e.stopPropagation(); onSelectTable(fk.refTable, { col: fk.refCol, val: String(v) }); }}
                              className="ml-1.5 text-jb-blue hover:underline"
                              title={`Go to ${fk.refTable}.${fk.refCol}`}
                            >↗</button>
                          )}
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {result && result.columns.length === 0 && !result.message && (
        <div className="p-4 text-jb-textDim italic">Query completed with no rows returned.</div>
      )}
    </div>

    {staged.length > 0 && (
      <div className="px-3 py-1.5 border-t border-amber-600/30 bg-amber-950/30 flex items-center justify-between text-[11.5px] text-amber-200 shrink-0">
        <span>
          {staged.length} staged change(s) ({staged.filter((s) => s.kind === 'update').length} update, {staged.filter((s) => s.kind === 'delete').length} delete) · applied together in one transaction
        </span>
        <div className="flex items-center gap-2">
          <button
            disabled={busy}
            onClick={onSubmitStaged}
            className="px-2.5 py-0.5 rounded bg-jb-blue text-white font-medium hover:bg-jb-blue/90 disabled:opacity-40"
          >Submit</button>
          <button
            disabled={busy}
            onClick={onClearStaged}
            className="px-2.5 py-0.5 rounded border border-amber-500/40 hover:bg-amber-600/20 disabled:opacity-40"
          >Rollback</button>
        </div>
      </div>
    )}

    {result && (
      <div className="px-3 py-1.5 border-t border-jb-border bg-jb-sidebar/60 flex items-center justify-between text-[11px] text-jb-textDim shrink-0">
        <div className="flex items-center gap-2">
          <span>
            {result.rows.length} row(s){result.truncated ? ' (truncated)' : ''} · {result.ms} ms
          </span>
          {database && <span className="text-jb-textMuted">db: {database}</span>}
          {view === 'table' && selectedTable && <span className="text-jb-blue font-medium">Table: {selectedTable}</span>}
          {view === 'table' && tableFilter && (
            <button
              onClick={onClearFilter}
              className="px-1.5 rounded bg-jb-blue/20 text-jb-blue"
              title="Clear filter"
            >{tableFilter.col} = {tableFilter.val} ✕</button>
          )}
        </div>

        {view === 'table' && selectedTable && (
          <div className="flex items-center gap-2">
            <button
              disabled={page === 0 || busy}
              onClick={() => onPageChange(page - 1)}
              className="p-1 rounded hover:bg-jb-hover disabled:opacity-30 text-jb-textMuted hover:text-white"
              title="Previous page"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono">Page {page + 1}</span>
            <button
              disabled={result.rows.length < PAGE_SIZE || busy}
              onClick={() => onPageChange(page + 1)}
              className="p-1 rounded hover:bg-jb-hover disabled:opacity-30 text-jb-textMuted hover:text-white"
              title="Next page"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    )}
  </>
);
