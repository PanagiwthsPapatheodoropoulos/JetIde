import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronsDownUp,
  ChevronsUpDown,
  Search,
  X,
} from 'lucide-react';

interface ProblemsToolbarProps {
  searchFilter: string;
  setSearchFilter: (v: string) => void;
  severityFilter: 'all' | 'errors' | 'warnings';
  setSeverityFilter: React.Dispatch<React.SetStateAction<'all' | 'errors' | 'warnings'>>;
  totalErrors: number;
  totalWarnings: number;
  currentFileOnly: boolean;
  setCurrentFileOnly: React.Dispatch<React.SetStateAction<boolean>>;
  onCollapseAll: () => void;
  onExpandAll: () => void;
}

export const ProblemsToolbar: React.FC<ProblemsToolbarProps> = ({
  searchFilter,
  setSearchFilter,
  severityFilter,
  setSeverityFilter,
  totalErrors,
  totalWarnings,
  currentFileOnly,
  setCurrentFileOnly,
  onCollapseAll,
  onExpandAll,
}) => (
  <div className="h-8 px-2.5 bg-jb-panel/60 border-b border-jb-border flex items-center justify-between gap-2 shrink-0 select-none text-[11.5px]">
    <div className="flex items-center gap-2 flex-1 min-w-0">
      {/* Filter Input */}
      <div className="relative flex-1 max-w-xs">
        <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-jb-textDim pointer-events-none" />
        <input
          type="text"
          value={searchFilter}
          onChange={(e) => setSearchFilter(e.target.value)}
          placeholder="Filter problems (text, file, :line)..."
          className="w-full bg-jb-bg border border-jb-border/70 rounded pl-7 pr-6 py-0.5 text-[11.5px] text-jb-text placeholder:text-jb-textDim/60 focus:outline-none focus:border-jb-blue"
        />
        {searchFilter && (
          <button
            onClick={() => setSearchFilter('')}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 text-jb-textDim hover:text-white"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Severity Chips */}
      <button
        onClick={() => setSeverityFilter((s) => (s === 'errors' ? 'all' : 'errors'))}
        className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
          severityFilter === 'errors'
            ? 'bg-jb-red/20 text-jb-red border border-jb-red/40'
            : totalErrors > 0
              ? 'text-jb-textMuted hover:text-jb-red hover:bg-jb-hover'
              : 'text-jb-textDim/40 cursor-default'
        }`}
        title="Filter errors"
      >
        <AlertCircle className="w-3.5 h-3.5 text-jb-red" />
        <span>
          {totalErrors} {totalErrors === 1 ? 'Error' : 'Errors'}
        </span>
      </button>

      <button
        onClick={() => setSeverityFilter((s) => (s === 'warnings' ? 'all' : 'warnings'))}
        className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
          severityFilter === 'warnings'
            ? 'bg-jb-amber/20 text-jb-amber border border-jb-amber/40'
            : totalWarnings > 0
              ? 'text-jb-textMuted hover:text-jb-amber hover:bg-jb-hover'
              : 'text-jb-textDim/40 cursor-default'
        }`}
        title="Filter warnings"
      >
        <AlertTriangle className="w-3.5 h-3.5 text-jb-amber" />
        <span>
          {totalWarnings} {totalWarnings === 1 ? 'Warning' : 'Warnings'}
        </span>
      </button>

      <button
        onClick={() => setCurrentFileOnly((v) => !v)}
        className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
          currentFileOnly
            ? 'bg-jb-blue/20 text-jb-blue border-jb-blue/40'
            : 'text-jb-textMuted border-transparent hover:bg-jb-hover hover:text-white'
        }`}
        title={currentFileOnly ? 'Showing current file only' : 'Filter by current file'}
      >
        Current File
      </button>
    </div>

    {/* Tree controls */}
    <div className="flex items-center gap-1 text-jb-textDim">
      <button
        onClick={onCollapseAll}
        className="p-1 rounded hover:text-white hover:bg-jb-hover transition-colors"
        title="Collapse All"
      >
        <ChevronsDownUp className="w-3.5 h-3.5" />
      </button>
      <button
        onClick={onExpandAll}
        className="p-1 rounded hover:text-white hover:bg-jb-hover transition-colors"
        title="Expand All"
      >
        <ChevronsUpDown className="w-3.5 h-3.5" />
      </button>
    </div>
  </div>
);
