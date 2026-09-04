import {
  FileItem,
  TabItem,
  GitBranchInfo,
  GitStatus,
  GitFileStatus,
  GitCommit,
  RunConfig,
  ActiveToolWindow,
  ActiveRightToolWindow,
  ActiveBottomTab,
} from '../../types/ide';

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
  activeRightToolWindow: ActiveRightToolWindow;
  setActiveRightToolWindow: (tw: ActiveRightToolWindow) => void;
  toggleRightToolWindow: (tw: ActiveRightToolWindow) => void;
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
  splitLayout: 'right' | 'down' | 'quad';
  extraSplitTabIds: Array<string | null>;      // panes 3 and 4 of the quad layout
  openSplit: (layout: 'right' | 'down' | 'quad') => void;
  setExtraSplitTabId: (index: number, id: string | null) => void;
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
