/**
 * lspManager.ts
 *
 * Universal Language Server Protocol (LSP) manager for JetIDE.
 * Spawns, connects, and communicates with real language servers over stdio:
 *  - Java: Eclipse JDT.LS with Lombok agent and automatic Maven/Gradle classpath resolution
 *  - TypeScript / JavaScript / TSX / JSX: typescript-language-server
 *  - Python: pyright-langserver
 *  - Rust: rust-analyzer
 *  - Go: gopls
 *  - HTML: vscode-html-language-server
 *  - CSS / SCSS / LESS: vscode-css-language-server
 *  - JSON: vscode-json-language-server
 *  - Tailwind CSS: tailwindcss-language-server
 *  - C / C++: clangd
 *
 * Implements full JSON-RPC 2.0 framing, document synchronization (didOpen/didChange),
 * completion (with auto-imports via additionalTextEdits & snippets), hover, definition,
 * signature help, code actions, document formatting, symbol rename, and real-time diagnostics.
 */

import { spawn, ChildProcess, execSync, execFileSync, execFile } from 'child_process';
import { pathToFileURL, fileURLToPath } from 'url';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import { resolveDesktopDir } from './platform';
import { resolveSpawn } from './spawnUtil';
import { isExcludedDir } from './excludes';
import { BoundedMap } from './boundedMap';
import { searchWorkspaceFiles } from './languageDefinitionEngine';
import { bumpContent, bumpStructure } from './fsEpoch';
import {
  ensureJavaDebugBundle, getCachedJavaDebugBundle,
  ensureKotlinLs, getCachedKotlinLs,
  ensureLuaLs, getCachedLuaLs,
  ensureGemTool, findSourcekit, findDart,
  ensureJavaLsp, getCachedJavaLsp,
  ensureRustAnalyzer, getCachedRustAnalyzer,
  ensureGopls, getCachedGopls,
  ensureCsharpLs, getCachedCsharpLs,
  ensureClangd, getCachedClangd,
  detectPythonInterpreter,
  resolveOnPathAsync,
  resolveOnPathSync,
  findJavaRuntime,
  listJavaRuntimes,
  findNpmPackageJs,
  resolveNpmPackageDir,
  httpsGetBuffer,
  getBootstrapStatus,
  getBootstrapError,
  javaLspRequiredVersion,
  invalidateJavaRuntimeCache,
  findPackageUp,
  pkgBinFile,
  pkgVersion,
  ensureNpmServer,
  getCachedNpmServer,
} from './lspBootstrap';
import { EXTRA_SERVERS, EXTRA_BY_LANG, type ExtraServer } from './lspExtraServers';

// ==========================================
// 1. EXPORTED TYPES
// ==========================================

