import React, { createContext, useContext, useState, useCallback } from 'react';
import { FileItem, TabItem } from '../types/ide';
import { windowId } from '../utils/backend';
import { tabStore, cursorStore } from '../store/tabStore';
import { safeWrite } from '../utils/safeWrite';
import { debugClient } from '../utils/debugClient';
import { debugStore } from '../store/debugStore';
import { getExpanded } from '../components/toolwindows/project/expandedCache';
import { ideStore } from '../store/ideStore';
import { notificationStore } from '../store/notificationStore';
import { useLayoutState, layoutStore } from '../store/layoutStore';
import { confirmDialog } from '../utils/dialogs';
import { isNative, native } from '../utils/native';
import { IDEContextType } from './ide/types';
import { ensureGranted } from './ide/helpers';
import { useSplitView } from './ide/useSplitView';
import { useTabOperations } from './ide/useTabOperations';
import { useRecoveryJournal } from './ide/useRecoveryJournal';
import { useGitOperations } from './ide/useGitOperations';
import { useRunnerConnection } from './ide/useRunnerConnection';
import { useWorkspaceEffects } from './ide/useWorkspaceEffects';

export type { IDEContextType } from './ide/types';
export { ensureGranted } from './ide/helpers';

const IDEContext = createContext<IDEContextType | undefined>(undefined);

/** Publishes the context value to ideStore so components can subscribe to slices of it. */
const StoreSync: React.FC = () => {
  const ide = useContext(IDEContext)!;
  ideStore.assign(ide);
  React.useLayoutEffect(() => { ideStore.notify(); });
  return null;
};

