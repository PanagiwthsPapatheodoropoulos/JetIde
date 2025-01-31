import { exec, execFile, spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { bootCompletions } from './lang/bootCompletions';
import {
  resolveSymbolDefinition,
  resolveSymbolHover,
  searchWorkspaceFiles,
  listFilesAsync,
  indexWorkspaceSymbols
} from './languageDefinitionEngine';
import { indexWorkspaceAllSymbols } from './languageCompletionEngine';
import {
  lspCompletion,
  lspHover,
  lspDefinition,
  lspSignature,
  lspCodeAction,
  lspCodeActionResolve,
  lspFormat,
  lspRename,
  lspReferences,
  lspResolveItem,
  cachedDocText,
  lspTailwindCompletions,
  syncDocument,
  getFileDiagnostics,
  onDiagnosticsChange,
  getLspServersStatus,
  shutdownAllServers,
  findProjectRoot,
  warmupLspServer,
  cancelDocumentCompletion,
  isLspReady,
  getCachedDiagnosticsSnapshot,
  onLspStatusChange,
  lspDocumentSymbols,
  warmupWorkspace,
  notifyWatchedFiles,
  notifyDocumentSaved,
  isLspStarting,
  projectUsesTailwind,
  resetLspFailures,
  closeDocument,
  refreshDiskDocs,
  type LspCompletionResult,
  notifyWorkspaceChanged,
  restartLanguageServers,
  restartAllLanguageServers,
  lspWorkspaceSymbols,
  setLspIdleMinutes,
  lspTailwindColors,
  lspSemanticTokens,
  SEMANTIC_LEGEND,
  lspRequest,
  setKeptWorkspaces,
  pruneServersOutside,
  lspWillRenameFiles,
  lspTriggerCharacters,
  routeLanguage,
  lspEditorLanguages,
  lspLanguageAliases,
  lspCustomLanguages,
  pruneStaleJdtlsData,
  noteLanguage,
} from './lspManager';
import { fuzzyScore } from './fuzzy';
import { killProcessTree, revealInFileManager, pickPath, detectShells, spawnShell, resolveDesktopDir, openExternal, trashPath } from './platform';
import { resolveOnPathSync, resolveOnPathAsync, invalidateJavaRuntimeCache, detectPythonInterpreter, storedPythonFor, findProjectVenvPython } from './lspBootstrap';
export { shutdownAllServers };
import { resetJdkInfoCache, jdkImportCandidates, isJdkLangClass } from './libraryClassResolver';
import { fileURLToPath } from 'url';
import { setupPtySession, ptyAvailable } from './ptyManager';
import { attachDebugClient } from './debugManager';
import { listThemes, installThemeFromUrl, installThemeFromJson, installThemeFromOpenVsx, searchOpenVsx, removeTheme, stripJsonc } from './themeManager';
import { handleDevRequest } from './devTools';
import { handleExtRequest } from './extensions';
import { ALWAYS_HIDDEN, HEAVY_DIRS, BINARY_EXT, setUserExcludes, isExcludedPath, isExcludedDir } from './excludes';
import { SESSION_TOKEN, STRICT_TOKEN, tokenOk } from './auth';
import { openedFiles, readAllowed, normPathKey, allowRead } from './trustStore';
import { recordSnapshot, snapshotExisting, listSnapshots, readSnapshot, ensureBaseline } from './localHistory';
import { logLine, notice, onNotice, LOG_FILE } from './crashLog';
import { watchRoot, watchDirectory, onWorkspaceChange, noteOwnWrite } from './workspaceWatch';
import { AsyncLocalStorage } from 'async_hooks';
import type { AddressInfo } from 'net';
import { askpassFiles, ASKPASS_SECRET, secretOk, askClient, answerPrompt } from './gitAuth';
import { readTextFile, decodeBuffer, encodeText, atomicWrite } from './fileIO';
import { regexIsSafe } from './safeRegex';
import { importCandidates, tsGlobalNames, typesExportNames, pythonFactsFor } from './symbolSources';
import { applyStoreChanges, getStoreValues, getStoreStamps } from './settingsStore';
import { saveJournal, listJournal, clearJournal } from './recovery';
import { BoundedMap } from './boundedMap';
import { resolveSpawn } from './spawnUtil';
import { connectSsh, parseRemoteTarget } from './remote';
import { upDevContainer, downDevContainer, devContainerStatus, execInContainer } from './devcontainer';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const defaultDesktopDir = resolveDesktopDir();

interface FileNode {
  id: string;
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
  extension?: string;
  javaKind?: string;
  children?: FileNode[];
}

const javaKindCache = new BoundedMap<string, { m: number; k: string }>(20000);
/** class | interface | enum | record | annotation, read from the file itself (cached by mtime). */
async function javaKindOf(fullPath: string): Promise<string | undefined> {
  try {
    const st = await fs.promises.stat(fullPath);
    const hit = javaKindCache.get(fullPath);
    if (hit && hit.m === st.mtimeMs) return hit.k || undefined;
    const fh = await fs.promises.open(fullPath, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(Math.min(st.size, 16384));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      text = buf.toString('utf8', 0, bytesRead);
    } finally { await fh.close(); }
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const base = path.basename(fullPath, '.java').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`\\b(@interface|interface|enum|record|class)\\s+${base}\\b`).exec(code);
    const k = m ? (m[1] === '@interface' ? 'annotation' : m[1]) : '';
    javaKindCache.set(fullPath, { m: st.mtimeMs, k });
    return k || undefined;
  } catch { return undefined; }
}