export interface LspCompletionItem {
  label: string;
  kind: number;
  detail?: string;
  documentation?: string;
  insertText?: string;
  insertTextFormat?: number; // 1 = PlainText, 2 = Snippet
  sortText?: string;
  filterText?: string;
  additionalTextEdits?: Array<{
    range: {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    newText: string;
  }>;
  textEdit?: {
    range: {
      start: { line: number; character: number };
      end: { line: number; character: number };
    };
    newText: string;
  };
  rawItem?: any;
  data?: any;
}

export interface LspCompletionResult {
  success: boolean;
  completions: LspCompletionItem[];
  isIncomplete?: boolean;
}

export interface LspHoverResult {
  found: boolean;
  signature?: string;
  doc?: string;
  markdown?: string;
}

export interface LspDefinitionResult {
  found: boolean;
  filePath?: string;
  line?: number;
  column?: number;
}

export interface LspSignatureResult {
  found: boolean;
  signatures: Array<{
    label: string;
    documentation?: string;
    parameters: Array<{ label: string; documentation?: string }>;
  }>;
  activeSignature: number;
  activeParameter: number;
}

export interface LspCodeActionResult {
  success: boolean;
  actions: Array<{
    title: string;
    kind?: string;
    isPreferred?: boolean;
    raw?: any;                 // unresolved action: the client resolves it only if the user picks it
    edit?: {
      changes?: Record<string, Array<{
        range: { start: { line: number; character: number }; end: { line: number; character: number } };
        newText: string;
      }>>;
    };
  }>;
}

export interface LspFormatResult {
  success: boolean;
  edits: Array<{
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
    newText: string;
  }>;
}

export interface LspDiagnostic {
  range: {
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
  severity: number; // 1: Error, 2: Warning, 3: Info, 4: Hint
  message: string;
  source?: string;
  code?: string | number;
}

export type LspStatus =
  | 'running'
  | 'indexing'
  | 'starting'
  | 'installing'
  | 'available'
  | 'failed'
  | 'not_installed';

export interface LspServerStatus {
  language: string;
  serverName: string;
  status: LspStatus;
  path?: string;
  details?: string;
}

// ==========================================
// 2. INTERNAL STATE & TYPES
// ==========================================

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (reason: any) => void;
  timer: ReturnType<typeof setTimeout>;
  method?: string;
  t0?: number;
}

interface ServerState {
  language: string;
  workspacePath: string;
  proc: ChildProcess;
  pendingRequests: Map<number, PendingRequest>;
  openedUris: Set<string>;
  docs: Map<string, { version: number; text: string; fromDisk?: boolean }>;
  msgId: number;
  buffer: Buffer;
  initialized: boolean;
  ready: boolean;            // project imported / services ready (language/status ServiceReady)
  progress?: string;         // human-readable progress (work-done progress / language/status message)
  stderrTail: string[];
  spawnedAt: number;
  lastUsed: number;
  usedLombok: boolean;
  progressTokens: Set<string | number>;
  settings?: LspSettings;
  initPromise?: Promise<boolean>;
  activeCompletionRequests?: Map<string, number>;
  dataDir?: string;
  cfgDir?: string;
  incremental?: boolean;     // server accepts range-based textDocument/didChange
  semanticLegend?: { tokenTypes: string[]; tokenModifiers: string[] };   // the server's own legend (remapped to SEMANTIC_LEGEND)
  editSink?: Array<Record<string, any[]>>;   // collects workspace/applyEdit sent while we run a code-action command
  capabilities?: any;                        // ServerCapabilities returned by `initialize`
  brokenMethods?: Set<string>;               // methods this server rejected at runtime: never asked again
}

type LspSettings = Record<string, any>;

const serverMap = new Map<string, ServerState>();
const fileDiagnostics = new BoundedMap<string, LspDiagnostic[]>(5000);   // was unbounded (large monorepos)
const diagnosticPaths = new BoundedMap<string, string>(5000);            // fsKey -> the path as the server wrote it (the key is lowercased on Windows)
const diagnosticsListeners: Array<(uri: string, filePath: string, diagnostics: LspDiagnostic[]) => void> = [];
const REQUEST_TIMEOUT_MS = 20000;
// JDT.LS and other heavyweight servers can legitimately take longer to answer
// `initialize` on big projects (workspace import kicks off immediately).
const INITIALIZE_TIMEOUT_MS = 120000;

// Last human-readable failure reason per (normalized) language so the UI can
// show *why* a server is not running instead of silently reporting "Ready".
const lastErrors = new Map<string, string>();
const warnedAt = new BoundedMap<string, number>(200);     // throttles repeated identical server errors
// Workspaces where the Lombok java-agent crashed JDT.LS at boot; we retry once without it.
const lombokBroken = new Set<string>();
// Subscribers (the backend status WebSocket) notified whenever a server changes state.
const statusListeners = new Set<() => void>();
export const onLspStatusChange = (listener: () => void): (() => void) => {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
};
const emitStatus = () => statusListeners.forEach((l) => { try { l(); } catch {} });
const langKeyOf = (language: string) => getServerKey(language, '').split(':')[0];

// ==========================================
// 3. PATH & URI UTILITIES
// ==========================================

const IS_WIN = process.platform === 'win32';

/** The one registry of language servers: status panel, restart-all and warm-up all derive from it. */
export const LSP_LANGUAGES: Array<{ lang: string; name: string }> = [
  { lang: 'java', name: 'Eclipse JDT.LS (Java)' },
  { lang: 'typescript', name: 'TypeScript Language Server' },
  { lang: 'python', name: 'Pyright Language Server' },
  { lang: 'rust', name: 'rust-analyzer' },
  { lang: 'go', name: 'gopls' },
  { lang: 'csharp', name: 'csharp-ls' },
  { lang: 'html', name: 'HTML Language Server' },
  { lang: 'css', name: 'CSS Language Server' },
  { lang: 'json', name: 'JSON Language Server' },
  { lang: 'tailwindcss', name: 'Tailwind CSS Language Server' },
  { lang: 'cpp', name: 'Clangd (C/C++)' },
  { lang: 'yaml', name: 'YAML Language Server' },
  { lang: 'shell', name: 'Bash Language Server' },
  { lang: 'kotlin', name: 'Kotlin Language Server' },
  { lang: 'lua', name: 'Lua Language Server' },
  { lang: 'ruby', name: 'Solargraph (Ruby)' },
  { lang: 'php', name: 'Intelephense (PHP)' },
  { lang: 'swift', name: 'SourceKit-LSP (Swift)' },
  { lang: 'dart', name: 'Dart Analysis Server' },
  ...EXTRA_SERVERS.map((s) => ({ lang: s.lang, name: s.name })),   // svelte, vue, angular, prisma, dockerfile, sql: see lspExtraServers.ts
];

const EDITOR_IDS: Record<string, string[]> = {
  typescript: ['typescript', 'javascript', 'typescriptreact', 'javascriptreact'],
  cpp: ['cpp', 'c'],
  css: ['css', 'scss', 'less'],
  ...Object.fromEntries(EXTRA_SERVERS.map((s) => [s.lang, s.editorIds])),
};
const EXTRA_ALIASES: Record<string, string> = { 'c++': 'cpp', h: 'cpp', hpp: 'cpp', tailwind: 'tailwindcss', bash: 'shell' };
const ALIASES: Record<string, string> = {
  ...EXTRA_ALIASES,
  ...Object.fromEntries(LSP_LANGUAGES.flatMap((l) => (EDITOR_IDS[l.lang] ?? [l.lang]).map((id) => [id, l.lang]))),
};
export const lspEditorLanguages = (): string[] => [...new Set(LSP_LANGUAGES.flatMap((l) => EDITOR_IDS[l.lang] ?? [l.lang]))];
export const lspLanguageAliases = (): Record<string, string> => ({ ...ALIASES });
/** User-defined languages: the editor registers them with Monaco so files get a language id (the server supplies the colours). */
export const lspCustomLanguages = (): Array<{ id: string; extensions: string[]; filenames: string[] }> =>
  EXTRA_SERVERS.filter((s) => s.custom).flatMap((s) => s.editorIds.map((id) => ({ id, ...s.custom! })));

const extraFor = (l: string): ExtraServer | undefined => {
  const k = (l || '').toLowerCase();
  return EXTRA_BY_LANG.get(ALIASES[k] ?? k);
};
const extraSpec = (s: ExtraServer) => process.env[`JETIDE_LS_SPEC_${s.lang.toUpperCase()}`] || s.spec || 'latest';
function localExtraBin(s: ExtraServer, root: string): string | null {
  const dir = findPackageUp(root, s.pkg);
  if (!dir) return null;
  if (s.localOk) { const v = pkgVersion(dir); if (!v || !s.localOk(v)) return null; }
  return pkgBinFile(dir, s.bin);
}

/** Which server really owns this file (an Angular project's templates go to the Angular server, not the plain HTML one). */
export function routeLanguage(language: string, filePath: string, workspacePath: string): string {
  if (!language || !filePath) return language;
  const l = language.toLowerCase();
  for (const s of EXTRA_SERVERS) if (s.route?.(l, filePath, workspacePath)) return s.lang;
  return language;
}

/** Monaco hands us "c:\x", the IDE tree uses "C:\x". Normalise the drive letter so URIs and server keys agree. */
export function canonicalFsPath(p: string): string {
  if (!p) return p;
  const out = path.resolve(p);
  return IS_WIN && /^[a-z]:/.test(out) ? out[0].toUpperCase() + out.slice(1) : out;
}

export function filePathToUri(filePath: string): string {
  return pathToFileURL(canonicalFsPath(filePath)).toString();
}

export function uriToFilePath(uri: string): string {
  if (!uri.startsWith('file:')) return uri;
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
}

/**
 * Stable key for the diagnostics / lookup maps. Windows paths are
 * case-insensitive, so drive-letter and folder case differences between the
 * client (Monaco) and the language server must not produce cache misses.
 */
export const fsKey = (p: string): string => {
  try {
    return process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  } catch {
    return process.platform === 'win32' ? p.toLowerCase() : p;
  }
};

// Servers that are not project scoped: ONE per workspace, so warm-up and requests can never disagree
const WORKSPACE_WIDE = new Set(['html', 'css', 'scss', 'less', 'json', 'yaml', 'shell', 'bash']);
for (const s of EXTRA_SERVERS) if (s.workspaceWide) WORKSPACE_WIDE.add(s.lang);

/** Marker check with `*.ext` wildcard support (.sln / .csproj have no fixed name). */
function hasMarker(dir: string, marker: string): boolean {
  if (!marker.includes('*')) return fs.existsSync(path.join(dir, marker));
  const re = new RegExp('^' + marker.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
  try { return fs.readdirSync(dir).some((n) => re.test(n)); } catch { return false; }
}

const rootCache = new BoundedMap<string, { v: string; t: number }>(500);
export function findProjectRoot(filePath: string, workspacePath?: string, language?: string): string {
  const k = `${(language || '').toLowerCase()}|${workspacePath || ''}|${filePath || ''}`;
  const hit = rootCache.get(k);
  if (hit && Date.now() - hit.t < 5000) return hit.v;       // hot path: every completion / hover used to walk the disk
  const v = canonicalFsPath(findProjectRootRaw(filePath, workspacePath, language));
  rootCache.set(k, { v, t: Date.now() });
  return v;
}

function findProjectRootRaw(filePath: string, workspacePath?: string, language?: string): string {
  if (!filePath) return workspacePath || process.cwd();

  let targetDir = '';
  try {
    if (fs.existsSync(filePath)) {
      targetDir = fs.statSync(filePath).isDirectory() ? filePath : path.dirname(filePath);
    } else {
      targetDir = path.dirname(filePath);
    }
  } catch {
    targetDir = path.dirname(filePath);
  }

  const lang = extraFor(language || '')?.lang ?? (language || '').toLowerCase();

  const home = os.homedir().toLowerCase();
  const desktop = resolveDesktopDir().toLowerCase();
  const isBroadDir = (p: string) => {
    try {
      const norm = path.resolve(p).toLowerCase();
      return norm === home || norm === desktop || norm === path.parse(norm).root.toLowerCase();
    } catch {
      return false;
    }
  };

  if (WORKSPACE_WIDE.has(lang) && workspacePath && fs.existsSync(workspacePath) && !isBroadDir(workspacePath)) {
    return path.resolve(workspacePath);
  }

  // Java: one JDT.LS per workspace. JDT.LS discovers nested Maven/Gradle modules
  // itself, so picking the nearest pom.xml would spawn one ~1GB JVM per module.
  if (lang === 'java' && workspacePath && fs.existsSync(workspacePath) && !isBroadDir(workspacePath)) {
    return path.resolve(workspacePath);
  }

  let rootMarkers: string[] = [];
  if (lang === 'java') {
    rootMarkers = ['pom.xml', 'build.gradle', 'build.gradle.kts', '.project'];
  } else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    rootMarkers = ['tsconfig.json', 'jsconfig.json', 'package.json'];
  } else if (lang === 'python') {
    rootMarkers = ['pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py', 'poetry.lock'];
  } else if (lang === 'rust') {
    rootMarkers = ['Cargo.toml'];
  } else if (lang === 'go') {
    rootMarkers = ['go.mod'];
  } else if (lang === 'csharp') {
    rootMarkers = ['*.sln', '*.csproj', '*.fsproj', 'global.json'];
  } else if (lang === 'kotlin') {
    rootMarkers = ['build.gradle.kts', 'build.gradle', 'settings.gradle.kts', 'pom.xml'];
  } else if (lang === 'ruby') {
    rootMarkers = ['Gemfile', '.solargraph.yml'];
  } else if (lang === 'php') {
    rootMarkers = ['composer.json'];
  } else if (lang === 'swift') {
    rootMarkers = ['Package.swift'];
  } else if (lang === 'dart') {
    rootMarkers = ['pubspec.yaml'];
  } else if (lang === 'lua') {
    rootMarkers = ['.luarc.json', '.luarc.jsonc', '.git'];
  } else if (['c', 'cpp', 'c++'].includes(lang)) {
    rootMarkers = ['CMakeLists.txt', 'compile_commands.json'];
  } else if (EXTRA_BY_LANG.has(lang)) {
    rootMarkers = EXTRA_BY_LANG.get(lang)!.rootMarkers;
  } else {
    rootMarkers = ['pom.xml', 'build.gradle', 'package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'requirements.txt'];
  }

  let curr = path.resolve(targetDir);
  const rootLimit = workspacePath ? path.resolve(workspacePath) : path.parse(curr).root;
  const preferOutermost = ['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang);
  let outermost: string | null = null;

  while (curr) {
    for (const marker of rootMarkers) {
      if (hasMarker(curr, marker)) {
        if (!preferOutermost) return curr;
        outermost = curr;            // keep walking up to the workspace: matches what warmup booted
        break;
      }
    }
    if (preferOutermost && outermost && curr.toLowerCase() === outermost.toLowerCase() && curr.toLowerCase() === rootLimit.toLowerCase()) break;
    if (workspacePath && curr.toLowerCase() === rootLimit.toLowerCase()) {
      break;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }

  if (outermost) return outermost;

  if (workspacePath && fs.existsSync(workspacePath)) {
    for (const marker of rootMarkers) {
      if (hasMarker(workspacePath, marker)) {
        return workspacePath;
      }
    }
  }

  // Guard: if language is Java and no build markers were found in workspacePath or targetDir,
  // do NOT default to the user's entire Desktop or Home directory as a project root!
  // Doing so causes JDT.LS to recursively scan the entire OS user directory or Desktop
  // and import unrelated projects. Confine standalone Java files to their containing directory.
  if (lang === 'java') {
    if (workspacePath && !isBroadDir(workspacePath)) return workspacePath;
    return targetDir;
  }

  return workspacePath || targetDir;
}

// ==========================================
// 4. LANGUAGE SERVER BINARY RESOLUTION
// ==========================================

export function findTsserverLibPath(workspacePath?: string): string {
  if (workspacePath) {
    const wsPath = path.join(workspacePath, 'node_modules', 'typescript', 'lib');
    if (fs.existsSync(path.join(wsPath, 'tsserver.js'))) return wsPath;
  }
  const ideDir = resolveNpmPackageDir('typescript');
  return ideDir ? path.join(ideDir, 'lib') : path.join(process.cwd(), 'node_modules', 'typescript', 'lib');
}

function tsserverOption(workspacePath: string): { path?: string } {
  const local = path.join(workspacePath, 'node_modules', 'typescript', 'lib', 'tsserver.js');
  return fs.existsSync(local) ? { path: local } : {};      // otherwise the server uses its own bundled TypeScript
}

export async function resolveServerCommand(
  language: string,
  workspacePath: string
): Promise<{ binary: string; args: string[]; name: string; env?: Record<string, string>; usedLombok?: boolean; dataDir?: string; cfgDir?: string } | null> {
  const lang = language.toLowerCase();
  const home = os.homedir();

  // npm-distributed servers: project copy first, otherwise a managed copy (installed once, refreshed every 30 days)
  const extra = extraFor(language);
  if (extra?.command) {
    const bin = path.isAbsolute(extra.command) && fs.existsSync(extra.command) ? extra.command : await resolveOnPathAsync(extra.command);
    if (!bin) {
      lastErrors.set(extra.lang, `${extra.name}: '${extra.command}' was not found on PATH. Install it or fix ~/.jetide/language-servers.json`);
      return null;
    }
    return { binary: bin, args: extra.args({ root: workspacePath, tsLib: '' }), name: extra.name };
  }
  if (extra) {
    const entry = localExtraBin(extra, workspacePath) || await ensureNpmServer(extra.lang, extra.pkg, extra.bin, extraSpec(extra));
    if (!entry) {
      lastErrors.set(extra.lang, `${extra.name} unavailable: ${getBootstrapError(extra.lang) || 'install failed'}. Retrying automatically.`);
      return null;
    }
    return {
      binary: 'node',
      args: [entry, ...extra.args({ root: workspacePath, tsLib: findTsserverLibPath(workspacePath) })],
      name: extra.name,
    };
  }

  // 1. JAVA — Eclipse JDT.LS (downloaded on first use if not already installed)
  if (lang === 'java') {
    const javaLsp = await ensureJavaLsp();
    if (javaLsp) {
      const hash = crypto.createHash('md5')
        .update(`${workspacePath}|${path.basename(javaLsp.launcherJar)}${lockedWorkspaces.has(workspacePath) ? `|run-${process.pid}` : ''}`)
        .digest('hex').slice(0, 10);
      const dataDir = path.join(home, '.jetide', 'jdtls-data', hash);
      fs.mkdirSync(dataDir, { recursive: true });

      // Clean up stale lock files from a previous crash / ungraceful termination.
      // If a JDT.LS JVM still holds the workspace, kill the orphaned java.exe first
      // so we don't exit with code 13 (Workspace locked) and leak a 1GB process.
      // No live server exists for this workspace (we are spawning), so anything still holding the data dir is an
      // orphan from a previous backend run. Always reap it and wait for the lock to be releasable.
      const lock = path.join(dataDir, '.metadata', '.lock');
      const pidFile = path.join(dataDir, '.jetide-pid');
      try {                                                   // a pid file exists only if the previous JVM did not exit cleanly
        const old = Number(fs.readFileSync(pidFile, 'utf8'));
        if (old && await pidIsJdtls(old, dataDir)) {
          killPidTree(old);
          for (let i = 0; i < 20 && await pidIsJdtls(old, dataDir); i++) await new Promise((r) => setTimeout(r, 150));
        }
      } catch {}
      fs.rmSync(pidFile, { force: true });
      if (fs.existsSync(lock)) {
        let gone = false;
        try { fs.unlinkSync(lock); gone = true; } catch {}
        if (!gone) {                                          // held by something unknown: slow path
          await killOrphanedJdtls(dataDir);
          for (let i = 0; i < 20 && fs.existsSync(lock); i++) {
            try { fs.unlinkSync(lock); } catch { await new Promise((r) => setTimeout(r, 300)); }
          }
        }
      }

      if (cleanBoot.delete(workspacePath)) {          // previous start died: stale OSGi/.metadata caches are the usual suspect
        fs.rmSync(path.join(dataDir, '.metadata'), { recursive: true, force: true });
        fs.rmSync(path.join(home, '.jetide', 'jdtls-config', hash), { recursive: true, force: true });
      }

      // Per-workspace writable configuration copy. JDT.LS writes into its config
      // dir, so it must never be the shared, installed location.
      const cfgDir = path.join(home, '.jetide', 'jdtls-config', hash);
      if (!fs.existsSync(cfgDir) && fs.existsSync(javaLsp.configDir)) {
        try { fs.cpSync(javaLsp.configDir, cfgDir, { recursive: true }); } catch {}
      }
      const configurationDir = fs.existsSync(cfgDir) ? cfgDir : javaLsp.configDir;

      // derived from the downloaded bundles' own manifests (JETIDE_JDTLS_MIN_JAVA still overrides)
      const minJava = Number(process.env.JETIDE_JDTLS_MIN_JAVA) || Math.max(17, javaLspRequiredVersion() || 21);
      const runtime = await findJavaRuntime(minJava);
      if (!runtime) {
        lastErrors.set('java', `Eclipse JDT.LS needs a JDK ${minJava}+ to run and the automatic JDK download failed (offline / proxy?). Install one, pick it in Settings, or set JETIDE_JDTLS_URL + JETIDE_JDTLS_MIN_JAVA for an older JDT.LS build. Retries automatically.`);
        console.error('[lspManager] No JDK 21+ found for JDT.LS.');
        return null;
      }
      const javaBin = runtime.bin;

      // Heap sized to the machine (min 1G, max 3G, ~1/4 of physical RAM) instead of
      // a fixed 1G that thrashes on large Maven/Gradle imports.
      const xmx = Number(process.env.JETIDE_JDTLS_XMX) ||
        Math.min(1536, Math.max(1024, Math.floor(os.totalmem() / 1048576 / 4)));
      // Lombok agent: if it crashed JDT.LS at boot once, retry without it.
      const useLombok = !!javaLsp.lombokJar && !lombokBroken.has(workspacePath);

      const args = [
        '-Declipse.application=org.eclipse.jdt.ls.core.id1',
        '-Dosgi.bundles.defaultStartLevel=4',
        '-Declipse.product=org.eclipse.jdt.ls.core.product',
        '-Dsun.zip.disableMemoryMapping=true',
        // G1 + periodic GC returns idle heap to the OS (JDK 12+, JDT.LS needs 17+). ParallelGC never shrinks.
        '-XX:+UseG1GC', '-XX:G1PeriodicGCInterval=30000', '-XX:MinHeapFreeRatio=10', '-XX:MaxHeapFreeRatio=30',
        '-Xms128m', `-Xmx${xmx}m`,
        ...(useLombok ? [`-javaagent:${javaLsp.lombokJar}`] : []),
      ];
      args.push(
        '--add-modules=ALL-SYSTEM',
        '--add-opens', 'java.base/java.util=ALL-UNNAMED',
        '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
        '-jar', javaLsp.launcherJar,
        '-configuration', configurationDir,
        '-data', dataDir
      );

      return { binary: javaBin, args, name: 'Eclipse JDT.LS (Java)', usedLombok: useLombok, dataDir, cfgDir: configurationDir };
    }
    lastErrors.set('java', 'Could not download Eclipse JDT.LS (check internet / proxy). Will retry automatically.');
    return null;
  }

  // 2. TYPESCRIPT / JAVASCRIPT
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    const tsJs = findNpmPackageJs('typescript-language-server', ['lib/cli.mjs', 'lib/cli.js']);
    if (tsJs) return { binary: 'node', args: [tsJs, '--stdio'], name: 'typescript-language-server' };
    const globalCmd = await resolveOnPathAsync('typescript-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'typescript-language-server' };
    return null;
  }

  // 3. PYTHON — pyright (bundled npm dep) + real venv/poetry/pipenv interpreter
  if (lang === 'python') {
    const pyJs = findNpmPackageJs('pyright', ['langserver.index.js', 'dist/pyright-langserver.js']);
    const pythonPath = await detectPythonInterpreter(workspacePath);
    const env = pythonPath ? { JETIDE_PYTHON_PATH: pythonPath } : undefined;
    if (pyJs) return { binary: 'node', args: [pyJs, '--stdio'], name: 'pyright-langserver', env };
    const globalCmd = await resolveOnPathAsync('pyright-langserver');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'pyright-langserver', env };
    return null;
  }

  // 4. RUST — rust-analyzer (downloaded prebuilt binary if missing)
  if (lang === 'rust') {
    let bin: string | null = getCachedRustAnalyzer();
    if (!bin) {
      const onPath = await resolveOnPathAsync('rust-analyzer');
      bin = onPath && (await runsOk(onPath)) ? onPath : await ensureRustAnalyzer();   // rustup shims without the component exit 1
    }
    if (bin) return { binary: bin, args: [], name: 'rust-analyzer' };
    lastErrors.set('rust', `rust-analyzer unavailable: ${getBootstrapError('rust') || 'no working binary found'}. Retrying automatically every 2 minutes. Manual fix: rustup component add rust-analyzer`);
    return null;
  }

  // 5. GO — gopls (go install if missing but a Go toolchain exists)
  if (lang === 'go') {
    const bin = getCachedGopls() || await resolveOnPathAsync('gopls') || await ensureGopls();
    if (bin) return { binary: bin, args: [], name: 'gopls' };
    return null;
  }

  // 6. C# — csharp-ls (dotnet tool install if missing but the SDK exists)
  if (lang === 'csharp') {
    const bin = getCachedCsharpLs() || await resolveOnPathAsync('csharp-ls') || await ensureCsharpLs();
    if (bin) return { binary: bin, args: [], name: 'csharp-ls' };
    return null;
  }

  // 7. HTML
  if (lang === 'html') {
    const htmlJs = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-html-language-server']);
    if (htmlJs) return { binary: 'node', args: [htmlJs, '--stdio'], name: 'vscode-html-language-server' };
    const globalCmd = await resolveOnPathAsync('vscode-html-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'vscode-html-language-server' };
    return null;
  }

  // 8. CSS / SCSS / LESS
  if (['css', 'scss', 'less'].includes(lang)) {
    const cssJs = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-css-language-server']);
    if (cssJs) return { binary: 'node', args: [cssJs, '--stdio'], name: 'vscode-css-language-server' };
    const globalCmd = await resolveOnPathAsync('vscode-css-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'vscode-css-language-server' };
    return null;
  }

  // 9. JSON
  if (lang === 'json') {
    const jsonJs = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-json-language-server']);
    if (jsonJs) return { binary: 'node', args: [jsonJs, '--stdio'], name: 'vscode-json-language-server' };
    const globalCmd = await resolveOnPathAsync('vscode-json-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'vscode-json-language-server' };
    return null;
  }

  // 10. TAILWIND CSS
  if (lang === 'tailwindcss' || lang === 'tailwind') {
    const twJs = findNpmPackageJs('@tailwindcss/language-server', ['bin/tailwindcss-language-server']);
    if (twJs) return { binary: 'node', args: [twJs, '--stdio'], name: 'tailwindcss-language-server' };
    const globalCmd = await resolveOnPathAsync('tailwindcss-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'tailwindcss-language-server' };
    return null;
  }

  // 12. YAML
  if (lang === 'yaml') {
    const js = findNpmPackageJs('yaml-language-server', ['bin/yaml-language-server']);
    if (js) return { binary: 'node', args: [js, '--stdio'], name: 'yaml-language-server' };
    const globalCmd = await resolveOnPathAsync('yaml-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'yaml-language-server' };
    return null;
  }

  // 13. Shell scripts
  if (lang === 'shell' || lang === 'bash') {
    const js = findNpmPackageJs('bash-language-server', ['out/cli.js']);
    if (js) return { binary: 'node', args: [js, 'start'], name: 'bash-language-server' };
    const globalCmd = await resolveOnPathAsync('bash-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['start'], name: 'bash-language-server' };
    return null;
  }

  // 14. Kotlin / Lua / Ruby / PHP / Swift / Dart
  if (lang === 'kotlin') {
    const bin = getCachedKotlinLs() || await resolveOnPathAsync('kotlin-language-server') || await ensureKotlinLs();
    if (bin) return { binary: bin, args: [], name: 'kotlin-language-server' };
    lastErrors.set('kotlin', `Kotlin language server unavailable: ${getBootstrapError('kotlin') || 'download failed'}`);
    return null;
  }
  if (lang === 'lua') {
    const bin = getCachedLuaLs() || await resolveOnPathAsync('lua-language-server') || await ensureLuaLs();
    if (bin) return { binary: bin, args: [], name: 'lua-language-server' };
    lastErrors.set('lua', `Lua language server unavailable: ${getBootstrapError('lua') || 'download failed'}`);
    return null;
  }
  if (lang === 'ruby') {
    const bin = await ensureGemTool('solargraph', 'solargraph', 'ruby');
    if (bin) return { binary: bin, args: ['stdio'], name: 'solargraph' };
    lastErrors.set('ruby', getBootstrapError('ruby') || 'Install Ruby (gem) to enable Solargraph');
    return null;
  }
  if (lang === 'php') {
    const js = findNpmPackageJs('intelephense', ['lib/intelephense.js']);
    if (js) return { binary: 'node', args: [js, '--stdio'], name: 'intelephense' };
    const g = await resolveOnPathAsync('intelephense');
    return g ? { binary: g, args: ['--stdio'], name: 'intelephense' } : null;
  }
  if (lang === 'swift') {
    const bin = await findSourcekit();
    if (bin) return { binary: bin, args: [], name: 'sourcekit-lsp' };
    lastErrors.set('swift', 'sourcekit-lsp not found (install the Swift toolchain / Xcode)');
    return null;
  }
  if (lang === 'dart') {
    const dart = await findDart();
    if (dart) return { binary: dart, args: ['language-server', '--protocol=lsp'], name: 'dart language-server' };
    lastErrors.set('dart', 'Dart SDK not found (install Dart or Flutter and add it to PATH)');
    return null;
  }

  // 11. C / C++ (clangd)
  if (['c', 'cpp', 'c++', 'h', 'hpp'].includes(lang)) {
    const bin = findClangdSync() || await resolveOnPathAsync('clangd') || await ensureClangd();
    if (bin) return { binary: bin, args: ['--background-index'], name: 'clangd' };
  }

  return null;
}

/**
 * Non-installing, synchronous-feeling variant for the status widget/polling endpoint.
 * Never triggers a download — only reports what's already cached or on PATH — so
 * the 8s StatusBar poll can't accidentally kick off a JDT.LS download loop.
 */
export function resolveServerCommandQuick(
  language: string,
  workspacePath: string
): { binary: string; name: string } | null {
  const lang = language.toLowerCase();
  const extra = extraFor(language);
  if (extra) {
    const b = extra.command
      ? (path.isAbsolute(extra.command) && fs.existsSync(extra.command) ? extra.command : resolveOnPathSyncSafe(extra.command))
      : localExtraBin(extra, workspacePath) || getCachedNpmServer(extra.lang, extra.pkg, extra.bin);
    return b ? { binary: b, name: extra.name } : null;
  }
  if (lang === 'java') {
    const cached = getCachedJavaLsp();
    return cached ? { binary: cached.launcherJar, name: 'Eclipse JDT.LS (Java)' } : null;
  }
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    const js = findNpmPackageJs('typescript-language-server', ['lib/cli.mjs', 'lib/cli.js']);
    return js ? { binary: js, name: 'typescript-language-server' } : null;
  }
  if (lang === 'python') {
    const js = findNpmPackageJs('pyright', ['langserver.index.js', 'dist/pyright-langserver.js']);
    return js ? { binary: js, name: 'pyright-langserver' } : null;
  }
  if (lang === 'rust') {
    const bin = getCachedRustAnalyzer() || resolveOnPathSyncSafe('rust-analyzer');
    return bin ? { binary: bin, name: 'rust-analyzer' } : null;
  }
  if (lang === 'go') {
    const bin = getCachedGopls() || resolveOnPathSyncSafe('gopls');
    return bin ? { binary: bin, name: 'gopls' } : null;
  }
  if (lang === 'csharp') {
    const bin = getCachedCsharpLs() || resolveOnPathSyncSafe('csharp-ls');
    return bin ? { binary: bin, name: 'csharp-ls' } : null;
  }
  if (lang === 'html') {
    const js = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-html-language-server']);
    return js ? { binary: js, name: 'vscode-html-language-server' } : null;
  }
  if (['css', 'scss', 'less'].includes(lang)) {
    const js = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-css-language-server']);
    return js ? { binary: js, name: 'vscode-css-language-server' } : null;
  }
  if (lang === 'json') {
    const js = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-json-language-server']);
    return js ? { binary: js, name: 'vscode-json-language-server' } : null;
  }
  if (lang === 'tailwindcss' || lang === 'tailwind') {
    const js = findNpmPackageJs('@tailwindcss/language-server', ['bin/tailwindcss-language-server']);
    return js ? { binary: js, name: 'tailwindcss-language-server' } : null;
  }
  if (lang === 'yaml') {
    const js = findNpmPackageJs('yaml-language-server', ['bin/yaml-language-server']);
    return js ? { binary: js, name: 'yaml-language-server' } : null;
  }
  if (lang === 'shell' || lang === 'bash') {
    const js = findNpmPackageJs('bash-language-server', ['out/cli.js']);
    return js ? { binary: js, name: 'bash-language-server' } : null;
  }
  if (lang === 'kotlin') { const b = getCachedKotlinLs() || resolveOnPathSyncSafe('kotlin-language-server'); return b ? { binary: b, name: 'kotlin-language-server' } : null; }
  if (lang === 'lua') { const b = getCachedLuaLs() || resolveOnPathSyncSafe('lua-language-server'); return b ? { binary: b, name: 'lua-language-server' } : null; }
  if (lang === 'ruby') { const b = resolveOnPathSyncSafe('solargraph'); return b ? { binary: b, name: 'solargraph' } : null; }
  if (lang === 'php') { const js = findNpmPackageJs('intelephense', ['lib/intelephense.js']); return js ? { binary: js, name: 'intelephense' } : null; }
  if (lang === 'swift') { const b = resolveOnPathSyncSafe('sourcekit-lsp'); return b ? { binary: b, name: 'sourcekit-lsp' } : null; }
  if (lang === 'dart') { const b = resolveOnPathSyncSafe('dart'); return b ? { binary: b, name: 'dart language-server' } : null; }
  if (['c', 'cpp', 'c++'].includes(lang)) {
    const bin = findClangdSync();
    return bin ? { binary: bin, name: 'clangd' } : null;       // was missing: status always said "not installed"
  }
  return null;
}

function findClangdSync(): string | null {
  const managed = getCachedClangd();
  if (managed) return managed;
  const exe = IS_WIN ? 'clangd.exe' : 'clangd';
  const dirs = [
    process.env.LLVM_HOME && path.join(process.env.LLVM_HOME, 'bin'),
    process.env['ProgramFiles'] && path.join(process.env['ProgramFiles'] as string, 'LLVM', 'bin'),
    process.env.HOMEBREW_PREFIX && path.join(process.env.HOMEBREW_PREFIX, 'opt', 'llvm', 'bin'),
  ].filter(Boolean) as string[];
  for (const d of dirs) { const f = path.join(d, exe); if (fs.existsSync(f)) return f; }
  return resolveOnPathSyncSafe('clangd');
}

const pathProbeCache = new BoundedMap<string, { v: string | null; t: number }>(200);
function resolveOnPathSyncSafe(cmd: string): string | null {
  const hit = pathProbeCache.get(cmd);
  if (hit && Date.now() - hit.t < (hit.v ? 60_000 : 5_000)) return hit.v;
  let v: string | null = null;
  try { v = resolveOnPathSync(cmd); } catch {}
  pathProbeCache.set(cmd, { v, t: Date.now() });
  return v;
}

// ==========================================
// 5. JSON-RPC MESSAGE ENCODING & PARSING
// ==========================================

function encodeMessage(msg: object): Buffer {
  const json = JSON.stringify(msg);
  const header = `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n`;
  return Buffer.from(header + json, 'utf8');
}

function parseMessagesFromBuffer(buf: Buffer): [any[], Buffer] {
  const messages: any[] = [];
  let current = buf;

  while (true) {
    const headerEnd = current.indexOf('\r\n\r\n');
    if (headerEnd === -1) break;

    const header = current.subarray(0, headerEnd).toString('utf8');
    const clMatch = header.match(/Content-Length:\s*(\d+)/i);
    if (!clMatch) {
      current = current.subarray(headerEnd + 4);
      continue;
    }

    const contentLength = parseInt(clMatch[1], 10);
    const bodyStart = headerEnd + 4;
    if (current.length < bodyStart + contentLength) break;

    const bodyBuffer = current.subarray(bodyStart, bodyStart + contentLength);
    try {
      const parsed = JSON.parse(bodyBuffer.toString('utf8'));
      messages.push(parsed);
    } catch {}

    current = current.subarray(bodyStart + contentLength);
  }

  return [messages, current];
}

// ==========================================
// 6. SERVER LIFECYCLE & PROCESS MANAGEMENT
// ==========================================

function getServerKey(language: string, workspacePath: string): string {
  const l = language.toLowerCase();
  const lang = ALIASES[l] ?? l;
  const root = canonicalFsPath(workspacePath);
  return `${lang}:${IS_WIN ? root.toLowerCase() : root}`;
}

const failedServers = new Map<string, number>(); // key -> timestamp of last failure
let shuttingDown = false;
const restartCount = new Map<string, number>();
const spawningServers = new Map<string, Promise<ServerState | null>>(); // key -> active spawn promise
// ----------------------------------------------------------------------------
// Process-tree teardown. On Windows a Java LSP is spawned inside a cmd.exe
// wrapper when we use `shell: true`, so `proc.kill('SIGTERM')` only kills the
// wrapper and leaks the JVM. taskkill /T walks the whole tree.
// ----------------------------------------------------------------------------
function killTree(proc: ChildProcess) {
  if (!proc.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {}
}

function killPidTree(pid: number): void {
  try {
    if (IS_WIN) execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
  } catch {}
}

function pidIsJdtls(pid: number, dataDir: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (IS_WIN) execFile('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 4000 }, (e, so) => resolve(!e && /java/i.test(String(so))));
    else execFile('ps', ['-p', String(pid), '-o', 'command='], { timeout: 3000 }, (e, so) => resolve(!e && String(so).includes(dataDir)));
  });
}

// Kill java.exe processes still holding a specific JDT.LS data dir (e.g. after a
// Vite restart orphaned them, leaving a stale .lock and exit code 13 next boot).
function killOrphanedJdtls(dataDir: string): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const needle = dataDir.replace(/'/g, "''").replace(/([\[\]])/g, '`$1');
      execFile('powershell', ['-NoProfile', '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'java*' -and $_.CommandLine -like '*${needle}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`],
        { windowsHide: true, timeout: 8000 }, () => resolve());
    } else {
      execFile('pkill', ['-f', dataDir], { timeout: 3000 }, () => resolve());
    }
  });
}

/** Resolves true when the binary actually starts (rejects rustup proxy shims with a missing component, broken installs...). */
function runsOk(bin: string, args: string[] = ['--version']): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(bin, args, { windowsHide: true, timeout: 8000 }, (err) => resolve(!err));
  });
}

