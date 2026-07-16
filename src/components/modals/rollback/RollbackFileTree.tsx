import React from 'react';
import { CheckSquare, Square, MinusSquare, Folder, FolderOpen } from 'lucide-react';
import { getFileIcon } from '../../icons/FileIcons';

interface RollbackFileTreeProps {
  allFiles: string[];
  directoryGroups: Record<string, string[]>;
  selectedFiles: Set<string>;
  focusedFile: string | null;
  groupByDir: boolean;
  collapsedDirs: Set<string>;
  allCheckState: 'all' | 'some' | 'none';
  fileStatuses?: Record<string, string>;
  unversioned?: string[];
  onToggleAll: () => void;
  onToggleFile: (file: string) => void;
  onToggleDirectoryGroup: (dirFiles: string[]) => void;
  onToggleCollapsedDir: (dir: string) => void;
  onFocusFile: (file: string) => void;
  onOpenDiff: (file: string) => void;
}

export const RollbackFileTree: React.FC<RollbackFileTreeProps> = ({
  allFiles,
  directoryGroups,
  selectedFiles,
  focusedFile,
  groupByDir,
  collapsedDirs,
  allCheckState,
  fileStatuses,
  unversioned,
  onToggleAll,
  onToggleFile,
  onToggleDirectoryGroup,
  onToggleCollapsedDir,
  onFocusFile,
  onOpenDiff,
}) => {
  const getFileBadge = (file: string) => {
    const norm = file.replace(/\\/g, '/');
    const st = fileStatuses?.[norm] || (unversioned?.includes(norm) ? 'untracked' : 'modified');
    if (st === 'untracked') {
      return <span className="font-mono text-[11px] font-bold text-jb-vcsNew px-1" title="Untracked">?</span>;
    }
    if (st === 'added') {
      return <span className="font-mono text-[11px] font-bold text-jb-vcsAdded px-1" title="Added">a</span>;
    }
    if (st === 'deleted') {
      return <span className="font-mono text-[11px] font-bold text-jb-vcsDeleted px-1" title="Deleted">d</span>;
    }
    return <span className="font-mono text-[11px] font-bold text-jb-blue italic px-1" title="Modified">m</span>;
  };

  return (
    <div className="m-3 border border-jb-border/70 rounded bg-jb-bg/90 h-[260px] max-h-[40vh] overflow-y-auto p-1 text-[12px] divide-y divide-jb-border/10">
      {allFiles.length === 0 ? (
        <div className="flex items-center justify-center h-full text-jb-textDim text-[12px]">
          No local changes to roll back
        </div>
      ) : (
        <div>
          {/* ROOT CHANGES ROW */}
          <div
            className="flex items-center gap-1.5 py-1 px-2 hover:bg-jb-hover/40 rounded cursor-pointer font-medium text-white"
            onClick={onToggleAll}
          >
            <div
              onClick={(e) => { e.stopPropagation(); onToggleAll(); }}
              className="shrink-0 cursor-pointer"
            >
              {allCheckState === 'all' ? (
                <CheckSquare className="w-3.5 h-3.5 text-jb-blue" />
              ) : allCheckState === 'some' ? (
                <MinusSquare className="w-3.5 h-3.5 text-jb-blue" />
              ) : (
                <Square className="w-3.5 h-3.5 text-jb-textDim" />
              )}
            </div>
            <span className="font-semibold text-white">Changes</span>
            <span className="text-jb-textDim text-[11px] font-normal">
              {allFiles.length} {allFiles.length === 1 ? 'file' : 'files'}
            </span>
          </div>

          {/* TREE ITEMS */}
          <div className="pl-3.5 space-y-0.5">
            {groupByDir ? (
              Object.entries(directoryGroups).map(([dir, dirFiles]) => {
                const isCollapsed = collapsedDirs.has(dir);
                const allDirChecked = dirFiles.every(f => selectedFiles.has(f));
                const someDirChecked = dirFiles.some(f => selectedFiles.has(f));

                return (
                  <div key={dir || 'root'}>
                    {dir && (
                      <div
                        onClick={() => onToggleCollapsedDir(dir)}
                        className="flex items-center gap-1.5 py-0.5 px-2 hover:bg-jb-hover/40 rounded cursor-pointer text-jb-text"
                      >
                        <div
                          onClick={(e) => {
                            e.stopPropagation();
                            onToggleDirectoryGroup(dirFiles);
                          }}
                          className="shrink-0 cursor-pointer"
                        >
                          {allDirChecked ? (
                            <CheckSquare className="w-3.5 h-3.5 text-jb-blue" />
                          ) : someDirChecked ? (
                            <MinusSquare className="w-3.5 h-3.5 text-jb-blue" />
                          ) : (
                            <Square className="w-3.5 h-3.5 text-jb-textDim" />
                          )}
                        </div>
                        {isCollapsed ? (
                          <Folder className="w-3.5 h-3.5 text-jb-blue shrink-0" />
                        ) : (
                          <FolderOpen className="w-3.5 h-3.5 text-jb-blue shrink-0" />
                        )}
                        <span className="font-medium text-white truncate">{dir}</span>
                        <span className="text-jb-textDim text-[10.5px]">
                          {dirFiles.length} {dirFiles.length === 1 ? 'file' : 'files'}
                        </span>
                      </div>
                    )}

                    {(!dir || !isCollapsed) && (
                      <div className={dir ? 'pl-4' : ''}>
                        {dirFiles.map(file => {
                          const isChecked = selectedFiles.has(file);
                          const isFocused = focusedFile === file;
                          const trimmed = file.replace(/[\\/]+$/, '');
                          const fileName = trimmed.split(/[\\/]/).pop() || file;

                          return (
                            <div
                              key={file}
                              onClick={() => {
                                onFocusFile(file);
                              }}
                              onDoubleClick={() => onOpenDiff(file)}
                              className={`flex items-center justify-between py-1 px-2 rounded cursor-pointer text-[12px] transition-colors ${
                                isFocused
                                  ? 'bg-jb-selection text-white font-medium'
                                  : 'hover:bg-jb-hover/60 text-jb-text'
                              }`}
                            >
                              <div className="flex items-center gap-1.5 min-w-0 flex-1 mr-2">
                                <div
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onToggleFile(file);
                                  }}
                                  className="shrink-0 cursor-pointer"
                                >
                                  {isChecked ? (
                                    <CheckSquare className="w-3.5 h-3.5 text-jb-blue" />
                                  ) : (
                                    <Square className="w-3.5 h-3.5 text-jb-textDim" />
                                  )}
                                </div>
                                {getFileBadge(file)}
                                <span className="shrink-0">{getFileIcon(fileName)}</span>
                                <span className="truncate text-white">{fileName}</span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              allFiles.map(file => {
                const isChecked = selectedFiles.has(file);
                const isFocused = focusedFile === file;
                const trimmed = file.replace(/[\\/]+$/, '');
                const fileName = trimmed.split(/[\\/]/).pop() || file;
                const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
                const dirPart = lastSlash !== -1 ? trimmed.substring(0, lastSlash) : '';

                return (
                  <div
                    key={file}
                    onClick={() => {
                      onFocusFile(file);
                    }}
                    onDoubleClick={() => onOpenDiff(file)}
                    className={`flex items-center justify-between py-1 px-2 rounded cursor-pointer text-[12px] transition-colors ${
                      isFocused
                        ? 'bg-jb-selection text-white font-medium'
                        : 'hover:bg-jb-hover/60 text-jb-text'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 min-w-0 flex-1 mr-2">
                      <div
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFile(file);
                        }}
                        className="shrink-0 cursor-pointer"
                      >
                        {isChecked ? (
                          <CheckSquare className="w-3.5 h-3.5 text-jb-blue" />
                        ) : (
                          <Square className="w-3.5 h-3.5 text-jb-textDim" />
                        )}
                      </div>
                      {getFileBadge(file)}
                      <span className="shrink-0">{getFileIcon(fileName)}</span>
                      <span className="truncate text-white">{fileName}</span>
                      {dirPart && (
                        <span className="text-[11px] text-jb-textDim/70 truncate ml-1">
                          ({dirPart})
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
