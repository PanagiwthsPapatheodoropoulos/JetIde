import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import {
  FileItem,
  TabItem,
  GitBranchInfo,
  GitStatus,
  GitFileStatus,
  GitCommit,
  RunConfig,
  ActiveRunState,
  ActiveToolWindow,
  ActiveBottomTab
} from '../types/ide';
import { detectLanguage, javaKindOfText } from '../utils/language';
import { waitForBackend, windowId, authToken } from '../utils/backend';
import { saveRecovery, listRecovery, clearRecovery } from '../utils/recovery';
import { backoff, whenVisible } from '../utils/backoff';
import { tabStore, cursorStore } from '../store/tabStore';
import { runStore } from '../store/runStore';
import { safeWrite, noteMtime, knownMtime } from '../utils/safeWrite';
import { debugClient } from '../utils/debugClient';
import { debugStore } from '../store/debugStore';
import { isAbsolute, joinPath } from '../utils/paths';
import { getExpanded } from '../components/toolwindows/project/expandedCache';
import { ideStore } from '../store/ideStore';
import { mergeConfigs, readSelectedName, saveSelectedName, adoptFileConfigs } from '../utils/runConfigs';
import { pushRecentFile } from '../utils/recentFiles';
import { setCurrentOp, takeCurrentOp } from '../store/gitOpStore';
import { gitProgress } from '../store/gitProgressStore';
import { recordNav } from '../store/navStore';
import { notificationStore } from '../store/notificationStore';

export interface IDEContextType {
  workspacePath: string;
  setWorkspacePath: (path: string) => void;
  pickFolder: () => Promise<string | null>;
  pickFile: () => Promise<string | null>;
  workspaceTree: FileItem[];
  refreshTree: () => Promise<void>;
  tabs: TabItem[];
  activeTabId: string | null;
  activeTab: TabItem | null;
  openFile: (
    path: string,
    name: string,
    options?: { isReadOnly?: boolean; isDecompiled?: boolean; decompiledBanner?: string }
  ) => Promise<void>;
  closeTab: (tabId: string) => void;
  closeTabs: (ids: string[]) => void;
  reopenClosedTab: () => Promise<void>;
  newScratch: () => Promise<void>;
  flushAutoSaves: (onlyIds?: string[]) => Promise<void>;
  handlePathRenamed: (oldPath: string, newPath: string) => void;
  reloadTabsFromDisk: (paths?: string[]) => Promise<void>;
  deleteFileAndTabs: (targetPath: string) => Promise<void>;
  saveFile: (tabId: string) => Promise<void>;
  updateTabContent: (tabId: string, content: string) => void;
  activeToolWindow: ActiveToolWindow;
  setActiveToolWindow: (tw: ActiveToolWindow) => void;
  bottomWindowOpen: boolean;
  setBottomWindowOpen: (open: boolean) => void;
  activeBottomTab: ActiveBottomTab;
  setActiveBottomTab: (tab: ActiveBottomTab) => void;
  searchEverywhereOpen: boolean;
  setSearchEverywhereOpen: (open: boolean) => void;
  // Git
  gitStatus: GitStatus | null;
  gitBranches: GitBranchInfo | null;
  gitCommits: GitCommit[];
  refreshGit: (options?: { statusOnly?: boolean }) => Promise<void>;
  getGitFileStatus: (filePath: string) => GitFileStatus | null;
  addToVcs: (filePaths: string | string[]) => Promise<void>;
  rollbackFiles: (filePaths: string[], deleteLocalCopies?: boolean) => Promise<boolean>;
  rollbackModalOpen: boolean;
  rollbackInitialFiles: string[];
  openRollbackModal: (initialFiles?: string[]) => void;
  closeRollbackModal: () => void;
  pull: () => Promise<void>;
  push: () => Promise<void>;
  pushNow: (o?: { repo?: string; remote?: string; branch?: string; force?: boolean; tags?: '' | 'all' | 'current' | boolean; hooks?: boolean }) => Promise<void>;
  commitChanges: (message: string, amend?: boolean, files?: string[]) => Promise<boolean>;
  checkoutBranch: (branch: string) => Promise<void>;
  checkoutRemoteBranch: (remoteBranch: string) => Promise<void>;
  createBranch: (name: string) => Promise<void>;
  deleteBranch: (name: string, force?: boolean) => Promise<void>;
  mergeBranch: (targetBranch: string) => Promise<void>;
  gitNotification: string | null;
  initGitRepo: () => Promise<void>;
  runGit: (label: string, request: () => Promise<Response>, okMsg: string, opts?: { repoChanged?: boolean }) => Promise<void>;
  notify: (msg: string, ms?: number) => void;
  notifications: Array<{ id: number; msg: string; time: number }>;
  clearNotifications: () => void;
  // Editor tabs
  setTabLanguage: (tabId: string, language: string) => void;
  setTabEncoding: (tabId: string, encoding: string, mode: 'reload' | 'convert') => Promise<void>;
  // Split View
  isSplit: boolean;
  splitTabId: string | null;
  splitTab: TabItem | null;
  toggleSplitView: () => void;
  closeSplitView: () => void;
  setSplitTabId: (id: string | null) => void;
  // Runner
  executeRun: (targetFilePathOrConfig?: string | RunConfig) => Promise<void>;
  stopRun: () => Promise<void>;
  clearRunOutput: () => void;
  availableRunConfigs: RunConfig[];
  selectedRunConfig: RunConfig | null;
  setSelectedRunConfig: (config: RunConfig | null) => void;
  refreshRunConfigs: () => Promise<void>;
  // Cursor (value lives in cursorStore / useCursorPosition so moving it never re-renders the app)
  setCursorPosition: (pos: { line: number; col: number }) => void;
}

