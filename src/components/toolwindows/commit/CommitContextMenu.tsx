import React from 'react';
import { createPortal } from 'react-dom';
import { GitCompare, Plus, Undo2, Trash2, ExternalLink, Terminal } from 'lucide-react';
import { confirmDialog } from '../../../utils/dialogs';

export interface CommitContextMenuState {
  x: number;
  y: number;
  file: string;
  isUnversioned: boolean;
}

interface CommitContextMenuProps {
  contextMenu: CommitContextMenuState;
  selectedFiles: Set<string>;
  workspacePath: string;
  getFullPath: (relOrAbs: string) => string;
  addToVcs: (file: string) => Promise<void>;
  openRollbackModal: (files?: string[]) => void;
  openFile: (path: string, name: string) => Promise<void>;
  deleteFileAndTabs: (fullPath: string) => Promise<void>;
  onOpenDiff: (file: string) => void;
  onClearFocus: () => void;
  onClose: () => void;
}

export const CommitContextMenu: React.FC<CommitContextMenuProps> = ({
  contextMenu,
  selectedFiles,
  workspacePath,
  getFullPath,
  addToVcs,
  openRollbackModal,
  openFile,
  deleteFileAndTabs,
  onOpenDiff,
  onClearFocus,
  onClose,
}) =>
  createPortal(
    <div
      data-ctx-menu
      className="fixed bg-jb-menu border border-jb-border/90 shadow-2xl rounded py-1 min-w-[220px] max-w-xs z-[9999] text-[12px] text-jb-text select-none animate-in fade-in zoom-in-95 duration-75"
      style={{ top: contextMenu.y, left: contextMenu.x }}
      onClick={(e) => e.stopPropagation()}
    >
      {contextMenu.isUnversioned && (
        <button
          onClick={async () => {
            await addToVcs(contextMenu.file);
            onClose();
          }}
          className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between whitespace-nowrap"
        >
          <span className="flex items-center gap-2">
            <Plus className="w-3.5 h-3.5 text-jb-green" />
            Add to VCS
          </span>
          <span className="text-[10px] text-jb-textDim ml-4">Ctrl+Alt+A</span>
        </button>
      )}

      <button
        onClick={() => {
          const targets = selectedFiles.has(contextMenu.file) && selectedFiles.size > 1
            ? Array.from(selectedFiles)
            : [contextMenu.file];
          openRollbackModal(targets);
          onClose();
        }}
        className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between whitespace-nowrap"
      >
        <span className="flex items-center gap-2">
          <Undo2 className="w-3.5 h-3.5 text-jb-amber" />
          Rollback...
        </span>
        <span className="text-[10px] text-jb-textDim ml-4">Ctrl+Alt+Z</span>
      </button>

      <button
        onClick={() => {
          onOpenDiff(contextMenu.file);
          onClose();
        }}
        className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between whitespace-nowrap"
      >
        <span className="flex items-center gap-2">
          <GitCompare className="w-3.5 h-3.5 text-jb-blue" />
          Show Diff
        </span>
        <span className="text-[10px] text-jb-textDim ml-4">Ctrl+D</span>
      </button>

      <button
        onClick={async () => {
          const fullPath = getFullPath(contextMenu.file);
          const fileName = contextMenu.file.split(/[\\/]/).pop() || contextMenu.file;
          await openFile(fullPath, fileName);
          onClose();
        }}
        className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between whitespace-nowrap"
      >
        <span className="flex items-center gap-2">
          <ExternalLink className="w-3.5 h-3.5 text-jb-textDim" />
          Jump to Source
        </span>
        <span className="text-[10px] text-jb-textDim ml-4">F4</span>
      </button>

      <button
        onClick={() => {
          const fullPath = getFullPath(contextMenu.file);
          const dir = contextMenu.file.includes('/') || contextMenu.file.includes('\\')
            ? fullPath.substring(0, Math.max(fullPath.lastIndexOf('/'), fullPath.lastIndexOf('\\')))
            : (workspacePath || '');
          window.dispatchEvent(new CustomEvent('jetide:open-terminal', { detail: { cwd: dir } }));
          onClose();
        }}
        className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2 whitespace-nowrap"
      >
        <Terminal className="w-3.5 h-3.5 text-jb-textDim" />
        <span>Open in Terminal</span>
      </button>

      <div className="h-px bg-jb-border/60 my-1" />

      <button
        onClick={async () => {
          const fullPath = getFullPath(contextMenu.file);
          onClose();
          const ok = await confirmDialog({
            title: 'Move to Trash',
            message: `Move '${contextMenu.file}' to Trash?`,
            okText: 'Move to Trash',
            danger: true,
          });
          if (ok) {
            await deleteFileAndTabs(fullPath);
            onClearFocus();
          }
        }}
        className="w-full px-3 py-1.5 text-left hover:bg-red-700 hover:text-white text-[#E5534B] flex items-center justify-between whitespace-nowrap"
      >
        <span className="flex items-center gap-2">
          <Trash2 className="w-3.5 h-3.5" />
          Move to Trash...
        </span>
        <span className="text-[10px] text-jb-textDim ml-4">Del</span>
      </button>
    </div>,
    document.body
  );
