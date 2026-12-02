import React from 'react';
import { ExternalLink, GitCompare, AlertTriangle } from 'lucide-react';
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
  onOpenFile?: (relPath: string) => void;
}

export const PushAffectedFilesPane: React.FC<PushAffectedFilesPaneProps> = ({
  files,
  selectedHash,
  activeRepoPath,
  onOpenDiff,
  onOpenFile,
}) => (
  <div className="w-[390px] shrink-0 flex flex-col bg-jb-panel">
    <div className="px-3 py-2 border-b border-jb-border bg-jb-sidebar/70 flex items-center justify-between text-[11px] text-jb-textDim font-medium shrink-0">
      <span>Affected Files ({files.length})</span>
      <span className="text-[10.5px] text-jb-textDim/80">Double-click to preview / diff</span>
    </div>
    <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
      {files.length === 0 ? (
        <div className="p-4 text-center text-jb-textDim text-[11.5px]">
          {selectedHash ? 'No file changes recorded for this commit' : 'Select a commit to view its files'}
        </div>
      ) : (
        files.map((f, i) => {
          const fileName = f.path.split(/[\\/]/).pop() || f.path;
          const isDeleted = f.status === 'D';
          return (
            <div
              key={i}
              onDoubleClick={() => {
                if (activeRepoPath && selectedHash) {
                  onOpenDiff({ path: f.path, hash: selectedHash, repo: activeRepoPath });
                }
              }}
              className="flex items-center gap-2 px-2 py-1 rounded hover:bg-jb-hover cursor-pointer group text-[11.5px]"
              title={`${f.path} (double-click to preview diff)`}
            >
              <span className={`font-mono font-bold text-[10.5px] w-3.5 text-center shrink-0 ${statusCls(f.status)}`}>
                {f.status}
              </span>
              <span className="w-4 h-4 shrink-0 flex items-center justify-center">
                {getFileIcon(fileName)}
              </span>
              <span className={`truncate flex-1 font-mono text-[11px] ${isDeleted ? 'text-jb-vcsDeleted/85 line-through' : 'text-jb-text group-hover:text-white'}`}>
                {f.path}
              </span>
              <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 shrink-0 transition-opacity">
                {!isDeleted && onOpenFile && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenFile(f.path);
                    }}
                    className="p-1 rounded hover:bg-jb-panel text-jb-textDim hover:text-white"
                    title="Open File in Tab"
                  >
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
                {activeRepoPath && selectedHash && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenDiff({ path: f.path, hash: selectedHash, repo: activeRepoPath });
                    }}
                    className="p-1 rounded hover:bg-jb-panel text-jb-textDim hover:text-jb-blue"
                    title="Preview Diff"
                  >
                    <GitCompare className="w-3 h-3" />
                  </button>
                )}
              </div>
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
  <div className="fixed inset-0 jb-modal-backdrop z-[250] flex items-center justify-center p-4">
    <div className="w-full max-w-md jb-modal-card modal-card border-amber-500/60 p-4 text-[12px] space-y-3">
      <div className="text-amber-400 font-semibold text-[13px] flex items-center gap-2">
        <AlertTriangle className="w-4 h-4 shrink-0" />
        <span>Confirm Force Push</span>
      </div>
      <p className="text-jb-text leading-relaxed">
        Force pushing will overwrite the remote branch commit history with your local branch.
        Any commits on the remote that do not exist locally will be lost for other collaborators.
      </p>
      <div className="flex justify-end gap-2 pt-2.5 border-t border-jb-border">
        <button onClick={onCancel} className="px-3.5 py-1.5 jb-btn-secondary text-[12px]">
          Cancel
        </button>
        <button
          onClick={onConfirm}
          className="px-3.5 py-1.5 rounded-md bg-amber-600 hover:bg-amber-500 text-white font-semibold border border-white/15 shadow-sm"
        >
          Proceed with Force Push
        </button>
      </div>
    </div>
  </div>
);
