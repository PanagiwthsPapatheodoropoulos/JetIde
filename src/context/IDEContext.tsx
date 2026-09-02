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
        openFile: tabOps.openFile,
        closeTab: tabOps.closeTab,
        closeTabs: tabOps.closeTabs,
        reopenClosedTab: tabOps.reopenClosedTab,
        newScratch: tabOps.newScratch,
        flushAutoSaves: tabOps.flushAutoSaves,
        handlePathRenamed: tabOps.handlePathRenamed,
        reloadTabsFromDisk: tabOps.reloadTabsFromDisk,
        deleteFileAndTabs: tabOps.deleteFileAndTabs,
        saveFile: tabOps.saveFile,
        updateTabContent: tabOps.updateTabContent,
        activeToolWindow,
        setActiveToolWindow,
        activeRightToolWindow,
        setActiveRightToolWindow,
        toggleRightToolWindow,
        bottomWindowOpen,
        setBottomWindowOpen,
        activeBottomTab,
        setActiveBottomTab,
        searchEverywhereOpen,
        setSearchEverywhereOpen,
        gitStatus: gitOps.gitStatus,
        gitBranches: gitOps.gitBranches,
        gitCommits: gitOps.gitCommits,
        refreshGit: gitOps.refreshGit,
        getGitFileStatus: gitOps.getGitFileStatus,
        addToVcs: gitOps.addToVcs,
        rollbackFiles: gitOps.rollbackFiles,
        rollbackModalOpen,
        rollbackInitialFiles,
        openRollbackModal,
        closeRollbackModal,
        pull: gitOps.pull,
        push: gitOps.push,
        pushNow: gitOps.pushNow,
        commitChanges: gitOps.commitChanges,
        checkoutBranch: gitOps.checkoutBranch,
        checkoutRemoteBranch: gitOps.checkoutRemoteBranch,
        createBranch: gitOps.createBranch,
        deleteBranch: gitOps.deleteBranch,
        mergeBranch: gitOps.mergeBranch,
        // kept for backward compatibility; components should use useToast() / useNotificationState()
        get gitNotification() { return notificationStore.get().toast; },
        initGitRepo: gitOps.initGitRepo,
        runGit: gitOps.gitAction,
        notify: flash,
        get notifications() { return notificationStore.get().history; },
        clearNotifications: notificationStore.clearHistory,
        setTabLanguage: tabOps.setTabLanguage,
        setTabEncoding: tabOps.setTabEncoding,
        isSplit: split.isSplit,
        splitTabId: split.splitTabId,
        splitTab: split.splitTab,
        splitLayout: split.splitLayout,
        extraSplitTabIds: split.extraSplitTabIds,
        openSplit: split.openSplit,
        setExtraSplitTabId: split.setExtraSplitTabId,
        toggleSplitView: split.toggleSplitView,
        closeSplitView: split.closeSplitView,
        setSplitTabId: split.setSplitTabId,
        executeRun: runner.executeRun,
        stopRun: runner.stopRun,
        clearRunOutput: runner.clearRunOutput,
        availableRunConfigs: runner.availableRunConfigs,
        selectedRunConfig: runner.selectedRunConfig,
        setSelectedRunConfig: runner.setSelectedRunConfig,
        refreshRunConfigs: runner.refreshRunConfigs,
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
