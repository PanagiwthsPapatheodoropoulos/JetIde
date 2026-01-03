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
