import React, { useState, useEffect } from 'react';
import { useIDE } from '../../../context/IDEContext';
import { ChevronDown, ChevronRight, AlertTriangle, Plus } from 'lucide-react';
import { parseGitRemoteHost, Remote, GitHostDetails } from '../../../utils/gitHost';
import { ManageRemotesModal } from '../../modals/ManageRemotesModal';
import { DiffViewerModal } from '../../editor/DiffViewerModal';
import { useModifiedIds } from '../../../store/tabStore';
import { isAbsolute, joinPath } from '../../../utils/paths';
import { ConflictResolverModal } from '../../modals/ConflictResolverModal';
import { confirmDialog } from '../../../utils/dialogs';
import { CommitHeaderAndRemoteBar } from './CommitHeaderAndRemoteBar';
import { CommitFileRow, isExcludedInternal } from './CommitFileRow';
import { CommitContextMenu, CommitContextMenuState } from './CommitContextMenu';
import { VirtualRows } from '../../common/VirtualRows';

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
  const [remotes, setRemotes] = useState<Remote[]>([]);
  const [manageRemotesOpen, setManageRemotesOpen] = useState(false);

  const activeRepoPath = gitStatus?.repoPath || workspacePath;

  const loadRemotes = React.useCallback(async () => {
    if (!activeRepoPath) return;
    try {
      const res = await fetch(`/api/git/remotes?path=${encodeURIComponent(activeRepoPath)}`);
      const data = await res.json();
      if (data.success && Array.isArray(data.remotes)) {
        setRemotes(data.remotes);
      }
    } catch {
      // Fallback: uses gitStatus.remotes
    }
  }, [activeRepoPath]);

  useEffect(() => {
    void loadRemotes();
  }, [loadRemotes]);

  useEffect(() => {
    const handleRefresh = () => { void loadRemotes(); };
    window.addEventListener('jetide:git-refresh', handleRefresh);
    return () => window.removeEventListener('jetide:git-refresh', handleRefresh);
  }, [loadRemotes]);

  const remoteHostDetails = React.useMemo<GitHostDetails | null>(() => {
    if (remotes.length > 0) {
      const primary = remotes.find(r => r.name === 'origin') || remotes[0];
      const parsed = parseGitRemoteHost(primary.fetchUrl || primary.pushUrl, primary.name);
      if (parsed) return parsed;
    }
    if (gitStatus?.remotes && gitStatus.remotes.length > 0) {
      const primary = gitStatus.remotes.find(r => r.name === 'origin') || gitStatus.remotes[0];
      const url = primary.fetchUrl || primary.url || primary.pushUrl || '';
      const parsed = parseGitRemoteHost(url, primary.name);
      if (parsed) return parsed;
    }
    return null;
  }, [remotes, gitStatus?.remotes]);

  const allRemotesCount = remotes.length > 0 ? remotes.length : (gitStatus?.remotes?.length || 0);

  const openRemoteWeb = (url: string) => {
    if (!/^https?:\/\//i.test(url)) return;
    fetch('/api/env/open-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    }).catch(() => {
      window.open(url, '_blank', 'noopener,noreferrer');
    });
  };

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
  const [contextMenu, setContextMenu] = useState<CommitContextMenuState | null>(null);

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
      const ok = await confirmDialog({
        title: 'Move to Trash',
        message: `Move '${fileName}' to Trash?`,
        okText: 'Move to Trash',
        danger: true,
      });
      if (ok) {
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
      const selUnv = unversioned.filter((f) => selectedFiles.has(f));
      await addToVcs(selectedFiles.has(focusedFile) && selUnv.length > 1 ? selUnv : focusedFile);
    } else if ((e.ctrlKey || e.metaKey) && e.altKey && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      const targets = selectedFiles.has(focusedFile) && selectedFiles.size > 1
        ? Array.from(selectedFiles)
        : [focusedFile];
      openRollbackModal(targets);
    }
  };

  const changesCheckState = getGroupCheckState(changes);
  const unversionedCheckState = getGroupCheckState(unversioned);

  return (
    <div
      tabIndex={-1}
      onKeyDown={handleKey}
      onContextMenu={(e) => e.preventDefault()}
      className="w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden outline-none"
    >
      <CommitHeaderAndRemoteBar
        gitStatus={gitStatus}
        repoList={repoList}
        remoteHostDetails={remoteHostDetails}
        allRemotesCount={allRemotesCount}
        onRefresh={() => { refreshGit(); void loadRemotes(); }}
        onOpenRemoteWeb={openRemoteWeb}
        onOpenManageRemotes={() => setManageRemotesOpen(true)}
      />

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
              <input
                type="checkbox"
                checked={changesCheckState === 'all'}
                ref={(el) => { if (el) el.indeterminate = changesCheckState === 'some'; }}
                onChange={() => toggleGroup(changes)}
                onClick={(e) => e.stopPropagation()}
                aria-label="Select all tracked changes"
                className="jb-checkbox"
              />
              <span className="tracking-wide tabular-nums">Changes ({changes.length})</span>
            </div>
          </div>

          {isChangesOpen && (
            <div className="pl-4 mt-0.5 space-y-0.5">
              {changes.length === 0 ? (
                <div className="text-[11px] text-jb-textDim py-1 px-2 italic">
                  No tracked changes
                </div>
              ) : (
                <VirtualRows
                  items={changes}
                  rowHeight={24}
                  maxHeight={320}
                  className="space-y-0.5"
                  renderRow={(file) => (
                    <CommitFileRow
                      key={file}
                      file={file}
                      isUnv={false}
                      isChecked={selectedFiles.has(file)}
                      isFocused={focusedFile === file}
                      fileStatuses={gitStatus?.fileStatuses}
                      onSelectAndToggle={(f) => { setFocusedFile(f); toggleFile(f); }}
                      onToggleCheckbox={toggleFile}
                      onOpenDiff={setDiffFile}
                      onOpenFile={(f) => {
                        const fn = f.split(/[\\/]/).pop() || f;
                        void openFile(getFullPath(f), fn);
                      }}
                      onContextMenu={handleContextMenu}
                    />
                  )}
                />
              )}
            </div>
          )}
        </div>

        {/* 2. UNVERSIONED FILES CHANGELIST */}
        <div>
          <div
            className="flex items-center justify-between py-1 px-1.5 hover:bg-jb-hover/60 rounded cursor-pointer text-[12px] font-semibold text-jb-text"
            onClick={() => setIsUnversionedOpen(!isUnversionedOpen)}
            onContextMenu={(e) => {
              if (!unversioned.length) return;
              e.preventDefault();
              e.stopPropagation();
              setContextMenu({
                x: Math.min(e.clientX, window.innerWidth - 240),
                y: Math.min(e.clientY, window.innerHeight - 260),
                file: unversioned[0],
                isUnversioned: true,
                isGroup: true,
              });
            }}
          >
            <div className="flex items-center gap-1.5">
              {isUnversionedOpen ? (
                <ChevronDown className="w-3.5 h-3.5 text-jb-textDim" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-jb-textDim" />
              )}
              <input
                type="checkbox"
                checked={unversionedCheckState === 'all'}
                ref={(el) => { if (el) el.indeterminate = unversionedCheckState === 'some'; }}
                onChange={() => toggleGroup(unversioned)}
                onClick={(e) => e.stopPropagation()}
                aria-label="Select all unversioned files"
                className="jb-checkbox"
              />
              <span className="tracking-wide text-jb-vcsNew tabular-nums">Unversioned Files ({unversioned.length})</span>
            </div>
            {unversioned.length > 0 && (() => {
              const selUnv = unversioned.filter((f) => selectedFiles.has(f));
              const targets = selUnv.length > 0 ? selUnv : unversioned;
              return (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    void addToVcs(targets);
                  }}
                  className="px-1.5 py-0.5 rounded text-[10.5px] font-medium text-jb-green hover:bg-jb-green/15 flex items-center gap-1 shrink-0"
                  title={selUnv.length > 0 ? `Add ${selUnv.length} selected file(s) to VCS` : `Add all ${unversioned.length} unversioned files to VCS`}
                >
                  <Plus className="w-3 h-3" />
                  <span>Add{selUnv.length > 0 ? ` (${selUnv.length})` : ' all'}</span>
                </button>
              );
            })()}
          </div>

          {isUnversionedOpen && (
            <div className="pl-4 mt-0.5 space-y-0.5">
              {unversioned.length === 0 ? (
                <div className="text-[11px] text-jb-textDim py-1 px-2 italic">
                  No unversioned files
                </div>
              ) : (
                <VirtualRows
                  items={unversioned}
                  rowHeight={24}
                  maxHeight={320}
                  className="space-y-0.5"
                  renderRow={(file) => (
                    <CommitFileRow
                      key={file}
                      file={file}
                      isUnv={true}
                      isChecked={selectedFiles.has(file)}
                      isFocused={focusedFile === file}
                      fileStatuses={gitStatus?.fileStatuses}
                      onSelectAndToggle={(f) => { setFocusedFile(f); toggleFile(f); }}
                      onToggleCheckbox={toggleFile}
                      onOpenDiff={setDiffFile}
                      onOpenFile={(f) => {
                        const fn = f.split(/[\\/]/).pop() || f;
                        void openFile(getFullPath(f), fn);
                      }}
                      onContextMenu={handleContextMenu}
                    />
                  )}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* COMMIT MESSAGE & ACTIONS */}
      <div className="p-2.5 border-t border-jb-border bg-jb-sidebar flex flex-col gap-2 shrink-0">
        <textarea
          rows={3}
          placeholder="Commit message"
          value={commitMsg}
          onChange={(e) => setCommitMsg(e.target.value)}
          className="w-full bg-jb-bg border border-jb-border rounded-md p-2 text-white text-[12px] outline-none focus:border-jb-blue focus:ring-1 focus:ring-jb-blue/40 resize-none placeholder:text-jb-textDim transition-all"
        />

        <div className="flex items-center justify-between text-[11px] text-jb-textDim">
          <label className="flex items-center gap-1.5 cursor-pointer hover:text-jb-text">
            <input
              type="checkbox"
              checked={amend}
              onChange={(e) => onAmendToggle(e.target.checked)}
              className="jb-checkbox"
            />
            <span>Amend</span>
          </label>
          <span className="text-[11px] text-jb-textDim tabular-nums">
            {selectedFiles.size} of {changes.length + unversioned.length} selected
          </span>
        </div>

        {commitMsg.split('\n')[0].length > 72 && (
          <div className="text-[10.5px] text-jb-amber flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" />
            <span className="tabular-nums">Commit subject line exceeds 72 characters ({commitMsg.split('\n')[0].length})</span>
          </div>
        )}

        <div className="flex gap-2">
          <button
            onClick={() => handleCommit(false)}
            disabled={(!commitMsg.trim() && !amend) || (selectedFiles.size === 0 && !amend)}
            className="flex-1 py-1.5 jb-btn-primary text-[12px]"
          >
            Commit
          </button>
          <button
            onClick={() => handleCommit(true)}
            disabled={(!commitMsg.trim() && !amend) || (selectedFiles.size === 0 && !amend)}
            className="flex-1 py-1.5 jb-btn-secondary text-[12px]"
          >
            Commit & Push
          </button>
        </div>
      </div>

      {contextMenu && (
        <CommitContextMenu
          contextMenu={contextMenu}
          selectedFiles={selectedFiles}
          unversioned={unversioned}
          workspacePath={workspacePath}
          getFullPath={getFullPath}
          addToVcs={addToVcs}
          openRollbackModal={openRollbackModal}
          openFile={openFile}
          deleteFileAndTabs={deleteFileAndTabs}
          onOpenDiff={setDiffFile}
          onClearFocus={() => setFocusedFile(null)}
          onClose={() => setContextMenu(null)}
        />
      )}

      <ConflictResolverModal file={conflictFile} onClose={() => setConflictFile(null)} />

      {manageRemotesOpen && (
        <ManageRemotesModal
          repo={gitStatus?.repoPath || workspacePath}
          onClose={() => {
            setManageRemotesOpen(false);
            void loadRemotes();
            refreshGit();
          }}
        />
      )}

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
