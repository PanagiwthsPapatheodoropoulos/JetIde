import React from 'react';
import { getFileIcon } from '../../icons/FileIcons';

export interface PushFile {
  status: string;
  path: string;
}

const statusCls = (s: string) => (s === 'A' ? 'text-jb-green' : s === 'D' ? 'text-jb-red' : 'text-jb-blue');

interface PushAffectedFilesPaneProps {
  files: PushFile[];
  selectedHash: string;
  activeRepoPath?: string;
  onOpenDiff: (info: { path: string; hash: string; repo: string }) => void;
}

export const PushAffectedFilesPane: React.FC<PushAffectedFilesPaneProps> = ({
  files,
  selectedHash,
  activeRepoPath,
  onOpenDiff,
}) => (
  <div className="w-[380px] shrink-0 flex flex-col bg-jb-panel">
    <div className="px-3 py-2 border-b border-jb-border bg-jb-sidebar/70 flex items-center justify-between text-[11px] text-jb-textDim font-medium shrink-0">
      <span>Affected Files ({files.length})</span>
      <span className="text-[10.5px] text-jb-textDim/70">Double-click for diff</span>
    </div>
    <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
      {files.length === 0 ? (
        <div className="p-4 text-center text-jb-textDim text-[11.5px]">
          {selectedHash ? 'No file changes recorded for this commit' : 'Select a commit to view its files'}
        </div>
      ) : (
        files.map((f, i) => {
          const fileName = f.path.split(/[\\/]/).pop() || f.path;
          return (
            <div
              key={i}
              onDoubleClick={() => {
                if (activeRepoPath && selectedHash) {
                  onOpenDiff({ path: f.path, hash: selectedHash, repo: activeRepoPath });
                }
              }}
              className="flex items-center gap-2 px-2 py-1 rounded hover:bg-jb-hover cursor-pointer group text-[11.5px]"
              title={`${f.path} (double click to open diff)`}
            >
              <span className={`font-mono font-bold text-[11px] w-3 text-center shrink-0 ${statusCls(f.status)}`}>
                {f.status}
              </span>
              <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                {getFileIcon(fileName)}
              </span>
              <span className="truncate flex-1 text-jb-text group-hover:text-white font-mono text-[11px]">
                {f.path}
              </span>
            </div>
          );
        })
      )}
    </div>
  </div>
);

interface ForcePushConfirmDialogProps {
  onCancel: () => void;
  onConfirm: () => void;
}

export const ForcePushConfirmDialog: React.FC<ForcePushConfirmDialogProps> = ({
  onCancel,
  onConfirm,
}) => (
  <div className="fixed inset-0 bg-black/75 z-[250] flex items-center justify-center p-4">
    <div className="w-full max-w-md bg-jb-panel border border-amber-600/70 rounded-lg p-4 shadow-2xl text-[12px] space-y-3 animate-fade-in">
      <div className="text-amber-400 font-bold text-[13px] flex items-center gap-2">
        <span>⚠</span> Confirm Force Push
      </div>
      <p className="text-jb-text leading-relaxed">
        Force pushing will overwrite the remote branch commit history with your local branch.
        Any commits on the remote that do not exist locally will be lost for other collaborators.
      </p>
      <div className="flex justify-end gap-2 pt-2 border-t border-jb-border">
        <button onClick={onCancel} className="px-3 py-1 rounded hover:bg-jb-hover text-jb-text">
          Cancel
        </button>
        <button
          onClick={onConfirm}
          className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold"
        >
          Proceed with Force Push
        </button>
      </div>
    </div>
  </div>
);