const arityCache = new BoundedMap<string, number>(2000);

let activeRunProcess: ChildProcess | null = null;   // the most recently started process (receives console stdin)
const runProcs = new Set<ChildProcess>();           // every running process (a compound run starts several)
let runStartTime = 0;
let runSeq = 0;

const userSettings: { gitPath?: string; pythonPath?: string; javaPath?: string } = {};
let activeWorkspace = '';
let settingsSeen = false;
const warmedFromStatus = new Set<string>();

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
// only the IDE's own web UI / backend ports may call the API (JETIDE_ALLOWED_PORTS="3000,8080" adds more)
const ALLOWED_PORTS = new Set([
  String(Number(process.env.JETIDE_WEB_PORT) || 5173),
  String(Number(process.env.JETIDE_PORT) || 5174),
  ...String(process.env.JETIDE_ALLOWED_PORTS || '').split(',').map((s) => s.trim()).filter(Boolean),
]);

/** Home, Desktop or a drive root: never recursively scan / search / delete these. */
const isBroadRoot = (p: string): boolean => {
  try {
    const n = path.resolve(p).toLowerCase();
    return n === os.homedir().toLowerCase() || n === defaultDesktopDir.toLowerCase() || n === path.parse(n).root.toLowerCase();
  } catch { return true; }
};

// Remember the last project so the language servers start with the BACKEND, before the browser even loads.
const LAST_WS_FILE = path.join(os.homedir(), '.jetide', 'last-workspace.txt');
function rememberWorkspace(p: string) {
  try { fs.mkdirSync(path.dirname(LAST_WS_FILE), { recursive: true }); fs.writeFileSync(LAST_WS_FILE, p); } catch {}
}
export function bootWarmup(): void {
  setTimeout(() => pruneStaleJdtlsData(), 60_000).unref?.();
  try {
    const p = fs.readFileSync(LAST_WS_FILE, 'utf8').trim();
    if (p && fs.existsSync(p) && !isBroadRoot(p)) { activeWorkspace = p; knownWorkspaces.add(path.resolve(p)); warmupWorkspace(p, true); }
  } catch {}
  for (const r of loadRecent()) { try { if (fs.existsSync(r) && !isBroadRoot(r)) knownWorkspaces.add(path.resolve(r)); } catch {} }
}

const fileListCache = new BoundedMap<string, { t: number; files: string[] }>(20);
const findRows = new BoundedMap<string, { src: string[]; items: Array<{ name: string; nameL: string; path: string; pathL: string }> }>(6);
const excludePatched = new Set<string>();

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}
const exists = (p: string) => fs.promises.access(p).then(() => true, () => false);
const isDirAsync = (p: string) => fs.promises.stat(p).then((s) => s.isDirectory(), () => false);

/** Async writes to the same path are chained, so two overlapping autosaves can never interleave and corrupt the file. */
const writeQueues = new Map<string, Promise<void>>();
/** Without `opts` the file keeps the encoding / BOM it has on disk (git conflict resolve, history restore, diff hunks...). */
function writeFileSerial(p: string, content: string, opts: { encoding?: string; bom?: boolean } = {}): Promise<void> {
  const prev = writeQueues.get(p) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    let enc = opts.encoding, bom = opts.bom;
    if (enc === undefined) {
      const cur = await readTextFile(p);
      if (cur) { enc = cur.encoding; bom = cur.bom; }
    }
    const data = encodeText(content, enc || 'utf8', !!bom);
    noteOwnWrite(p);
    await atomicWrite(p, data);
    noteOwnWrite(p);
  });
  writeQueues.set(p, next);
  next.then(() => {}, () => {}).then(() => { if (writeQueues.get(p) === next) writeQueues.delete(p); });
  return next;
}

