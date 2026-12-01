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
  isPdf?: boolean;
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
  remotes?: Array<{ name: string; url: string; fetchUrl?: string; pushUrl?: string }>;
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
  type?: RunConfigType;   // typed configs are resolved by the backend from the fields below
  script?: string;        // npm
  file?: string;          // python / node
  pythonPath?: string;    // python (relative paths resolve against the workspace)

  // Maven
  goals?: string;               // "clean install" / "spring-boot:run" / "compile flyway:migrate"
  profiles?: string;            // -P a,b
  settingsFile?: string;        // -s
  threads?: string;             // -T 4 / 1C
  offline?: boolean;            // -o
  skipTests?: boolean;          // -DskipTests
  updateSnapshots?: boolean;    // -U
  mavenOpts?: string;           // MAVEN_OPTS
  // Shell
  shellMode?: 'file' | 'inline';
  scriptFile?: string;
  scriptText?: string;
  interpreter?: string;         // powershell.exe | pwsh | bash | sh | zsh | cmd.exe | custom path
  interpreterOptions?: string;  // -NoProfile -ExecutionPolicy Bypass / -e ...
  // Java
  javaMode?: 'class' | 'jar';
  jarPath?: string;
  vmOptions?: string;
  jrePath?: string;             // JDK home
  classpath?: string;
  // Python
  pythonMode?: 'script' | 'module';
  module?: string;
  // Gradle
  gradleTasks?: string;         // e.g. "bootRun", "build", "test"
  gradleVmOptions?: string;     // org.gradle.jvmargs
  gradleOffline?: boolean;      // --offline
  gradleContinuous?: boolean;   // -t / --continuous
  gradleStacktrace?: boolean;   // --stacktrace
  // npm / Node
  packageManager?: 'npm' | 'pnpm' | 'yarn' | 'bun';
  npmScript?: string;           // script name e.g. "dev", "start", "build"
  nodeOptions?: string;         // NODE_OPTIONS or --inspect
  // Docker
  dockerMode?: 'compose' | 'image' | 'dockerfile';
  composeFile?: string;         // docker-compose.yml
  composeServices?: string;     // service names e.g. "web db"
  dockerImage?: string;         // image name or tag
  dockerOptions?: string;       // additional flags
  // Android / Flutter / React Native (run on the device selected in the toolbar)
  androidMode?: 'native' | 'flutter' | 'reactnative';
  androidModule?: string;       // Gradle module (relative dir or :path), default = first application module found
  androidVariant?: string;      // Debug | Release | freeDebug ...
  androidPackage?: string;      // override of the detected applicationId
  androidActivity?: string;     // override of the detected launcher activity
  deviceSerial?: string;        // injected at run time from the device selector
  // Compound
  compoundMode?: 'parallel' | 'sequential';
  // Pipeline / sharing
  beforeLaunch?: BeforeLaunchTask[];
  singleInstance?: 'restart' | 'abort';   // undefined = several instances allowed
  allowParallel?: boolean;                // do not replace what is already running
  shared?: boolean;                       // true = stored in .jetide/runConfigurations.json, false = private (this browser only)
}

export type RunConfigType = 'maven' | 'shell' | 'java' | 'python' | 'npm' | 'node' | 'gradle' | 'docker' | 'android' | 'generic';

export interface BeforeLaunchTask {
  id: string;
  kind: 'config' | 'maven' | 'gradle' | 'npm' | 'shell' | 'build';
  enabled?: boolean;
  stopOnError: boolean;
  configName?: string;     // kind = config
  goals?: string;          // kind = maven
  profiles?: string;
  gradleTasks?: string;    // kind = gradle
  npmScript?: string;      // kind = npm
  script?: string;         // kind = shell (inline)
  scriptFile?: string;     // kind = shell (file, wins over inline)
  interpreter?: string;
  cwd?: string;
}

export interface ActiveRunState {
  isRunning: boolean;
  config: RunConfig | null;
  output: Array<{ type: 'stdout' | 'stderr' | 'system'; text: string }>;
  exitCode: number | null;
  duration: string | null;
}

export type ActiveToolWindow = 'project' | 'commit' | 'structure' | 'bookmarks' | 'buildtools' | 'extensions' | 'todo' | 'none' | (string & {});
export type ActiveRightToolWindow = 'ai' | 'none' | (string & {});
export type ActiveBottomTab = 'terminal' | 'run' | 'git' | 'problems' | 'debug' | 'tests' | 'database' | 'logcat' | 'devices';

/** dataTransfer type used when an editor tab is dragged (to split, or out of the window). */
export const TAB_DRAG_MIME = 'application/x-jetide-tab';
export type SplitLayout = 'right' | 'down' | 'quad';
