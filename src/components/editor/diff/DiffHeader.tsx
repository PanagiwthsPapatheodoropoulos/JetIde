import React from 'react';
import {
  X,
  GitCommit,
  GitMerge,
  Split,
  Columns,
  RefreshCw,
  FilePlus,
  ArrowUp,
  ArrowDown,
  ExternalLink,
} from 'lucide-react';
import { getFileIcon } from '../../icons/FileIcons';
import { formatRefName } from './typesAndMerge';

interface DiffHeaderProps {
  conflictMode: boolean;
  refName: string;
  activeFile: string;
  fileName: string;
  existsInHead: boolean;
  totalConflictBlocks: number;
  unresolvedConflictCount: number;
  changesLength: number;
  currentDiffIndex: number;
  effectiveFileListLength: number;
  fileIndex: number;
  conflictCount: number;
  sideBySide: boolean;
  isBlameAnnotated: boolean;
  onGoToDifference: (direction: 1 | -1) => void;
  onJumpToSource: () => void;
  onToggleForceViewMode: () => void;
  onSetSideBySide: (v: boolean) => void;
  onToggleBlame: () => void;
  onReload: () => void;
  onClose: () => void;
}

export const DiffHeader: React.FC<DiffHeaderProps> = ({
  conflictMode,
  refName,
  activeFile,
  fileName,
  existsInHead,
  totalConflictBlocks,
  unresolvedConflictCount,
  changesLength,
  currentDiffIndex,
  effectiveFileListLength,
  fileIndex,
  conflictCount,
  sideBySide,
  isBlameAnnotated,
  onGoToDifference,
  onJumpToSource,
  onToggleForceViewMode,
  onSetSideBySide,
  onToggleBlame,
  onReload,
  onClose,
}) => (
  <div className="h-10 bg-jb-sidebar border-b border-jb-border/80 px-3.5 flex items-center justify-between text-jb-text shrink-0 gap-3 overflow-hidden">
    {/* File Information */}
    <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
      {conflictMode ? (
        <GitMerge className="w-4 h-4 text-jb-amber shrink-0" />
      ) : (
        <GitCommit className="w-4 h-4 text-jb-blue shrink-0" />
      )}
      <span className="font-semibold text-[12.5px] text-white shrink-0 hidden sm:inline">
        {conflictMode ? 'Resolve conflicts:' : 'Diff:'}
      </span>
      {!conflictMode && (
        <span
          className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-jb-bg/80 border border-jb-border/70 text-jb-blue font-semibold shrink-0 max-w-[100px] truncate"
          title={`Comparing with: ${refName || 'HEAD'}`}
        >
          {formatRefName(refName)}
        </span>
      )}
      {/* File name badge: guaranteed shrink-0, whitespace-nowrap, never truncated */}
      <span
        className="flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-jb-bg border border-jb-border/80 text-[12px] shrink-0 font-semibold text-white shadow-sm whitespace-nowrap"
        title={activeFile}
      >
        {getFileIcon(fileName)}
        <span>{fileName}</span>
      </span>
      <span className="text-[11px] text-jb-textDim/60 truncate min-w-0 hidden md:inline-block max-w-[260px]" title={activeFile}>
        {activeFile}
      </span>
      {!existsInHead && (
        <span className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-[#499c54]/20 text-[#629755] border border-[#499c54]/30 font-medium shrink-0">
          <FilePlus className="w-3 h-3" />
          New
        </span>
      )}
    </div>

    {/* Navigation & Controls Cluster */}
    <div className="flex items-center gap-2.5 shrink-0">
      {/* TOOLBAR NAVIGATION: ArrowUp, ArrowDown, Jump to Source */}
      <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-jb-bg border border-jb-border text-[11px]">
        {/* Arrow Up: Previous Difference */}
        <button
          onClick={() => onGoToDifference(-1)}
          disabled={conflictMode ? totalConflictBlocks === 0 : changesLength === 0 && effectiveFileListLength <= 1}
          className={`p-1 rounded transition-colors ${
            (conflictMode ? totalConflictBlocks === 0 : changesLength === 0 && effectiveFileListLength <= 1)
              ? 'text-jb-textDim/30 cursor-not-allowed'
              : 'text-jb-textDim hover:text-white hover:bg-jb-hover'
          }`}
          title={conflictMode ? 'Previous Conflict' : 'Previous Difference (Shift+F7 / Alt+Up)'}
        >
          <ArrowUp className="w-3.5 h-3.5" />
        </button>

        {/* Arrow Down: Next Difference */}
        <button
          onClick={() => onGoToDifference(1)}
          disabled={conflictMode ? totalConflictBlocks === 0 : changesLength === 0 && effectiveFileListLength <= 1}
          className={`p-1 rounded transition-colors ${
            (conflictMode ? totalConflictBlocks === 0 : changesLength === 0 && effectiveFileListLength <= 1)
              ? 'text-jb-textDim/30 cursor-not-allowed'
              : 'text-jb-textDim hover:text-white hover:bg-jb-hover'
          }`}
          title={conflictMode ? 'Next Conflict' : 'Next Difference (F7 / Alt+Down)'}
        >
          <ArrowDown className="w-3.5 h-3.5" />
        </button>

        {/* Jump to Source (F4) */}
        <button
          onClick={onJumpToSource}
          className="p-1 rounded text-jb-textDim hover:text-white hover:bg-jb-hover transition-colors"
          title="Jump to Source (F4)"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Counters Badge */}
      <span className="text-[11px] text-jb-textDim font-medium select-none shrink-0">
        {conflictMode ? (
          <span className="text-jb-amber">
            {unresolvedConflictCount} of {totalConflictBlocks} unresolved
          </span>
        ) : changesLength === 0 ? (
          'No differences'
        ) : (
          `Diff ${Math.min(currentDiffIndex + 1, changesLength)} of ${changesLength}`
        )}
        {effectiveFileListLength > 1 && (
          <span className="ml-1 text-jb-textDim">
            ({fileIndex + 1}/{effectiveFileListLength})
          </span>
        )}
      </span>

      {/* Mode switch if conflict markers exist */}
      {conflictCount > 0 && (
        <button
          onClick={onToggleForceViewMode}
          className="px-2 py-0.5 rounded text-[11px] font-medium bg-jb-bg border border-jb-border hover:bg-jb-hover text-jb-blue transition-colors"
          title="Toggle between 3-way merge and side-by-side diff"
        >
          {conflictMode ? 'Show 2-Way Diff' : 'Show 3-Way Merge'}
        </button>
      )}

      {/* Side-by-side vs Unified Toggle (2-way diff only) */}
      {!conflictMode && (
        <div className="flex items-center bg-jb-bg border border-jb-border rounded p-0.5 text-[11px]">
          <button
            onClick={() => onSetSideBySide(true)}
            className={`px-2 py-0.5 rounded flex items-center gap-1 transition-colors ${
              sideBySide ? 'bg-jb-blue text-white' : 'text-jb-textDim hover:text-white'
            }`}
            title="Side by Side Diff"
          >
            <Columns className="w-3 h-3" />
            <span>Side by Side</span>
          </button>
          <button
            onClick={() => onSetSideBySide(false)}
            className={`px-2 py-0.5 rounded flex items-center gap-1 transition-colors ${
              !sideBySide ? 'bg-jb-blue text-white' : 'text-jb-textDim hover:text-white'
            }`}
            title="Unified / Inline Diff"
          >
            <Split className="w-3 h-3" />
            <span>Unified</span>
          </button>
        </div>
      )}

      {/* Blame Annotation Toggle (2-way diff only) */}
      {!conflictMode && (
        <button
          onClick={onToggleBlame}
          className={`px-2 py-1 rounded flex items-center gap-1.5 text-[11px] transition-colors ${
            isBlameAnnotated
              ? 'bg-jb-blue text-white'
              : 'text-jb-textDim hover:text-white bg-jb-bg border border-jb-border hover:bg-jb-hover'
          }`}
          title="Annotate with Git Blame"
        >
          <GitCommit className="w-3.5 h-3.5" />
          <span>Annotate</span>
        </button>
      )}

      <button
        onClick={onReload}
        className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"
        title="Reload Diff"
      >
        <RefreshCw className="w-3.5 h-3.5" />
      </button>

      <button
        onClick={onClose}
        className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"
        title="Close (Esc)"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  </div>
);