/** Equinox writes the real startup failure to <configuration>/<timestamp>.log and the workspace to .metadata/.log. */
function readStartupLog(dirs: Array<string | undefined>): string {
  let out = '';
  for (const d of dirs) {
    if (!d) continue;
    try {
      const files = fs.readdirSync(d).filter((f) => f.endsWith('.log')).map((f) => path.join(d, f));
      files.push(path.join(d, '.metadata', '.log'));
      const newest = files.filter((f) => fs.existsSync(f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
      if (newest) out += '\n' + fs.readFileSync(newest, 'utf8').slice(-6000);
    } catch {}
  }
  return out;
}

function classifyExit(_code: number | null, text: string): 'jdk' | 'lock' | 'bundles' | 'corrupt' {
  if (/UnsupportedClassVersionError|class file version|requires Java|Unsupported major\.minor/i.test(text)) return 'jdk';
  // OSGi drops bundles whose osgi.ee (Java version) isn't satisfied and then can't find the application
  if (/could not be found in the registry|org\.eclipse\.jdt\.ls\.core\.id1|Missing requirement.*osgi\.ee|osgi\.ee=JavaSE/i.test(text)) return 'bundles';
  if (/Could not acquire the workspace lock|workspace (?:is )?(?:already )?(?:in use|locked)|\.metadata[\\/]\.lock/i.test(text)) return 'lock';
  return 'corrupt';        // exit 13 without evidence of a lock: corrupt cache / bad agent / bad bundle
}

function explainExit(code: number | null, tail: string, logText = ''): string {
  const text = `${tail}\n${logText}`;
  const kind = classifyExit(code, text);
  const need = javaLspRequiredVersion();
  if (kind === 'jdk') return `JDT.LS needs a newer JDK (${need || 21}+). Set JAVA_HOME or the JDK in Settings.`;
  if (kind === 'bundles') return `JDT.LS could not resolve its bundles${need ? ` (they require JDK ${need}+)` : ''}. Re-detecting the JDK and retrying with a clean cache.`;
  if (kind === 'lock') return 'Workspace locked by another JDT.LS process (retrying).';
  const lines = text.split('\n').map((l) => l.trim())
    .filter((l) => /(!MESSAGE|Exception|Error|Unresolved|Caused by|requirement)/.test(l) && !/^INFO/.test(l));
  const why = lines.slice(-2).join(' ') || tail.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ');
  return `Server exited (code ${code}). ${why}`.slice(0, 300);
}

/** Resolve a dotted settings section ("java.completion") out of a settings object. */
function getSetting(settings: LspSettings | undefined, section: string): any {
  if (!settings) return undefined;
  if (!section) return settings;
  let node: any = settings;
  for (const part of section.split('.')) {
    if (node && typeof node === 'object' && part in node) node = node[part];
    else return undefined;
  }
  return node;
}

/**
 * True only when a server is spawned AND its project has finished importing.
 * Callers use this to decide whether to wait for real results or fall back fast.
 */
export function isLspReady(language: string, filePath: string, workspacePath: string): boolean {
  const s = serverMap.get(getServerKey(language, findProjectRoot(filePath, workspacePath, language)));
  return !!(s && s.initialized && s.ready);
}

export function isLspStarting(language: string, filePath: string, workspacePath: string): boolean {
  const key = getServerKey(language, findProjectRoot(filePath, workspacePath, language));
  const s = serverMap.get(key);
  return spawningServers.has(key) || hibernated.has(langKeyOf(language)) || !!(s && (!s.initialized || !s.ready));
}
const RETRY_COOLDOWN_MS = 15000;
const failCounts = new Map<string, number>();   // consecutive spawn failures per server key (drives backoff)
const coldWaited = new Set<string>();           // keys for which one completion already waited for the boot
const lombokRetried = new Set<string>();
const lockRetried = new Set<string>();
const cleanBoot = new Set<string>();                    // workspaces whose next JDT.LS start wipes .metadata + config copy
const cleanBootTried = new Set<string>();
const retrying = new Set<string>();                     // languages that are auto-recovering (status shows "Starting", not "Failed")
const exitWaiters = new Map<string, Promise<void>>();   // a new spawn waits until the previous JVM is really gone
const lockedWorkspaces = new Set<string>();

/** Called when Settings change or a project is (re)opened: forget cooldowns so servers retry immediately. */
export function resetLspFailures(): void {
  failedServers.clear();
  failCounts.clear();
  coldWaited.clear();
  lastErrors.clear();
  lombokRetried.clear();
  cleanBootTried.clear();
}
function handleServerRequest(state: ServerState, msg: any): void {
  const respond = (result: any) => {
    try {
      state.proc.stdin!.write(encodeMessage({ jsonrpc: '2.0', id: msg.id, result }));
    } catch {}
  };

  switch (msg.method) {
    case 'client/registerCapability':
    case 'client/unregisterCapability':
      respond(null);
      break;

    case 'window/workDoneProgress/create':
      respond(null);
      break;

    case 'workspace/workspaceFolders':
      respond([{ uri: filePathToUri(state.workspacePath), name: path.basename(state.workspacePath) }]);
      break;

    case 'workspace/configuration': {
      // Server-polled settings. Answer from the SAME settings object we passed in
      // `initializationOptions`, so JDT.LS / pyright / tailwind never receive an
      // empty object that would silently reset the preferences set at init time.
      const items = msg.params?.items ?? [];
      const result = items.map((item: any) => {
        const section = item.section || '';
        const fromSettings = getSetting(state.settings, section);
        if (fromSettings !== undefined && fromSettings !== null &&
            !(typeof fromSettings === 'object' && !Array.isArray(fromSettings) && Object.keys(fromSettings).length === 0)) {
          return fromSettings;
        }
        if (section.startsWith('python')) {
          return { analysis: { autoSearchPaths: true, useLibraryCodeForTypes: true, diagnosticMode: 'workspace' } };
        }
        if (section.startsWith('tailwindCSS')) {
          return {
            classAttributes: ['class', 'className', 'clsx', 'twMerge', 'cva', 'classes', 'classNames'],
            emmetCompletions: false,
            includeLanguages: {},
          };
        }
        return {};
      });
      respond(result);
      break;
    }

    case 'workspace/applyEdit': {
      // Only while a code-action command runs: capture the edit and hand it to the editor.
      const ch = workspaceEditToChanges(msg.params?.edit);
      if (state.editSink && ch) { state.editSink.push(ch); respond({ applied: true }); }
      else respond({ applied: false });
      break;
    }

    default:
      respond(null);
  }
}

// Client capabilities advertised during `initialize`. Kept as a constant so the
// same object is used for every language server (window.workDoneProgress lets
// JDT.LS report real import progress via $/progress).
/** The ONE legend the editor understands. Every server's tokens are remapped onto it (single source of truth, fetched by the client). */
export const SEMANTIC_LEGEND = {
  tokenTypes: ['namespace', 'class', 'enum', 'interface', 'struct', 'typeParameter', 'type', 'parameter', 'variable', 'property',
    'enumMember', 'event', 'function', 'method', 'macro', 'decorator', 'annotation', 'label'],
  tokenModifiers: ['declaration', 'definition', 'readonly', 'static', 'deprecated', 'abstract', 'async', 'modification', 'documentation', 'defaultLibrary'],
};
// server-specific names -> canonical names
const SEMANTIC_ALIASES: Record<string, string> = {
  record: 'class', typeAlias: 'type', builtinType: 'type', union: 'type', trait: 'interface', lifetime: 'typeParameter',
  selfTypeKeyword: 'type', selfKeyword: 'variable', enumConstant: 'enumMember', constParameter: 'parameter',
  derive: 'decorator', attribute: 'decorator', unresolvedReference: 'variable',
};

const CLIENT_CAPABILITIES = {
  textDocument: {
    semanticTokens: {
      dynamicRegistration: false,
      requests: { range: false, full: true },
      tokenTypes: SEMANTIC_LEGEND.tokenTypes,
      tokenModifiers: SEMANTIC_LEGEND.tokenModifiers,
      formats: ['relative'],
      overlappingTokenSupport: false,
      multilineTokenSupport: false,
    },
    synchronization: { dynamicRegistration: false, willSave: false, willSaveWaitUntil: false, didSave: true },
    completion: {
      dynamicRegistration: false,
      completionItem: {
        snippetSupport: true,
        commitCharactersSupport: true,
        documentationFormat: ['markdown', 'plaintext'],
        deprecatedSupport: true,
        preselectSupport: true,
        labelDetailsSupport: true,
        resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
      },
      contextSupport: true,
    },
    hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: {
      dynamicRegistration: false,
      signatureInformation: {
        documentationFormat: ['markdown', 'plaintext'],
        parameterInformation: { labelOffsetSupport: true },
      },
    },
    definition: { dynamicRegistration: false },
    implementation: { dynamicRegistration: false },
    typeDefinition: { dynamicRegistration: false },
    references: { dynamicRegistration: false },
    documentHighlight: { dynamicRegistration: false },
    foldingRange: { dynamicRegistration: false },
    selectionRange: { dynamicRegistration: false },
    documentLink: { dynamicRegistration: false },
    inlayHint: { dynamicRegistration: false },
    codeAction: {
      dynamicRegistration: false,
      codeActionLiteralSupport: { codeActionKind: { valueSet: ['quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'refactor.move', 'source', 'source.organizeImports', 'source.fixAll'] } },
      isPreferredSupport: true,
      dataSupport: true,
      resolveSupport: { properties: ['edit'] },
    },
    formatting: { dynamicRegistration: false },
    rangeFormatting: { dynamicRegistration: false },
    colorProvider: { dynamicRegistration: false },
    rename: { dynamicRegistration: false },
    documentSymbol: { dynamicRegistration: false, hierarchicalDocumentSymbolSupport: true },
    publishDiagnostics: { relatedInformation: true },
  },
  workspace: {
    applyEdit: true,
    workspaceFolders: true,
    configuration: true,
    didChangeConfiguration: { dynamicRegistration: false },
    didChangeWatchedFiles: { dynamicRegistration: true },
    symbol: { dynamicRegistration: false },
    fileOperations: { dynamicRegistration: false, willRename: true },
  },
  window: { workDoneProgress: true },
};

/** Read the project's declared Java version from Maven/Gradle build files. */
function detectProjectJavaVersion(root: string): number {
  for (const f of ['pom.xml', 'build.gradle', 'build.gradle.kts']) {
    try {
      const t = fs.readFileSync(path.join(root, f), 'utf8');
      const m = t.match(/<(?:maven\.compiler\.release|java\.version|maven\.compiler\.source|maven\.compiler\.target|release)>\s*(?:1\.)?(\d+)/)
        || t.match(/(?:sourceCompatibility|targetCompatibility|JavaVersion\.VERSION_|jvmToolchain\(|JavaLanguageVersion\.of\()\D*(?:1[._])?(\d+)/);
      if (m) return parseInt(m[1], 10);
    } catch {}
  }
  return 0;
}

async function projectImportsAwt(root: string): Promise<boolean> {
  try {
    return (await searchWorkspaceFiles(root, String.raw`^\s*import\s+(?:static\s+)?(?:java\.awt|javax\.swing)\.`, true, true, '*.java', 1)).length > 0;
  } catch { return false; }
}

/** ~/.jetide/jdtls-data|config/<hash> grew forever (one per workspace, one more per "locked" run). Drop what is untouched for N days. */
export function pruneStaleJdtlsData(maxAgeDays = 30): void {
  const base = path.join(os.homedir(), '.jetide');
  const live = new Set([...serverMap.values()].flatMap((s) => [s.dataDir, s.cfgDir].filter(Boolean) as string[]));
  for (const sub of ['jdtls-data', 'jdtls-config']) {
    let names: string[] = [];
    try { names = fs.readdirSync(path.join(base, sub)); } catch { continue; }
    for (const n of names) {
      const dir = path.join(base, sub, n);
      if (live.has(dir)) continue;
      try {
        let newest = fs.statSync(dir).mtimeMs;
        try { newest = Math.max(newest, fs.statSync(path.join(dir, '.metadata')).mtimeMs); } catch {}   // .metadata/.lock is recreated on every start
        if (Date.now() - newest > maxAgeDays * 86_400_000) fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }
}

/**
 * Build the JDT.LS settings object. Everything (JDK homes, default runtime) is
 * discovered dynamically - nothing is a fixed path. In particular the
 * `filteredTypes` list replaces the old "re-sort java.awt.* to the bottom" hack.
 */
async function buildJavaSettings(root: string): Promise<LspSettings> {
  const runtimes = await listJavaRuntimes();            // newest first
  const target = detectProjectJavaVersion(root);
  // no declared version => NEWEST JDK (was the OLDEST one: `record`, `var`, text blocks become errors, `Record` gets suggested)
  const def = (target > 0 ? [...runtimes].reverse().find((r) => r.version >= target) : undefined) ?? runtimes[0];
  const usesAwt = await projectImportsAwt(root);
  return {
    java: {
      configuration: {
        updateBuildConfiguration: 'automatic',
        runtimes: (() => {
          const seen = new Set<string>();
          const list: Array<{ name: string; path: string; default: boolean }> = [];
          const eeName = (v: number) => (v <= 8 ? 'JavaSE-1.8' : `JavaSE-${v}`);
          const add = (v: number, home: string, isDefault: boolean) => {
            const name = eeName(v);
            if (seen.has(name)) return;
            seen.add(name);
            list.push({ name, path: home, default: isDefault });
          };
          const ordered = def ? [def, ...runtimes.filter((r) => r !== def)] : runtimes;
          for (const r of ordered) add(r.version, r.home, r === def);
          // The project asks for an execution environment (pom: release 17). If no installed JDK has exactly that
          // version the JRE container stays unresolved. Map every asked environment to the closest NEWER installed JDK.
          const newest = runtimes[0]?.version ?? 0;
          const asked = new Set<number>([8, 11, 17, 21, ...(target > 0 ? [target] : [])]);
          for (const v of [...asked].sort((a, b) => a - b)) {
            if (v > newest) continue;
            const host = [...runtimes].reverse().find((r) => r.version >= v);   // runtimes is newest-first
            if (host) add(v, host.home, false);
          }
          return list;
        })(),
      },
      completion: {
        enabled: true,
        guessMethodArguments: 'insertBestGuessedArguments',
        matchCase: 'firstLetter',      // like IntelliJ: typing `record` never offers / inserts `Record`
        maxResults: 200,
        // java.awt is only hidden when the project never imports AWT / Swing (it used to be hidden for everybody)
        filteredTypes: ['com.sun.*', 'sun.*', 'jdk.*', 'org.graalvm.*', 'io.micrometer.shaded.*', ...(usesAwt ? [] : ['java.awt.*'])],
      },
      import: {
        maven: { enabled: true },
        gradle: { enabled: true },
        generatesMetadataFilesAtProjectRoot: false,   // no .project / .classpath / .settings in your repo
        // **/.jetide/** matters: decompiled .java files are written there and must
        // not be indexed as project sources by JDT.LS.
        exclusions: ['**/node_modules/**', '**/.git/**', '**/.jetide/**', '**/target/**', '**/build/**'],
      },
      signatureHelp: { enabled: true, description: { enabled: true } },
      autobuild: { enabled: true },
      semanticTokens: { enabled: true },
      inlayHints: {
        parameterNames: { enabled: 'all' },
      },
      maven: { downloadSources: false },
      eclipse: { downloadSources: false },
    },
  };
}

/** Non-Java initializationOptions (ts/js/python/tailwind). */
let schemaStoreCache: Array<{ fileMatch: string[]; url: string }> | null = null;
async function loadSchemaStore(): Promise<Array<{ fileMatch: string[]; url: string }>> {
  if (schemaStoreCache) return schemaStoreCache;
  const file = path.join(os.homedir(), '.jetide', 'lsp', 'schemastore.json');
  try {
    if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < 7 * 86_400_000) {
      return (schemaStoreCache = JSON.parse(fs.readFileSync(file, 'utf8')));
    }
  } catch {}
  try {
    const url = 'https://www.schemastore.org/api/json/catalog.json';
    let r = await httpsGetBuffer(url, 8 * 1024 * 1024, 15000);
    if (r.status >= 300 && r.status < 400 && r.location) r = await httpsGetBuffer(new URL(r.location, url).href, 8 * 1024 * 1024, 15000);
    if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
    const list = (JSON.parse(r.body.toString('utf8')).schemas || [])
      .filter((s: any) => s.url && Array.isArray(s.fileMatch) && s.fileMatch.length)
      .map((s: any) => ({ fileMatch: s.fileMatch, url: s.url }));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(list));
    return (schemaStoreCache = list);
  } catch {
    try { return (schemaStoreCache = JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return []; }
  }
}

async function buildOtherInitOptions(
  language: string,
  workspacePath: string,
  cmd: { env?: Record<string, string> }
): Promise<LspSettings | null> {
  const lang = language.toLowerCase();
  const extra = extraFor(language);
  if (extra) return extra.initOptions ? extra.initOptions({ root: workspacePath, tsLib: findTsserverLibPath(workspacePath) }) : null;
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    return {
      hostInfo: 'jetide',
      maxTsServerMemory: 1536,                 // tsserver is the real memory hog, not the LSP wrapper
      tsserver: tsserverOption(workspacePath),
      preferences: {
        includeCompletionsForModuleExports: true,           // auto-import suggestions
        includeCompletionsForImportStatements: true,        // suggestions inside `import { | } from`
        includeCompletionsWithInsertText: true,
        includeCompletionsWithSnippetText: true,
        includeCompletionsWithClassMemberSnippets: true,
        includeCompletionsWithObjectLiteralMethodSnippets: true,
        includeAutomaticOptionalChainCompletions: true,
        allowIncompleteCompletions: true,
        importModuleSpecifierPreference: 'shortest',
        providePrefixAndSuffixTextForRename: true,
        includeInlayParameterNameHints: 'all',
        includeInlayParameterNameHintsWhenArgumentMatchesName: false,
        includeInlayFunctionParameterTypeHints: true,
        includeInlayVariableTypeHints: true,
        includeInlayPropertyDeclarationTypeHints: true,
        includeInlayFunctionLikeReturnTypeHints: true,
        includeInlayEnumMemberValueHints: true,
      },
    };
  }
  if (lang === 'python') {
    // Pyright asks for "python" and "python.analysis" as separate sections; both are served from this object.
    return {
      python: {
        pythonPath: cmd.env?.JETIDE_PYTHON_PATH || undefined,
        analysis: { autoSearchPaths: true, useLibraryCodeForTypes: true, diagnosticMode: 'openFilesOnly', typeCheckingMode: 'basic' },
      },
    };
  }
  if (lang === 'html') {
    return { provideFormatter: true, embeddedLanguages: { css: true, javascript: true }, configurationSection: ['html', 'css', 'javascript'] };
  }
  if (['css', 'scss', 'less'].includes(lang)) {
    const lint = { lint: { unknownAtRules: 'ignore' } };    // @tailwind / @apply / @layer are valid
    return { provideFormatter: true, css: lint, scss: lint, less: lint };
  }
  if (lang === 'json') {
    const schemas = await Promise.race([loadSchemaStore(), new Promise<never[]>((r) => setTimeout(() => r([]), 4000))]);
    return { provideFormatter: true, json: { validate: { enable: true }, schemas } };
  }
  if (lang === 'yaml') {
    return { yaml: { validate: true, completion: true, hover: true, format: { enable: true }, schemaStore: { enable: true, url: 'https://www.schemastore.org/api/json/catalog.json' } } };
  }
  if (['tailwindcss', 'tailwind'].includes(lang)) {
    return {
      tailwindCSS: {
        classAttributes: ['class', 'className', 'clsx', 'twMerge', 'cva', 'classes', 'classNames'],
        emmetCompletions: false,
      },
    };
  }
  return null;
}
/** A setting changed outside the editor (e.g. a database connection was added): push fresh settings to running servers. */
export async function refreshServerSettings(languages: string[]): Promise<void> {
  const wanted = new Set(languages.map(langKeyOf));
  for (const state of serverMap.values()) {
    if (!state.initialized || !wanted.has(langKeyOf(state.language))) continue;
    try {
      const s = await buildOtherInitOptions(state.language, state.workspacePath, {});
      if (!s) continue;
      state.settings = s;
      sendNotification(state, 'workspace/didChangeConfiguration', { settings: s });
    } catch {}
  }
}

/** Interactive requests (hover, signature...) must never sit behind a 60s JDT.LS boot. */
function getServerWithin(language: string, root: string, ms: number): Promise<ServerState | null> {
  return Promise.race([
    getOrSpawnServer(language, root),
    new Promise<null>((r) => setTimeout(() => r(null), ms)),
  ]);
}

async function getOrSpawnServer(language: string, workspacePath: string): Promise<ServerState | null> {
  workspacePath = canonicalFsPath(workspacePath);
  const key = getServerKey(language, workspacePath);
  const inflight = spawningServers.get(key);          // checked first: a booting server is not "existing but uninitialised"
  if (inflight) return inflight;
  const existing = serverMap.get(key);
  if (existing) {
    if (existing.initPromise) await existing.initPromise;
    return existing.initialized ? existing : null;
  }
  const failedAt = failedServers.get(key);
  const failures = failCounts.get(key) || 0;
  const cooldown = Math.min(RETRY_COOLDOWN_MS * 2 ** Math.max(0, failures - 1), 5 * 60_000);
  if (failedAt && Date.now() - failedAt < cooldown) return null;

  const p = (async () => {
    const dying = exitWaiters.get(key);
    if (dying && !serverMap.has(key)) await Promise.race([dying, new Promise((r) => setTimeout(r, 8000))]);
    let s = await spawnServer(language, workspacePath, key);
    // Lombok agent crashed JDT.LS at boot: retry once right away without it (no cooldown)
    if (!s && lombokBroken.has(workspacePath) && !lombokRetried.has(key)) {
      lombokRetried.add(key);
      failedServers.delete(key);
      s = await spawnServer(language, workspacePath, key);
    }
    if (s) failCounts.delete(key); else failCounts.set(key, failures + 1);
    return s;
  })().finally(() => { spawningServers.delete(key); emitStatus(); });
  spawningServers.set(key, p);
  emitStatus();
  return p;
}

async function spawnServer(language: string, workspacePath: string, key: string): Promise<ServerState | null> {
  const lk = langKeyOf(language);
  hibernated.delete(lk);
  const isJava = language.toLowerCase() === 'java';

  const cmd = await resolveServerCommand(language, workspacePath);
  if (!cmd) {
    lastErrors.set(lk, lastErrors.get(lk) || `No ${language} language server available`);
    failedServers.set(key, Date.now());
    return null;
  }

  if (cmd.binary === 'node') {
    cmd.binary = process.execPath;
    const env: Record<string, string> = { ...(cmd.env || {}) };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    // NODE_OPTIONS (not argv) so tsserver, which typescript-language-server forks, inherits the cap too.
    const heapMb = extraFor(language)?.heapMb ?? ({ typescript: 1024, python: 1024, tailwindcss: 768 } as Record<string, number>)[langKeyOf(language)] ?? 512;
    const inherited = process.env.NODE_OPTIONS || '';
    env.NODE_OPTIONS = /--max-old-space-size/.test(inherited) ? inherited : `${inherited} --max-old-space-size=${heapMb}`.trim();
    cmd.env = env;
  }
  let proc: ChildProcess;
  try {
    const sp = resolveSpawn(cmd.binary, cmd.args);
    proc = spawn(sp.file, sp.args, {
      cwd: workspacePath,
      env: { ...process.env, ...(cmd.env || {}) },
      windowsHide: true,
      windowsVerbatimArguments: sp.verbatim,
    });
  } catch (e: any) {
    lastErrors.set(lk, `Failed to spawn ${cmd.name}: ${e.message}`);
    failedServers.set(key, Date.now());
    return null;
  }
  if (!proc.stdout || !proc.stdin) { killTree(proc); return null; }
  proc.stdin.on('error', () => {});         // EPIPE after the server dies must not take the backend down
  if (cmd.dataDir && proc.pid) { try { fs.writeFileSync(path.join(cmd.dataDir, '.jetide-pid'), String(proc.pid)); } catch {} }

  const state: ServerState = {
    language, workspacePath, proc,
    pendingRequests: new Map(), openedUris: new Set(), docs: new Map(), msgId: 1,
    buffer: Buffer.alloc(0), initialized: false, ready: false,
    stderrTail: [], spawnedAt: Date.now(), lastUsed: Date.now(), usedLombok: !!cmd.usedLombok, progressTokens: new Set(),
  };
  serverMap.set(key, state);
  state.dataDir = cmd.dataDir;
  state.cfgDir = cmd.cfgDir;
  exitWaiters.set(key, new Promise<void>((r) => proc.once('exit', () => r())));

  proc.stdout.on('data', (chunk: Buffer) => {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    const [messages, rest] = parseMessagesFromBuffer(state.buffer);
    state.buffer = rest;
    for (const msg of messages) {
      if (msg.id !== undefined && !msg.method && state.pendingRequests.has(msg.id)) {
        const pending = state.pendingRequests.get(msg.id)!;
        state.pendingRequests.delete(msg.id);
        clearTimeout(pending.timer);
        if (pending.t0 && pending.method) recordLatency(state, pending.method, Date.now() - pending.t0);   // real answers only (not cancellations)
        if (msg.error && msg.error.code !== -32800 && msg.error.code !== -32801) {   // cancelled / content modified are normal
          const errText = `${msg.error.message ?? ''} ${String(msg.error.data ?? '')}`;
          if (pending.method && (msg.error.code === -32601 || /Unhandled method|Method not found|UnsupportedOperationException/i.test(errText))) {
            // this server simply cannot do it: remember, stay silent, never ask again
            (state.brokenMethods ??= new Set()).add(pending.method);
          } else {
            const sig = `${pending.method}|${String(msg.error.data ?? msg.error.message).slice(0, 120)}`;
            if ((warnedAt.get(sig) ?? 0) + 30_000 < Date.now()) {
              warnedAt.set(sig, Date.now());
              console.warn(`[lsp ${key}] ${pending.method ?? 'request'} failed:`, String(msg.error.message).slice(0, 160), '|', String(msg.error.data ?? '').split(/\r?\n/)[0].slice(0, 200));
            }
          }
        }
        pending.resolve(msg.error ? null : (msg.result ?? null));
      } else if (msg.id !== undefined && msg.method) {
        handleServerRequest(state, msg);
      } else if (msg.method === 'textDocument/publishDiagnostics' && msg.params) {
        const fp = uriToFilePath(msg.params.uri);
        if (/[\\/](?:\.jetide|node_modules|site-packages)[\\/]/.test(fp)) continue;   // read-only library sources never produce Problems
        let diags = msg.params.diagnostics || [];
        // Lombok-generated constructors trip a bogus "Flexible Constructor Bodies" error on mismatched ECJ builds
        if (state.usedLombok && /\blombok\b/.test(state.docs.get(msg.params.uri)?.text ?? '')) {
          diags = diags.filter((d: any) => !/Flexible Constructor Bodies/i.test(String(d.message)));
        }
        fileDiagnostics.set(fsKey(fp), diags);
        diagnosticPaths.set(fsKey(fp), fp);
        diagnosticsListeners.forEach((l) => { try { l(msg.params.uri, fp, diags); } catch {} });
      } else if (msg.method === 'language/status' && msg.params) {
        // JDT.LS readiness signal (ServiceReady / Started) + progress messages.
        const { type, message } = msg.params;
        if (message) state.progress = message;
        if (type === 'ServiceReady' || type === 'Started' || message === 'Ready') {
          state.ready = true;
          state.progress = undefined;
          primeServer(state);
        }
        if (type === 'Error') lastErrors.set(lk, message || 'language server error');
        emitStatus();
      } else if (msg.method === '$/progress' && msg.params?.value) {
        const v = msg.params.value;
        const tok = msg.params.token;
        if (v.kind === 'begin') state.progressTokens.add(tok);
        if (v.kind === 'end') {
          state.progressTokens.delete(tok);
          state.progress = undefined;
          // all work-done progress finished and nothing new started for 2.5s => the project is imported (ServiceReady is not always sent)
          if (!state.ready && state.initialized && state.progressTokens.size === 0) {
            setTimeout(() => {
              if (serverMap.get(key) === state && !state.ready && state.progressTokens.size === 0) { state.ready = true; primeServer(state); emitStatus(); }
            }, 2500);
          }
        } else {
          state.progress = [v.title, v.message, v.percentage != null ? `${v.percentage}%` : ''].filter(Boolean).join(' ');
        }
        emitStatus();
      }
    }
  });

  proc.stderr?.on('data', (chunk: Buffer) => {
    state.stderrTail.push(...chunk.toString('utf8').split(/\r?\n/).filter(Boolean));
    if (state.stderrTail.length > 60) state.stderrTail.splice(0, state.stderrTail.length - 60);
  });

  let gone = false;
  const onGone = (code: number | null, reason?: string) => {
    if (gone) return;
    gone = true;
    coldWaited.delete(key);
    if (state.dataDir) fs.rmSync(path.join(state.dataDir, '.jetide-pid'), { force: true });   // clean exit: nothing to reap next time
    for (const [, p] of state.pendingRequests) { clearTimeout(p.timer); p.resolve(null); }
    state.pendingRequests.clear();
    if (serverMap.get(key) === state) serverMap.delete(key);
    if (stoppedOnPurpose.has(state)) { emitStatus(); return; }        // pruned / restarted by us: no crash handling, no auto-restart
    const tail = state.stderrTail.join('\n');
    const logText = isJava && !state.initialized ? readStartupLog([state.dataDir, state.cfgDir]) : '';
    const kind = classifyExit(code, `${tail}\n${logText}`);
    const lockedWorkspace = kind === 'lock';
    if (kind === 'bundles' || kind === 'jdk') invalidateJavaRuntimeCache();   // next spawn re-scans / downloads the right JDK
    if (!state.initialized) lastErrors.set(lk, reason || explainExit(code, tail, logText));
    if (isJava && !state.initialized && (kind === 'corrupt' || kind === 'bundles') && !lockedWorkspaces.has(workspacePath)) {
      if (cleanBootTried.has(key)) { lockedWorkspaces.add(workspacePath); lombokBroken.add(workspacePath); }
      else cleanBootTried.add(key);
      cleanBoot.add(workspacePath);
      retrying.add(lk);
      setTimeout(() => {
        retrying.delete(lk); failedServers.delete(key); failCounts.delete(key); lastErrors.delete(lk);
        void getOrSpawnServer(language, workspacePath);
      }, 800);
    } else if (lockedWorkspace && !state.initialized && !lockedWorkspaces.has(workspacePath)) {
      // 1st failure: spawn again (reaps the orphan). 2nd failure: boot on a private data dir so no orphan can block us.
      if (lockRetried.has(key)) lockedWorkspaces.add(workspacePath);
      lockRetried.add(key);
      setTimeout(() => lockRetried.delete(key), 60_000).unref?.();
      setTimeout(() => {
        failedServers.delete(key);
        failCounts.delete(key);
        lastErrors.delete(lk);
        void getOrSpawnServer(language, workspacePath);
      }, 1500);
    } else if (!lockedWorkspace && state.usedLombok && !state.initialized && Date.now() - state.spawnedAt < 30000) {
      // A Lombok java-agent that crashed JDT.LS at boot: retry once without it (never blamed for a lock any more).
      lombokBroken.add(workspacePath);
      failedServers.delete(key);
    } else {
      failedServers.set(key, Date.now());
      // crashed after a good start: bring it back transparently (max 3 times / 10 min)
      if (state.initialized && !shuttingDown) {
        const n = (restartCount.get(key) || 0) + 1;
        restartCount.set(key, n);
        setTimeout(() => restartCount.delete(key), 10 * 60_000).unref?.();
        if (n <= 3) setTimeout(() => { failedServers.delete(key); void getOrSpawnServer(language, workspacePath); }, 1500);
      }
    }
    emitStatus();
  };
  proc.on('exit', (code) => onGone(code));
  proc.on('error', (err) => { onGone(null, `Process error: ${err.message}`); });
  let javaSettings: LspSettings | null = null;
  let javaDebugBundle: string | null = null;
  try {
    javaSettings = isJava ? await buildJavaSettings(workspacePath) : null;
    javaDebugBundle = isJava ? getCachedJavaDebugBundle() : null;
    if (isJava && !javaDebugBundle) void ensureJavaDebugBundle().catch(() => null);   // downloads in the background, used from the next start
    state.settings = isJava
      ? (javaSettings as LspSettings)
      : ((await buildOtherInitOptions(language, workspacePath, cmd)) as LspSettings);
  } catch (err: any) {
    killTree(proc);
    serverMap.delete(key);
    lastErrors.set(lk, `Failed to initialize settings for ${cmd.name}: ${err.message}`);
    failedServers.set(key, Date.now());
    emitStatus();
    return null;
  }

  state.initPromise = (async () => {
    try {
      const init = await sendRequest(state, 'initialize', {
        processId: process.pid,
        clientInfo: { name: 'JetIDE', version: '1.0.0' },
        rootUri: filePathToUri(workspacePath),
        rootPath: workspacePath,
        capabilities: CLIENT_CAPABILITIES,
        workspaceFolders: [{ uri: filePathToUri(workspacePath), name: path.basename(workspacePath) }],
        initializationOptions: isJava
          ? {
              settings: javaSettings,
              bundles: javaDebugBundle ? [javaDebugBundle] : [],
              workspaceFolders: [filePathToUri(workspacePath)],
              extendedClientCapabilities: {
                classFileContentsSupport: true,
                advancedOrganizeImportsSupport: false,   // true makes JDT.LS answer with a client command that expects a chooser UI; false returns a plain edit
              },
            }
          : (state.settings ?? {}),
      }, INITIALIZE_TIMEOUT_MS);

      // `sendRequest` resolves null on timeout/crash - never trust it blindly.
      if (!init || !init.capabilities) throw new Error('initialize timed out or was rejected');

      state.capabilities = init.capabilities;
      const syncCap = init.capabilities.textDocumentSync;
      state.incremental = (typeof syncCap === 'number' ? syncCap : syncCap?.change) === 2;
      const semCap = init.capabilities.semanticTokensProvider;
      if (semCap?.legend && (semCap.full === true || typeof semCap.full === 'object')) state.semanticLegend = semCap.legend;
      sendNotification(state, 'initialized', {});
      // Push the SAME settings we initialised with - never an empty object.
      sendNotification(state, 'workspace/didChangeConfiguration', { settings: state.settings ?? {} });

      state.initialized = true;
      if (isJava) {
        // Fallback so we never show "importing" forever if ServiceReady is missed.
        setTimeout(() => {
          if (serverMap.get(key) === state && !state.ready) { state.ready = true; emitStatus(); }
        }, 120_000);
      } else {
        state.ready = true;
      }
      lastErrors.delete(lk);
      return true;
    } catch (e: any) {
      lastErrors.set(lk, lastErrors.get(lk) || e.message);
      return false;
    } finally {
      state.initPromise = undefined;
      emitStatus();
    }
  })();

  const ok = await state.initPromise;
  if (!ok) {
    killTree(proc);
    if (serverMap.get(key) === state) serverMap.delete(key);
    failedServers.set(key, Date.now());
    return null;
  }
  emitStatus();
  return state;
}


// ---- adaptive timeouts: p95 of the last 40 answers per (language, method), x2.5, clamped to [0.5x, 3x] of the caller's budget ----
const NO_TUNE = new Set(['initialize', 'shutdown', 'workspace/executeCommand', 'java/classFileContents']);
const latency = new BoundedMap<string, number[]>(200);
const latKey = (s: ServerState, m: string) => `${langKeyOf(s.language)}|${m}`;
function recordLatency(state: ServerState, method: string, ms: number): void {
  if (NO_TUNE.has(method) || !state.ready) return;        // a cold / importing server would poison the estimate
  const k = latKey(state, method);
  const a = latency.get(k) ?? [];
  a.push(ms);
  if (a.length > 40) a.shift();
  latency.set(k, a);
}
function tunedTimeout(state: ServerState, method: string, base: number): number {
  const a = latency.get(latKey(state, method));
  if (NO_TUNE.has(method) || !state.ready || !a || a.length < 8) return base;
  const sorted = [...a].sort((x, y) => x - y);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  return Math.round(Math.min(base * 3, Math.max(base * 0.5, p95 * 2.5, 800)));
}

function sendRequest(
  state: ServerState,
  method: string,
  params: object,
  timeoutMs = REQUEST_TIMEOUT_MS,
  outId?: { id: number }
): Promise<any> {
  return new Promise((resolve) => {
    const id = state.msgId++;
    state.lastUsed = Date.now();
    if (outId) outId.id = id;
    const msg = { jsonrpc: '2.0', id, method, params };
    const limit = tunedTimeout(state, method, timeoutMs);

    const timer = setTimeout(() => {
      state.pendingRequests.delete(id);
      recordLatency(state, method, limit * 1.5);             // a timeout is evidence the budget was too small
      resolve(null);
    }, limit);

    state.pendingRequests.set(id, {
      resolve,
      reject: () => {
        clearTimeout(timer);
        resolve(null);
      },
      timer,
      method,
      t0: Date.now(),
    });

    try {
      state.proc.stdin!.write(encodeMessage(msg));
    } catch {
      clearTimeout(timer);
      state.pendingRequests.delete(id);
      resolve(null);
    }
  });
}

export function cancelServerRequest(state: ServerState, id: number): void {
  try {
    state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', method: '$/cancelRequest', params: { id } }));
  } catch {}
  const pending = state.pendingRequests.get(id);
  if (pending) {
    clearTimeout(pending.timer);
    state.pendingRequests.delete(id);
    pending.resolve(null);
  }
}

export function cancelDocumentCompletion(language: string, filePath: string, workspacePath: string): void {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const key = getServerKey(language, root);
    const state = serverMap.get(key);
    if (state && state.activeCompletionRequests) {
      const uri = filePathToUri(filePath);
      const prevReqId = state.activeCompletionRequests.get(uri);
      if (typeof prevReqId === 'number') {
        cancelServerRequest(state, prevReqId);
        state.activeCompletionRequests.delete(uri);
      }
    }
  } catch {}
}

function sendNotification(state: ServerState, method: string, params: object): void {
  try {
    state.proc.stdin!.write(encodeMessage({ jsonrpc: '2.0', method, params }));
  } catch {}
}

const JSONC_FILE = /(^|[\\/])(tsconfig[^\\/]*\.json|jsconfig[^\\/]*\.json|\.eslintrc(\.json)?|\.babelrc|settings\.json|launch\.json|tasks\.json|extensions\.json|devcontainer\.json|[^\\/]+\.jsonc)$/i;

function languageIdForLang(language: string, filePath?: string): string {
  const extra = extraFor(language);
  if (extra?.languageId && filePath) return extra.languageId(filePath);
  if (filePath) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.tsx') return 'typescriptreact';
    if (ext === '.jsx') return 'javascriptreact';
    if (language.toLowerCase() === 'json' && JSONC_FILE.test(filePath)) return 'jsonc';
  }
  switch (language.toLowerCase()) {
    case 'typescript': return 'typescript';
    case 'typescriptreact': return 'typescriptreact';
    case 'javascript': return 'javascript';
    case 'javascriptreact': return 'javascriptreact';
    case 'python': return 'python';
    case 'java': return 'java';
    case 'rust': return 'rust';
    case 'go': return 'go';
    case 'html': return 'html';
    case 'css': return 'css';
    case 'scss': return 'scss';
    case 'less': return 'less';
    case 'json': return 'json';
    case 'c': return 'c';
    case 'cpp': return 'cpp';
    case 'shell': return 'shellscript';     // LSP id differs from Monaco's
    default: return language;
  }
}

function syncFile(state: ServerState, uri: string, languageId: string, code: string, fromDisk = false): boolean {
  if (!fromDisk) state.lastUsed = Date.now();
  const doc = state.docs.get(uri);
  if (!state.openedUris.has(uri) || !doc) {
    state.docs.set(uri, { version: 1, text: code, fromDisk });
    sendNotification(state, 'textDocument/didOpen', {
      textDocument: { uri, languageId, version: 1, text: code },
    });
    state.openedUris.add(uri);
    return true;
  }
  if (!fromDisk) doc.fromDisk = false;      // an editor owns this buffer now
  if (doc.text === code) return false;      // hover/definition/etc. no longer force a re-parse    // hover/definition/etc. no longer force a re-parse
  sendChange(state, uri, doc, code);
  return true;
}

function posAt(text: string, off: number): { line: number; character: number } {
  let line = 0, last = 0;
  for (let i = text.indexOf('\n'); i !== -1 && i < off; i = text.indexOf('\n', i + 1)) { line++; last = i + 1; }
  return { line, character: off - last };
}

/** Sends a minimal range edit (common prefix/suffix) for big documents instead of re-sending the whole file. */
function sendChange(state: ServerState, uri: string, doc: { version: number; text: string }, text: string): void {
  const old = doc.text;
  doc.version++;
  doc.text = text;
  let changes: any[] = [{ text }];
  if (state.incremental && old.length > 4_000) {
    const max = Math.min(old.length, text.length);
    let pre = 0;
    while (pre < max && old.charCodeAt(pre) === text.charCodeAt(pre)) pre++;
    if (pre > 0 && old[pre - 1] === '\r') pre--;                         // never split a CRLF
    let suf = 0;
    while (suf < max - pre && old.charCodeAt(old.length - 1 - suf) === text.charCodeAt(text.length - 1 - suf)) suf++;
    if (suf > 0 && old[old.length - suf] === '\n' && old[old.length - suf - 1] === '\r') suf--;
    changes = [{
      range: { start: posAt(old, pre), end: posAt(old, old.length - suf) },
      text: text.slice(pre, text.length - suf),
    }];
  }
  sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: changes });
}

/** Text the server already holds for a file (set by /api/lsp/sync). */
export function cachedDocText(language: string, filePath: string, workspacePath: string): string | undefined {
  const root = findProjectRoot(filePath, workspacePath, language);
  return serverMap.get(getServerKey(language, root))?.docs.get(filePathToUri(filePath))?.text;
}

/** The first JDT.LS completion pays for building the type index. Pay it now, in the background. */
function primeServer(state: ServerState): void {
  if (state.language.toLowerCase() !== 'java') return;
  const first = [...state.docs.entries()][0];
  if (!first) return;
  const [uri, doc] = first;
  const last = Math.max(0, doc.text.split('\n').length - 1);
  void sendRequest(state, 'textDocument/completion',
    { textDocument: { uri }, position: { line: last, character: 0 }, context: { triggerKind: 1 } }, 30000);
}

function mapLspKind(lspKind: number): number {
  switch (lspKind) {
    case 1: return 18;  // Text (Monaco Text = 18)
    case 2: return 0;   // Method (Monaco Method = 0)
    case 3: return 1;   // Function (Monaco Function = 1)
    case 4: return 2;   // Constructor (Monaco Constructor = 2)
    case 5: return 3;   // Field (Monaco Field = 3)
    case 6: return 4;   // Variable (Monaco Variable = 4)
    case 7: return 5;   // Class (Monaco Class = 5)
    case 8: return 7;   // Interface (Monaco Interface = 7)
    case 9: return 8;   // Module (Monaco Module = 8)
    case 10: return 9;  // Property (Monaco Property = 9)
    case 11: return 12; // Unit (Monaco Unit = 12)
    case 12: return 13; // Value (Monaco Value = 13)
    case 13: return 15; // Enum (Monaco Enum = 15)
    case 14: return 17; // Keyword (Monaco Keyword = 17)
    case 15: return 27; // Snippet (Monaco Snippet = 27)
    case 16: return 19; // Color (Monaco Color = 19)
    case 17: return 20; // File (Monaco File = 20)
    case 18: return 21; // Reference (Monaco Reference = 21)
    case 19: return 23; // Folder (Monaco Folder = 23)
    case 20: return 16; // EnumMember (Monaco EnumMember = 16)
    case 21: return 14; // Constant (Monaco Constant = 14)
    case 22: return 6;  // Struct (Monaco Struct = 6)
    case 23: return 10; // Event (Monaco Event = 10)
    case 24: return 11; // Operator (Monaco Operator = 11)
    case 25: return 24; // TypeParameter (Monaco TypeParameter = 24)
    default: return 4;
  }
}

// ==========================================
// 7. PUBLIC LSP APIS
// ==========================================

function linePrefixAt(code: string, line0: number, col0: number): string {
  let start = 0;
  for (let i = 0; i < line0; i++) { const nl = code.indexOf('\n', start); if (nl < 0) return ''; start = nl + 1; }
  let end = code.indexOf('\n', start);
  if (end < 0) end = code.length;
  return code.slice(start, Math.min(end, start + col0)).replace(/\r$/, '');
}

export async function lspCompletion(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspCompletionResult> {
  const empty: LspCompletionResult = { success: false, completions: [] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const key = getServerKey(language, root);
    let state = serverMap.get(key);
    if (!state || !state.initialized) {
      const tool = langKeyOf(language) === 'typescript' ? 'ts' : langKeyOf(language);
      // downloading (minutes): don't stall typing, boot in background
      if (getBootstrapStatus(tool) === 'installing') {
        void getOrSpawnServer(language, root);
        return empty;
      }
      // Already did one cold wait: if the server is now spawning or initialized, re-check state
      // instead of immediately returning empty — this prevents falling through to the local engine
      // (which leaks annotation completions) once the server finishes booting.
      if (coldWaited.has(key)) {
        const fresh = serverMap.get(key);
        if (fresh?.initialized) {
          state = fresh;        // server booted since the first wait — use it below
        } else {
          void getOrSpawnServer(language, root);  // keep the boot going
          return empty;
        }
      } else {
        coldWaited.add(key);
        const booted = await getServerWithin(language, root, HEAVY_LANGS.has(langKeyOf(language)) ? 2500 : 9000);
        if (!booted || !booted.initialized) return empty;
        state = booted;
      }
    }
    const stillImporting = !state.ready;         // JDT.LS answers while importing; just don't wait long

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    // Fast completion: return LSP results immediately without upfront resolve latency
    const linePrefix = linePrefixAt(code, lspLine, lspChar);
    const isMemberAccess = /(?:\.|::)[\w$]*$/.test(linePrefix);   // x.  x.fo  Foo::  Foo::ba
    const isDotTrigger = linePrefix.endsWith('.');
    const lastCh = linePrefix.slice(-1);
    // only characters THIS server registered as triggers are sent as triggers; everything else is a plain "invoked" request
    const serverTriggers: string[] = state.capabilities?.completionProvider?.triggerCharacters ?? ['.'];
    const context: any = lastCh && serverTriggers.includes(lastCh)
      ? { triggerKind: 2, triggerCharacter: lastCh }
      : { triggerKind: 1 };

    // Cancel previous in-flight completion for this document so the language server never backlogs
    if (!state.activeCompletionRequests) state.activeCompletionRequests = new Map();
    const prevReqId = state.activeCompletionRequests.get(uri);
    if (typeof prevReqId === 'number') {
      cancelServerRequest(state, prevReqId);
      state.activeCompletionRequests.delete(uri);
    }

    const reqOut = { id: 0 };
    const COMPLETION_TIMEOUT_MS = stillImporting ? 3500 : isMemberAccess ? 6000 : 4000;
    let raceTimer: NodeJS.Timeout | undefined;
    const reqPromise = sendRequest(state, 'textDocument/completion', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
      context,
    }, COMPLETION_TIMEOUT_MS, reqOut);

    state.activeCompletionRequests.set(uri, reqOut.id);

    const result = await reqPromise;       // sendRequest owns the (adaptive) timeout

    if (state.activeCompletionRequests.get(uri) === reqOut.id) {
      state.activeCompletionRequests.delete(uri);
    }

    if (!result) {
      // slow / cancelled / errored: never let Monaco cache this as "no completions"
      return { success: true, completions: [], isIncomplete: true };
    }
    const items: any[] = Array.isArray(result) ? result : (result.items ?? []);

    // Items whose edit is not on the cursor line are rejected by Monaco: drop them here.
    // Postfix templates (cast/for/nnull/sysout...) rewrite the whole receiver expression, so after a bare "."
    // they only bury the real members. They appear once the user types a name that matches them.
    const memberPrefix = /(?:\.|::)([\w$]*)$/.exec(linePrefix)?.[1];
    const wordStart = lspChar - (memberPrefix?.length ?? 0);
    const sameLine = (r: any) => !r || (r.start?.line === lspLine && r.end?.line === lspLine);
    const usable = items.filter((item: any) => {
      const te = item?.textEdit;
      const range = te?.range ?? te?.replace ?? te?.insert;
      if (item?.kind === 15 && memberPrefix === '' && range && range.start?.character < wordStart) return false;
      if (!te) return true;
      return te.range ? sameLine(te.range) : sameLine(te.insert) && sameLine(te.replace);
    });

    // Slim payload: the client builds everything from rawItem (the old copies tripled the response size).
    // Snippets / postfix templates (sysout, nnull, var...) always sort after real members, like IntelliJ.
    const completions: LspCompletionItem[] = usable.map((item: any) => ({
      label: item.label ?? '',
      kind: mapLspKind(item.kind ?? 1),
      detail: item.detail,
      sortText: item.kind === 15 ? `~${item.sortText ?? item.label ?? ''}` : item.sortText,
      rawItem: item,
    }));

    // The server just gave real proposals and reports no running import: it IS ready, whatever the status notifications said.
    if (!state.ready && completions.length > 0 && state.progressTokens.size === 0 && Date.now() - state.spawnedAt > 8000) {
      state.ready = true;
      state.progress = undefined;
      emitStatus();
    }
    // An empty answer while the project is still loading/importing must not be cached by Monaco: ask it to re-query as the user types.
    const warming = completions.length === 0 && (stillImporting || Date.now() - state.spawnedAt < 20000);
    return { success: true, completions, isIncomplete: warming || (!Array.isArray(result) && !!result.isIncomplete) };
  } catch (e) {
    console.error(`[lspCompletion] Error for ${language}:`, e);
    return empty;
  }
}

/** Re-encodes a server's relative semantic tokens onto SEMANTIC_LEGEND. Tokens with no canonical type are dropped (Monarch colours them). */
function remapSemanticTokens(data: number[], legend: { tokenTypes: string[]; tokenModifiers: string[] }): number[] {
  const canon = (n: string) => SEMANTIC_ALIASES[n] ?? n;
  const typeMap = legend.tokenTypes.map((n) => SEMANTIC_LEGEND.tokenTypes.indexOf(canon(n)));
  const modMap = legend.tokenModifiers.map((n) => SEMANTIC_LEGEND.tokenModifiers.indexOf(n));
  const out: number[] = [];
  let line = 0, ch = 0, prevLine = 0, prevCh = 0;
  for (let i = 0; i + 4 < data.length; i += 5) {
    line += data[i];
    ch = data[i] === 0 ? ch + data[i + 1] : data[i + 1];
    const t = typeMap[data[i + 3]];
    if (t === undefined || t < 0) continue;
    let mods = 0;
    for (let b = 0; b < modMap.length; b++) if ((data[i + 4] & (1 << b)) && modMap[b] >= 0) mods |= 1 << modMap[b];
    out.push(line - prevLine, line === prevLine ? ch - prevCh : ch, data[i + 2], t, mods);
    prevLine = line; prevCh = ch;
  }
  return out;
}

export async function lspSemanticTokens(
  language: string, filePath: string, code: string, workspacePath: string
): Promise<{ success: boolean; data: number[] }> {
  const empty = { success: false, data: [] as number[] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 1500);
    if (!state?.semanticLegend) return empty;
    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);
    const r = await sendRequest(state, 'textDocument/semanticTokens/full', { textDocument: { uri } }, 6000);
    if (!r || !Array.isArray(r.data)) return empty;
    return { success: true, data: remapSemanticTokens(r.data, state.semanticLegend) };
  } catch { return empty; }
}

export async function lspResolveItem(
  language: string,
  filePath: string,
  workspacePath: string,
  item: any
): Promise<any> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 2000);
    if (!state || !item) return item;
    const raw = item.rawItem || item;
    const resolved = await Promise.race([
      sendRequest(state, 'completionItem/resolve', raw),
      new Promise((r) => setTimeout(() => r(null), 2500)),
    ]);
    return resolved || item;
  } catch {
    return item;
  }
}

