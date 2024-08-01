import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useIDE } from '../../../context/IDEContext';
import {
  RefreshCw,
  CheckSquare,
  Square,
  MinusSquare,
  ChevronDown,
  ChevronRight,
  GitCompare,
  Plus,
  Undo2,
  Trash2,
  ExternalLink,
  Terminal,
  AlertTriangle,
  GitBranch
} from 'lucide-react';
import { getFileIcon } from '../../icons/FileIcons';
import { DiffViewerModal } from '../../editor/DiffViewerModal';
import { useModifiedIds } from '../../../store/tabStore';
import { isAbsolute, joinPath } from '../../../utils/paths';
import { ConflictResolverModal } from '../../modals/ConflictResolverModal';
import { StashMenu } from './StashMenu';

export const CommitWindow: React.FC = () => {
  const {
    workspacePath,
    gitStatus,
    refreshGit,
    commitChanges,
    push,
    openFile,
    deleteFileAndTabs,
    addToVcs,
    rollbackFiles,
    openRollbackModal,
    tabs
  } = useIDE();

  const [commitMsg, setCommitMsg] = useState('');
  const [amend, setAmend] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [focusedFile, setFocusedFile] = useState<string | null>(null);
  const [conflictFile, setConflictFile] = useState<string | null>(null);
  const [repoList, setRepoList] = useState<Array<{ path: string; name: string; rel: string }>>([]);

  useEffect(() => {
    if (!workspacePath) return;
    let alive = true;
    fetch(`/api/git/repos?path=${encodeURIComponent(workspacePath)}`)
      .then((r) => r.json())
      .then((d) => {
        if (alive && d.success && Array.isArray(d.repos)) setRepoList(d.repos);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [workspacePath]);

  // Collapsible changelist groups
  const [isChangesOpen, setIsChangesOpen] = useState(true);
  const [isUnversionedOpen, setIsUnversionedOpen] = useState(true);

  // Context Menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    file: string;
    isUnversioned: boolean;
  } | null>(null);

  // Helper to filter out internal metadata directories like .jetide and .git
  const isExcludedInternal = (p: string) => {
    const norm = p.replace(/\\/g, '/').toLowerCase();
    return norm === '.jetide' || norm.startsWith('.jetide/') || norm === '.git' || norm.startsWith('.git/');
  };

  // Get changes and unversioned lists dynamically from gitStatus & active tabs
  const unversioned = React.useMemo(() => {
    return (gitStatus?.unversioned || []).filter(p => !isExcludedInternal(p));
  }, [gitStatus?.unversioned]);

  // Instant in-memory sync: include any modified open tabs immediately with 0ms delay
  const modifiedIds = useModifiedIds();
  const modifiedTabPaths = React.useMemo(() => {
    const root = (gitStatus?.repoPath || workspacePath || '').replace(/\\/g, '/').toLowerCase();
    return tabs.filter(t => modifiedIds.has(t.id)).flatMap(t => {
      const tabPath = t.path.replace(/\\/g, '/');
      if (root && tabPath.toLowerCase().startsWith(root.replace(/\/+$/, '') + '/')) {
        return [tabPath.substring(root.replace(/\/+$/, '').length + 1)];
      }
      return [];                                   // not inside the repo: never a "change"
    });
  }, [tabs, modifiedIds, gitStatus?.repoPath, workspacePath]);

  const changes = React.useMemo(() => {
    const base = (gitStatus?.changes || []).filter(p => !isExcludedInternal(p));
    const baseSet = new Set(base.map(p => p.toLowerCase()));
    const unvSet = new Set(unversioned.map(p => p.toLowerCase()));
    for (const m of modifiedTabPaths) {
      if (
        !isExcludedInternal(m) && !baseSet.has(m.toLowerCase()) && !unvSet.has(m.toLowerCase()) &&
        gitStatus?.fileStatuses?.[m.replace(/\\/g, '/')] !== 'ignored'
      ) {
        base.push(m);
        baseSet.add(m.toLowerCase());
      }
    }
    return base;
  }, [gitStatus?.changes, gitStatus?.fileStatuses, unversioned, modifiedTabPaths]);

  // Prune files from selectedFiles that are no longer in changes or unversioned
  useEffect(() => {
    const valid = new Set([...changes, ...unversioned]);
    setSelectedFiles(prev => {
      let changed = false;
      const next = new Set<string>();
      for (const f of prev) {
        if (valid.has(f)) next.add(f);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [changes, unversioned]);

  // Helper to get absolute path for filesystem operations
  const getFullPath = (relOrAbs: string): string => {
    if (isAbsolute(relOrAbs)) return relOrAbs;
    return joinPath(gitStatus?.repoPath || workspacePath, relOrAbs);
  };

  // Selection helpers
  const toggleFile = (file: string) => {
    const next = new Set(selectedFiles);
    if (next.has(file)) next.delete(file);
    else next.add(file);
    setSelectedFiles(next);
  };

  const toggleGroup = (fileList: string[]) => {
    const allSelected = fileList.length > 0 && fileList.every(f => selectedFiles.has(f));
    const next = new Set(selectedFiles);
    if (allSelected) {
      fileList.forEach(f => next.delete(f));
    } else {
      fileList.forEach(f => next.add(f));
    }
    setSelectedFiles(next);
  };

  const getGroupCheckState = (fileList: string[]) => {
    if (fileList.length === 0) return 'none';
    const count = fileList.filter(f => selectedFiles.has(f)).length;
    if (count === 0) return 'none';
    if (count === fileList.length) return 'all';
    return 'some';
  };

  const onAmendToggle = async (val: boolean) => {
    setAmend(val);
    if (val && !commitMsg.trim()) {
      try {
        const repo = gitStatus?.repoPath || workspacePath;
        const res = await fetch(`/api/git/head-message?path=${encodeURIComponent(repo || '')}`);
        const d = await res.json();
        if (d.success && d.message) setCommitMsg(d.message);
      } catch {}
    }
  };

  const handleCommit = async (andPush = false) => {
    if (!commitMsg.trim() && !amend) return;
    if (selectedFiles.size === 0 && !amend) return;   // never commit "everything" implicitly
    const ok = await commitChanges(commitMsg, amend, Array.from(selectedFiles));
    if (!ok) return;                       // keep the message and selection so the user can retry
    if (andPush) {
      await push();
    }
    setCommitMsg('');
    setSelectedFiles(new Set());
    setAmend(false);
  };

  // Right-click context menu handler
  const handleContextMenu = (e: React.MouseEvent, file: string, isUnversioned: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    const x = Math.min(e.clientX, window.innerWidth - 240);
    const y = Math.min(e.clientY, window.innerHeight - 260);
    setContextMenu({ x, y, file, isUnversioned });
    setFocusedFile(file);
  };

  // Close context menu on outside click or escape
  useEffect(() => {
    const handleDown = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.('[data-ctx-menu]')) setContextMenu(null); };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('mousedown', handleDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Keyboard shortcuts: scoped to this panel (a window listener used to delete files while another panel had focus)
  const handleKey = async (e: React.KeyboardEvent) => {
      if (!focusedFile) return;
      const targetTag = (e.target as HTMLElement)?.tagName;
      if (['INPUT', 'TEXTAREA'].includes(targetTag)) return;

      const fullPath = getFullPath(focusedFile);
      const fileName = focusedFile.split(/[\\/]/).pop() || focusedFile;

      if (e.key === 'Delete') {
        e.preventDefault();
        if (window.confirm(`Permanently delete '${fileName}'? This cannot be undone.`)) {
          await deleteFileAndTabs(fullPath);
          setFocusedFile(null);
        }
      } else if (e.key === 'F4') {
        e.preventDefault();
        await openFile(fullPath, fileName);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        setDiffFile(focusedFile);
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'a' && unversioned.includes(focusedFile)) {
        e.preventDefault();
        await addToVcs(focusedFile);
      } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        const targets = selectedFiles.has(focusedFile) && selectedFiles.size > 1
          ? Array.from(selectedFiles)
          : [focusedFile];
        openRollbackModal(targets);
      }
    };

  const getFileTextColor = (file: string, isUnv: boolean) => {
    if (isUnv) return 'text-jb-vcsNew'; // Untracked/new
    // Try multiple key formats that the backend may store under
    const normFwd = file.replace(/\\/g, '/');
    const normBack = file.replace(/\//g, '\\');
    const statuses = gitStatus?.fileStatuses;
    const st = statuses?.[normFwd] ?? statuses?.[normBack] ?? statuses?.[file];
    if (st === 'deleted') return 'text-jb-vcsDeleted line-through';
    if (st === 'added') return 'text-jb-vcsAdded';
    if (st === 'untracked') return 'text-jb-vcsNew';
    return 'text-jb-vcsModified'; // Modified
  };


  const renderFileRow = (file: string, isUnv: boolean) => {
    const isChecked = selectedFiles.has(file);
    const isFocused = focusedFile === file;
    const trimmedFile = file.replace(/[\\/]+$/, '');          // untracked folders come back as "dir/"
    const fileName = trimmedFile.split(/[\\/]/).pop() || file;
    const dirPart = trimmedFile.includes('/') || trimmedFile.includes('\\')
      ? trimmedFile.substring(0, Math.max(trimmedFile.lastIndexOf('/'), trimmedFile.lastIndexOf('\\')))
      : '';

    return (
      <div
        key={file}
        onClick={() => {
          setFocusedFile(file);
          toggleFile(file);
        }}
        onDoubleClick={(e) => {
          e.stopPropagation();
          setDiffFile(file);
        }}
        onContextMenu={(e) => handleContextMenu(e, file, isUnv)}
        className={`group flex items-center justify-between py-1 px-2.5 rounded cursor-pointer text-[12px] transition-colors ${
          isFocused ? 'bg-jb-selection' : 'hover:bg-jb-hover'
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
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
          <span className="shrink-0">{getFileIcon(fileName)}</span>
          <span className={`truncate font-medium ${getFileTextColor(file, isUnv)}`}>
            {fileName}
          </span>
          {dirPart && (
            <span className="truncate text-[11px] text-jb-textDim/80 ml-1">
              ({dirPart})
            </span>
          )}
        </div>

        <button
          onClick={(e) => {
            e.stopPropagation();
            setDiffFile(file);
          }}
          className="opacity-0 group-hover:opacity-100 p-1 hover:bg-jb-panel rounded text-jb-textDim hover:text-white transition-opacity shrink-0"
          title="Show Diff (Ctrl+D)"
        >
          <GitCompare className="w-3.5 h-3.5 text-jb-blue" />
        </button>
      </div>
    );
  };

  const changesCheckState = getGroupCheckState(changes);
  const unversionedCheckState = getGroupCheckState(unversioned);

  return (
    <div
      tabIndex={-1}
      onKeyDown={handleKey}
      className="w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden outline-none"
    >
      {/* HEADER */}
      <div className="h-9 px-3 border-b border-jb-border flex items-center justify-between bg-jb-sidebar text-jb-text shrink-0 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted shrink-0">Commit</span>
          {gitStatus?.isGit && (
            <div
              className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-jb-bg/90 border border-jb-border/70 text-[11px] font-mono text-jb-text hover:border-jb-border max-w-[210px] truncate transition-colors shadow-sm cursor-default"
              title={`${gitStatus.repoName || 'Repo'}: ${gitStatus.branch || 'HEAD'}${gitStatus.upstream ? `\nTracking: ${gitStatus.upstream}` : ''}${gitStatus.repoPath ? `\nPath: ${gitStatus.repoPath}` : ''}${repoList.length > 1 ? `\n(${repoList.length} repositories in workspace)` : ''}`}
            >
              <GitBranch className="w-3 h-3 text-jb-blue shrink-0" />
              <span className="font-semibold text-jb-textDim shrink-0 truncate max-w-[85px]">{gitStatus.repoName || 'repo'}:</span>
              <span className="text-white truncate font-medium">{gitStatus.branch || 'HEAD'}</span>
              {(Boolean(gitStatus.ahead) || Boolean(gitStatus.behind)) && (
                <span className="flex items-center gap-0.5 text-[10px] text-jb-textDim font-sans shrink-0 ml-0.5">
                  {(gitStatus.ahead ?? 0) > 0 && <span className="text-jb-green font-semibold">↑{gitStatus.ahead}</span>}
                  {(gitStatus.behind ?? 0) > 0 && <span className="text-jb-blue font-semibold">↓{gitStatus.behind}</span>}
                </span>
              )}
            </div>
          )}
          {repoList.length > 1 && (
            <span
              className="px-1.5 py-0.2 rounded bg-jb-hover/80 text-[10px] text-jb-textDim font-sans shrink-0"
              title={`Repositories in workspace:\n${repoList.map((r) => `• ${r.name} (${r.rel || '.'})`).join('\n')}`}
            >
              +{repoList.length - 1} repos
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <StashMenu />
          <button onClick={() => refreshGit()} className="p-1 text-jb-textDim hover:text-white rounded" title="Refresh Git Status">
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* CHANGELISTS LIST */}
      <div className="flex-1 overflow-y-auto p-1.5 space-y-2">
        {/* 0. MERGE CONFLICTS */}
        {(gitStatus?.conflicted?.length ?? 0) > 0 && (
          <div>
            <div className="flex items-center gap-1.5 py-1 px-1.5 text-[12px] font-semibold text-jb-amber">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Merge Conflicts ({gitStatus!.conflicted!.length})</span>
            </div>
            <div className="pl-4 space-y-0.5">
              {gitStatus!.conflicted!.map((f) => (
                <div key={f} onClick={() => setConflictFile(f)} className="px-2.5 py-1 rounded cursor-pointer text-[12px] hover:bg-jb-hover truncate text-jb-amber" title="Click to resolve">
                  {f}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 1. CHANGES CHANGELIST */}
        <div>
          <div
            className="flex items-center justify-between py-1 px-1.5 hover:bg-jb-hover/60 rounded cursor-pointer text-[12px] font-semibold text-jb-text"
            onClick={() => setIsChangesOpen(!isChangesOpen)}
          >
            <div className="flex items-center gap-1.5">
              {isChangesOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-jb-textDim" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-jb-textDim" />
              )}
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  toggleGroup(changes);
                }}
                className="cursor-pointer flex items-center"
              >
                {changesCheckState === 'all' && <CheckSquare className="w-3.5 h-3.5 text-jb-blue" />}
                {changesCheckState === 'some' && <MinusSquare className="w-3.5 h-3.5 text-jb-blue" />}
                {changesCheckState === 'none' && <Square className="w-3.5 h-3.5 text-jb-textDim" />}
              </div>
              <span className="tracking-wide">Changes ({changes.length})</span>
            </div>
          </div>

          {isChangesOpen && (
            <div className="pl-4 mt-0.5 space-y-0.5">
              {changes.length === 0 ? (
                <div className="text-[11px] text-jb-textDim py-1 px-2 italic">
                  No tracked changes
                </div>
              ) : (
                changes.map((file) => renderFileRow(file, false))
              )}
            </div>
          )}
        </div>

        {/* 2. UNVERSIONED FILES CHANGELIST */}
        <div>
          <div
            className="flex items-center justify-between py-1 px-1.5 hover:bg-jb-hover/60 rounded cursor-pointer text-[12px] font-semibold text-jb-text"
            onClick={() => setIsUnversionedOpen(!isUnversionedOpen)}
          >
            <div className="flex items-center gap-1.5">
              {isUnversionedOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-jb-textDim" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-jb-textDim" />
              )}
              <div
                onClick={(e) => {
                  e.stopPropagation();
                  toggleGroup(unversioned);
                }}
                className="cursor-pointer flex items-center"
              >
                {unversionedCheckState === 'all' && <CheckSquare className="w-3.5 h-3.5 text-jb-blue" />}
                {unversionedCheckState === 'some' && <MinusSquare className="w-3.5 h-3.5 text-jb-blue" />}
                {unversionedCheckState === 'none' && <Square className="w-3.5 h-3.5 text-jb-textDim" />}
              </div>
              <span className="tracking-wide text-[#73C991]">Unversioned Files ({unversioned.length})</span>
            </div>
          </div>

          {isUnversionedOpen && (
            <div className="pl-4 mt-0.5 space-y-0.5">
              {unversioned.length === 0 ? (
                <div className="text-[11px] text-jb-textDim py-1 px-2 italic">
                  No unversioned files
                </div>
              ) : (
                unversioned.map((file) => renderFileRow(file, true))
              )}
            </div>
          )}
        </div>
      </div>

      {/* COMMIT MESSAGE & ACTIONS */}
      <div className="p-2 border-t border-jb-border bg-jb-sidebar flex flex-col gap-2 shrink-0">
        <textarea
          rows={3}
          placeholder="Commit message"
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          className="w-full bg-jb-bg border border-jb-border rounded p-2 text-white text-[12px] outline-none focus:border-jb-blue resize-none placeholder:text-jb-textDim"
        />

        <div className="flex items-center justify-between text-[11px] text-jb-textDim">
          <label className="flex items-center gap-1 cursor-pointer">
            <input
              type="checkbox"
              checked={amend}
              onChange={(e) => onAmendToggle(e.target.checked)}
              className="accent-jb-blue"
            />
            <span>Amend</span>
          </label>
          <span className="text-[11px] text-jb-textDim">
            {selectedFiles.size} of {changes.length + unversioned.length} selected
          </span>
        </div>

        {commitMsg.split('\n')[0].length > 72 && (
          <div className="text-[10.5px] text-jb-amber flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" />
            <span>Commit subject line exceeds 72 characters ({commitMsg.split('\n')[0].length})</span>
          </div>
        )}

        <div className="flex gap-2">
          <button
            onClick={() => handleCommit(false)}
            disabled={(!commitMsg.trim() && !amend) || (selectedFiles.size === 0 && !amend)}
            className="flex-1 py-1.5 bg-jb-blue hover:bg-blue-600 disabled:opacity-40 text-white rounded font-medium text-[12px] transition-colors shadow-sm"
          >
            Commit
          </button>
          <button
            onClick={() => handleCommit(true)}
            disabled={(!commitMsg.trim() && !amend) || (selectedFiles.size === 0 && !amend)}
            className="flex-1 py-1.5 bg-[#2A3E66] hover:bg-[#344E80] disabled:opacity-40 text-white rounded font-medium text-[12px] transition-colors shadow-sm"
          >
            Commit & Push
          </button>
        </div>
      </div>

      {/* CONTEXT MENU (Rendered via Portal to eliminate stacking / clipping) */}
      {contextMenu &&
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
                  setContextMenu(null);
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
                setContextMenu(null);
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
                setDiffFile(contextMenu.file);
                setContextMenu(null);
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
                setContextMenu(null);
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
                setContextMenu(null);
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
                setContextMenu(null);
                if (window.confirm(`Permanently delete '${contextMenu.file}'? This cannot be undone.`)) {
                  await deleteFileAndTabs(fullPath);
                  setFocusedFile(null);
                }
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-red-700 hover:text-white text-[#E5534B] flex items-center justify-between whitespace-nowrap"
            >
              <span className="flex items-center gap-2">
                <Trash2 className="w-3.5 h-3.5" />
                Delete...
              </span>
              <span className="text-[10px] text-jb-textDim ml-4">Del</span>
            </button>
          </div>,
          document.body
        )}

      <ConflictResolverModal file={conflictFile} onClose={() => setConflictFile(null)} />

      {/* DIFF MODAL */}
      <DiffViewerModal
        isOpen={!!diffFile}
        onClose={() => setDiffFile(null)}
        filePath={diffFile}
        fileList={[...changes, ...unversioned]}
        onNavigateFile={(newPath) => setDiffFile(newPath)}
        refName="HEAD"
      />
    </div>
  );
};