/** Rejects DNS-rebinding (bad Host) and cross-site calls (non-loopback Origin).
 *  Packaged Electron (file:// => Origin "null") must opt in: set JETIDE_ALLOW_NULL_ORIGIN=1 from main.ts. */
export function isTrustedRequest(req: http.IncomingMessage): boolean {
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!LOOPBACK.has(host)) return false;
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;   // img/link/form triggered GETs carry no Origin but do carry this
  const origin = req.headers.origin;
  if (!origin) return true;                      // same-origin / non-browser clients
  if (origin === 'null' || origin === 'file://') return process.env.JETIDE_ALLOW_NULL_ORIGIN === '1';
  try {
    const u = new URL(origin);
    if (!LOOPBACK.has(u.hostname.toLowerCase())) return false;
    return ALLOWED_PORTS.has(u.port || (u.protocol === 'https:' ? '443' : '80'));
  } catch { return false; }
}

const SAFE_REF = /^(?!-)[\w.\/@^~{}+-]+$/;
export function assertRef(ref: unknown): string {
  if (typeof ref !== 'string' || !SAFE_REF.test(ref)) throw new Error(`Invalid git ref: ${String(ref)}`);
  return ref;
}

// ---- path trust: what the mutating endpoints may touch ----
const RECENT_FILE = path.join(os.homedir(), '.jetide', 'recent-workspaces.json');
let lastRecent = '';
function loadRecent(): string[] {
  try { const v = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8')); return Array.isArray(v) ? v.filter((p) => typeof p === 'string') : []; } catch { return []; }
}
function pushRecent(p: string): void {
  try {
    const abs = path.resolve(p);
    if (lastRecent === abs) return;                       // the tree refreshes constantly: write only on change
    lastRecent = abs;
    const next = [abs, ...loadRecent().filter((x) => normPathKey(x) !== normPathKey(abs))].slice(0, 30);
    fs.mkdirSync(path.dirname(RECENT_FILE), { recursive: true });
    fs.writeFileSync(RECENT_FILE, JSON.stringify(next));
  } catch {}
}
const knownWorkspaces = new Set<string>();
const grantedPaths = new Set<string>();

function trustedRoots(): string[] {
  const extra = String(process.env.JETIDE_PROJECT_ROOTS || '').split(path.delimiter).filter(Boolean);
  return [...knownWorkspaces, ...grantedPaths, ...extra, path.join(os.homedir(), '.jetide')];
}
function assertTrusted(p: unknown, what: string): string {
  if (typeof p !== 'string' || !p) throw Object.assign(new Error(`Cannot ${what}: path required`), { status: 400 });
  const abs = path.resolve(p);
  if (!trustedRoots().some((r) => insidePath(r, abs))) {
    throw Object.assign(new Error(`Refusing to ${what} outside your project folders: ${abs}`), { status: 403 });
  }
  return abs;
}
const LIB_PATH_RE = /(?:^|[\\/])(node_modules|site-packages|dist-packages|\.jetide[\\/]libraries|\.cargo[\\/]registry|go[\\/]pkg[\\/]mod)(?:[\\/]|$)/i;

/** Saving: project files, or a file the user opened in the editor (Ctrl+O). */
function assertWritable(p: string): string {
  const abs = path.resolve(p);
  return openedFiles.has(normPathKey(abs)) ? abs : assertTrusted(abs, 'write');
}

function assertReadable(p: string): string {
  const abs = path.resolve(p);
  if (openedFiles.has(normPathKey(abs)) || readAllowed(abs) || LIB_PATH_RE.test(abs)) return abs;
  return assertTrusted(abs, 'read');
}

const fileUriToPath = (u: string): string => {
  try { if (u.startsWith('file://')) return fileURLToPath(u); } catch {}
  return u;
};

const allowUris = (uris: unknown) => {
  if (typeof uris === 'string') allowRead(fileUriToPath(uris));
  else if (Array.isArray(uris)) for (const u of uris) allowUris(u);
  else if (uris && typeof uris === 'object') {
    const o = uris as Record<string, any>;
    if (o.uri) allowUris(o.uri);
    if (o.targetUri) allowUris(o.targetUri);
    if (o.location?.uri) allowUris(o.location.uri);
    if (o.filePath) allowRead(o.filePath);
  }
};

async function moveToTrash(targetPath: string): Promise<void> {
  if (await trashPath(targetPath)) return;
  const trashDir = path.join(os.homedir(), '.jetide', 'trash');
  fs.mkdirSync(trashDir, { recursive: true });
  // copy+delete across drives; if even that fails the error surfaces and NOTHING is deleted
  moveSync(targetPath, path.join(trashDir, `${Date.now()}_${path.basename(targetPath)}`));
}

/** A repo root is trusted when it is inside a trusted folder OR is the git root of one (workspace = a sub-folder of a repo). */
function assertTrustedRepo(p: string, what: string): string {
  try { return assertTrusted(p, what); } catch (e) {
    const abs = path.resolve(p);
    for (const r of trustedRoots()) { const g = findGitRoot(r); if (g && isSameFile(g, abs)) return abs; }
    throw e;
  }
}

const SAFE_REMOTE = /^[A-Za-z0-9_][\w.-]*$/;
export function assertRemote(n: unknown): string {
  if (typeof n !== 'string' || !SAFE_REMOTE.test(n)) throw new Error(`Invalid remote name: ${String(n)}`);
  return n;
}
export function assertRepoUrl(u: unknown): string {
  if (typeof u !== 'string' || u.startsWith('-') || !/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(u)) throw new Error('Unsupported repository URL');
  return u;
}

// ---- workspace file watcher & diagnostics clients ----
const diagClients = new Set<WebSocket>();

/** Sends one message to every connected window; returns how many got it. */
function broadcastDiag(msg: object): number {
  const s = JSON.stringify(msg);
  let n = 0;
  for (const c of diagClients) if (c.readyState === WebSocket.OPEN) { c.send(s); n++; }
  return n;
}

/** The request's git operation id (X-JetIDE-Op), visible to runGitResult without threading it through every handler. */
const opStore = new AsyncLocalStorage<{ op: string }>();
const activeGitOps = new Map<string, { child: ChildProcess; cancelled: boolean }>();
let backendPort = 0;
/** These git routes work without a repository (they are called by the askpass helper / the prompt dialog). */
const GIT_NO_REPO = new Set(['/api/git/clone', '/api/git/askpass', '/api/git/prompt-answer', '/api/git/cancel']);

const windowWs = new Map<string, { ws: string; t: number }>();
export function registerWindow(winId: string, ws: string) {
  if (!winId) return;
  windowWs.set(winId, { ws: ws ? path.resolve(ws) : '', t: Date.now() });
}
setKeptWorkspaces(() => {
  const cutoff = Date.now() - 180_000;     // hidden windows are throttled to ~1 timer tick per minute
  for (const [id, w] of windowWs.entries()) {
    if (w.t < cutoff) windowWs.delete(id);
  }
  return [...new Set(Array.from(windowWs.values()).map((v) => v.ws).filter(Boolean))];
});

export function setupBackend(server: http.Server) {
  if ((server as any).__jetide_backend_initialized) {
    return;
  }
  (server as any).__jetide_backend_initialized = true;
  const noteListening = () => { const a = server.address(); if (a && typeof a === 'object') backendPort = (a as AddressInfo).port; };
  server.on('listening', noteListening);
  noteListening();

  onWorkspaceChange((changes, { repo }) => {
    notifyWatchedFiles(changes);
    const payload = JSON.stringify({ type: 'fs-change', changes, repo });
    for (const c of diagClients) if (c.readyState === WebSocket.OPEN) c.send(payload);
  });

  onNotice((n) => {
    const payload = JSON.stringify({ type: 'notice', notice: n });
    for (const c of diagClients) if (c.readyState === WebSocket.OPEN) c.send(payload);
  });

  process.on('exit', () => {
    shutdownAllServers();
    for (const p of runProcs) killProcessTree(p.pid);
    for (const entry of activeGitOps.values()) if (entry.child?.pid) killProcessTree(entry.child.pid);
  });
  process.on('SIGINT', () => { shutdownAllServers(); process.exit(); });
  process.on('SIGTERM', () => { shutdownAllServers(); process.exit(); });

  // Setup WebSocket for Terminal & Runner
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });

  server.on('upgrade', (request, socket, head) => {
    try {
      const url = new URL(request.url || '', `http://${request.headers.host}`);
      const known = ['/ws/terminal', '/ws/runner', '/ws/lsp-diagnostics', '/ws/pty', '/ws/debug'].includes(url.pathname);
      if (!known || !isTrustedRequest(request) || !tokenOk(url.searchParams.get('token'))) {
        // answer instead of hanging up: the dev proxy then reports a clean 401, not "socket hang up"
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