export const IDEProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Default to user's saved workspace or empty (triggers Welcome Screen)
  const [workspacePath, setWorkspacePathState] = useState<string>(() => {
    // "New Window" / "Open in new window": start empty (welcome screen) or with the folder the other window handed over
    if (new URLSearchParams(window.location.search).get('newwin') === '1') {
      const pending = localStorage.getItem('jetide_pending_ws') || '';
      localStorage.removeItem('jetide_pending_ws');
      try { window.history.replaceState(null, '', window.location.href.split(/[?#]/)[0]); } catch {}
      if (pending) localStorage.setItem('jetide_workspace', pending);
      return pending;
    }
    return localStorage.getItem('jetide_workspace') || '';
  });
  const [workspaceTree, setWorkspaceTree] = useState<FileItem[]>([]);
  const [tabs, setTabs] = useState<TabItem[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const tabsRef = React.useRef<TabItem[]>([]);
  tabsRef.current = tabs;
  const workspaceRef = React.useRef(workspacePath);
  workspaceRef.current = workspacePath;

  const layout = useLayoutState();
  const activeToolWindow = layout.activeToolWindow;
  const activeRightToolWindow = layout.activeRightToolWindow;
  const bottomWindowOpen = layout.bottomWindowOpen;
  const activeBottomTab = layout.activeBottomTab;
  const setActiveToolWindow = layoutStore.setActiveToolWindow;
  const setActiveRightToolWindow = layoutStore.setActiveRightToolWindow;
  const toggleRightToolWindow = layoutStore.toggleRightToolWindow;
  const setBottomWindowOpen = layoutStore.setBottomWindowOpen;
  const setActiveBottomTab = layoutStore.setActiveBottomTab;
  const [searchEverywhereOpen, setSearchEverywhereOpen] = useState<boolean>(false);
  const [rollbackModalOpen, setRollbackModalOpen] = useState<boolean>(false);
  const [rollbackInitialFiles, setRollbackInitialFiles] = useState<string[]>([]);

  const openRollbackModal = (initialFiles?: string[]) => {
    setRollbackInitialFiles(initialFiles || []);
    setRollbackModalOpen(true);
  };
  const closeRollbackModal = () => {
    setRollbackModalOpen(false);
    setRollbackInitialFiles([]);
  };

  const autoSaveTimers = React.useRef<Map<string, any>>(new Map());
  const conflictTabs = React.useRef<Set<string>>(new Set());   // tabs whose file changed on disk: autosave is paused, never a modal
  const rehydratingRef = React.useRef(false);
  const activeTab = tabs.find(t => t.id === activeTabId) || null;
  const flash = notificationStore.notify;

  // Refresh Workspace Tree (deliberately does NOT trigger a Git refresh: the tree is
  // reloaded after explicit file operations which call refreshGit themselves).
  const refreshTree = useCallback(async () => {
    if (!workspacePath) return;
    try {
      const open = [...getExpanded(workspacePath)].slice(-60).map((p) => `&expand=${encodeURIComponent(p)}`).join('');
      const res = await fetch(`/api/fs/tree?path=${encodeURIComponent(workspacePath)}${open}`);
      const data = await res.json();
      if (workspaceRef.current !== workspacePath) return;
      if (data.success && data.tree) {
        setWorkspaceTree(data.tree);
      }
    } catch (e) {
      console.error('Failed to load workspace tree', e);
    }
  }, [workspacePath]);

  const split = useSplitView(tabs, activeTabId, tabsRef);

  const tabOpsRef = React.useRef<ReturnType<typeof useTabOperations> | null>(null);
  const gitOpsRef = React.useRef<ReturnType<typeof useGitOperations> | null>(null);

  const tabOps = useTabOperations({
    workspacePath,
    workspaceRef,
    tabs,
    setTabs,
    tabsRef,
    activeTabId,
    setActiveTabId,
    autoSaveTimers,
    conflictTabs,
    rehydratingRef,
    splitTabId: split.splitTabId,
    setSplitTabIdState: split.setSplitTabIdState,
    setIsSplit: split.setIsSplit,
    setExtraSplitTabIds: split.setExtraSplitTabIds,
    refreshTree,
    getGitOps: () => gitOpsRef.current!,
  });
  tabOpsRef.current = tabOps;

  const gitOps = useGitOperations({
    workspacePath,
    workspaceRef,
    tabsRef,
    flash,
    getFileOps: () => ({
      flushAutoSaves: tabOpsRef.current!.flushAutoSaves,
      reloadTabsFromDisk: tabOpsRef.current!.reloadTabsFromDisk,
      closeTabs: tabOpsRef.current!.closeTabs,
      refreshTree,
    }),
  });
  gitOpsRef.current = gitOps;

  useRecoveryJournal({
    workspacePath,
    tabsRef,
    openFileRef: tabOps.openFileRef,
  });

  const runner = useRunnerConnection({
    workspacePath,
    workspaceRef,
    getActiveTab: () => activeTab,
    flushAutoSaves: tabOps.flushAutoSaves,
    setGitNotification: gitOps.setGitNotification,
  });

  useWorkspaceEffects({
    workspacePath,
    gitStatus: gitOps.gitStatus,
    tabsRef,
    autoSaveTimers,
    rehydratingRef,
    openFileRef: tabOps.openFileRef,
    reloadTabsFromDisk: tabOps.reloadTabsFromDisk,
    refreshTree,
    refreshGit: gitOps.refreshGit,
    refreshRunConfigs: runner.refreshRunConfigs,
    openRollbackModal,
  });

  const setWorkspacePath = useCallback(async (newPath: string) => {
    if (newPath && newPath === workspaceRef.current) return;   // same project: keep tabs / state
    // edits with no pending autosave (autosave off / on focus loss) would vanish with the tabs
    const unsaved = tabsRef.current.filter((t) => !t.isReadOnly && tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id));
    if (unsaved.length) {
      const ok = await confirmDialog({
        title: 'Unsaved Changes',
        message: `${unsaved.length} file(s) have unsaved changes (${unsaved.slice(0, 3).map((t) => t.name).join(', ')}${unsaved.length > 3 ? ', …' : ''}).\n\nOpen another project and discard them?`,
        okText: 'Discard & Open',
        danger: true,
      });
      if (!ok) return;
    }
    setWorkspacePathState(newPath);
    localStorage.setItem('jetide_workspace', newPath);
    // Tell the backend NOW which project this window shows: it then stops the previous project's language servers
    fetch('/api/session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ windowId: windowId(), workspace: newPath }),
    }).catch(() => {});
    // Update Windows taskbar tooltip (Electron only)
    const projectName = newPath ? newPath.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '' : '';
    if (isNative) native.setTitle(projectName ? `JetIDE \u2014 ${projectName}` : 'JetIDE');

    // Save to recents in localStorage
    try {
      const raw = localStorage.getItem('jetide_recent_paths');
      const recents: string[] = raw ? JSON.parse(raw) : [];
      const updated = [newPath, ...recents.filter(p => p.toLowerCase() !== newPath.toLowerCase())].slice(0, 10);
      localStorage.setItem('jetide_recent_paths', JSON.stringify(updated));
    } catch {}

    // Flush pending autosaves before clearing
    for (const [id, timer] of autoSaveTimers.current) {
      clearTimeout(timer);
      const tab = tabsRef.current.find(t => t.id === id);
      if (tab && !tab.isReadOnly) {
        const content = tabStore.getContent(id);
        if (content !== undefined) void safeWrite(tab.path, content);
      }
    }
    autoSaveTimers.current.clear();

    if (debugStore.get().status !== 'idle') debugClient.command('stop');
    // the language servers must not keep the old project's buffers
    for (const t of tabsRef.current) {
      if (t.isImage) continue;
      fetch('/api/lsp/close', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath: t.path }),
      }).catch(() => {});
    }
    // Reset tabs for new workspace
    tabStore.clear();
    setTabs([]);
    setActiveTabId(null);
    setWorkspaceTree([]);
    gitOps.setGitStatus(null);
    gitOps.setGitBranches(null);
    gitOps.setGitCommits([]);
    runner.setSelectedRunConfig(null);
    runner.setAvailableRunConfigs([]);
    split.setIsSplit(false);
    split.setSplitTabIdState(null);
    split.setExtraSplitTabIds([null, null]);
    if (newPath) {
      setActiveToolWindow('project');
      setBottomWindowOpen(true);
    }
  }, []);

  // Unified Folder Picker (opens OpenFolderModal with inline/tab path completion)
  const pickFolder = useCallback(async (): Promise<string | null> => {
    window.dispatchEvent(new CustomEvent('jetide:open-folder-dialog', { detail: { mode: 'folder' } }));
    return null;
  }, []);

  // Unified File Picker (opens OpenFolderModal in file mode with inline/tab path completion)
  const pickFile = useCallback(async (): Promise<string | null> => {
    window.dispatchEvent(new CustomEvent('jetide:open-folder-dialog', { detail: { mode: 'file' } }));
    return null;
  }, []);

  // The workspace watcher: refresh the tree / git status and reload CLEAN open tabs that changed on disk
  useEffect(() => {
    if (!workspacePath) return;
    let t: any;
    const root = normPath(workspacePath).replace(/\/+$/, '') + '/';
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      const changes: Array<{ path: string; type: number }> = Array.isArray(d.changes) ? d.changes : [];
      if (changes.some((c) => c.path.endsWith('.gitignore'))) {
        void refreshTree();
        void refreshGit();
        return;
      }
      const mine = changes.filter((c) => (normPath(c.path) + '/').startsWith(root));
      if (!mine.length && !d.repo) return;                      // another window's project
      clearTimeout(t);
      t = setTimeout(() => {
        void refreshTree();
        void refreshGit({ statusOnly: true });
        const changed = new Set(mine.filter((c) => c.type !== 3).map((c) => normPath(c.path)));
        const clean = tabsRef.current
          .filter((tb) => changed.has(normPath(tb.path)) && !tabStore.isModified(tb.id) && !autoSaveTimers.current.has(tb.id))
          .map((tb) => tb.path);
        if (clean.length) void reloadTabsFromDisk(clean);
      }, 400);
    };
    window.addEventListener('jetide:fs-change', on);
    return () => { clearTimeout(t); window.removeEventListener('jetide:fs-change', on); };
  }, [workspacePath, refreshTree, refreshGit]);

  // Background fetch every 5 minutes so the ahead/behind badges stay true. Never prompts for credentials.
  const hasUpstream = !!gitStatus?.upstream;
  useEffect(() => {
    if (!workspacePath || !gitStatus?.isGit || !hasUpstream) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      fetch(`/api/git/fetch?path=${encodeURIComponent(workspacePath)}&background=1`)
        .then(() => refreshGit({ statusOnly: true }))
        .catch(() => {});
    }, 5 * 60_000);
    return () => clearInterval(id);
  }, [workspacePath, gitStatus?.isGit, hasUpstream, refreshGit]);

  // Closing the window with unsaved edits (browser only: Electron's close is handled by its main process)
  useEffect(() => {
    if ((window as any).electronAPI) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      if (tabsRef.current.some((t) => !t.isReadOnly && tabStore.isModified(t.id))) { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  /** Runs a git request, shows the toast and returns true on success. The body is read ONCE here; callers never touch the Response. */
  const gitRun = async (label: string, request: () => Promise<Response>, okMsg: string, opts: { repoChanged?: boolean } = {}): Promise<boolean> => {
    setGitNotification(label);
    let ok = false;
    const op = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    gitProgress.start(op);
    try {
      setCurrentOp(op);                 // the fetch wrapper reads it synchronously and sends it as X-JetIDE-Op
      const pending = request();
      takeCurrentOp();                  // a request that made no /api call must not leak its id into the next one
      const res = await pending;
      const raw = await res.text();
      let data: any;
      try { data = JSON.parse(raw); } catch { data = { success: false, output: res.ok ? raw : `HTTP ${res.status}` }; }
      const lines = String(data.output || data.error || '').trim().split('\n').map((l) => l.trim()).filter(Boolean);
      let last = lines.pop() || '';
      if (/^Hint:/.test(last) && lines.length) last = `${lines.pop()} \u2014 ${last}`;   // "<error> - Hint: <what to do>"
      ok = data.success !== false;
      flash(ok ? (last || okMsg) : `✗ ${last || 'Git command failed'}`);
      await refreshGit();
      if (opts.repoChanged) notifyRepoChanged();       // a conflicted merge / rebase also rewrites files on disk
    } catch (e: any) {
      flash(`✗ ${e.message}`);
    } finally {
      gitProgress.clear();
    }
    return ok;
  };
  const gitAction = async (...a: Parameters<typeof gitRun>): Promise<void> => { await gitRun(...a); };

  const pull = () => gitAction('Pulling...', () => fetch(`/api/git/pull?path=${encodeURIComponent(workspacePath)}`), 'Pulled', { repoChanged: true });
  const push = requestPush;
  const pushNow = (o: { repo?: string; remote?: string; branch?: string; force?: boolean; tags?: '' | 'all' | 'current' | boolean; hooks?: boolean } = {}) => {
    const q = new URLSearchParams({ path: o.repo || workspacePath });
    if (o.remote) q.set('remote', o.remote);
    if (o.branch) q.set('branch', o.branch);
    if (o.force) q.set('force', '1');
    if (o.tags) q.set('tags', o.tags === true ? 'current' : o.tags);
    if (o.hooks === false) q.set('hooks', '0');
    const name = o.repo ? (o.repo.split(/[\\/]/).filter(Boolean).pop() || '') : '';
    return gitAction(`Pushing${name ? ' ' + name : ''}...`, () => fetch(`/api/git/push?${q.toString()}`), `Pushed${name ? ' ' + name : ''}`);
  };
  const commitChanges = async (message: string, amend = false, files?: string[]): Promise<boolean> => {
    await flushAutoSaves();
    return gitRun('Committing...', () => fetch('/api/git/commit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, message, amend, files: files ?? [] }),
    }), 'Committed', { repoChanged: true });
  };
  const checkoutBranch = (branch: string) =>
    gitAction(`Checking out ${branch}...`, () => fetch('/api/git/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branch }),
    }), `Switched to ${branch}`, { repoChanged: true });
  const createBranch = (branchName: string) =>
    gitAction(`Creating branch ${branchName}...`, () => fetch('/api/git/create-branch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branchName, checkout: true }),
    }), `Created & checked out ${branchName}`, { repoChanged: true });
  const deleteBranch = (branchName: string, force = false) =>
    gitAction(`Deleting branch ${branchName}...`, () => fetch('/api/git/delete-branch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branchName, force }),
    }), `Deleted ${branchName}`);
  const checkoutRemoteBranch = (remoteBranch: string) =>
    gitAction(`Checking out ${remoteBranch}...`, () => fetch('/api/git/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branch: remoteBranch, createFromRemote: true }),
    }), `Switched to ${remoteBranch}`, { repoChanged: true });
  const setTabLanguage = (tabId: string, language: string) => {
    setTabs(prev => prev.map(t => (t.id === tabId ? { ...t, language } : t)));
  };
  const mergeBranch = (targetBranch: string) =>
    gitAction(`Merging ${targetBranch}...`, () => fetch('/api/git/merge', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, targetBranch }),
    }), `Merged ${targetBranch}`, { repoChanged: true });
  const initGitRepo = () =>
    gitAction('Initializing Git repository...', () => fetch('/api/git/init', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath }),
    }), 'Git repository initialized', { repoChanged: true });
  const addToVcs = (filePaths: string | string[]) => {
    const files = Array.isArray(filePaths) ? filePaths : [filePaths];
    return gitAction(`Adding ${files.length} file(s)...`, () => fetch('/api/git/add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, files }),
    }), `Added ${files.length} file(s) to VCS`);
  };

  const rollbackFiles = async (filePaths: string[], deleteLocalCopies = false): Promise<boolean> => {
    if (!filePaths || filePaths.length === 0) return true;
    await flushAutoSaves();
    const ok = await gitRun(`Rolling back ${filePaths.length} file(s)...`, () => fetch('/api/git/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, files: filePaths, deleteLocalCopies }),
    }), `Rolled back ${filePaths.length} file(s)`, { repoChanged: true });
    const root = gitStatus?.repoPath || workspacePath;
    await reloadTabsFromDisk(filePaths.map((p) => (isAbsolute(p) ? p : joinPath(root, p))));
    // tabs of files the rollback deleted (new files) would otherwise stay open and autosave would recreate them
    try {
      const m = await (await fetch('/api/fs/mtimes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: tabsRef.current.map((t) => t.path) }),
      })).json();
      const gone = tabsRef.current.filter((t) => m.mtimes?.[t.path] === null).map((t) => t.id);
      if (gone.length) closeTabs(gone);
    } catch {}
    await refreshTree();
    await refreshGit();
    return ok;
  };

  // Universal Run Execution
  const executeRun = async (targetFilePathOrConfig?: string | RunConfig) => {
    await flushAutoSaves();            // the process reads the file from disk: write pending edits first

    // Compound configuration: start every member (the first one replaces the running processes, the rest are appended)
    const compoundTarget = typeof targetFilePathOrConfig === 'object' ? targetFilePathOrConfig
      : targetFilePathOrConfig === undefined ? selectedRunConfig : null;
    if (compoundTarget?.compound) {
      const parts = compoundTarget.compound
        .map((n) => availableRunConfigs.find((c) => c.name === n))
        .filter((c): c is RunConfig => !!c && !c.compound);
      if (!parts.length) { flash('✗ This compound configuration has no configurations selected'); return; }
      for (let i = 0; i < parts.length; i++) {
        await fetch('/api/run/execute', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ config: parts[i], cwd: parts[i].cwd || workspacePath, append: i > 0 }),
        }).catch(() => {});
      }
      return;
    }

    let payload: any = {};
    if (typeof targetFilePathOrConfig === 'string') {
      payload = { filePath: targetFilePathOrConfig, cwd: workspacePath };
    } else if (targetFilePathOrConfig && typeof targetFilePathOrConfig === 'object' && (targetFilePathOrConfig as RunConfig).command) {
      payload = { config: targetFilePathOrConfig, cwd: (targetFilePathOrConfig as RunConfig).cwd || workspacePath };
    } else if (selectedRunConfig) {
      payload = { config: selectedRunConfig, cwd: selectedRunConfig.cwd || workspacePath };
    } else if (activeTab?.path) {
      payload = { filePath: activeTab.path, cwd: workspacePath };
    } else {
      setGitNotification('No run configuration or active file to run');
      setTimeout(() => setGitNotification(null), 3000);
      return;
    }

    try {
      await fetch('/api/run/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e: any) {
      console.error('Run execution error', e);
    }
  };

  // Stop Run
  const stopRun = async () => {
    try {
      await fetch('/api/run/stop', { method: 'POST' });
    } catch (e) {
      console.error('Failed to stop run', e);
    }
  };

  const clearRunOutput = () => {
    setRunState(prev => ({ ...prev, output: [] }));
  };

  return (
    <IDEContext.Provider
      value={{
        workspacePath,
        setWorkspacePath,
        pickFolder,
        pickFile,
        workspaceTree,
        refreshTree,
        tabs,
        activeTabId,
        activeTab,
        openFile,
        closeTab,
        closeTabs,
        reopenClosedTab,
        newScratch,
        flushAutoSaves,
        handlePathRenamed,
        reloadTabsFromDisk,
        deleteFileAndTabs,
        saveFile,
        updateTabContent,
        activeToolWindow,
        setActiveToolWindow,
        bottomWindowOpen,
        setBottomWindowOpen,
        activeBottomTab,
        setActiveBottomTab,
        searchEverywhereOpen,
        setSearchEverywhereOpen,
        gitStatus,
        gitBranches,
        gitCommits,
        refreshGit,
        getGitFileStatus,
        addToVcs,
        rollbackFiles,
        rollbackModalOpen,
        rollbackInitialFiles,
        openRollbackModal,
        closeRollbackModal,
        pull,
        push,
        pushNow,
        commitChanges,
        checkoutBranch,
        checkoutRemoteBranch,
        createBranch,
        deleteBranch,
        mergeBranch,
        // kept for backward compatibility; components should use useToast() / useNotificationState()
        get gitNotification() { return notificationStore.get().toast; },
        initGitRepo,
        runGit: gitAction,
        notify: flash,
        get notifications() { return notificationStore.get().history; },
        clearNotifications: notificationStore.clearHistory,
        setTabLanguage,
        setTabEncoding,
        isSplit,
        splitTabId,
        splitTab,
        toggleSplitView,
        closeSplitView,
        setSplitTabId,
        executeRun,
        stopRun,
        clearRunOutput,
        availableRunConfigs,
        selectedRunConfig,
        setSelectedRunConfig,
        refreshRunConfigs,
        setCursorPosition: cursorStore.set,
      }}
    >
      <StoreSync />
      {children}
    </IDEContext.Provider>
  );
};

export const useIDE = () => {
  const context = useContext(IDEContext);
  if (!context) throw new Error('useIDE must be used within an IDEProvider');
  return context;
};