export async function lspHover(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspHoverResult> {
  const notFound: LspHoverResult = { found: false };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 1500);
    if (!state) return notFound;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    const result = await sendRequest(state, 'textDocument/hover', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
    }, 2500) as any;

    if (!result || !result.contents) return notFound;

    const toMd = (c: any): string => {
      if (!c) return '';
      if (typeof c === 'string') return c;
      if (Array.isArray(c)) return c.map(toMd).filter(Boolean).join('\n\n');
      if (c.language) return '```' + c.language + '\n' + c.value + '\n```';     // MarkedString
      return c.value ?? '';
    };
    const markdown = toMd(result.contents).trim();
    if (!markdown) return notFound;
    return { found: true, markdown };
  } catch {
    return notFound;
  }
}

export async function lspDefinition(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspDefinitionResult> {
  const notFound: LspDefinitionResult = { found: false };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 5000);
    if (!state) return notFound;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    const result = await sendRequest(state, 'textDocument/definition', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
    });

    if (!result) return notFound;
    const location: any = Array.isArray(result) ? result[0] : result;
    if (!location) return notFound;

    const targetUri: string = location.targetUri ?? location.uri ?? '';
    const range = location.targetRange ?? location.targetSelectionRange ?? location.range;
    if (!targetUri || !range) return notFound;

    if (targetUri.startsWith('jdt://')) {
      try {
        const classContents = await sendRequest(state, 'java/classFileContents', { uri: targetUri });
        if (classContents && typeof classContents === 'string') {
          // jdt://contents/<jar>/<package>/<Class>.class?=...
          const segs = targetUri.replace(/^jdt:\/\/contents\//, '').split('?')[0].split('/').map(decodeURIComponent);
          const rawClassName = (segs.pop() || 'DecompiledClass').replace(/\.class$/i, '');
          const pkg = segs.pop() || 'default-package';
          const jar = segs.pop() || 'jdk';
          const safe = (s: string) => s.replace(/[<>:"|?*\\/]/g, '_').replace(/^\.+$/, '_');
          const outDir = path.join(workspacePath || os.tmpdir(), '.jetide', 'libraries', 'decompiled', safe(jar), safe(pkg));
          const libRoot = path.join(workspacePath || os.tmpdir(), '.jetide', 'libraries');
          if (path.relative(libRoot, outDir).startsWith('..')) return notFound;
          fs.mkdirSync(outDir, { recursive: true });
          const decompiledPath = path.join(outDir, `${safe(rawClassName)}.java`);
          fs.writeFileSync(decompiledPath, classContents, 'utf-8');
          return {
            found: true,
            filePath: decompiledPath,
            line: (range.start?.line ?? 0) + 1,
            column: (range.start?.character ?? 0) + 1,
          };
        }
      } catch (err) {
        console.error('[lspManager] java/classFileContents error:', err);
      }
    }

    return {
      found: true,
      filePath: uriToFilePath(targetUri),
      line: (range.start?.line ?? 0) + 1,
      column: (range.start?.character ?? 0) + 1,
    };
  } catch {
    return notFound;
  }
}

export async function lspSignature(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<LspSignatureResult> {
  const notFound: LspSignatureResult = { found: false, signatures: [], activeSignature: 0, activeParameter: 0 };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 1500);
    if (!state) return notFound;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspLine = Math.max(0, line - 1);
    const lspChar = Math.max(0, column - 1);

    const result = await sendRequest(state, 'textDocument/signatureHelp', {
      textDocument: { uri },
      position: { line: lspLine, character: lspChar },
    });

    if (!result || !result.signatures || result.signatures.length === 0) return notFound;

    const signatures = result.signatures.map((sig: any) => ({
      label: sig.label ?? '',
      documentation: typeof sig.documentation === 'string'
        ? sig.documentation
        : sig.documentation?.value,
      parameters: (sig.parameters ?? []).map((p: any) => ({
        label: typeof p.label === 'string'
          ? p.label
          : (Array.isArray(p.label)
              ? (sig.label as string).slice(p.label[0] as number, p.label[1] as number)
              : ''),
        documentation: typeof p.documentation === 'string'
          ? p.documentation
          : p.documentation?.value,
      })),
    }));

    return {
      found: true,
      signatures,
      activeSignature: result.activeSignature ?? 0,
      activeParameter: result.activeParameter ?? 0,
    };
  } catch {
    return notFound;
  }
}

