import React from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Search,
} from 'lucide-react';
import { getFileIcon } from '../../icons/FileIcons';
import { DiagnosticProblem, FileProblemGroup } from './typesAndUtils';

interface ProblemsTreeProps {
  totalProblems: number;
  fileGroups: FileProblemGroup[];
  collapsedFiles: Set<string>;
  selectedId: string | null;
  onResetFilters: () => void;
  onToggleCollapse: (key: string) => void;
  onFileContextMenu: (e: React.MouseEvent, group: FileProblemGroup) => void;
  onProblemClick: (p: DiagnosticProblem) => void;
  onProblemContextMenu: (e: React.MouseEvent, p: DiagnosticProblem) => void;
}

export const ProblemsTree: React.FC<ProblemsTreeProps> = ({
  totalProblems,
  fileGroups,
  collapsedFiles,
  selectedId,
  onResetFilters,
  onToggleCollapse,
  onFileContextMenu,
  onProblemClick,
  onProblemContextMenu,
}) => {
  if (totalProblems === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-jb-textDim">
        <CheckCircle2 className="w-8 h-8 text-jb-green mb-2 opacity-85" />
        <span className="text-[13px] font-medium text-white mb-0.5">No problems found</span>
        <span className="text-[11.5px] text-jb-textDim">Syntax and language server diagnostics will appear here</span>
      </div>
    );
  }

  if (fileGroups.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-jb-textDim">
        <Search className="w-7 h-7 text-jb-textDim mb-2 opacity-60" />
        <span className="text-[13px] font-medium text-white mb-1">No problems match the current filter</span>
        <button
          onClick={onResetFilters}
          className="px-2.5 py-1 text-[11.5px] bg-jb-panel hover:bg-jb-hover border border-jb-border rounded text-jb-blue transition-colors mt-1"
        >
          Reset Filters
        </button>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto overflow-x-hidden p-1.5 space-y-1">
      {fileGroups.map((group) => {
        const isCollapsed = collapsedFiles.has(group.filePath || group.key);
        return (
          <div key={group.key} className="space-y-0.5">
            {/* File Header Row (matches Screenshot 1) */}
            <div
              onClick={() => onToggleCollapse(group.filePath || group.key)}
              onContextMenu={(e) => onFileContextMenu(e, group)}
              className="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-jb-hover/80 cursor-pointer select-none group text-[12px] transition-colors"
            >
              <span className="text-jb-textDim group-hover:text-white p-0.5 -ml-1">
                {isCollapsed ? (
                  <ChevronRight className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </span>
              <div className="shrink-0 flex items-center justify-center">
                {getFileIcon(group.fileName, false, false, undefined, group.filePath)}
              </div>
              <span className="font-semibold text-white text-[12px] tracking-tight group-hover:text-jb-blue transition-colors">
                {group.fileName}
              </span>
              {group.directoryPath && (
                <span
                  className="text-jb-textDim text-[11px] truncate font-sans ml-1.5 max-w-[600px]"
                  title={group.directoryPath}
                >
                  {group.directoryPath}
                </span>
              )}
              <div className="ml-auto shrink-0 flex items-center gap-1.5 pl-2">
                <span className="text-[11px] text-jb-textDim font-sans">
                  {group.problems.length} {group.problems.length === 1 ? 'problem' : 'problems'}
                </span>
              </div>
            </div>

            {/* Problem Items Nested Under File */}
            {!isCollapsed && (
              <div className="space-y-0.5">
                {group.problems.map((p) => {
                  const isSelected = selectedId === p.id;
                  return (
                    <div
                      key={p.id}
                      onClick={() => onProblemClick(p)}
                      onContextMenu={(e) => onProblemContextMenu(e, p)}
                      className={`flex items-start gap-2 pl-7 pr-3 py-1 rounded cursor-pointer transition-colors text-[12px] group leading-tight select-none ${
                        isSelected
                          ? 'bg-jb-active text-white'
                          : 'hover:bg-jb-hover text-jb-text'
                      }`}
                    >
                      {p.severity === 'error' ? (
                        <AlertCircle className="w-3.5 h-3.5 text-jb-red shrink-0 mt-0.5" />
                      ) : (
                        <AlertTriangle className="w-3.5 h-3.5 text-jb-amber shrink-0 mt-0.5" />
                      )}
                      <span className="truncate flex-1 min-w-0 group-hover:text-white" title={p.message}>
                        {p.message}
                      </span>
                      <span className="text-jb-textDim font-mono text-[11px] shrink-0 ml-1.5 group-hover:text-jb-textMuted">
                        :{p.line}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
