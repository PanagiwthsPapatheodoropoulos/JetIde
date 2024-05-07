export interface FileItem {
  id: string;
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
  extension?: string;
  javaKind?: string;
  children?: FileItem[];
}

export interface TabItem {
  id: string;
  path: string;
  name: string;
  language: string;
  isReadOnly?: boolean;
  isDecompiled?: boolean;
  decompiledBanner?: string;
  isImage?: boolean;
  encoding?: string;   // 'utf8' | 'utf16le' | 'windows-1252' ...  (what the file is on disk)
  bom?: boolean;
  javaKind?: string;
}

export interface GitBlameLine {
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  authorMail: string;
  authorTime: number;
  relativeTime: string;
  dateStr: string;
  summary: string;
}

export interface GitBranchInfo {
  isGit?: boolean;
  current: string | null;
  local: string[];
  remote: string[];
  recent?: string[];
}

export type GitFileStatus = 'untracked' | 'modified' | 'added' | 'deleted' | 'ignored' | 'conflicted';

export interface GitStatus {
  isGit: boolean;
  branch: string;
  repoName: string;
  repoPath: string;
  staged: string[];
  unstaged: string[];
  changes?: string[];
  unversioned?: string[];
  conflicted?: string[];
  fileStatuses?: Record<string, GitFileStatus>;
  ahead?: number;
  behind?: number;
  upstream?: string;
  operation?: 'rebase' | 'merge' | 'cherry-pick' | 'revert' | null;
  hasChanges: boolean;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  message: string;
  email?: string;
  iso?: string;
  parents?: string[];
  refs?: string[];
}

export interface RunConfig {
  name: string;
  command: string;
  args: string[];
  cwd: string;
  targetFile?: string;
  mainClass?: string;
  programArgs?: string;
  envVars?: string;       // "A=1; B=2"
  compound?: string[];    // names of the configurations to start together (a compound has no command of its own)
  env?: Record<string, string>;                         // structured environment (preferred over envVars)
  id?: string;
  type?: 'npm' | 'python' | 'node' | 'java' | 'shell';  // presets: command/args are derived from script/file/mainClass
  script?: string;        // npm
  file?: string;          // python / node
  pythonPath?: string;    // python (relative paths resolve against the workspace)
}

export interface ActiveRunState {
  isRunning: boolean;
  config: RunConfig | null;
  output: Array<{ type: 'stdout' | 'stderr' | 'system'; text: string }>;
  exitCode: number | null;
  duration: string | null;
}

export type ActiveToolWindow = 'project' | 'commit' | 'structure' | 'bookmarks' | 'buildtools' | 'extensions' | 'todo' | 'none';
export type ActiveBottomTab = 'terminal' | 'run' | 'git' | 'problems' | 'debug' | 'tests' | 'database';