/** Normalise a WorkspaceEdit (changes OR documentChanges) into { uri: TextEdit[] }. */
function workspaceEditToChanges(edit: any): Record<string, any[]> | undefined {
  if (!edit) return undefined;
  const out: Record<string, any[]> = {};
  if (edit.changes) {
    for (const [uri, edits] of Object.entries(edit.changes)) (out[uri] ||= []).push(...(edits as any[]));
  }
  if (Array.isArray(edit.documentChanges)) {
    for (const dc of edit.documentChanges) {
      if (dc?.textDocument?.uri && Array.isArray(dc.edits)) {
        (out[dc.textDocument.uri] ||= []).push(...dc.edits.map((e: any) => e.textEdit ?? e));
      }
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** Runs a server command and returns the edits it produced (via applyEdit or as its result). */
async function runCommandForEdit(state: ServerState, cmd: any): Promise<Record<string, any[]> | undefined> {
  if (!cmd?.command) return undefined;
  const sink: Array<Record<string, any[]>> = [];
  state.editSink = sink;
  try {
    const r = await sendRequest(state, 'workspace/executeCommand', { command: cmd.command, arguments: cmd.arguments ?? [] }, 15000);
    const direct = r && (r.changes || r.documentChanges) ? workspaceEditToChanges(r) : undefined;
    if (direct) sink.push(direct);
  } finally { state.editSink = undefined; }
  if (!sink.length) return undefined;
  const merged: Record<string, any[]> = {};
  for (const c of sink) for (const [u, e] of Object.entries(c)) (merged[u] ||= []).push(...e);
  return merged;
}

export async function lspCodeAction(
  language: string,
  filePath: string,
  code: string,
  range: { startLine: number; startCol: number; endLine: number; endCol: number },
  workspacePath: string,
  only?: string[]
): Promise<LspCodeActionResult> {
  const empty: LspCodeActionResult = { success: false, actions: [] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, only ? 8000 : 1500);
    const eager = !!only?.length && only.every((k) => k.startsWith('source'));       // organize imports & co: resolve + run now
    const wantsDiag = !only?.length || only.some((k) => k.startsWith('quickfix'));   // refactor requests carry no diagnostics
    if (!state) return empty;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const lspRange = {
      start: { line: Math.max(0, range.startLine - 1), character: Math.max(0, range.startCol - 1) },
      end: { line: Math.max(0, range.endLine - 1), character: Math.max(0, range.endCol - 1) },
    };

    // Lightbulb menus are interactive (3s cap); an explicit source action (organize imports) may take longer.
    const result = await sendRequest(state, 'textDocument/codeAction', {
      textDocument: { uri },
      range: lspRange,
      context: {
        diagnostics: !wantsDiag
          ? []
          : (fileDiagnostics.get(fsKey(filePath)) || []).filter(
              (d) => d.range.start.line <= lspRange.end.line && d.range.end.line >= lspRange.start.line
            ),
        ...(only ? { only } : {}),
      },
    }, only ? 15000 : 3000);

    if (!result || !Array.isArray(result)) return empty;

    const editOf = (act: any) =>
      act.edit ??
      (/apply\.workspaceEdit$/.test(act.command?.command || '') ? act.command.arguments?.[0] : undefined);

    const actions = await Promise.all(result.map(async (act: any) => {
      let full = act;
      let edit = editOf(full);
      let deferred: any;
      if (!edit && act.data !== undefined) {
        if (eager) {                                         // explicit source action (organize imports): resolve now
          const r = await sendRequest(state, 'codeAction/resolve', act, 5000);
          if (r) { full = r; edit = editOf(r); }
        } else deferred = act;                               // lightbulb menu: resolve only when the user picks it
      }
      let changes = edit ? workspaceEditToChanges(edit) : undefined;
      const cmd = typeof full.command === 'string' ? { command: full.command, arguments: full.arguments } : full.command;
      if (!changes && cmd?.command) {
        if (eager) changes = await runCommandForEdit(state, cmd);   // explicit source action (organize imports): run now
        else deferred = deferred ?? full;                          // lightbulb menu: run only when the user picks it
      }
      return {
        title: full.title ?? '',
        kind: full.kind,
        isPreferred: full.isPreferred,
        edit: changes ? { changes } : undefined,
        raw: deferred,
      };
    }));
    return { success: true, actions: actions.filter((a) => a.title && (a.edit || a.raw)) };   // no more silent no-op entries
  } catch {
    return empty;
  }
}

export async function lspCodeActionResolve(
  language: string, filePath: string, workspacePath: string, raw: any
): Promise<{ success: boolean; changes?: Record<string, any[]> }> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 3000);
    if (!state || !raw) return { success: false };
    const r = raw.data !== undefined && !raw.edit ? await sendRequest(state, 'codeAction/resolve', raw, 8000) : raw;
    const full = r || raw;
    const edit = full.edit ?? (/apply\.workspaceEdit$/.test(full.command?.command || '') ? full.command.arguments?.[0] : undefined);
    let changes = workspaceEditToChanges(edit);
    if (!changes) {
      const cmd = typeof full.command === 'string' ? { command: full.command, arguments: full.arguments } : full.command;
      changes = await runCommandForEdit(state, cmd);
    }
    return { success: !!changes, changes };
  } catch { return { success: false }; }
}

