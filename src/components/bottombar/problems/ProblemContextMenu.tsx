import React from 'react';
import { createPortal } from 'react-dom';
import { Copy, ExternalLink, Lightbulb } from 'lucide-react';
import { ContextMenuState, DiagnosticProblem, FileProblemGroup } from './typesAndUtils';

interface ProblemContextMenuProps {
  contextMenu: ContextMenuState;
  collapsedFiles: Set<string>;
  onClose: () => void;
  onShowQuickFixes: (p: DiagnosticProblem) => void;
  onCopyMessage: (p: DiagnosticProblem) => void;
  onProblemClick: (p: DiagnosticProblem) => void;
  onCopyLocation: (p: DiagnosticProblem) => void;
  onCopyFilePath: (filePath: string) => void;
  onOpenFile: (filePath: string, fileName: string) => void;
  onCopyFileProblems: (group: FileProblemGroup) => void;
  onToggleCollapse: (key: string) => void;
}

export const ProblemContextMenu: React.FC<ProblemContextMenuProps> = ({
  contextMenu,
  collapsedFiles,
  onClose,
  onShowQuickFixes,
  onCopyMessage,
  onProblemClick,
  onCopyLocation,
  onCopyFilePath,
  onOpenFile,
  onCopyFileProblems,
  onToggleCollapse,
}) =>
  createPortal(
    <div
      data-ctx-menu
      className="fixed z-[9999] min-w-[220px] bg-jb-menu border border-jb-border rounded-md shadow-2xl py-1 text-[12px] font-sans select-none animate-in fade-in zoom-in-95 duration-75"
      style={{
        left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 240)),
        top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 200)),
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {contextMenu.problem ? (
        <>
          <button
            onClick={() => {
              const prob = contextMenu.problem!;
              onClose();
              onShowQuickFixes(prob);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white group transition-colors"
          >
            <div className="flex items-center gap-2">
              <Lightbulb className="w-3.5 h-3.5 text-jb-amber group-hover:text-white" />
              <span className="text-jb-text group-hover:text-white font-medium">Show Quick-Fixes</span>
            </div>
            <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">Alt+Enter</span>
          </button>

          <button
            onClick={() => {
              const prob = contextMenu.problem!;
              onClose();
              onCopyMessage(prob);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white group transition-colors"
          >
            <div className="flex items-center gap-2">
              <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
              <span className="text-jb-text group-hover:text-white font-medium">Copy Problem Description</span>
            </div>
            <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">Ctrl+C</span>
          </button>

          <button
            onClick={() => {
              const prob = contextMenu.problem!;
              onClose();
              onProblemClick(prob);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white group transition-colors"
          >
            <div className="flex items-center gap-2">
              <ExternalLink className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
              <span className="text-jb-text group-hover:text-white font-medium">Jump to Source</span>
            </div>
            <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">F4</span>
          </button>

          <div className="my-1 border-t border-jb-border/60" />

          <button
            onClick={() => {
              const prob = contextMenu.problem!;
              onClose();
              onCopyLocation(prob);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
          >
            <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
            <span className="group-hover:text-white">Copy Location</span>
          </button>
        </>
      ) : contextMenu.fileGroup ? (
        <>
          <button
            onClick={() => {
              const grp = contextMenu.fileGroup!;
              onClose();
              onCopyFilePath(grp.filePath);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
          >
            <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
            <span className="group-hover:text-white">Copy File Path</span>
          </button>

          <button
            onClick={() => {
              const grp = contextMenu.fileGroup!;
              onClose();
              if (grp.problems[0]) onProblemClick(grp.problems[0]);
              else if (grp.filePath) onOpenFile(grp.filePath, grp.fileName);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
          >
            <div className="flex items-center gap-2">
              <ExternalLink className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
              <span className="group-hover:text-white">Open File</span>
            </div>
            <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">Enter</span>
          </button>

          <div className="my-1 border-t border-jb-border/60" />

          <button
            onClick={() => {
              const grp = contextMenu.fileGroup!;
              onClose();
              onCopyFileProblems(grp);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
          >
            <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
            <span className="group-hover:text-white">Copy All Problems in File</span>
          </button>

          <button
            onClick={() => {
              const grp = contextMenu.fileGroup!;
              onClose();
              onToggleCollapse(grp.filePath || grp.key);
            }}
            className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
          >
            <span className="group-hover:text-white">
              {collapsedFiles.has(contextMenu.fileGroup.filePath || contextMenu.fileGroup.key) ? 'Expand Group' : 'Collapse Group'}
            </span>
          </button>
        </>
      ) : null}
    </div>,
    document.body
  );
