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
      const data = await res.json();
      if (workspaceRef.current !== workspacePath) return;
      if (data.success && data.tree) {
        setWorkspaceTree(data.tree);
      }
    } catch (e) {
      console.error('Failed to load workspace tree', e);
    }
  }, [workspacePath]);

  const folderStatusMap = React.useMemo(() => {
    const folders = new Map<string, GitFileStatus>();
    if (!gitStatus?.isGit || !gitStatus?.fileStatuses) return folders;

    const rank: Record<GitFileStatus, number> = {
      conflicted: 5,
      modified: 4,
      added: 3,
      untracked: 2,
      deleted: 1,
      ignored: 0,
    };

    const repoNorm = (gitStatus.repoPath || workspacePath || '').replace(/\\/g, '/').replace(/\/+$/, '');

    const applyFolder = (folderPath: string, st: GitFileStatus) => {
      const prev = folders.get(folderPath);
      if (!prev || (rank[st] ?? 0) > (rank[prev] ?? 0)) {
        folders.set(folderPath, st);
      }
    };

    for (const [rawPath, st] of Object.entries(gitStatus.fileStatuses)) {
      if (st === 'ignored') continue;
      const norm = rawPath.replace(/\\/g, '/');
      const fullPath = norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)
        ? norm
        : (repoNorm ? `${repoNorm}/${norm}` : norm);

      let dir = fullPath.substring(0, fullPath.lastIndexOf('/'));
      while (dir && dir.length >= repoNorm.length) {
        applyFolder(dir, st);
        applyFolder(dir.toLowerCase(), st);
        if (repoNorm && dir.startsWith(repoNorm)) {
          const relDir = dir.substring(repoNorm.length).replace(/^\//, '');
          if (relDir) {
            applyFolder(relDir, st);
            applyFolder(relDir.toLowerCase(), st);
          }
        }
        const nextSlash = dir.lastIndexOf('/');
        if (nextSlash <= 0) break;
        dir = dir.substring(0, nextSlash);
      }
    }
    return folders;
  }, [gitStatus, workspacePath]);

  const gitStatusCache = React.useMemo(() => new Map<string, GitFileStatus | null>(), [gitStatus]);
  const computeGitFileStatus = (targetPath: string): GitFileStatus | null => {
    if (!gitStatus?.isGit || !gitStatus?.fileStatuses) return null;
    const map = gitStatus.fileStatuses;

    if (map[targetPath]) return map[targetPath];
    const normForward = targetPath.replace(/\\/g, '/');
    if (map[normForward]) return map[normForward];
    const normBack = targetPath.replace(/\//g, '\\');
    if (map[normBack]) return map[normBack];

    let rel: string | undefined;
    const repoPath = gitStatus.repoPath || workspacePath;
    if (repoPath) {
      const repoNorm = repoPath.replace(/\\/g, '/');
      if (normForward.startsWith(repoNorm)) {
        rel = normForward.substring(repoNorm.length).replace(/^\//, '');
        if (map[rel]) return map[rel];
        const relBack = rel.replace(/\//g, '\\');
        if (map[relBack]) return map[relBack];
      }
    }

    // Check if targetPath is a folder containing changed files
    const folderHit =
      folderStatusMap.get(normForward) ??
      folderStatusMap.get(normForward.toLowerCase()) ??
      (rel ? (folderStatusMap.get(rel) ?? folderStatusMap.get(rel.toLowerCase())) : undefined);
    if (folderHit) return folderHit;

    // Untracked / ignored folders are listed as a single entry: their children inherit that status.
    const floor = (gitStatus.repoPath || '').replace(/\\/g, '/').length;
    let cur = normForward.replace(/\/+$/, '');
    for (let i = cur.lastIndexOf('/'); i > floor && i > 0; i = cur.lastIndexOf('/')) {
      cur = cur.slice(0, i);
      const st = map[cur] ?? map[cur.replace(/\//g, '\\')];
      if (st === 'untracked' || st === 'ignored') return st;
    }

    return null;
  };
  const getGitFileStatus = useCallback((targetPath: string): GitFileStatus | null => {
    const hit = gitStatusCache.get(targetPath);
    if (hit !== undefined) return hit;
    const st = computeGitFileStatus(targetPath);
    if (gitStatusCache.size > 20000) gitStatusCache.clear();
    gitStatusCache.set(targetPath, st);
    return st;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gitStatus, gitStatusCache, folderStatusMap]);

  // Refresh Run Configurations
  const refreshRunConfigs = useCallback(async () => {
    if (!workspacePath) {
      setAvailableRunConfigs([]);
      setSelectedRunConfig(null);
      return;
    }
    try {
      const res = await fetch(`/api/run/configs?path=${encodeURIComponent(workspacePath)}`);
      const data = await res.json();
      if (workspaceRef.current !== workspacePath) return;
      if (data.success && Array.isArray(data.configs)) {
        if (Array.isArray(data.saved) && data.saved.length) adoptFileConfigs(workspacePath, data.saved as RunConfig[]);
        const list = mergeConfigs(workspacePath, data.configs as RunConfig[]);   // saved + detected: the same list the modal edits
        setAvailableRunConfigs(list);
        setSelectedRunConfig(prev => {
          const want = prev?.name || readSelectedName(workspacePath);
          return list.find((c) => c.name === want) ?? list[0] ?? null;          // fresh object, not a stale copy
        });
      }
    } catch (e) {
      console.error('Failed to load run configs', e);
    }
  }, [workspacePath]);

  useEffect(() => {
    let cancelled = false;
    waitForBackend().then(async (up) => {
      if (cancelled || !up) return;
      if (workspacePath) {          // git / fs endpoints only work inside folders the user opened: register this one first
        await ensureGranted(workspacePath);
        if (cancelled) return;
      }
      refreshTree();
      refreshGit();
      refreshRunConfigs();
    });
    return () => { cancelled = true; };
  }, [workspacePath, refreshTree, refreshGit, refreshRunConfigs]);

  // The Run/Debug Configurations dialog saved something: reload the list; remember the selected configuration
  useEffect(() => {
    let t: any;
    const on = () => { clearTimeout(t); t = setTimeout(() => void refreshRunConfigs(), 300); };
    window.addEventListener('jetide:run-configs-changed', on);
    return () => { clearTimeout(t); window.removeEventListener('jetide:run-configs-changed', on); };
  }, [refreshRunConfigs]);
  useEffect(() => {
    if (workspacePath && selectedRunConfig) saveSelectedName(workspacePath, selectedRunConfig.name);
  }, [workspacePath, selectedRunConfig]);

  // Boot every language server this workspace needs BEFORE the first keystroke (no cold start)
  useEffect(() => {
    if (!workspacePath) return;
    let cancelled = false;
    const kick = (attempt = 0) => {
      fetch('/api/lsp/warmup-workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspacePath }),
      })
        .then(() => { window.dispatchEvent(new CustomEvent('lsp-status-update')); })
        .catch(() => { if (!cancelled && attempt < 6) setTimeout(() => kick(attempt + 1), 1500 * (attempt + 1)); });
    };
    waitForBackend().then((up) => { if (up && !cancelled) kick(); });
    return () => { cancelled = true; };
  }, [workspacePath]);

    // Backend restarted / recovered: servers are gone, so boot them again instead of leaving a cold editor.
  useEffect(() => {
    if (!workspacePath) return;
    const onUp = () => {
      grants.clear();
      void ensureGranted(workspacePath).then(() => {
        void refreshTree();
        void refreshGit();
        void refreshRunConfigs();
      });
      fetch('/api/lsp/warmup-workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspacePath }),
      }).then(() => window.dispatchEvent(new CustomEvent('lsp-status-update'))).catch(() => {});
    };
    window.addEventListener('jetide:backend-up', onUp);
    return () => window.removeEventListener('jetide:backend-up', onUp);
  }, [workspacePath, refreshTree, refreshGit, refreshRunConfigs]);

  // ---------------------------------------------------------------------------
  // EVENT-DRIVEN GIT SYNC - zero background polling, zero idle CPU
  //   * window focus : resync when the user comes back from a terminal/Git tool
  //                    (exactly what IntelliJ & VS Code do)
  //   * terminal exit: a shell command may have touched files (git, npm, mvn, ...)
  //   Both are single-shot status refreshes; history/branches refresh on demand.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!workspacePath) return;

        // Debounced: a burst of terminal commands used to trigger N full reloads of every open tab.
    let focusTimer: any = null;
    const handleFocus = () => {
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => {
        refreshGit({ statusOnly: true });
        refreshTree();
        fetch('/api/lsp/workspace-changed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspacePath }),
        }).catch(() => {});
        // never touch dirty tabs: autosave would clobber the new disk content
        const clean = tabsRef.current
          .filter(t => !tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id))
          .map(t => t.path);
        if (clean.length) void reloadTabsFromDisk(clean);
      }, 250);   // also picks up files changed outside the IDE
    };

    let repoTimer: any = null;
    const handleExternalRepoChange = () => {
      clearTimeout(repoTimer);
      repoTimer = setTimeout(() => {
        refreshGit({ statusOnly: true });
        refreshTree();
        // tell the language servers that manifests / lockfiles / disk-owned buffers may have changed (npm install, git pull, mvn ...)
        fetch('/api/lsp/workspace-changed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspacePath }),
        }).catch(() => {});
        // never touch dirty tabs: autosave would clobber the new disk content
        const clean = tabsRef.current
          .filter(t => !tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id))
          .map(t => t.path);
        if (clean.length) void reloadTabsFromDisk(clean);
      }, 400);
    };

    window.addEventListener('focus', handleFocus);
    window.addEventListener('jetide:git-refresh', handleExternalRepoChange as EventListener);
    return () => {
      clearTimeout(focusTimer);
      clearTimeout(repoTimer);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('jetide:git-refresh', handleExternalRepoChange as EventListener);
    };
  }, [workspacePath, refreshGit, refreshTree]);

  // Setup WebSocket connection for runner output
  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/runner`;
    const MAX_CHUNKS = 4000;
    let ws: WebSocket | null = null;
    let retry: any = null;
    let flushTimer: any = null;
    let disposed = false;
    let attempt = 0;
    let queue: ActiveRunState['output'] = [];

    const flush = () => {
      flushTimer = null;
      if (!queue.length) return;
      const batch = queue;
      queue = [];
      setRunState(prev => ({ ...prev, output: [...prev.output, ...batch].slice(-MAX_CHUNKS) }));
    };
    const enqueue = (e: ActiveRunState['output'][number]) => {
      queue.push(e);
      if (!flushTimer) flushTimer = setTimeout(flush, 150);
    };

    const connect = async () => {
      if (disposed) return;
      await whenVisible();
      if (disposed) return;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => { attempt = 0; };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'start') {
            flush();
            const line = `> ${msg.command} ${(msg.args || []).join(' ')}\n`;
            setRunState(prev => ({
              ...prev, isRunning: true, exitCode: null, duration: null,
              config: msg.append && prev.config ? prev.config : { name: msg.name, command: msg.command, args: msg.args, cwd: msg.cwd || '' },
              output: msg.append ? [...prev.output, { type: 'system', text: `\n[${msg.name}] ${line}` }] : [{ type: 'system', text: line }],
            }));
            setActiveBottomTab('run');
            setBottomWindowOpen(true);
          } else if (msg.type === 'state') {
            if (!msg.running) setRunState(prev => (prev.isRunning ? { ...prev, isRunning: false } : prev));   // backend restarted: nothing runs any more
          } else if (msg.type === 'stdout' || msg.type === 'stderr') {
            enqueue({ type: msg.type, text: msg.data });
          } else if (msg.type === 'exit') {
            flush();
            setRunState(prev => ({
              ...prev, isRunning: (msg.remaining ?? 0) > 0, exitCode: msg.code, duration: msg.duration,
              output: [...prev.output, { type: 'system', text: `\n${msg.name ? `[${msg.name}] ` : ''}Process finished with exit code ${msg.code}${msg.duration ? ` in ${msg.duration}s` : ''}\n` }],
            }));
          }
        } catch {}
      };
      ws.onclose = () => { if (!disposed) retry = setTimeout(connect, backoff(attempt++)); };
      ws.onerror = () => ws?.close();
    };
    connect();

    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      if (flushTimer) clearTimeout(flushTimer);
      ws?.close();
    };
  }, []);



  const [isSplit, setIsSplit] = useState<boolean>(false);
  const [splitTabId, setSplitTabIdState] = useState<string | null>(null);

  const toggleSplitView = () => {
    if (!isSplit) {
      if (!splitTabId) {
        const other = tabsRef.current.find(t => t.id !== activeTabId);
        setSplitTabIdState(other ? other.id : activeTabId);
      }
      setIsSplit(true);
    } else {
      setIsSplit(false);
    }
  };

  const closeSplitView = () => {
    setIsSplit(false);
    setSplitTabIdState(null);
  };

  const setSplitTabId = (id: string | null) => {
    setSplitTabIdState(id);
  };

  const splitTab = tabs.find(t => t.id === splitTabId) || activeTab;

  const normPath = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const rehydratingRef = React.useRef(false);
  const rehydrateSeq = React.useRef(0);

  // Rehydrate tabs from localStorage when workspace changes or on mount
  useEffect(() => {
    if (!workspacePath) {
      setTabs([]);
      setActiveTabId(null);
      return;
    }

    const storageKey = `jetide_tabs_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;
    const activeKey = `jetide_active_tab_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;

    const seq = ++rehydrateSeq.current;
    rehydratingRef.current = false;
    try {
      const savedTabsRaw = localStorage.getItem(storageKey);
      const savedActive = localStorage.getItem(activeKey);
      if (savedTabsRaw) {
        const savedList: Array<{ path: string; name: string }> = JSON.parse(savedTabsRaw);
        if (Array.isArray(savedList) && savedList.length > 0) {
          rehydratingRef.current = true;
          Promise.all(
            savedList.map(async item => {
              if (IMAGE_EXT.test(item.path) || IMAGE_EXT.test(item.name)) {
                return { id: item.path, path: item.path, name: item.name, language: 'image', isReadOnly: true, isImage: true } as TabItem;
              }
              try {
                await waitForBackend();
                await ensureGranted(workspacePath);
                const res = await fetch(`/api/fs/read?path=${encodeURIComponent(item.path)}`);
                const data = await res.json();
                if (data.success) {
                  tabStore.setContent(item.path, data.content, false);
                  noteMtime(item.path, data.mtimeMs);
                  return { id: item.path, path: item.path, name: item.name, language: detectLanguage(item.name), encoding: data.encoding, bom: data.bom, ...classifyFile(item.path) } as TabItem;
                }
              } catch {}
              return null;
            })
          ).then(loaded => {
            if (seq === rehydrateSeq.current) rehydratingRef.current = false;
            const valid = loaded.filter(Boolean) as TabItem[];
            if (workspaceRef.current !== workspacePath) { tabStore.remove(valid.map((t) => t.id)); return; }   // user already switched to another project
            if (valid.length > 0) {
              setTabs(valid);
              if (savedActive && valid.some(t => t.id === savedActive)) {
                setActiveTabId(savedActive);
              } else {
                setActiveTabId(valid[0].id);
              }
            }
          });
        }
      }
    } catch {}
  }, [workspacePath]);

  // Persist open tabs only when the set/names of tabs change (not on every keystroke)
  const tabsKey = tabs.map(t => `${t.path}\u0000${t.name}`).join('\u0001');
  useEffect(() => {
    if (!workspacePath) return;
    const storageKey = `jetide_tabs_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;
    const activeKey = `jetide_active_tab_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;
    if (rehydratingRef.current && tabs.length === 0) return;      // don't overwrite the saved list with [] mid-restore
    const listToSave = tabs.map(t => ({ path: t.path, name: t.name }));
    localStorage.setItem(storageKey, JSON.stringify(listToSave));
    localStorage.setItem(activeKey, activeTabId || '');
  }, [tabsKey, activeTabId, workspacePath]);

  // Open File (Normalized path to prevent duplicate tabs)
  const openFile = async (
    filePath: string,
    name: string,
    options?: { isReadOnly?: boolean; isDecompiled?: boolean; decompiledBanner?: string }
  ) => {
    const targetNorm = normPath(filePath);
    pushRecentFile(workspaceRef.current, filePath, name);
    recordNav(filePath, name, 1);
    const existing = tabsRef.current.find(t => normPath(t.path) === targetNorm);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }

    const isImg = IMAGE_EXT.test(filePath) || IMAGE_EXT.test(name);
    if (isImg) {
      const newTab: TabItem = {
        id: filePath,
        path: filePath,
        name,
        language: 'image',
        isReadOnly: true,
        isImage: true,
      };
      setTabs(prev => {
        if (prev.some(t => normPath(t.path) === targetNorm)) return prev;
        return [...prev, newTab];
      });
      setActiveTabId(newTab.id);
      return;
    }

    try {
      const res = await fetch(`/api/fs/read?path=${encodeURIComponent(filePath)}`);
      const data = await res.json();
      if (!data.success) {
        setGitNotification(`Cannot open ${name}: ${data.error || 'unreadable file'}`);
        setTimeout(() => setGitNotification(null), 4000);
        return;
      }
      const content: string = data.content;
      noteMtime(filePath, data.mtimeMs);

      const { isDecompiled: isDecomp, isReadOnly, decompiledBanner } = classifyFile(filePath, options);

      tabStore.setContent(filePath, content, false);
      const newTab: TabItem = {
        id: filePath,
        path: filePath,
        name,
        language: detectLanguage(name),
        isReadOnly,
        isDecompiled: isDecomp,
        decompiledBanner,
        encoding: data.encoding,
        bom: data.bom,
        javaKind: name.endsWith('.java') ? javaKindOfText(name, content) : undefined,
      };

      setTabs(prev => {
        if (prev.some(t => normPath(t.path) === targetNorm)) {
          return prev;
        }
        return [...prev, newTab];
      });
      setActiveTabId(newTab.id);
    } catch (e) {
      console.error('Failed to open file', e);
    }
  };

  // Unified Native Folder Picker (Electron Native Dialog with Backend/PowerShell Fallback)
  const pickFolder = useCallback(async (): Promise<string | null> => {
    // The OpenFolderModal (hosted in App.tsx) opens the folder itself.
    window.dispatchEvent(new CustomEvent('jetide:open-folder-dialog'));
    return null;
  }, []);

  // Unified Native File Picker (Electron Native Dialog with Backend/PowerShell Fallback)
  const pickFile = useCallback(async (): Promise<string | null> => {
    try {
      let selected: string | null = null;
      if ((window as any).electronAPI?.openFile) {
        selected = await (window as any).electronAPI.openFile(workspacePath);
        if (selected) {
          fetch('/api/fs/grant', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: selected }),
          }).catch(() => {});
        }
      } else {
        const res = await fetch('/api/fs/pick-file');
        const data = await res.json();
        if (data.success && data.path) selected = data.path;
      }
      if (selected) {
        const fileName = selected.split(/[\\/]/).pop() || 'file';
        await openFile(selected, fileName);
        return selected;
      }
    } catch (e) {
      console.error('Failed to pick file', e);
    }
    return null;
  }, [workspacePath, openFile]);

  /** Guarded write: if the file changed on disk meanwhile, ask instead of silently overwriting. */
  const writeTab = async (tab: TabItem, content: string): Promise<boolean> => {
    let r = await safeWrite(tab.path, content, false, { encoding: tab.encoding, bom: tab.bom });
    if (r === 'conflict') {
      if (window.confirm(`'${tab.name}' was changed on disk since you opened it.\n\nOK = overwrite the disk version with your editor content\nCancel = discard your edits and reload from disk`)) {
        r = await safeWrite(tab.path, content, true, { encoding: tab.encoding, bom: tab.bom });
      } else {
        await reloadTabsFromDisk([tab.path]);
        return false;
      }
    }
    if (r === 'error') flash(`✗ Could not save ${tab.name} (see the backend log)`);
    if (r === 'ok' && /\.java$/i.test(tab.path)) debugClient.hotReplace();
    // our own writes are filtered out of the file watcher, so ignore-rule edits need an explicit full status refresh (incl. --ignored)
    if (r === 'ok' && /(^|[\\/])\.gitignore$/.test(tab.path)) void refreshGit();
    return r === 'ok';
  };

  /** Writes any pending debounced autosave right now (used before close / replace-in-files). */
  const flushAutoSaves = async (onlyIds?: string[]) => {
    const ids = onlyIds ?? Array.from(autoSaveTimers.current.keys());
    await Promise.all(ids.map(async (id) => {
      const timer = autoSaveTimers.current.get(id);
      if (!timer) return;
      clearTimeout(timer);
      autoSaveTimers.current.delete(id);
      const t = tabsRef.current.find(x => x.id === id);
      if (!t || t.isReadOnly) return;
      try {
        const content = tabStore.getContent(t.id);
        if (await writeTab(t, content)) tabStore.markSavedIf(t.id, content);
      } catch {}
    }));
  };

  const closeTabs = (ids: string[]) => {
    const dirty = tabsRef.current.filter((t) => ids.includes(t.id) && !t.isReadOnly && tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id));
    if (dirty.length) {
      const names = dirty.map((t) => t.name).join(', ');
      if (window.confirm(`Save changes to ${names} before closing?\n\nOK = save and close\nCancel = more options`)) {
        void Promise.all(dirty.map((t) => saveFile(t.id))).then(() => closeTabsNow(ids));
        return;
      }
      if (!window.confirm(`Discard the unsaved changes in ${names}?`)) return;
    }
    closeTabsNow(ids);
  };
  const closedTabsRef = React.useRef<string[]>([]);

  const closeTabsNow = (ids: string[]) => {
    const idSet = new Set(ids);
    const closing = tabsRef.current.filter(t => idSet.has(t.id)).map(t => t.path);
    for (const p of closing) {
      if (p && !closedTabsRef.current.includes(p)) closedTabsRef.current.push(p);
    }
    if (closedTabsRef.current.length > 50) closedTabsRef.current = closedTabsRef.current.slice(-50);
    void flushAutoSaves(ids).then(() => new Promise<void>((r) => setTimeout(r, 0))).then(() => {   // let React commit the tab list first
      // (skip ids that were re-opened while the flush was running)
      tabStore.remove(ids.filter((id) => !tabsRef.current.some((t) => t.id === id)));
      for (const p of closing) {
        fetch('/api/lsp/close', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: p }),
        }).catch(() => {});
      }
    });
    const remaining = tabsRef.current.filter(t => !idSet.has(t.id));
    setTabs(prev => prev.filter(t => !idSet.has(t.id)));
    setActiveTabId(cur => (cur && !idSet.has(cur) ? cur : (remaining.at(-1)?.id ?? null)));
    if (splitTabId && idSet.has(splitTabId)) {
      setSplitTabIdState(null);
      setIsSplit(false);
    }
  };
  const closeTab = (tabId: string) => closeTabs([tabId]);

  const reopenClosedTab = async () => {
    while (closedTabsRef.current.length > 0) {
      const lastPath = closedTabsRef.current.pop();
      if (!lastPath) continue;
      if (!tabsRef.current.some((t) => t.path === lastPath)) {
        const name = lastPath.split(/[\\/]/).pop() || lastPath;
        await openFile(lastPath, name);
        return;
      }
    }
  };

  const newScratch = async () => {
    try {
      const res = await fetch('/api/fs/scratch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ext: '.txt' }),
      });
      const d = await res.json();
      if (d?.success && d.path) {
        await openFile(d.path, d.name || 'scratch.txt');
      }
    } catch {}
  };

  /** File/folder renamed on disk: re-point open tabs so autosave never recreates the old path. */
  const handlePathRenamed = (oldPath: string, newPath: string) => {
    const o = normPath(oldPath);
    const remap = (id: string) => {
      const p = normPath(id);
      return p === o || p.startsWith(o + '/') ? newPath + id.slice(oldPath.length) : id;
    };
    for (const t of tabsRef.current) {
      const np = remap(t.path);
      if (np !== t.path) tabStore.rename(t.id, np);
    }
    setTabs(prev => prev.map(t => {
      const np = remap(t.path);
      return np === t.path ? t : { ...t, id: np, path: np, name: np.split(/[\\/]/).pop() || t.name };
    }));
    setActiveTabId(cur => (cur ? remap(cur) : cur));
    setSplitTabIdState(cur => (cur ? remap(cur) : cur));
  };

  /** Re-read open tabs from disk (after replace-in-files, git operations...). */
  const reloadTabsFromDisk = async (paths?: string[]) => {
    const wanted = paths ? new Set(paths.map(normPath)) : null;
    const targets = tabsRef.current.filter((t) => !wanted || wanted.has(normPath(t.path)));
    if (!targets.length) return;
    // one cheap stat call instead of N full file downloads: only tabs whose mtime really changed are re-read
    let changed: Set<string> | null = null;
    try {
      const m = await (await fetch('/api/fs/mtimes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: targets.map((t) => t.path) }),
      })).json();
      if (m.success) changed = new Set(targets.filter((t) => knownMtime(t.path) !== m.mtimes[t.path]).map((t) => t.path));
    } catch {}
    for (const t of targets) {
      if (changed && !changed.has(t.path)) continue;
      try {
        const d = await (await fetch(`/api/fs/read?path=${encodeURIComponent(t.path)}`)).json();
        if (!d.success) continue;
        noteMtime(t.path, d.mtimeMs);
        if (d.content === tabStore.getContent(t.id)) continue;
        const timer = autoSaveTimers.current.get(t.id);
        if (timer) { clearTimeout(timer); autoSaveTimers.current.delete(t.id); }
        tabStore.setContent(t.id, d.content, false);
        window.dispatchEvent(new CustomEvent('jetide:reload-tab', { detail: { path: t.path, content: d.content } }));
      } catch {}
    }
  };

  /** 'reload' = the file is really in this encoding (re-decode it); 'convert' = rewrite the file in this encoding. */
  const setTabEncoding = async (tabId: string, encoding: string, mode: 'reload' | 'convert') => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab || tab.isReadOnly) return;
    if (mode === 'convert') {
      await flushAutoSaves([tabId]);
      if (!window.confirm(`Convert '${tab.name}' to ${encoding} and save it now?`)) return;
      const content = tabStore.getContent(tabId);
      const r = await safeWrite(tab.path, content, true, { encoding, bom: tab.bom });
      if (r === 'ok') {
        tabStore.markSavedIf(tabId, content);
        setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, encoding } : t)));
        flash(`Saved '${tab.name}' as ${encoding}`);
      } else flash(`✗ Could not save as ${encoding} (some characters may not be representable)`);
      return;
    }
    if (tabStore.isModified(tabId) && !window.confirm('Discard unsaved edits and reload the file from disk with this encoding?')) return;
    try {
      const d = await (await fetch(`/api/fs/read?path=${encodeURIComponent(tab.path)}&encoding=${encodeURIComponent(encoding)}`)).json();
      if (!d.success) { flash(`✗ ${d.error || 'Cannot reload with this encoding'}`); return; }
      noteMtime(tab.path, d.mtimeMs);
      const timer = autoSaveTimers.current.get(tabId);
      if (timer) { clearTimeout(timer); autoSaveTimers.current.delete(tabId); }
      tabStore.setContent(tabId, d.content, false);
      window.dispatchEvent(new CustomEvent('jetide:reload-tab', { detail: { path: tab.path, content: d.content } }));
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, encoding: d.encoding, bom: d.bom } : t)));
    } catch (e: any) { flash(`✗ ${e.message}`); }
  };

  // Permanently delete file or directory and immediately close any open tabs
  const deleteFileAndTabs = async (targetPath: string) => {
    if (!targetPath) return;
    try {
      const normTarget = normPath(targetPath);
      for (const t of tabsRef.current) {
        const p = normPath(t.path);
        if (p === normTarget || p.startsWith(normTarget + '/')) {
          const timer = autoSaveTimers.current.get(t.id);
          if (timer) clearTimeout(timer);
          autoSaveTimers.current.delete(t.id);
        }
      }
      const res = await fetch('/api/fs/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetPath }),
      });
      const del = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!del.success) { flash(`✗ ${del.error || 'Delete failed'}`); return; }     // nothing was deleted: keep the tabs

      const inTarget = (id: string) => { const p = normPath(id); return p === normTarget || p.startsWith(normTarget + '/'); };
      const doomed = tabsRef.current.filter((t) => inTarget(t.path)).map((t) => t.id);
      tabStore.remove(doomed);
      const remaining = tabsRef.current.filter((t) => !inTarget(t.path));
      setTabs(remaining);
      setActiveTabId((cur) => (cur && !inTarget(cur) ? cur : remaining.at(-1)?.id ?? null));
      if (splitTabId && inTarget(splitTabId)) { setSplitTabIdState(null); setIsSplit(false); }
      for (const t of tabsRef.current) if (inTarget(t.path)) {
        fetch('/api/lsp/close', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath: t.path }) }).catch(() => {});
      }

      await refreshTree();
      await refreshGit();
    } catch (e) {
      console.error('Failed to delete file and tabs', e);
    }
  };

  // Save File (Immediate manual save)
  const saveFile = async (tabId: string) => {
    const existingTimer = autoSaveTimers.current.get(tabId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      autoSaveTimers.current.delete(tabId);
    }

    const tab = tabsRef.current.find(t => t.id === tabId);
    if (!tab || tab.isReadOnly) return;

    try {
      const content = tabStore.getContent(tabId);
      if (await writeTab(tab, content)) tabStore.markSavedIf(tabId, content);
      // Immediately sync Git status on manual save (status only - branch list and
      // history cannot change from writing a file).
      refreshGit({ statusOnly: true });     // status only; tree/blame are refreshed by explicit repo changes
    } catch (e) {
      console.error('Failed to save file', e);
    }
  };

  // Update Buffer Content (with debounced 800ms auto-save)
  const updateTabContent = (tabId: string, content: string) => {
    // Ignores the echo of a programmatic setValue (disk reload / EOL switch), which used to mark the tab dirty and re-save it.
    if (tabStore.getContent(tabId) === content) return;
    tabStore.setContent(tabId, content, true);

    const existingTimer = autoSaveTimers.current.get(tabId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    // A dev server (Vite/PostCSS) compiles every save: don't write a lone "@" or unbalanced braces to disk yet.
    const tabLang = tabsRef.current.find(t => t.id === tabId)?.language;
    const half = (tabLang === 'css' || tabLang === 'scss' || tabLang === 'less') &&
      (/^\s*@[\w-]*\s*$/m.test(content) || (content.match(/\{/g)?.length ?? 0) !== (content.match(/\}/g)?.length ?? 0));
    const auto = readAutoSave();
    if (auto.mode !== 'afterDelay') return;                    // 'off' / 'onFocusLoss': Ctrl+S or window blur saves
    const saveDelay = half ? Math.max(4000, auto.delay) : auto.delay;

    const timer = setTimeout(async () => {
      autoSaveTimers.current.delete(tabId);
      const currentTab = tabsRef.current.find(t => t.id === tabId);
      if (!currentTab) return;               // tab closed / deleted / renamed meanwhile - never recreate the file
      try {
        if (await writeTab(currentTab, content)) tabStore.markSavedIf(tabId, content);   // only clears the dirty dot if nothing was typed during the write
        // Automatically sync Git status on auto-save (debounced)
        debouncedRefreshGitStatus();
      } catch (e) {
        console.error('Auto-save error', e);
      }
    }, saveDelay);

    autoSaveTimers.current.set(tabId, timer);
  };

  useEffect(() => {
    const onBlur = () => {
      if (readAutoSave().mode !== 'onFocusLoss') return;
      for (const t of tabsRef.current) if (!t.isReadOnly && tabStore.isModified(t.id)) void saveFile(t.id);
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [workspacePath]);

  const journalReady = React.useRef(false);

  // Recovery / Hot-exit: check journal on workspace load
  useEffect(() => {
    if (!workspacePath) {
      journalReady.current = false;
      return;
    }
    journalReady.current = false;
    let cancelled = false;
    listRecovery(workspacePath).then((items) => {
      if (cancelled) return;
      if (items && items.length > 0) {
        const names = items.map((i) => i.name || i.path.split(/[\\/]/).pop() || 'file').join(', ');
        if (window.confirm(`JetIDE found recovered unsaved edits from an unexpected shutdown for:\n${names}\n\nRestore them?`)) {
          for (const item of items) {
            tabStore.setContent(item.path, item.content, true);
            const name = item.name || item.path.split(/[\\/]/).pop() || 'file';
            void openFile(item.path, name);
          }
        }
        void clearRecovery(workspacePath);
      }
      journalReady.current = true;
    }).catch(() => {
      if (!cancelled) journalReady.current = true;
    });
    return () => { cancelled = true; };
  }, [workspacePath]);

  // Periodic recovery journal sync (every 3s) + unload/visibility flush
  useEffect(() => {
    if (!workspacePath) return;
    let last = new Map<string, string>();       // what the backend journal already holds
    const unchanged = (d: Array<{ path: string; content: string }>) =>
      d.length === last.size && d.every((x) => last.get(x.path) === x.content);   // same string object => O(1)
    const syncJournal = () => {
      if (!journalReady.current) return;
      const dirty = tabsRef.current
        .filter((t) => !t.isReadOnly && tabStore.isModified(t.id))
        .map((t) => ({ path: t.path, content: tabStore.getContent(t.id) }));
      if (unchanged(dirty)) return;             // nothing new: no POST, no disk write
      last = new Map(dirty.map((x) => [x.path, x.content]));
      if (dirty.length > 0) void saveRecovery(workspacePath, dirty);
      else void clearRecovery(workspacePath);
    };

    const interval = setInterval(syncJournal, 3000);
    const onVisibilityOrUnload = () => {
      if (!journalReady.current) return;
      const dirty = tabsRef.current
        .filter((t) => !t.isReadOnly && tabStore.isModified(t.id))
        .map((t) => ({ path: t.path, content: tabStore.getContent(t.id) }));
      if (unchanged(dirty)) return;
      if (dirty.length > 0) {
        if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
          const blob = new Blob([JSON.stringify({ workspace: workspacePath, files: dirty })], { type: 'application/json' });
          navigator.sendBeacon('/api/recovery/save', blob);
        } else {
          void saveRecovery(workspacePath, dirty);
        }
      } else {
        if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
          const blob = new Blob([JSON.stringify({ workspace: workspacePath })], { type: 'application/json' });
          navigator.sendBeacon('/api/recovery/clear', blob);
        } else {
          void clearRecovery(workspacePath);
        }
      }
    };

    window.addEventListener('visibilitychange', onVisibilityOrUnload);
    window.addEventListener('beforeunload', onVisibilityOrUnload);
    return () => {
      clearInterval(interval);
      window.removeEventListener('visibilitychange', onVisibilityOrUnload);
      window.removeEventListener('beforeunload', onVisibilityOrUnload);
    };
  }, [workspacePath]);

  const flash = notificationStore.notify;
  const notifyRepoChanged = () => window.dispatchEvent(new CustomEvent('jetide:git-refresh'));

  // This window tells the backend which project it shows (language servers of other windows survive a project switch)
  useEffect(() => {
    const send = () => {
      fetch('/api/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ windowId: windowId(), workspace: workspacePath }),
      }).catch(() => {});
    };
    send();
    const id = setInterval(send, 20_000);                       // the backend forgets windows silent for 30 s
    window.addEventListener('jetide:backend-up', send);
    return () => { clearInterval(id); window.removeEventListener('jetide:backend-up', send); };
  }, [workspacePath]);

  // Backend messages that used to be dropped on the floor
  useEffect(() => {
    const onNotice = (e: Event) => {
      const n = (e as CustomEvent).detail?.notice;
      if (n?.message) flash(`${n.level === 'error' ? '✗ ' : ''}${n.message}`, n.level === 'error' ? 10_000 : 6000);
    };
    window.addEventListener('jetide:notice', onNotice);
    return () => window.removeEventListener('jetide:notice', onNotice);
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