export async function lspFormat(
  language: string,
  filePath: string,
  code: string,
  workspacePath: string,
  options: { tabSize?: number; insertSpaces?: boolean } = {},
  range?: { startLine: number; startCol: number; endLine: number; endCol: number }
): Promise<LspFormatResult> {
  const empty: LspFormatResult = { success: false, edits: [] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 8000);
    if (!state) return empty;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const fmtOptions = { tabSize: options.tabSize ?? 2, insertSpaces: options.insertSpaces ?? true };
    const result = range
      ? await sendRequest(state, 'textDocument/rangeFormatting', {
          textDocument: { uri },
          range: {
            start: { line: Math.max(0, range.startLine - 1), character: Math.max(0, range.startCol - 1) },
            end: { line: Math.max(0, range.endLine - 1), character: Math.max(0, range.endCol - 1) },
          },
          options: fmtOptions,
        })
      : await sendRequest(state, 'textDocument/formatting', { textDocument: { uri }, options: fmtOptions });

    if (!result || !Array.isArray(result)) return empty;

    const edits = result.map((e: any) => ({
      range: {
        start: { line: (e.range?.start?.line ?? 0) + 1, character: (e.range?.start?.character ?? 0) + 1 },
        end: { line: (e.range?.end?.line ?? 0) + 1, character: (e.range?.end?.character ?? 0) + 1 },
      },
      newText: e.newText ?? '',
    }));

    return { success: true, edits };
  } catch {
    return empty;
  }
}

export async function lspRename(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  newName: string,
  workspacePath: string
): Promise<{ success: boolean; changes?: Record<string, any[]> }> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 15000);
    if (!state) return { success: false };

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const result = await sendRequest(state, 'textDocument/rename', {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
      newName,
    });

    if (!result) return { success: false };
    const changes = workspaceEditToChanges(result);
    return { success: !!changes, changes };
  } catch {
    return { success: false };
  }
}

export async function lspReferences(
  language: string,
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string
): Promise<{ success: boolean; references: Array<{ filePath: string; line: number; column: number }> }> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await getServerWithin(language, root, 10000);
    if (!state) return { success: false, references: [] };

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);

    const result = await sendRequest(state, 'textDocument/references', {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
      context: { includeDeclaration: true },
    });

    if (!result || !Array.isArray(result)) return { success: false, references: [] };

    const references = result.map((loc: any) => ({
      filePath: uriToFilePath(loc.uri),
      line: (loc.range?.start?.line ?? 0) + 1,
      column: (loc.range?.start?.character ?? 0) + 1,
    }));

    return { success: true, references };
  } catch {
    return { success: false, references: [] };
  }
}

const pendingBuffers = new Map<string, string>();      // latest editor text per file while its server is still booting

/** Returns true only when the server really holds this text. */
export async function syncDocument(
  language: string,
  filePath: string,
  code: string,
  workspacePath: string
): Promise<boolean> {
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const uri = filePathToUri(filePath);
    const existing = serverMap.get(getServerKey(language, root));
    if (existing?.initialized) {
      pendingBuffers.delete(uri);
      syncFile(existing, uri, languageIdForLang(language, filePath), code);
      return true;
    }
    pendingBuffers.set(uri, code);
    if (pendingBuffers.size > 200) pendingBuffers.delete(pendingBuffers.keys().next().value as string);
    void getOrSpawnServer(language, root).then((s) => {
      const latest = pendingBuffers.get(uri);
      if (!s?.initialized || latest === undefined) return;
      pendingBuffers.delete(uri);
      const d = s.docs.get(uri);
      if (!d || d.fromDisk) syncFile(s, uri, languageIdForLang(language, filePath), latest);   // disk copy from warm-up must not win over the editor
    }).catch(() => {});
    return false;
  } catch { return false; }
}

/**
 * Dynamic Tailwind CSS class completions powered by the REAL
 * tailwindcss-language-server. The server discovers the project's
 * tailwind.config.js, plugins, custom theme extensions, variants and content
 * globs by itself — nothing is hardcoded here. Falls back gracefully (empty)
 * when the server isn't available so the caller can use a static fallback.
 */
export async function lspTailwindCompletions(
  filePath: string,
  code: string,
  line: number,
  column: number,
  workspacePath: string,
  languageId: string
): Promise<LspCompletionResult> {
  const empty: LspCompletionResult = { success: false, completions: [] };
  try {
    const root = findTailwindRoot(filePath, workspacePath);
    const state = await getServerWithin('tailwindcss', root, 1500);
    if (!state || !state.initialized) return empty;

    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageId || 'html', code);

    const result = await sendRequest(state, 'textDocument/completion', {
      textDocument: { uri },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
    }, 3000);

    const items: any[] = Array.isArray(result) ? result : (result?.items ?? []);
    if (!items.length) return empty;

    const completions = items
      .filter((item) => typeof item.label === 'string')
      .map((item: any) => {
        const doc = typeof item.documentation === 'string'
          ? item.documentation
          : item.documentation?.value;
        return {
          label: item.label,
          kind: 19, // Monaco Color
          detail: item.detail || 'tailwindcss',
          documentation: doc,
          insertText: item.insertText || item.label,
          sortText: item.sortText,
          rawItem: item,
        } as LspCompletionItem;
      });
    return { success: true, completions };
  } catch (e) {
    console.error('[lspTailwindCompletions] Error:', e);
    return empty;
  }
}

/** Tailwind colour swatches from the real tailwindcss-language-server (reads the project's own config/theme). */
export async function lspTailwindColors(
  filePath: string, code: string, workspacePath: string, languageId: string
): Promise<any[]> {
  try {
    const root = findTailwindRoot(filePath, workspacePath);
    const state = await getServerWithin('tailwindcss', root, 2500);
    if (!state?.initialized) return [];
    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageId || 'html', code);
    const r = await sendRequest(state, 'textDocument/documentColor', { textDocument: { uri } }, 4000);
    return Array.isArray(r) ? r.filter((c: any) => c?.range && c?.color) : [];
  } catch { return []; }
}

/** completionProvider.triggerCharacters as advertised by every running server, keyed by canonical language. */
export function lspTriggerCharacters(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const s of serverMap.values()) {
    if (!s.initialized) continue;
    const t = s.capabilities?.completionProvider?.triggerCharacters;
    if (!Array.isArray(t)) continue;
    const k = langKeyOf(s.language);
    out[k] = [...new Set([...(out[k] ?? []), ...t.filter((c: unknown): c is string => typeof c === 'string' && c.length === 1)])];
  }
  return out;
}

export function getFileDiagnostics(filePath: string): LspDiagnostic[] {
  return fileDiagnostics.get(fsKey(filePath)) || [];
}

/** Snapshot of every cached diagnostics set, so a newly-connected client can replay them. */
export function getCachedDiagnosticsSnapshot(): Array<{ uri: string; filePath: string; diagnostics: LspDiagnostic[] }> {
  const out: Array<{ uri: string; filePath: string; diagnostics: LspDiagnostic[] }> = [];
  for (const [key, diagnostics] of fileDiagnostics) {
    const real = diagnosticPaths.get(key) ?? key;
    out.push({ uri: filePathToUri(real), filePath: real, diagnostics });
  }
  return out;
}

export function onDiagnosticsChange(
  listener: (uri: string, filePath: string, diagnostics: LspDiagnostic[]) => void
): () => void {
  diagnosticsListeners.push(listener);
  return () => {
    const idx = diagnosticsListeners.indexOf(listener);
    if (idx !== -1) diagnosticsListeners.splice(idx, 1);
  };
}

