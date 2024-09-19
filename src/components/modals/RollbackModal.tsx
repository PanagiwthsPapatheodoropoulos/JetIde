import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useIDE } from '../../context/IDEContext';
import {
  X,
  CheckSquare,
  Square,
  MinusSquare,
  GitCompare,
  Eye,
  ChevronsUpDown,
  Folder,
  FolderOpen
} from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { JetIDELogo } from '../icons/JetBrainsIcons';
import { DiffViewerModal } from '../editor/DiffViewerModal';
import { useModifiedIds } from '../../store/tabStore';

export const RollbackModal: React.FC = () => {
  const {
    workspacePath,
    gitStatus,
    rollbackFiles,
    rollbackModalOpen,
    rollbackInitialFiles,
    closeRollbackModal,
    tabs,
  } = useIDE();

  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
  const [deleteLocalCopies, setDeleteLocalCopies] = useState<boolean>(false);
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [groupByDir, setGroupByDir] = useState<boolean>(true);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const modifiedIds = useModifiedIds();

  // Helper to filter out internal metadata directories
  const isExcludedInternal = (p: string) => {
    const norm = p.replace(/\\/g, '/').toLowerCase();
    return norm === '.jetide' || norm.startsWith('.jetide/') || norm === '.git' || norm.startsWith('.git/');
  };

  // Compute all available uncommitted files
  const allFiles = useMemo(() => {
    const root = (gitStatus?.repoPath || workspacePath || '').replace(/\\/g, '/').toLowerCase();
    const result = new Set<string>();

    // 1. Files from gitStatus.changes
    for (const p of gitStatus?.changes || []) {
      if (!isExcludedInternal(p)) result.add(p);
    }

    // 2. Files from gitStatus.unversioned
    for (const p of gitStatus?.unversioned || []) {
      if (!isExcludedInternal(p)) result.add(p);
    }

    // 3. Modified open tabs
    for (const t of tabs) {
      if (modifiedIds.has(t.id)) {
        const tabPath = t.path.replace(/\\/g, '/');
        if (root && tabPath.toLowerCase().startsWith(root.replace(/\/+$/, '') + '/')) {
          const rel = tabPath.substring(root.replace(/\/+$/, '').length + 1);
          if (!isExcludedInternal(rel) && gitStatus?.fileStatuses?.[rel] !== 'ignored') {
            result.add(rel);
          }
        }
      }
    }

    return Array.from(result).sort();
  }, [gitStatus?.changes, gitStatus?.unversioned, gitStatus?.fileStatuses, gitStatus?.repoPath, workspacePath, tabs, modifiedIds]);

  // Group files by directory
  const directoryGroups = useMemo(() => {
    const groups: Record<string, string[]> = {};
    for (const f of allFiles) {
      const trimmed = f.replace(/[\\/]+$/, '');
      const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
      const dir = lastSlash !== -1 ? trimmed.substring(0, lastSlash) : '';
      if (!groups[dir]) groups[dir] = [];
      groups[dir].push(f);
    }
    return groups;
  }, [allFiles]);

  // Initialize selected files when modal opens
  const initializedRef = useRef(false);
  useEffect(() => {
    if (rollbackModalOpen) {
      if (initializedRef.current) return;
      initializedRef.current = true;
      setIsLoading(false);
      setDeleteLocalCopies(false);

      if (rollbackInitialFiles && rollbackInitialFiles.length > 0) {
        // Pre-select files that were passed
        const initialSet = new Set(rollbackInitialFiles.map(f => f.replace(/\\/g, '/')));
        setSelectedFiles(initialSet);
        setFocusedFile(rollbackInitialFiles[0].replace(/\\/g, '/'));
      } else {
        // Select all files by default (IntelliJ behavior)
        setSelectedFiles(new Set(allFiles));
        setFocusedFile(allFiles[0] || null);
      }
    } else {
      initializedRef.current = false;
    }
  }, [rollbackModalOpen, rollbackInitialFiles, allFiles]);

  if (!rollbackModalOpen) return null;

  // Toggle single file
  const toggleFile = (file: string) => {
    setSelectedFiles(prev => {
      const next = new Set(prev);
      if (next.has(file)) next.delete(file);
      else next.add(file);
      return next;
    });
  };

  // Toggle all files
  const toggleAll = () => {
    if (selectedFiles.size === allFiles.length) {
      setSelectedFiles(new Set());
    } else {
      setSelectedFiles(new Set(allFiles));
    }
  };

  // Toggle directory group
  const toggleDirectoryGroup = (dirFiles: string[]) => {
    const allChecked = dirFiles.every(f => selectedFiles.has(f));
    setSelectedFiles(prev => {
      const next = new Set(prev);
      if (allChecked) {
        dirFiles.forEach(f => next.delete(f));
      } else {
        dirFiles.forEach(f => next.add(f));
      }
      return next;
    });
  };

  // Check state for root
  const allCheckState: 'all' | 'some' | 'none' =
    allFiles.length === 0
      ? 'none'
      : selectedFiles.size === allFiles.length
      ? 'all'
      : selectedFiles.size > 0
      ? 'some'
      : 'none';

  // Status counts
  let modifiedCount = 0;
  let addedCount = 0;
  let deletedCount = 0;
  let untrackedCount = 0;

  for (const f of allFiles) {
    const norm = f.replace(/\\/g, '/');
    const st = gitStatus?.fileStatuses?.[norm] || (gitStatus?.unversioned?.includes(norm) ? 'untracked' : 'modified');
    if (st === 'untracked') untrackedCount++;
    else if (st === 'added') addedCount++;
    else if (st === 'deleted') deletedCount++;
    else modifiedCount++;
  }

  // Handle Rollback
  const handleRollback = async () => {
    if (selectedFiles.size === 0 || isLoading) return;
    setIsLoading(true);
    try {
      const fileList = Array.from(selectedFiles);
      await rollbackFiles(fileList, deleteLocalCopies);
      closeRollbackModal();
    } catch {
      // rollbackFiles handles notifications
    } finally {
      setIsLoading(false);
    }
  };

  // Handle Keyboard Navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      closeRollbackModal();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || (e.target as HTMLElement).tagName !== 'BUTTON')) {
      e.preventDefault();
      handleRollback();
    } else if (e.altKey && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      setDeleteLocalCopies(prev => !prev);
    } else if (e.key === ' ' && focusedFile) {
      e.preventDefault();
      toggleFile(focusedFile);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const idx = allFiles.indexOf(focusedFile || '');
      const nextIdx = (idx + 1) % allFiles.length;
      if (allFiles[nextIdx]) setFocusedFile(allFiles[nextIdx]);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const idx = allFiles.indexOf(focusedFile || '');
      const prevIdx = (idx - 1 + allFiles.length) % allFiles.length;
      if (allFiles[prevIdx]) setFocusedFile(allFiles[prevIdx]);
    }
  };

  const getFileBadge = (file: string) => {
    const norm = file.replace(/\\/g, '/');
    const st = gitStatus?.fileStatuses?.[norm] || (gitStatus?.unversioned?.includes(norm) ? 'untracked' : 'modified');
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
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-[2px] z-[250] flex items-center justify-center p-4 font-sans select-none animate-fade-in"
      onClick={closeRollbackModal}
      onKeyDown={handleKeyDown}
    >
      <div
        className="w-[520px] max-w-[94vw] bg-jb-panel border border-jb-border/90 rounded-lg shadow-2xl flex flex-col overflow-hidden text-jb-text text-[12.5px]"
        onClick={(e) => e.stopPropagation()}
        tabIndex={0}
      >
        {/* TITLE BAR */}
        <div className="h-9 px-3.5 border-b border-jb-border bg-jb-sidebar flex items-center justify-between select-none shrink-0">
          <div className="flex items-center gap-2">
            <JetIDELogo className="w-4 h-4 shrink-0" />
            <span className="font-semibold text-white text-[12.5px]">Rollback Changes</span>
          </div>

          <button
            onClick={closeRollbackModal}
            className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors"
            title="Close (Esc)"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* TOOLBAR */}
        <div className="h-8 px-3 border-b border-jb-border/70 bg-jb-sidebar/60 flex items-center justify-between text-jb-textDim shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              onClick={() => setGroupByDir(prev => !prev)}
              className={`p-1 rounded hover:bg-jb-hover transition-colors ${groupByDir ? 'text-jb-blue' : 'text-jb-textDim'}`}
              title={groupByDir ? 'Flat list' : 'Group by Directory'}
            >
              <GitCompare className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={() => focusedFile && setDiffFile(focusedFile)}
              disabled={!focusedFile}
              className="p-1 rounded hover:bg-jb-hover disabled:opacity-30 text-jb-textDim hover:text-white transition-colors"
              title="Show Diff"
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            {groupByDir && (
              <button
                onClick={() => {
                  if (collapsedDirs.size > 0) setCollapsedDirs(new Set());
                  else setCollapsedDirs(new Set(Object.keys(directoryGroups)));
                }}
                className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors"
                title="Expand / Collapse All"
              >
                <ChevronsUpDown className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* CHANGES TREE / LIST */}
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
                onClick={toggleAll}
              >
                <div
                  onClick={(e) => { e.stopPropagation(); toggleAll(); }}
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
                            onClick={() => {
                              setCollapsedDirs(prev => {
                                const next = new Set(prev);
                                if (next.has(dir)) next.delete(dir);
                                else next.add(dir);
                                return next;
                              });
                            }}
                            className="flex items-center gap-1.5 py-0.5 px-2 hover:bg-jb-hover/40 rounded cursor-pointer text-jb-text"
                          >
                            <div
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleDirectoryGroup(dirFiles);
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
                                    setFocusedFile(file);
                                  }}
                                  onDoubleClick={() => setDiffFile(file)}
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
                                        toggleFile(file);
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
                          setFocusedFile(file);
                        }}
                        onDoubleClick={() => setDiffFile(file)}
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
                              toggleFile(file);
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

        {/* SUMMARY & OPTIONS BAR */}
        <div className="px-3.5 py-1 flex flex-col gap-1 select-none text-[12px]">
          <div className="text-jb-textDim text-[11.5px]">
            {modifiedCount > 0 && <span>{modifiedCount} modified</span>}
            {addedCount > 0 && <span>{modifiedCount > 0 ? ', ' : ''}{addedCount} added</span>}
            {deletedCount > 0 && <span>{(modifiedCount > 0 || addedCount > 0) ? ', ' : ''}{deletedCount} deleted</span>}
            {untrackedCount > 0 && <span>{(modifiedCount > 0 || addedCount > 0 || deletedCount > 0) ? ', ' : ''}{untrackedCount} untracked</span>}
            {allFiles.length === 0 && <span>0 files</span>}
          </div>

          <label className="flex items-center gap-2 cursor-pointer text-jb-text select-none text-[12px] py-1">
            <input
              type="checkbox"
              checked={deleteLocalCopies}
              onChange={(e) => setDeleteLocalCopies(e.target.checked)}
              className="accent-jb-blue rounded cursor-pointer"
            />
            <span>
              <span className="underline font-medium">D</span>elete local copies of added files
            </span>
          </label>
        </div>

        {/* BOTTOM ACTION BUTTONS */}
        <div className="px-3.5 py-2.5 border-t border-jb-border/80 bg-jb-sidebar/50 flex items-center justify-end gap-2.5 shrink-0 select-none">
          <button
            onClick={handleRollback}
            disabled={selectedFiles.size === 0 || isLoading}
            className="px-5 py-1.5 rounded bg-jb-blue hover:bg-blue-600 disabled:opacity-40 text-white font-medium text-[12px] shadow-sm transition-colors"
          >
            {isLoading ? 'Rolling back...' : 'Rollback'}
          </button>
          <button
            onClick={closeRollbackModal}
            className="px-4 py-1.5 rounded bg-jb-sidebar hover:bg-jb-hover border border-jb-border/70 text-jb-text text-[12px] transition-colors"
          >
            Close
          </button>
        </div>
      </div>

      {/* DIFF MODAL */}
      <DiffViewerModal
        isOpen={!!diffFile}
        onClose={() => setDiffFile(null)}
        filePath={diffFile}
        refName="HEAD"
      />
    </div>
  );
};