const IDEContext = createContext<IDEContextType | undefined>(undefined);

/** Opens the Push dialog (hosted in App.tsx). Stable identity, so effects depending on it never re-subscribe. */
const requestPush = async (): Promise<void> => { window.dispatchEvent(new CustomEvent('jetide:open-push')); };

let cachedAutoSave: { mode: 'off' | 'afterDelay' | 'onFocusLoss'; delay: number } | null = null;
function readAutoSave(): { mode: 'off' | 'afterDelay' | 'onFocusLoss'; delay: number } {
  if (cachedAutoSave) return cachedAutoSave;
  try {
    const s = JSON.parse(localStorage.getItem('jetide_settings') || '{}');
    const mode = s.autoSave === 'off' || s.autoSave === 'onFocusLoss' ? s.autoSave : 'afterDelay';
    cachedAutoSave = { mode, delay: Math.min(60_000, Math.max(200, Number(s.autoSaveDelay) || 800)) };
    return cachedAutoSave;
  } catch {
    cachedAutoSave = { mode: 'afterDelay', delay: 800 };
    return cachedAutoSave;
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('jetide:settings-changed', () => { cachedAutoSave = null; });
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;

/** Read-only / decompiled classification shared by openFile and tab restore. */
function classifyFile(filePath: string, o?: { isReadOnly?: boolean; isDecompiled?: boolean; decompiledBanner?: string }) {
  const isDecompiled = o?.isDecompiled ?? (
    filePath.includes('.jetide') && (filePath.endsWith('.class.java') || filePath.includes('decompiled'))
  );
  const isLibraryPath =
    /(^|[\\/])(node_modules|site-packages|dist-packages|\.jetide[\\/]libraries)([\\/]|$)/i.test(filePath) ||
    /[\\/]lib[\\/]python[\d.]*[\\/]/i.test(filePath) ||
    /[\\/]Python\d+[\\/]Lib[\\/]/i.test(filePath);
  return {
    isDecompiled,
    isReadOnly: o?.isReadOnly ?? (isDecompiled || isLibraryPath || filePath.endsWith('.class')),
    decompiledBanner: o?.decompiledBanner ?? (
      isDecompiled ? 'Decompiled from bytecode - source code not attached.' : isLibraryPath ? 'Library source - read-only.' : undefined
    ),
  };
}

const grants = new Map<string, Promise<void>>();
export const ensureGranted = (ws: string): Promise<void> => {
  if (!ws) return Promise.resolve();
  let p = grants.get(ws);
  if (!p) {
    p = fetch('/api/fs/grant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: ws }),
    }).then(() => {}).catch(() => {});
    grants.set(ws, p);
  }
  return p;
};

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
    const queryOpen = new URLSearchParams(window.location.search).get('open');
    if (queryOpen) {
      try { window.history.replaceState(null, '', window.location.href.split(/[?#]/)[0]); } catch {}
      localStorage.setItem('jetide_workspace', queryOpen);
      return queryOpen;
    }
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

  const [activeToolWindow, setActiveToolWindow] = useState<ActiveToolWindow>(() => {
    const isNewWin = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('newwin') === '1';
    if (isNewWin) return 'none';
    return localStorage.getItem('jetide_workspace') ? 'project' : 'none';
  });
  const [bottomWindowOpen, setBottomWindowOpen] = useState<boolean>(() => {
    const isNewWin = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('newwin') === '1';
    if (isNewWin) return false;
    return !!localStorage.getItem('jetide_workspace');
  });
  const [activeBottomTab, setActiveBottomTab] = useState<ActiveBottomTab>('terminal');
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

  useEffect(() => {
    const handleOpen = (e: any) => {
      openRollbackModal(e.detail?.files);
    };
    window.addEventListener('jetide:open-rollback', handleOpen);
    return () => window.removeEventListener('jetide:open-rollback', handleOpen);
  }, []);

  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitBranches, setGitBranches] = useState<GitBranchInfo | null>(null);
  const [gitCommits, setGitCommits] = useState<GitCommit[]>([]);
  // Toasts live in notificationStore: the provider no longer re-renders (and re-renders every useIDE() consumer) on each toast.
  const setGitNotification = (msg: string | null) => notificationStore.show(msg);

  const [availableRunConfigs, setAvailableRunConfigs] = useState<RunConfig[]>([]);
  const [selectedRunConfig, setSelectedRunConfig] = useState<RunConfig | null>(null);

  const setRunState = runStore.set;

  const autoSaveTimers = React.useRef<Map<string, any>>(new Map());

  useEffect(() => {
    let sent = '';
    const pushSettings = (force = false) => {
      try {
        const s = JSON.parse(localStorage.getItem('jetide_settings') || '{}');
        const body = JSON.stringify({ pythonPath: s.pythonPath, javaPath: s.javaPath, gitPath: s.gitPath, lspIdleMinutes: s.lspIdleMinutes, excludedFolders: s.excludedFolders });
        if (!force && body === sent) return;                  // font / tab-size edits must not reset the backend's JDK / LSP caches
        sent = body;
        fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
      } catch {}
    };
    const onUp = () => pushSettings(true);                    // a restarted backend has forgotten them
    const onChanged = () => pushSettings(false);              // Settings dialog, profiles, persona packs
    waitForBackend().then((up) => { if (up) pushSettings(true); });
    window.addEventListener('jetide:backend-up', onUp);
    window.addEventListener('jetide:settings-changed', onChanged);
    return () => {
      window.removeEventListener('jetide:backend-up', onUp);
      window.removeEventListener('jetide:settings-changed', onChanged);
    };
  }, []);

  const activeTab = tabs.find(t => t.id === activeTabId) || null;

  // breakpoints are persisted per workspace (they were saved but never loaded before)
  useEffect(() => { debugClient.loadBreakpoints(workspacePath); }, [workspacePath]);

  const setWorkspacePath = useCallback((newPath: string) => {
    if (newPath && newPath === workspaceRef.current) return;   // same project: keep tabs / state
    // edits with no pending autosave (autosave off / on focus loss) would vanish with the tabs
    const unsaved = tabsRef.current.filter((t) => !t.isReadOnly && tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id));
    if (unsaved.length && !window.confirm(
      `${unsaved.length} file(s) have unsaved changes (${unsaved.slice(0, 3).map((t) => t.name).join(', ')}${unsaved.length > 3 ? ', …' : ''}).\n\nOpen another project and discard them?`
    )) return;
    setWorkspacePathState(newPath);
    localStorage.setItem('jetide_workspace', newPath);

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
    // Reset tabs for new workspace
    tabStore.clear();
    setTabs([]);
    setActiveTabId(null);
    setWorkspaceTree([]);
    setGitStatus(null);
    setGitBranches(null);
    setGitCommits([]);
    setSelectedRunConfig(null);
    setAvailableRunConfigs([]);
    setIsSplit(false);
    setSplitTabIdState(null);
    if (newPath) {
      setActiveToolWindow('project');
      setBottomWindowOpen(true);
    }
  }, []);

  // Refresh Git Status, Branches & History
  //
  // PERFORMANCE: every Git endpoint spawns a `git` process. Instead of always running
  // all three queries we split the refresh into slices and let callers ask for what they
  // really need (e.g. auto-save only needs the status), and we run them in parallel
  // instead of sequentially. Refreshes are also coalesced: a refresh that is already
  // running is reused instead of stacking more git processes.
  const gitRefreshInFlight = React.useRef<{ full: boolean; promise: Promise<void> } | null>(null);
  const workspaceRef = React.useRef(workspacePath);
  workspaceRef.current = workspacePath;

  const refreshGit = useCallback(async (options?: { statusOnly?: boolean }): Promise<void> => {
    if (!workspacePath) return;
    const full = options?.statusOnly !== true;
    const running = gitRefreshInFlight.current;
    if (running && (running.full || !full)) return running.promise;      // existing run already covers this request
    if (running) await running.promise.catch(() => {});                  // status-only run in flight, we need more

    const root = workspacePath;
    const job = (async () => {
      const enc = encodeURIComponent(root);
      try {
        const [statusData, branchData, logData] = await Promise.all([
          fetch(`/api/git/status?path=${enc}${full ? '' : '&ignored=0'}`).then(r => r.json()).catch(() => null),
          full ? fetch(`/api/git/branches?path=${enc}`).then(r => r.json()).catch(() => null) : Promise.resolve(null),
          full ? fetch(`/api/git/log?path=${enc}`).then(r => r.json()).catch(() => null) : Promise.resolve(null),
        ]);
        if (workspaceRef.current !== root) return;          // user switched project meanwhile

        if (statusData?.isGit) {
          setGitStatus(prev => {
            if (!full && prev?.isGit && prev.fileStatuses) {
              const mergedStatuses = { ...statusData.fileStatuses };
              for (const [k, v] of Object.entries(prev.fileStatuses)) {
                if (v === 'ignored' && !mergedStatuses[k]) {
                  mergedStatuses[k] = 'ignored';
                }
              }
              return { ...statusData, fileStatuses: mergedStatuses };
            }
            return statusData;
          });
        }
        else if (statusData) {
          setGitStatus({ isGit: false, branch: '', repoName: '', repoPath: root, staged: [], unstaged: [], hasChanges: false });
        }
        if (branchData) {
          setGitBranches(branchData.isGit ? branchData : { isGit: false, current: null, local: [], remote: [], recent: [] });
        }
        if (logData) setGitCommits(logData.commits || []);
      } catch (e) {
        console.error('Failed to load git status', e);
      }
    })();

    gitRefreshInFlight.current = { full, promise: job };
    try { await job; } finally {
      if (gitRefreshInFlight.current?.promise === job) gitRefreshInFlight.current = null;
    }
  }, [workspacePath]);

  const gitStatusTimer = React.useRef<any>(null);
  const debouncedRefreshGitStatus = useCallback(() => {
    if (gitStatusTimer.current) clearTimeout(gitStatusTimer.current);
    gitStatusTimer.current = setTimeout(() => {
      refreshGit({ statusOnly: true });
    }, 1500);
  }, [refreshGit]);

  // Refresh Workspace Tree (deliberately does NOT trigger a Git refresh: the tree is
  // reloaded after explicit file operations which call refreshGit themselves).
  const refreshTree = useCallback(async () => {
    if (!workspacePath) return;
    try {
      const open = [...getExpanded(workspacePath)].slice(-60).map((p) => `&expand=${encodeURIComponent(p)}`).join('');
      const res = await fetch(`/api/fs/tree?path=${encodeURIComponent(workspacePath)}${open}`);