export function getLspServersStatus(workspacePath: string): LspServerStatus[] {
  const languages = LSP_LANGUAGES;

  return languages.map(({ lang, name }) => {
    const active = Array.from(serverMap.values()).find((s) => langKeyOf(s.language) === lang);
    if (active) {
      if (!active.initialized) {
        return { language: lang, serverName: name, status: 'starting', details: active.progress || 'Starting\u2026' };
      }
      if (!active.ready) {
        return { language: lang, serverName: name, status: 'indexing', details: active.progress || 'Importing project\u2026' };
      }
      return { language: lang, serverName: name, status: 'running', details: `PID ${active.proc.pid} \u00b7 ${path.basename(active.workspacePath)}` };
    }
    if ([...spawningServers.keys()].some((k) => k.startsWith(lang + ':'))) {
      return { language: lang, serverName: name, status: 'starting', details: 'Launching\u2026' };
    }
    if (getBootstrapStatus(lang === 'typescript' ? 'ts' : lang) === 'installing') {
      return { language: lang, serverName: name, status: 'installing', details: 'Downloading (first run)\u2026' };
    }
    if (retrying.has(lang)) return { language: lang, serverName: name, status: 'starting', details: 'Recovering from a failed start\u2026' };
    if (hibernated.has(lang)) return { language: lang, serverName: name, status: 'available', details: 'Sleeping (idle) – wakes on the next edit' };
    const err = lastErrors.get(lang);
    if (err) return { language: lang, serverName: name, status: 'failed', details: err };
    const resolved = resolveServerCommandQuick(lang, workspacePath);
    if (resolved) return { language: lang, serverName: name, status: 'available', path: resolved.binary, details: 'Starts on first use' };
    if (EXTRA_BY_LANG.has(lang) && EXTRA_BY_LANG.get(lang)!.command) {
      return { language: lang, serverName: name, status: 'not_installed', details: `'${EXTRA_BY_LANG.get(lang)!.command}' not found on PATH` };
    }
    if (EXTRA_BY_LANG.has(lang)) {
      return resolveOnPathSyncSafe('npm')
        ? { language: lang, serverName: name, status: 'available', details: 'Installs on first use (npm)' }
        : { language: lang, serverName: name, status: 'not_installed', details: 'Install Node.js (npm) to enable this server' };
    }
    if (lang === 'csharp') {
      return resolveOnPathSyncSafe('dotnet')
        ? { language: lang, serverName: name, status: 'available', details: 'csharp-ls installs on first use' }
        : { language: lang, serverName: name, status: 'not_installed', details: 'Install the .NET SDK to enable csharp-ls (fallback engine active)' };
    }
    if (lang === 'go' && resolveOnPathSyncSafe('go')) {
      return { language: lang, serverName: name, status: 'available', details: 'gopls installs on first use' };
    }
    if (lang === 'go') {
      return { language: lang, serverName: name, status: 'not_installed', details: 'Install the Go toolchain to enable gopls (fallback engine active)' };
    }
    if (lang === 'cpp') {
      return { language: lang, serverName: name, status: 'available', details: 'clangd downloads on first use' };
    }
    if (lang === 'kotlin' || lang === 'lua') return { language: lang, serverName: name, status: 'available', details: 'Downloads on first use' };
    if (lang === 'ruby') {
      return resolveOnPathSyncSafe('gem')
        ? { language: lang, serverName: name, status: 'available', details: 'solargraph installs on first use' }
        : { language: lang, serverName: name, status: 'not_installed', details: 'Install Ruby to enable Solargraph' };
    }
    if (lang === 'swift' || lang === 'dart') {
      return { language: lang, serverName: name, status: 'not_installed', details: `Install the ${lang === 'swift' ? 'Swift toolchain' : 'Dart SDK'} to enable this server` };
    }
    return { language: lang, serverName: name, status: 'not_installed' };
  });
}

export async function warmupLspServer(
  language: string,
  workspacePath: string,
  filePath?: string
): Promise<boolean> {
  try {
    const root = findProjectRoot(filePath || '', workspacePath, language);
    const state = await getOrSpawnServer(language, root);
    if (state) state.lastUsed = Date.now();      // a warm-up / focus ping counts as activity (otherwise the idle timer kills a server you are looking at)
    if (state && state.initialized && filePath && fs.existsSync(filePath)) {
      try {
        const uri = filePathToUri(filePath);
        if (!state.docs.has(uri) && fs.statSync(filePath).size <= 512 * 1024) {   // never overwrite an editor-owned buffer, never feed a server a 5MB lockfile
          const code = fs.readFileSync(filePath, 'utf-8');
          syncFile(state, uri, languageIdForLang(language, filePath), code, true);
          if (state.ready) primeServer(state);        // JDT.LS pays for its type index now, not on the first keystroke
        }
      } catch {}
    }
    return !!(state && state.initialized);
  } catch (e) {
    return false;
  }
}

function hasTailwindDep(dir: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return !!({ ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>)['tailwindcss'];
  } catch { return false; }
}

export function findTailwindRoot(filePath: string, workspacePath?: string): string {
  const limit = workspacePath ? path.resolve(workspacePath) : '';
  let cur = filePath ? path.dirname(path.resolve(filePath)) : (limit || process.cwd());
  while (true) {
    try {
      if (fs.readdirSync(cur).some((n) => /^tailwind\.config\.(?:c|m)?[jt]s$/.test(n)) || hasTailwindDep(cur)) return cur;
    } catch {}
    if (limit && cur.toLowerCase() === limit.toLowerCase()) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return limit || (filePath ? path.dirname(filePath) : process.cwd());
}

const twProbe = new BoundedMap<string, { v: boolean; t: number }>(500);
export function projectUsesTailwind(filePath: string, workspacePath?: string): boolean {
  const key = `${path.dirname(filePath || '')}|${workspacePath || ''}`;
  const hit = twProbe.get(key);
  if (hit && Date.now() - hit.t < 10_000) return hit.v;
  const v = projectUsesTailwindUncached(filePath, workspacePath);
  twProbe.set(key, { v, t: Date.now() });
  return v;
}

function projectUsesTailwindUncached(filePath: string, workspacePath?: string): boolean {
  const limit = workspacePath ? path.resolve(workspacePath) : '';
  let cur = filePath ? path.dirname(path.resolve(filePath)) : (limit || process.cwd());
  while (true) {
    try {
      if (fs.readdirSync(cur).some((n) => /^tailwind\.config\.(?:c|m)?[jt]s$/.test(n)) || hasTailwindDep(cur)) return true;
    } catch {}
    if (limit && cur.toLowerCase() === limit.toLowerCase()) return false;
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

/** First "entry-like" source file so the server loads the project immediately (tsserver/pyright/rust-analyzer load on first didOpen). */function findEntryFile(root: string, exts: string[]): string | undefined {
  const preferred = ['index', 'main', 'app', 'App', 'lib', 'mod'];
  for (const dir of [path.join(root, 'src'), root]) {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { continue; }
    const matching = names.filter((n) => exts.includes(path.extname(n).toLowerCase()) && !/\.d\.ts$/.test(n));
    if (!matching.length) continue;
    const pick = matching.find((n) => preferred.includes(path.basename(n, path.extname(n)))) || matching[0];
    const full = path.join(dir, pick);
    try { if (fs.statSync(full).isFile()) return full; } catch {}
  }
  return undefined;
}

/** Any source file of the given extensions (BFS, bounded): enough to make a server load the project. */
function findAnyFile(root: string, exts: string[]): string | undefined {
  const queue: Array<[string, number]> = [[root, 0]];
  let budget = 400;
  while (queue.length && budget > 0) {
    const [dir, depth] = queue.shift()!;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (--budget <= 0) break;
      if (e.isFile() && exts.includes(path.extname(e.name).toLowerCase()) && !/\.d\.ts$/.test(e.name)) return path.join(dir, e.name);
      if (e.isDirectory() && depth < 8 && !e.name.startsWith('.') && !isExcludedDir(e.name)) queue.push([path.join(dir, e.name), depth + 1]);
    }
  }
  return undefined;
}

export function detectWorkspaceLanguages(workspacePath: string): Array<{ language: string; root: string; entry?: string }> {
  const out: Array<{ language: string; root: string; entry?: string }> = [];
  if (!workspacePath || !fs.existsSync(workspacePath)) return out;
  const normWs = path.resolve(workspacePath).toLowerCase();
  if (normWs === os.homedir().toLowerCase() || normWs === resolveDesktopDir().toLowerCase() || normWs === path.parse(normWs).root.toLowerCase()) return out;

  // project roots up to 3 levels deep (monorepos: services/api/pyproject.toml must not start cold)
  const dirs = [path.resolve(workspacePath)];
  {
    const queue: Array<[string, number]> = [[dirs[0], 0]];
    while (queue.length && dirs.length < 200) {
      const [d, depth] = queue.shift()!;
      if (depth >= 3) continue;
      let ents: fs.Dirent[] = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (!e.isDirectory() || e.name.startsWith('.') || isExcludedDir(e.name)) continue;
        const full = path.join(d, e.name);
        dirs.push(full);
        queue.push([full, depth + 1]);
      }
    }
  }

  const seen = new Set<string>();
  const add = (language: string, root: string, exts?: string[]) => {
    const k = `${language}:${root.toLowerCase()}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ language, root, entry: exts ? (findEntryFile(root, exts) ?? findAnyFile(root, exts)) : undefined });
  };

  for (const dir of dirs) {
    let names: string[];
    try { names = fs.readdirSync(dir); } catch { continue; }
    const has = (...f: string[]) => f.some((x) => names.includes(x));
    const some = (re: RegExp) => names.some((n) => re.test(n));
    if (has('pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', '.project')) add('java', path.resolve(workspacePath), ['.java']); // one JDT.LS per workspace
    if (has('tsconfig.json', 'jsconfig.json', 'package.json')) add('typescript', dir, ['.tsx', '.ts', '.jsx', '.js']);
    if (has('pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py')) add('python', dir, ['.py']);
    if (has('Cargo.toml')) add('rust', dir, ['.rs']);
    if (has('Gemfile')) add('ruby', dir, ['.rb']);
    if (has('composer.json')) add('php', dir, ['.php']);
    if (has('Package.swift')) add('swift', dir, ['.swift']);
    if (has('pubspec.yaml')) add('dart', dir, ['.dart']);
    if (has('go.mod')) add('go', dir, ['.go']);
    if (some(/\.(sln|csproj)$/i)) add('csharp', dir, ['.cs']);
    if (has('CMakeLists.txt', 'compile_commands.json')) add('cpp', dir, ['.cpp', '.cc', '.c', '.h']);
    if (some(/^tailwind\.config\.(?:c|m)?[jt]s$/)) add('tailwindcss', dir);
    for (const s of EXTRA_SERVERS) {
      try { if (s.detect(dir, names)) add(s.lang, s.workspaceWide ? path.resolve(workspacePath) : dir, s.exts.length ? s.exts : undefined); } catch {}
    }
    if (hasTailwindDep(dir)) add('tailwindcss', dir);          // Tailwind v4 has no config file
  }

  // Manifest-less projects: detect by what is actually on disk (shallow, bounded scan).
  const extLang: Record<string, string> = {
    '.java': 'java', '.py': 'python', '.ts': 'typescript', '.tsx': 'typescript', '.js': 'typescript', '.jsx': 'typescript',
    '.rs': 'rust', '.go': 'go', '.cs': 'csharp', '.c': 'cpp', '.cpp': 'cpp', '.h': 'cpp',
    '.html': 'html', '.css': 'css', '.scss': 'css', '.less': 'css', '.json': 'json',
    '.yaml': 'yaml', '.yml': 'yaml', '.sh': 'shell',
    '.kt': 'kotlin', '.kts': 'kotlin', '.lua': 'lua', '.rb': 'ruby', '.php': 'php', '.swift': 'swift', '.dart': 'dart',
  };
  for (const s of EXTRA_SERVERS) for (const e of s.exts) extLang[e] ??= s.lang;     // manifest-less projects (.vue, .svelte, .prisma, .sql)
  const firstByLang = new Map<string, string>();
  const queue: Array<[string, number]> = [[path.resolve(workspacePath), 0]];
  let budget = 600;
  while (queue.length && budget > 0) {
    const [dir, depth] = queue.shift()!;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (--budget <= 0) break;
      if (e.isDirectory()) {
        if (depth < 3 && !e.name.startsWith('.') && !isExcludedDir(e.name)) queue.push([path.join(dir, e.name), depth + 1]);
      } else {
        const l = extLang[path.extname(e.name).toLowerCase()];
        if (l && !firstByLang.has(l)) firstByLang.set(l, path.join(dir, e.name));
      }
    }
  }
  for (const [lang, entry] of firstByLang) {
    const r = lang === 'java' ? path.resolve(workspacePath) : findProjectRoot(entry, workspacePath, lang);
    add(lang, r);
    const item = out.find((o) => o.language === lang && o.root === r);
    if (item && !item.entry) item.entry = entry;
  }
  // requests are routed to the outermost TS root (findProjectRoot), so nested roots would just idle in memory
  const depthOf = (p: string) => p.split(/[\\/]/).length;
  const perLang = new Map<string, number>();
  return out
    .filter((o) => o.language !== 'typescript' ||
      !out.some((p) => p !== o && p.language === 'typescript' && p.root !== o.root && isInside(p.root, o.root)))
    .sort((a, b) => depthOf(a.root) - depthOf(b.root))
    .filter((o) => {                       // shallowest roots first, max 4 servers per language (each one costs RAM)
      const n = (perLang.get(o.language) ?? 0) + 1;
      perLang.set(o.language, n);
      return n <= 4;
    });
}

// ---- which servers deserve an automatic start? Only what the user really worked with, never "everything detected" ----
const NEVER_EAGER = new Set(['html', 'css', 'scss', 'less', 'json', 'yaml', 'shell', 'bash', 'tailwindcss']);
for (const s of EXTRA_SERVERS) if (s.lightweight) NEVER_EAGER.add(s.lang);
const RECENT_LANG_FILE = path.join(os.homedir(), '.jetide', 'recent-languages.json');
let recentLangCache: Record<string, string[]> | null = null;
const readRecentLangs = (): Record<string, string[]> => {
  if (recentLangCache) return recentLangCache;
  try { const v = JSON.parse(fs.readFileSync(RECENT_LANG_FILE, 'utf8')); recentLangCache = v && typeof v === 'object' ? v : {}; } catch { recentLangCache = {}; }
  return recentLangCache!;
};
export function recentLanguages(workspacePath: string): string[] {
  const v = readRecentLangs()[fsKey(workspacePath)];
  return Array.isArray(v) ? v.filter((l) => typeof l === 'string') : [];
}
/** The editor asked for a server of this language: the next start of this project boots exactly those (max 2, most recent first). */
export function noteLanguage(workspacePath: string, language: string): void {
  const lang = langKeyOf(language);
  if (!workspacePath || !lang || NEVER_EAGER.has(lang)) return;
  const all = readRecentLangs();
  const k = fsKey(workspacePath);
  const cur = all[k] ?? [];
  if (cur[0] === lang) return;
  all[k] = [lang, ...cur.filter((l) => l !== lang)].slice(0, 2);
  const keys = Object.keys(all);
  if (keys.length > 100) delete all[keys[0]];
  try { fs.mkdirSync(path.dirname(RECENT_LANG_FILE), { recursive: true }); fs.writeFileSync(RECENT_LANG_FILE, JSON.stringify(all)); } catch {}
}

/** Detects languages + prunes servers of other projects. `eager` starts ONLY the recently used languages (or the single primary one on first open). */
export function warmupWorkspace(workspacePath: string, eager = false): string[] {
  pruneServersOutside(workspacePath);
  const targets = detectWorkspaceLanguages(workspacePath);
  collectManifestChanges([path.resolve(workspacePath), ...targets.map((t) => t.root)]);   // baseline for notifyWorkspaceChanged
  if (eager) {
    const seen = new Set<string>();
    const candidates = targets.filter((t) => {            // one root per language: other roots start when a file there is opened
      const k = langKeyOf(t.language);
      if (NEVER_EAGER.has(k) || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const recent = new Set(recentLanguages(workspacePath).map(langKeyOf));
    const hit = candidates.filter((t) => recent.has(langKeyOf(t.language)));
    for (const t of hit.length ? hit : candidates.slice(0, 1)) void warmupLspServer(t.language, t.root, t.entry).catch(() => {});
  }
  return [...new Set(targets.map((t) => t.language))];
}

export function shutdownAllServers(): void {
  shuttingDown = true;
  for (const [, state] of serverMap) {
    try {
      const id = state.msgId++;
      state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', id, method: 'shutdown', params: null }));
      state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', method: 'exit', params: null }));
    } catch {}
    // With shell:true on Windows, SIGTERM only kills the cmd.exe wrapper, leaking
    // the JVM - so tear down the entire process tree instead.
    killTree(state.proc);
  }
  serverMap.clear();
  spawningServers.clear();
}

export function notifyWatchedFiles(changes: Array<{ path: string; type: 1 | 2 | 3 }>): void {
  if (!changes.length) return;
  for (const c of changes) (c.type === 2 ? bumpContent : bumpStructure)();
  const payload = { changes: changes.map((c) => ({ uri: filePathToUri(c.path), type: c.type })) };
  if (changes.some((c) => c.type !== 2)) rootCache.clear();           // a marker file may have appeared / vanished
  const gone = changes.filter((c) => c.type === 3).map((c) => fsKey(c.path));
  if (gone.length) {                                                  // once, not once per server
    for (const k of [...fileDiagnostics.keys()]) {
      if (!gone.some((g) => k === g || k.startsWith(g + path.sep))) continue;
      fileDiagnostics.delete(k);
      const real = diagnosticPaths.get(k) ?? k;
      diagnosticsListeners.forEach((l) => { try { l(filePathToUri(real), real, []); } catch {} });
    }
  }
  for (const state of serverMap.values()) {
    if (!state.initialized) continue;
    for (const c of changes) {
      const uri = filePathToUri(c.path);
      if (c.type === 3) {                                   // deleted / renamed-away: close the file and anything under it
        const prefix = uri.endsWith('/') ? uri : `${uri}/`;
        for (const u of [...state.docs.keys()]) {
          if (u !== uri && !u.startsWith(prefix)) continue;
          sendNotification(state, 'textDocument/didClose', { textDocument: { uri: u } });
          state.docs.delete(u);
          state.openedUris.delete(u);
        }
      } else {                                              // created OR changed on disk: refresh buffers the editor doesn't own
        const doc = state.docs.get(uri);
        if (!doc?.fromDisk) continue;
        try {
          const text = fs.readFileSync(c.path, 'utf8');
          if (text !== doc.text) {
            doc.version++;
            doc.text = text;
            sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
          }
        } catch {}
      }
    }
    sendNotification(state, 'workspace/didChangeWatchedFiles', payload);
  }
}

/** Edits (usually import path fixes) the language servers want applied before a file / folder is renamed. */
export async function lspWillRenameFiles(oldPath: string, newPath: string): Promise<Record<string, any[]> | undefined> {
  const files = [{ oldUri: filePathToUri(oldPath), newUri: filePathToUri(newPath) }];
  const merged: Record<string, any[]> = {};
  const targets = [...serverMap.values()].filter((s) =>
    s.initialized && s.capabilities?.workspace?.fileOperations?.willRename && isInside(s.workspacePath, oldPath));
  await Promise.all(targets.map(async (state) => {
    const r = await sendRequest(state, 'workspace/willRenameFiles', { files }, 8000);
    const ch = r ? workspaceEditToChanges(r) : undefined;
    if (ch) for (const [u, e] of Object.entries(ch)) (merged[u] ||= []).push(...e);
  }));
  return Object.keys(merged).length ? merged : undefined;
}

/** Re-read every disk-owned buffer (after git pull/checkout/merge/...). */
export function refreshDiskDocs(): void {
  bumpStructure();                                  // git pull / checkout / window focus: anything may have changed
  for (const state of serverMap.values()) {
    if (!state.initialized) continue;
    for (const [uri, doc] of state.docs) {
      if (!doc.fromDisk) continue;
      try {
        const p = uriToFilePath(uri);
        if (!fs.existsSync(p)) {
          sendNotification(state, 'textDocument/didClose', { textDocument: { uri } });
          state.docs.delete(uri);
          state.openedUris.delete(uri);
          continue;
        }
        const text = fs.readFileSync(p, 'utf8');
        if (text !== doc.text) {
          doc.version++;
          doc.text = text;
          sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
        }
      } catch {}
    }
  }
}

/** Tab closed: stop the server from trusting a stale in-memory copy. */
export function closeDocument(filePath: string): void {
  const uri = filePathToUri(filePath);
  for (const state of serverMap.values()) {
    if (!state.docs.has(uri)) continue;
    sendNotification(state, 'textDocument/didClose', { textDocument: { uri } });
    state.docs.delete(uri);
    state.openedUris.delete(uri);
  }
}

/** rust-analyzer / gopls / tsserver run their on-save checks only after textDocument/didSave. */
export function notifyDocumentSaved(filePath: string, text: string): void {
  bumpContent();
  const uri = filePathToUri(filePath);
  let open = false;
  for (const state of serverMap.values()) {
    if (!state.initialized) continue;
    const doc = state.docs.get(uri);
    if (!doc) continue;
    open = true;
    if (doc.text !== text) {
      doc.version++;
      doc.text = text;
      sendNotification(state, 'textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
    }
    sendNotification(state, 'textDocument/didSave', { textDocument: { uri }, text });
  }
  if (!open) notifyWatchedFiles([{ path: filePath, type: 2 }]);   // closed file saved: servers read it from disk
}

export interface LspDocSymbol { name: string; kind: number; line: number; endLine: number; detail?: string; depth: number }

export async function lspDocumentSymbols(
  language: string, filePath: string, code: string, workspacePath: string
): Promise<{ success: boolean; symbols: LspDocSymbol[] }> {
  const empty = { success: false, symbols: [] as LspDocSymbol[] };
  try {
    const root = findProjectRoot(filePath, workspacePath, language);
    const state = await Promise.race([
      getOrSpawnServer(language, root),
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]);
    if (!state) return empty;
    const uri = filePathToUri(filePath);
    syncFile(state, uri, languageIdForLang(language, filePath), code);
    const result = await sendRequest(state, 'textDocument/documentSymbol', { textDocument: { uri } }, 4000);
    if (!Array.isArray(result)) return empty;
    const out: LspDocSymbol[] = [];
    const isMethodOrFunc = (kind: number) => kind === 6 || kind === 9 || kind === 12;
    const isNoisySymbol = (name: string) => {
      const trimmed = name.trim();
      if (!trimmed || trimmed === '<unknown>' || trimmed === '<anonymous>' || trimmed === '<function>') return true;
      if (trimmed.startsWith('"') || trimmed.startsWith("'")) return true;
      if (/\b(?:callback|anonymous)\b/i.test(trimmed)) return true;
      if (/\.(?:forEach|catch|then|map|filter|reduce|find|some|every)\b/i.test(trimmed)) return true;
      return false;
    };

    const walk = (items: any[], depth: number, parentKind?: number) => {
      const sorted = [...items].sort((a, b) => {
        const lineA = a.selectionRange?.start.line ?? a.range?.start.line ?? a.location?.range?.start.line ?? 0;
        const lineB = b.selectionRange?.start.line ?? b.range?.start.line ?? b.location?.range?.start.line ?? 0;
        return lineA - lineB;
      });

      for (const s of sorted) {
        if (!s || typeof s !== 'object') continue;
        const name = (s.name || '').trim();
        if (isNoisySymbol(name)) continue;

        // In IDE structure outline: methods/functions do not expose internal local variables or callbacks
        if (parentKind && isMethodOrFunc(parentKind) && s.kind !== 5 && s.kind !== 11 && s.kind !== 10) {
          continue;
        }

        const range = s.range ?? s.location?.range;
        const line = (s.selectionRange?.start.line ?? range?.start.line ?? 0) + 1;
        const endLine = (range?.end.line ?? 0) + 1;
        out.push({
          name, kind: s.kind, detail: s.detail, depth,
          line, endLine,
        });

        if (Array.isArray(s.children)) {
          if (!isMethodOrFunc(s.kind)) {
            walk(s.children, depth + 1, s.kind);
          } else {
            const innerTypes = s.children.filter((c: any) => c.kind === 5 || c.kind === 11 || c.kind === 10);
            if (innerTypes.length > 0) walk(innerTypes, depth + 1, s.kind);
          }
        }
      }
    };
    walk(result, 0);
    out.sort((a, b) => a.line - b.line);
    return { success: true, symbols: out };
  } catch { return empty; }
}


// ---------------------------------------------------------------------------
// Server lifecycle helpers: workspace switch, settings change, dependency changes
// ---------------------------------------------------------------------------
const stoppedOnPurpose = new WeakSet<ServerState>();

function stopServer(key: string, state: ServerState): void {
  stoppedOnPurpose.add(state);
  try {
    state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', id: state.msgId++, method: 'shutdown', params: null }));
    state.proc.stdin?.write(encodeMessage({ jsonrpc: '2.0', method: 'exit', params: null }));
  } catch {}
  serverMap.delete(key);
  killTree(state.proc);
}

const HEAVY_LANGS = new Set(['java', 'kotlin', 'csharp', 'rust', 'cpp', 'swift', 'dart', 'typescript', 'python', 'go']);
const COLD_START_LANGS = new Set(['java', 'kotlin', 'csharp', 'rust', 'cpp', 'swift', 'dart']);   // 20-45 s boots: sleep 6x later
const MID_LANGS = new Set(['typescript', 'python', 'go', 'php', 'ruby', 'lua']);
for (const s of EXTRA_SERVERS) if (s.heavy) { HEAVY_LANGS.add(s.lang); MID_LANGS.add(s.lang); }
const hibernated = new Set<string>();
const envIdle = process.env.JETIDE_LSP_IDLE_MIN;
let idleMinutes = envIdle !== undefined && envIdle !== '' ? Number(envIdle) || 0 : 10;   // 0 = never
export function setLspIdleMinutes(n: number): void { idleMinutes = n; }

function hibernateIdle(): void {
  if (shuttingDown) return;
  const now = Date.now();
  const heavy = () => [...serverMap].filter(([, s]) => s.initialized && HEAVY_LANGS.has(langKeyOf(s.language)));
  if (idleMinutes > 0) {
    for (const [key, s] of [...serverMap]) {
      if (!s.initialized || s.progressTokens.size > 0) continue;
      const lang = langKeyOf(s.language);
      // a 30 s boot is never paid while a file of that language is open in an editor tab
      if (COLD_START_LANGS.has(lang) && [...s.docs.values()].some((d) => !d.fromDisk)) continue;
      const mult = COLD_START_LANGS.has(lang) ? 6 : MID_LANGS.has(lang) ? 2 : 1;
      if (now - s.lastUsed > idleMinutes * mult * 60_000) { hibernated.add(lang); stopServer(key, s); }
    }
  }
  const maxHeavy = Number(process.env.JETIDE_LSP_MAX_HEAVY) || Math.max(2, Math.min(6, Math.floor(os.totalmem() / 2 ** 30 / 4)));
  const live = heavy().sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  while (live.length > maxHeavy && now - live[0][1].lastUsed > 5 * 60_000) { const [k, s] = live.shift()!; hibernated.add(langKeyOf(s.language)); stopServer(k, s); }
  emitStatus();
}
setInterval(hibernateIdle, 60_000).unref?.();

const isInside = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

let keptWorkspaces: () => string[] = () => [];
/** Other windows' workspaces: their servers must survive when this window opens another project. */
export function setKeptWorkspaces(fn: () => string[]): void { keptWorkspaces = fn; }

export function pruneServersOutside(workspacePath: string): void {
  const keep = [workspacePath, ...keptWorkspaces()].filter(Boolean).map(canonicalFsPath);
  for (const [key, state] of [...serverMap]) {
    if (!keep.some((ws) => isInside(ws, state.workspacePath))) stopServer(key, state);
  }
  emitStatus();
}

/** JDK / interpreter changed in Settings: restart just those servers. */
export function restartLanguageServers(languages: string[], respawn = true): void {
  const wanted = new Set(languages.map((l) => langKeyOf(l)));
  const again: Array<{ language: string; workspacePath: string }> = [];
  for (const [key, state] of [...serverMap]) {
    if (wanted.has(langKeyOf(state.language))) {
      again.push({ language: state.language, workspacePath: state.workspacePath });
      stopServer(key, state);
    }
  }
  resetLspFailures();
  emitStatus();
  // only what was running comes back (JDK / interpreter change); everything else stays on-demand
  if (respawn) for (const r of again) setTimeout(() => { void getOrSpawnServer(r.language, r.workspacePath); }, 300);
}

/** Stops every language server and boots them again. clean=true also wipes JDT.LS' .metadata/config cache. */
export function restartAllLanguageServers(workspacePath: string, clean = false): void {
  if (clean && workspacePath) cleanBoot.add(canonicalFsPath(workspacePath));
  restartLanguageServers(LSP_LANGUAGES.map((l) => l.lang), false);
  if (workspacePath) warmupWorkspace(workspacePath, true);   // explicit "Restart" button: boot everything
}

const WATCHED_MANIFESTS = [
  'package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'tsconfig.json', 'jsconfig.json',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'Cargo.toml', 'Cargo.lock',
  'go.mod', 'go.sum', 'pyproject.toml', 'requirements.txt', 'Pipfile',
];
const manifestStamp = new Map<string, number>();

function venvSitePackages(dir: string): string[] {
  const out: string[] = [];
  for (const v of ['.venv', 'venv', 'env']) {
    const win = path.join(dir, v, 'Lib', 'site-packages');
    if (fs.existsSync(win)) { out.push(win); continue; }
    try {
      for (const e of fs.readdirSync(path.join(dir, v, 'lib'))) {
        if (/^python\d/.test(e)) out.push(path.join(dir, v, 'lib', e, 'site-packages'));
      }
    } catch {}
  }
  return out;
}

function collectManifestChanges(dirs: Iterable<string>): { changes: Array<{ path: string; type: 2 }>; depsChanged: boolean; pyChanged: boolean } {
  const changes: Array<{ path: string; type: 2 }> = [];
  let depsChanged = false;
  let pyChanged = false;
  for (const d of new Set(dirs)) {
    for (const m of WATCHED_MANIFESTS) {
      const p = path.join(d, m);
      let mt = 0;
      try { mt = fs.statSync(p).mtimeMs; } catch { continue; }
      const prev = manifestStamp.get(p);
      manifestStamp.set(p, mt);
      if (prev === undefined || prev === mt) continue;       // first sighting is a baseline, not a change
      changes.push({ path: p, type: 2 });
      if (/^(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(m)) depsChanged = true;
    }
    for (const sp of venvSitePackages(d)) {                  // pip install / uninstall touches this directory
      let mt = 0;
      try { mt = fs.statSync(sp).mtimeMs; } catch { continue; }
      const prev = manifestStamp.get(sp);
      manifestStamp.set(sp, mt);
      if (prev !== undefined && prev !== mt) pyChanged = true;
    }
  }
  return { changes, depsChanged, pyChanged };
}

/**
 * A terminal command / git operation finished: servers cannot see node_modules, lockfiles or
 * `git pull` results on their own, so tell them (this is what makes new packages & types get detected).
 */
export function notifyWorkspaceChanged(workspacePath: string): void {
  refreshDiskDocs();
  const dirs = [path.resolve(workspacePath), ...[...serverMap.values()].map((s) => s.workspacePath)];
  const { changes, depsChanged, pyChanged } = collectManifestChanges(dirs);
  if (changes.length) notifyWatchedFiles(changes);
  const stale = [...(depsChanged ? ['typescript'] : []), ...(pyChanged ? ['python'] : [])];
  if (stale.length) {                                       // tsserver / pyright cache failed import resolution: restart is the reliable fix
    restartLanguageServers(stale);
    warmupWorkspace(workspacePath);
  }
}

/** Asks JDT.LS (java-debug plugin) for a debug session + the launch details for the main class in `filePath`. */
export async function javaDebugLaunchInfo(workspacePath: string, filePath: string): Promise<{
  port: number; mainClass: string; projectName: string; classPaths: string[]; modulePaths: string[];
}> {
  const root = findProjectRoot(filePath, workspacePath, 'java');
  const state = await getServerWithin('java', root, 60000);
  if (!state?.initialized) throw new Error('The Java language server is not running yet - see Settings > Language Servers.');
  if (!state.ready) throw new Error('The Java project is still importing - try again in a moment.');
  const exec = (command: string, args: any[]) =>
    sendRequest(state, 'workspace/executeCommand', { command, arguments: args }, 30000);

  const mains: any[] | null = await exec('vscode.java.resolveMainClass', [filePathToUri(root)]);
  if (!Array.isArray(mains)) {
    throw new Error('Java debug support is not loaded in the language server yet. Settings > Language Servers > Restart, then try again.');
  }
  const here = fsKey(filePath);
  const main = mains.find((m) => m.filePath && fsKey(m.filePath) === here) || (mains.length === 1 ? mains[0] : null);
  if (!main) throw new Error('No main method found in this file.');
  const cp = await exec('vscode.java.resolveClasspath', [main.mainClass, main.projectName]);
  const port = await exec('vscode.java.startDebugSession', []);
  if (typeof port !== 'number') throw new Error('Could not start the Java debug session.');
  return {
    port, mainClass: main.mainClass, projectName: main.projectName || '',
    modulePaths: cp?.[0] || [], classPaths: cp?.[1] || [],
  };
}

const LSP_SYMBOL_KINDS: Record<number, string> = {
  1: 'file',
  2: 'module',
  3: 'namespace',
  4: 'package',
  5: 'class',
  6: 'method',
  7: 'property',
  8: 'field',
  9: 'constructor',
  10: 'enum',
  11: 'interface',
  12: 'function',
  13: 'variable',
  14: 'constant',
  15: 'string',
  16: 'number',
  17: 'boolean',
  18: 'array',
  19: 'object',
  20: 'key',
  21: 'null',
  22: 'enum-member',
  23: 'struct',
  24: 'event',
  25: 'operator',
  26: 'type',
};

export interface LspWorkspaceSymbolItem {
  name: string;
  kind: string;
  filePath: string;
  line: number;
  column: number;
}

/** Queries all running/initialized language servers for workspace symbols matching query. */
export async function lspWorkspaceSymbols(
  workspacePath: string,
  query: string
): Promise<LspWorkspaceSymbolItem[]> {
  const ws = canonicalFsPath(workspacePath);
  const activeServers = [...serverMap.values()].filter(
    (s) => s.initialized && (isInside(ws, s.workspacePath) || isInside(s.workspacePath, ws))
  );
  if (!activeServers.length || !query) return [];

  const results: LspWorkspaceSymbolItem[] = [];
  const tasks = activeServers.map(async (state) => {
    try {
      const resp = await sendRequest(state, 'workspace/symbol', { query }, 3000);
      if (!resp || !Array.isArray(resp)) return;
      for (const item of resp) {
        if (!item || !item.name) continue;
        const loc = item.location;
        const uri = loc?.uri || item.uri;
        if (!uri) continue;
        const filePath = uriToFilePath(uri);
        if (!filePath || filePath.startsWith('jdt://')) continue;
        const range = loc?.range || item.range;
        const line = (range?.start?.line ?? 0) + 1;
        const column = (range?.start?.character ?? 0) + 1;
        const kind = typeof item.kind === 'number'
          ? (LSP_SYMBOL_KINDS[item.kind] || 'symbol')
          : (typeof item.kind === 'string' ? item.kind.toLowerCase() : 'symbol');
        results.push({
          name: item.name,
          kind,
          filePath,
          line,
          column,
        });
      }
    } catch {}
  });

  await Promise.allSettled(tasks);
  return results;
}

const GENERIC_LSP_METHODS = new Set([
  'textDocument/implementation',
  'textDocument/typeDefinition',
  'textDocument/documentHighlight',
  'textDocument/foldingRange',
  'textDocument/selectionRange',
  'textDocument/documentLink',
  'textDocument/inlayHint',
]);

/** LSP method -> the ServerCapabilities key the server must advertise before we may send it. */
const METHOD_CAPABILITY: Record<string, string> = {
  'textDocument/implementation': 'implementationProvider',
  'textDocument/typeDefinition': 'typeDefinitionProvider',
  'textDocument/documentHighlight': 'documentHighlightProvider',
  'textDocument/foldingRange': 'foldingRangeProvider',
  'textDocument/selectionRange': 'selectionRangeProvider',
  'textDocument/documentLink': 'documentLinkProvider',
  'textDocument/inlayHint': 'inlayHintProvider',
};
export class LspUnsupportedError extends Error {
  constructor(m: string) { super(m); this.name = 'LspUnsupportedError'; }
}

export async function lspRequest(
  method: string,
  params: any,
  language: string,
  filePath: string,
  workspacePath: string,
  timeoutMs = 5000,
  code?: string
): Promise<any> {
  if (!GENERIC_LSP_METHODS.has(method)) throw new Error(`Unsupported generic LSP method: ${method}`);
  // only real files on disk have a server-side document (diff-editor "inmemory://" models map to \\model\N)
  if (!filePath || !path.isAbsolute(filePath) || /^[\\/]{2}/.test(filePath) || !fs.existsSync(filePath)) return null;
  const root = findProjectRoot(filePath, workspacePath, language);
  const s = serverMap.get(getServerKey(language, root));     // background requests never START a server (completion / hover / warm-up do)
  if (!s || !s.initialized) return null;
  const cap = METHOD_CAPABILITY[method];
  if (s.brokenMethods?.has(method) || (cap && s.capabilities && !s.capabilities[cap])) {
    throw new LspUnsupportedError(`${method} is not supported by this server`);
  }
  // the server opened the document under THIS uri; Monaco's model.uri.toString() encodes the drive letter differently
  const uri = filePathToUri(filePath);
  if (typeof code === 'string') syncFile(s, uri, languageIdForLang(language, filePath), code);
  else if (!s.docs.has(uri)) return null;
  const fixed = params && typeof params === 'object' && params.textDocument
    ? { ...params, textDocument: { ...params.textDocument, uri } }
    : params;
  return sendRequest(s, method, fixed, timeoutMs);
}