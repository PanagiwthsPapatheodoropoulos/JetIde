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
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket, request: http.IncomingMessage) => {
    const url = new URL(request.url || '', `http://${request.headers.host}`);
    
    if (url.pathname === '/ws/terminal') {
      const cwdParam = url.searchParams.get('cwd');
      const shellParam = url.searchParams.get('shell') || '';
      setupTerminalSession(ws, cwdParam || undefined, shellParam);
    } else if (url.pathname === '/ws/runner') {
      setupRunnerSession(ws);
    } else if (url.pathname === '/ws/pty') {
      void setupPtySession(
        ws,
        url.searchParams.get('cwd') || undefined,
        url.searchParams.get('shell') || '',
        Number(url.searchParams.get('cols')) || 80,
        Number(url.searchParams.get('rows')) || 24
      );
    } else if (url.pathname === '/ws/debug') {
      attachDebugClient(ws);
    } else if (url.pathname === '/ws/lsp-diagnostics') {
      ws.on('error', () => {});
      diagClients.add(ws);
      for (const snap of getCachedDiagnosticsSnapshot()) {
        ws.send(JSON.stringify({ type: 'diagnostics', ...snap }));
      }
      ws.send(JSON.stringify({ type: 'lsp-status', servers: getLspServersStatus(activeWorkspace || process.cwd()) }));
      const offDiag = onDiagnosticsChange((uri, filePath, diagnostics) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'diagnostics', uri, filePath, diagnostics }));
        }
      });
      let statusTimer: NodeJS.Timeout | null = null;
      const offStatus = onLspStatusChange(() => {
        if (statusTimer) return;                       // coalesce bursts of progress events
        statusTimer = setTimeout(() => {
          statusTimer = null;
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'lsp-status', servers: getLspServersStatus(activeWorkspace || process.cwd()) }));
        }, 250);
      });
      ws.on('close', () => { diagClients.delete(ws); offDiag(); offStatus(); if (statusTimer) clearTimeout(statusTimer); });
    }
  });
}

function setupTerminalSession(ws: WebSocket, clientCwd?: string, clientShell?: string) {
  ws.on('error', () => {});
  let currentCwd = clientCwd && fs.existsSync(clientCwd) ? clientCwd : (fs.existsSync(defaultDesktopDir) ? defaultDesktopDir : process.cwd());
  const selectedShell = (clientShell || detectShells()[0]?.id || 'sh').toLowerCase();
  let activeProc: ChildProcess | null = null;

  // Send initial session state to terminal
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'init', cwd: currentCwd, shell: selectedShell }));
  }

  ws.on('message', (msg: string | Buffer) => {
    try {
      const parsed = JSON.parse(msg.toString());

      if (parsed.type === 'init') {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'init', cwd: currentCwd, shell: selectedShell }));
        }
      } else if (parsed.type === 'exec') {
        const rawCmd = (parsed.command || '').trim();
        if (parsed.cwd && fs.existsSync(parsed.cwd)) {
          currentCwd = parsed.cwd;
        }

        if (!rawCmd) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'exit', code: 0, cwd: currentCwd }));
          }
          return;
        }

        // Handle internal cd / Set-Location
        const hasOperators = /&&|\|\||[;|<>&]/.test(rawCmd);
        const cdMatch = hasOperators ? null : rawCmd.match(/^(?:cd|chdir|Set-Location)(?:\s+(?:\/d\s+)?(.*))?$/i);
        if (cdMatch) {
          let target = (cdMatch[1] || '~').replace(/^["']|["']$/g, '').trim();
          if (target === '~') target = os.homedir();
          if (/^\/[a-zA-Z]\//.test(target)) {
            target = target.charAt(1) + ':' + target.substring(2);
          }
          const resolved = path.isAbsolute(target) ? target : path.resolve(currentCwd, target);
          if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
            currentCwd = resolved;
            ws.send(JSON.stringify({ type: 'exit', code: 0, cwd: currentCwd }));
          } else {
            ws.send(JSON.stringify({
              type: 'stderr',
              data: `Cannot find path '${resolved}' because it does not exist.\r\n`
            }));
            ws.send(JSON.stringify({ type: 'exit', code: 1, cwd: currentCwd }));
          }
          return;
        }

        // Handle internal cls / clear
        if (rawCmd.toLowerCase() === 'cls' || rawCmd.toLowerCase() === 'clear') {
          ws.send(JSON.stringify({ type: 'clear' }));
          ws.send(JSON.stringify({ type: 'exit', code: 0, cwd: currentCwd }));
          return;
        }

        // Terminate any previous hanging process for this session
        if (activeProc && activeProc.pid) {
          killProcessTree(activeProc.pid);
          activeProc = null;
        }

        // Execute command via chosen shell
        const proc: ChildProcess = spawnShell(selectedShell, rawCmd, currentCwd);
        activeProc = proc;
        proc.stdin?.on('error', () => {});
        proc.stdout?.setEncoding('utf8');
        proc.stderr?.setEncoding('utf8');

        proc.stdout?.on('data', (data) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'stdout', data: String(data) }));
          }
        });

        proc.stderr?.on('data', (data) => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'stderr', data: String(data) }));
          }
        });

        proc.on('close', (code) => {
          activeProc = null;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'exit', code: code ?? 0, cwd: currentCwd }));
          }
        });
      } else if (parsed.type === 'stdin') {
        if (activeProc && activeProc.stdin) {
          activeProc.stdin.write(parsed.data);
        }
      } else if (parsed.type === 'interrupt') {
        if (activeProc && activeProc.pid) {
          killProcessTree(activeProc.pid);
        }
      } else if (parsed.type === 'complete') {
        const baseCwd = parsed.cwd && fs.existsSync(parsed.cwd) ? parsed.cwd : currentCwd;
        const raw = String(parsed.prefix || '').replace(/^["']/, '');
        const lastSep = Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\'));
        const dirPart = lastSep >= 0 ? raw.slice(0, lastSep + 1) : '';
        const namePart = raw.slice(lastSep + 1).toLowerCase();
        const sep = dirPart.includes('\\') ? '\\' : dirPart.includes('/') ? '/' : path.sep;
        try {
          const dir = path.resolve(baseCwd, dirPart.replace(/^~(?=[\\/]|$)/, os.homedir()) || '.');
          const matches = fs.readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.name.toLowerCase().startsWith(namePart))
            .map((e) => {
              const full = dirPart + e.name + (e.isDirectory() ? sep : '');
              return /\s/.test(full) ? `"${full}"` : full;
            });
          ws.send(JSON.stringify({ type: 'complete', matches }));
        } catch {}
      }
    } catch (e) {
      console.error('Terminal session error', e);
    }
  });

  ws.on('close', () => {
    if (activeProc && activeProc.pid) {
      killProcessTree(activeProc.pid);
      activeProc = null;
    }
  });
}

const runnerClients = new Set<WebSocket>();

function setupRunnerSession(ws: WebSocket) {
  ws.on('error', () => {});
  runnerClients.add(ws);
  ws.on('close', () => runnerClients.delete(ws));
  try { ws.send(JSON.stringify({ type: 'state', running: runProcs.size > 0 })); } catch {}
}

function broadcastRunOutput(type: 'stdout' | 'stderr' | 'exit' | 'start', data?: any) {
  const payload = JSON.stringify({ type, ...data });
  for (const c of runnerClients) if (c.readyState === WebSocket.OPEN) c.send(payload);
}

// REST API Request Dispatcher
export function handleApiRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const op = String(req.headers['x-jetide-op'] || '').slice(0, 40).replace(/[^\w-]/g, '');
  return opStore.run({ op }, () => handleApiRequestInner(req, res));
}

async function handleApiRequestInner(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || '', `http://${req.headers.host}`);
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    return false;
  }

  res.setHeader('Content-Type', 'application/json');
  if (!isTrustedRequest(req)) {
    res.writeHead(403);
    res.end(JSON.stringify({ success: false, error: 'Forbidden origin' }));
    return true;
  }
  if (req.headers.origin) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin as string);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-JetIDE-Token, X-JetIDE-Window, X-JetIDE-Op');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return true;
  }

  const winId = req.headers['x-jetide-window'] as string | undefined;
  if (winId) {
    const w = windowWs.get(winId);
    if (w) w.t = Date.now();
  }

  // /api/git/askpass is called by the git helper process: it proves itself with ASKPASS_SECRET instead of the session token
  // packaged Electron (strict): /api/session also needs the secret Electron injects, so another local user's `curl` gets a 401
  const TOKEN_EXEMPT = new Set(['/api/health', ...(STRICT_TOKEN ? [] : ['/api/session']), '/api/fs/raw', '/api/ext/file', '/api/git/askpass']);
  const token = req.headers['x-jetide-token'] ?? url.searchParams.get('token');
  if (!TOKEN_EXEMPT.has(pathname) && !tokenOk(token)) {
    res.writeHead(401);
    res.end(JSON.stringify({ success: false, error: 'Unauthorized: missing or invalid session token' }));
    return true;
  }

  let bodyPromise: Promise<any> | null = null;
  const getBody = (): Promise<any> => (bodyPromise ??= readBody());
  const readBody = async (): Promise<any> => {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const MAX_BODY_BYTES = 32 * 1024 * 1024;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(new Error('Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf-8');   // decode once: multi-byte chars can't be split
          const parsed = JSON.parse(text || '{}');
          if (pathname.startsWith('/api/lsp/') && parsed && typeof parsed.language === 'string' && typeof parsed.filePath === 'string') {
            parsed.language = routeLanguage(parsed.language, parsed.filePath, String(parsed.workspacePath || activeWorkspace));   // Angular templates -> Angular server
          }
          if (pathname.startsWith('/api/lsp/') && parsed && parsed.code === undefined && parsed.noCode) {
            const cached = cachedDocText(String(parsed.language || ''), String(parsed.filePath || ''), String(parsed.workspacePath || activeWorkspace));
            if (cached === undefined) { reject(Object.assign(new Error('Document not synced'), { status: 409, needCode: true })); return; }
            parsed.code = cached;
          }
          resolve(parsed);
        } catch (e) {
          // Malformed JSON must not silently become `{}` — that produces
          // cryptic downstream crashes (undefined code/language). Surface it.
          reject(new Error(`Invalid JSON request body: ${(e as Error).message}`));
        }
      });
      req.on('error', reject);
    });
  };

  try {
    if (pathname === '/api/health') {
      res.writeHead(200);
      res.end('{"success":true}');
      return true;
    }

    if (pathname === '/api/session') {
      const b = req.method === 'POST' ? await getBody() : {};
      const wId = String(b.windowId || req.headers['x-jetide-window'] || '');
      const ws = typeof b.workspace === 'string' ? b.workspace : (url.searchParams.get('workspace') || '');
      if (wId) registerWindow(wId, ws);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, token: SESSION_TOKEN }));
      return true;
    }

    if (pathname === '/api/store') {
      if (req.method === 'POST') {
        const b = await getBody();
        await applyStoreChanges(b.set, b.remove, b.times);
        res.writeHead(200); res.end('{"success":true}');
      } else {
        res.writeHead(200); res.end(JSON.stringify({ success: true, values: getStoreValues(), stamps: getStoreStamps() }));
      }
      return true;
    }

    if (pathname === '/api/recovery/save') {
      const b = await getBody();
      const ws = assertTrusted(b.workspace, 'keep recovery data for');
      const incoming: any[] = Array.isArray(b.files) ? b.files : [];
      const files = incoming
        .filter((f) => typeof f?.path === 'string' && typeof f?.content === 'string')
        .filter((f) => { try { assertWritable(f.path); return true; } catch { return false; } });
      if (incoming.length && !files.length) { res.writeHead(200); res.end('{"success":false}'); return true; }   // a rejected batch must never wipe the journal
      await saveJournal(ws, files);
      res.writeHead(200); res.end('{"success":true}');
      return true;
    }
    if (pathname === '/api/recovery/list') {
      const ws = assertTrusted(url.searchParams.get('path'), 'read recovery data for');
      res.writeHead(200); res.end(JSON.stringify({ success: true, items: await listJournal(ws) }));
      return true;
    }
    if (pathname === '/api/recovery/clear') {
      const b = await getBody();
      await clearJournal(assertTrusted(b.workspace, 'clear recovery data for'));
      res.writeHead(200); res.end('{"success":true}');
      return true;
    }

    // ONE language list for the whole app: the client adopts it (and caches it for offline starts)
    if (pathname === '/api/lsp/languages') {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, languages: lspEditorLanguages(), aliases: lspLanguageAliases(), custom: lspCustomLanguages() }));
      return true;
    }

    // renderer errors end up in the same log file as backend crashes
    if (pathname === '/api/log') {
      const b = await getBody();
      logLine(b.level === 'warn' ? 'warn' : 'error', `[renderer] ${String(b.message).slice(0, 500)}`, b.stack ? String(b.stack).slice(0, 4000) : undefined);
      res.writeHead(200); res.end('{"success":true}');
      return true;
    }

    // Remote window over SSH (desktop app only): returns at once, progress arrives as notices, the window opens when ready
    if (pathname === '/api/remote/connect') {
      const b = await getBody();
      const target = parseRemoteTarget(b.host, b.dir);          // throws 400 on a bad host / folder / non-desktop
      void connectSsh(target).catch((e) => notice('error', `SSH ${target.host}: ${e?.message || e}`));
      res.writeHead(200);
      res.end('{"success":true,"started":true}');
      return true;
    }

    // Dev containers: up returns at once, progress arrives as notices, the UI polls /status
    if (pathname === '/api/devcontainer/status') {
      const ws = assertTrusted(url.searchParams.get('path'), 'inspect the dev container of');
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ...(await devContainerStatus(ws)) }));
      return true;
    }
    if (pathname === '/api/devcontainer/up') {
      const b = await getBody();
      const ws = assertTrusted(b.workspace, 'start a dev container for');
      void upDevContainer(ws).catch((e) => notice('error', `Dev container: ${e?.message || e}`));
      res.writeHead(200);
      res.end('{"success":true,"started":true}');
      return true;
    }
    if (pathname === '/api/devcontainer/down') {
      const b = await getBody();
      await downDevContainer(assertTrusted(b.workspace, 'stop the dev container of'));
      res.writeHead(200);
      res.end('{"success":true}');
      return true;
    }

    // first-run environment check
    if (pathname === '/api/env/check') {
      const probe = async (id: string, label: string, cmd: string, args: string[], need: string) => {
        const bin = id === 'git' && userSettings.gitPath ? userSettings.gitPath : await resolveOnPathAsync(cmd);
        if (!bin) return { id, label, need, ok: false };
        const sp = resolveSpawn(bin, args);
        const out = await new Promise<string>((resolve) =>
          execFile(sp.file, sp.args, { timeout: 5000, windowsHide: true, windowsVerbatimArguments: sp.verbatim },
            (e, so, se) => resolve(e ? '' : String(so || se).split(/\r?\n/)[0].trim())));
        return { id, label, need, ok: true, version: out };
      };
      const tools = await Promise.all([
        probe('git', 'Git', 'git', ['--version'], 'required'),
        probe('node', 'Node.js', 'node', ['--version'], 'JavaScript / TypeScript projects'),
        probe('java', 'JDK', 'java', ['-version'], 'Java projects (JetIDE downloads a JDK for its own language server)'),
        probe('python', 'Python', process.platform === 'win32' ? 'python' : 'python3', ['--version'], 'Python projects'),
        probe('cargo', 'Rust (cargo)', 'cargo', ['--version'], 'Rust projects'),
        probe('go', 'Go', 'go', ['version'], 'Go projects'),
        probe('dotnet', '.NET SDK', 'dotnet', ['--version'], 'C# projects'),
      ]);
      res.writeHead(200); res.end(JSON.stringify({ success: true, tools }));
      return true;
    }

    // every git endpoint operates on a folder the user opened (clone creates its own target)
    if (pathname.startsWith('/api/git/') && !GIT_NO_REPO.has(pathname)) {
      const gitTarget = req.method === 'POST' ? (await getBody())?.repoPath : url.searchParams.get('path');
      if (typeof gitTarget !== 'string' || !gitTarget) {      // no path used to mean "skip the check, run on the Desktop"
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, output: 'repoPath is required', error: 'repoPath is required' }));
        return true;
      }
      assertTrustedRepo(gitTarget, 'run git commands in');
    }

    if (pathname.startsWith('/api/dev/')) {
      return await handleDevRequest(pathname, url, getBody, res, {
        trust: assertTrusted,
        userPython: () => userSettings.pythonPath,
      });
    }

    if (pathname.startsWith('/api/ext/')) {
      return await handleExtRequest(pathname, url, getBody, res, req);
    }

    // Filesystem Endpoints
    if (pathname === '/api/fs/tree') {
      const rootPath = url.searchParams.get('path') || '';
      assertTrusted(rootPath, 'list');         // the client calls /api/fs/grant first; the tree can no longer whitelist any path itself
      if (fs.existsSync(rootPath) && !isBroadRoot(rootPath)) {
        pushRecent(rootPath);
        watchRoot(rootPath);
      }
      if (rootPath && rootPath !== activeWorkspace && !isBroadRoot(rootPath) && fs.existsSync(rootPath)) {
        activeWorkspace = rootPath;
        rememberWorkspace(rootPath);
        warmupWorkspace(rootPath, true);        // boot the servers now, before the first keystroke (spawns are de-duplicated)
      }
      const maxDepth = Math.min(3, Math.max(0, parseInt(url.searchParams.get('depth') || '1', 10) || 1));   // deeper levels are fetched lazily via /api/fs/children
      const expand = new Set(url.searchParams.getAll('expand').slice(0, 60).filter((p) => insidePath(rootPath, p)));
      const tree = await readDirectoryTree(rootPath, maxDepth, 0, expand);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, tree }));
      return true;
    }

    if (pathname === '/api/fs/children') {
      const folderPath = url.searchParams.get('path') || '';
      if (!folderPath || !fs.existsSync(folderPath)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, children: [] }));
        return true;
      }
      assertTrusted(folderPath, 'list');
      watchDirectory(folderPath);
      const children = await readDirectoryTree(folderPath, 0, 0);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, children }));
      return true;
    }

    if (pathname === '/api/fs/read') {
      const filePath = url.searchParams.get('path');
      if (!filePath || !(await exists(filePath))) {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, error: 'File not found' }));
        return true;
      }
      assertReadable(filePath);
      const stat = await fs.promises.stat(filePath);
      const maxBytes = (Number(process.env.JETIDE_MAX_FILE_MB) || 5) * 1024 * 1024;
      if (stat.isDirectory() || stat.size > maxBytes) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, tooLarge: true, error: `File is too large to edit (${(stat.size / 1048576).toFixed(1)} MB)` }));
        return true;
      }
      const buf = await fs.promises.readFile(filePath);
      const dec = decodeBuffer(buf, url.searchParams.get('encoding') || undefined);
      if ('binary' in dec) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, binary: true, error: 'Binary file - not shown in the editor' }));
        return true;
      }
      if ('error' in dec) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, error: dec.error }));
        return true;
      }
      openedFiles.add(normPathKey(filePath));
      void ensureBaseline(filePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, content: dec.text, mtimeMs: stat.mtimeMs, encoding: dec.encoding, bom: dec.bom }));
      return true;
    }

    if (pathname === '/api/fs/raw') {
      const filePath = url.searchParams.get('path');
      if (!filePath || !(await exists(filePath))) {
        res.writeHead(404);
        res.end('File not found');
        return true;
      }
      assertReadable(filePath);
      const stat = await fs.promises.stat(filePath);
      if (stat.isDirectory()) {
        res.writeHead(400);
        res.end('Path is a directory');
        return true;
      }
      const ext = path.extname(filePath).toLowerCase();
      const mimeTypes: Record<string, string> = {
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.gif': 'image/gif',
        '.webp': 'image/webp',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
        '.bmp': 'image/bmp',
        '.avif': 'image/avif',
      };
      const contentType = mimeTypes[ext];
      if (!contentType) {
        res.writeHead(403);
        res.end('Only image preview is supported on raw endpoint');
        return true;
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
      });
      const stream = fs.createReadStream(filePath);
      stream.pipe(res);
      return true;
    }

    if (pathname === '/api/fs/write') {
      const body = await getBody();
      const { filePath, content, baseMtime, force, encoding, bom } = body;
      if (typeof filePath !== 'string' || !filePath || typeof content !== 'string') {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'filePath and content are required' }));
        return true;
      }
      assertWritable(filePath);
      const diskStat: fs.Stats | null = await fs.promises.stat(filePath).catch(() => null);
      const existedBefore = !!diskStat;
      if (!diskStat && !force && typeof baseMtime === 'number') {   // the editor knew this file; it was deleted outside
        res.writeHead(409);
        res.end(JSON.stringify({ success: false, conflict: true, deleted: true }));
        return true;
      }
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      if (diskStat && !force && typeof baseMtime === 'number' && diskStat.mtimeMs > baseMtime + 2 && diskStat.size < 8 * 1024 * 1024) {
        // changed on disk since the editor read it: only a conflict when the content really differs
        const onDisk = await readTextFile(filePath);
        if (!onDisk || onDisk.text !== content) {
          res.writeHead(409);
          res.end(JSON.stringify({ success: false, conflict: true, mtimeMs: diskStat.mtimeMs }));
          return true;
        }
      }
      openedFiles.add(normPathKey(filePath));
      await recordSnapshot(filePath, content);
      await writeFileSerial(filePath, content, {
        encoding: typeof encoding === 'string' && encoding ? encoding : undefined,
        bom: typeof bom === 'boolean' ? bom : undefined,
      });
      if (typeof content === 'string') notifyDocumentSaved(filePath, content);
      const isBuildFile = /^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|package\.json|tsconfig.*\.json|jsconfig\.json|cargo\.toml|go\.(mod|sum)|pyproject\.toml|requirements\.txt|tailwind\.config\.\w+)$/i.test(path.basename(filePath));
      if (!existedBefore || isBuildFile) notifyWatchedFiles([{ path: filePath, type: existedBefore ? 2 : 1 }]);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, mtimeMs: (await fs.promises.stat(filePath)).mtimeMs }));
      return true;
    }

    if (pathname === '/api/fs/mtimes') {
      const { paths } = await getBody();
      const mtimes: Record<string, number | null> = {};
      for (const p of Array.isArray(paths) ? paths.slice(0, 500) : []) {
        try {
          assertReadable(String(p));
          mtimes[String(p)] = (await fs.promises.stat(String(p))).mtimeMs;
        } catch {
          mtimes[String(p)] = null;
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, mtimes }));
      return true;
    }

    if (pathname === '/api/fs/editorconfig') {
      const file = url.searchParams.get('file');
      if (!file) { res.writeHead(400); res.end('{"success":false}'); return true; }
      const cfg = await editorConfigFor(file);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, config: cfg }));
      return true;
    }

    if (pathname === '/api/fs/create') {
      const body = await getBody();
      const { targetPath, isDir } = body;
      const resolved = assertTrusted(targetPath, 'create');
      if (isDir) {
        fs.mkdirSync(resolved, { recursive: true });
      } else {
        fs.mkdirSync(path.dirname(resolved), { recursive: true });
        if (!fs.existsSync(resolved)) {
          fs.writeFileSync(resolved, newFileTemplate(resolved), 'utf-8');
          notifyWatchedFiles([{ path: resolved, type: 1 }]);
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: resolved }));
      return true;
    }

    if (pathname === '/api/fs/scratch') {
      const body = await getBody().catch(() => ({}));
      const ext = typeof body.ext === 'string' && body.ext ? (body.ext.startsWith('.') ? body.ext : `.${body.ext}`) : '.txt';
      const dir = path.join(os.homedir(), '.jetide', 'scratches');
      fs.mkdirSync(dir, { recursive: true });
      let n = 1;
      let target = path.join(dir, `scratch${ext}`);
      while (fs.existsSync(target)) {
        target = path.join(dir, `scratch_${n}${ext}`);
        n++;
      }
      fs.writeFileSync(target, '', 'utf8');
      grantedPaths.add(target);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: target, name: path.basename(target) }));
      return true;
    }

    if (pathname === '/api/fs/delete') {
      const body = await getBody();
      const { targetPath } = body;
      if (typeof targetPath !== 'string' || !targetPath || isBroadRoot(targetPath) ||
          [...knownWorkspaces, ...grantedPaths].some((w) => isSameFile(targetPath, w))) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Refusing to delete this path' }));
        return true;
      }
      assertTrusted(targetPath, 'delete');
      if (fs.existsSync(targetPath)) {
        try {
          const st = fs.statSync(targetPath);
          if (!st.isDirectory()) await snapshotExisting(targetPath, 'Before delete');
        } catch {}
        await moveToTrash(targetPath);
        notifyWatchedFiles([{ path: targetPath, type: 3 }]);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    if (pathname === '/api/fs/rename') {
      const body = await getBody();
      const { oldPath, newPath, newName } = body;
      if (!newPath && (!newName || /[\\/]/.test(newName) || newName === '.' || newName === '..')) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Invalid name' }));
        return true;
      }
      const targetNewPath = newPath || path.join(path.dirname(oldPath), newName);
      assertTrusted(oldPath, 'rename');
      assertTrusted(targetNewPath, 'rename to');
      if (fs.existsSync(oldPath) && fs.existsSync(targetNewPath) && !isSameFile(oldPath, targetNewPath)) {
        res.writeHead(409);
        res.end(JSON.stringify({ success: false, error: `'${path.basename(targetNewPath)}' already exists` }));
      } else if (fs.existsSync(oldPath)) {
        const mapped = await moveWithRefactor(oldPath, targetNewPath, body.updateImports !== false);
        notifyWatchedFiles([{ path: oldPath, type: 3 }, { path: targetNewPath, type: 1 }, ...mapped.map((p) => ({ path: p, type: 2 as const }))]);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, newPath: targetNewPath, updatedFiles: mapped }));
      } else {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, error: 'Source file not found' }));
      }
      return true;
    }

    if (pathname === '/api/fs/copy') {
      const body = await getBody();
      const { srcPath, destPath } = body;
      assertTrusted(destPath, 'copy to');
      assertTrusted(srcPath, 'copy from');
      if (fs.existsSync(destPath)) {
        res.writeHead(409);
        res.end(JSON.stringify({ success: false, error: 'Destination already exists' }));
        return true;
      }
      if (fs.existsSync(srcPath)) {
        fs.cpSync(srcPath, destPath, { recursive: true, errorOnExist: true, force: false });
        notifyWatchedFiles([{ path: destPath, type: 1 }]);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, destPath }));
      } else {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, error: 'Source path not found' }));
      }
      return true;
    }

    if (pathname === '/api/fs/create-project') {
      const { parentDir, name } = await getBody();
      const n = typeof name === 'string' ? name.trim() : '';
      const bad = (status: number, error: string) => { res.writeHead(status); res.end(JSON.stringify({ success: false, error })); return true; };
      if (!n || n === '.' || n === '..' || /[\\/:*?"<>|]/.test(n)) return bad(400, 'Invalid project name');
      const parent = path.resolve(String(parentDir || defaultDesktopDir));
      if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) return bad(400, 'Parent folder does not exist');
      const dest = path.join(parent, n);
      if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) return bad(409, `'${dest}' already exists and is not empty`);
      fs.mkdirSync(dest, { recursive: true });
      grantedPaths.add(dest);              // the user explicitly chose this location
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: dest }));
      return true;
    }

    // Java Package Detection
    if (pathname === '/api/java/detect-package') {
      const targetDir = url.searchParams.get('dir') || '';
      const pkg = detectJavaPackageForPath(targetDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, package: pkg }));
      return true;
    }

    // Java Class / Interface / Record / Enum / Annotation Creation
    if (pathname === '/api/java/create-class') {
      const body = await getBody();
      const { targetDir, name, kind, customPackage } = body;
      if (!targetDir || !name) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'targetDir and name are required' }));
        return true;
      }

      // Handle dotted names like 'com.example.Foo' or 'nested.Foo'
      const parts = name.trim().split('.');
      const className = parts.pop()!;
      const subPackage = parts.join('/');

      const isIdent = (s: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
      if (!isIdent(className) || !parts.every(isIdent)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: `'${name}' is not a valid Java name` }));
        return true;
      }
      const finalDir = assertTrusted(subPackage ? path.join(targetDir, subPackage) : targetDir, 'create a class');
      if (fs.existsSync(path.join(finalDir, `${className}.java`))) {
        res.writeHead(409);
        res.end(JSON.stringify({ success: false, error: `${className}.java already exists` }));
        return true;
      }
      fs.mkdirSync(finalDir, { recursive: true });

      const detectedPkg = customPackage !== undefined
        ? [String(customPackage), ...parts].filter(Boolean).join('.')     // sub-packages from "a.b.Name" extend the parent package
        : detectJavaPackageForPath(finalDir);
      const pkgLine = detectedPkg ? `package ${detectedPkg};\n\n` : '';

      let template = '';
      switch (kind) {
        case 'interface':
          template = `${pkgLine}public interface ${className} {\n\n}\n`;
          break;
        case 'record':
          template = `${pkgLine}public record ${className}() {\n\n}\n`;
          break;
        case 'enum':
          template = `${pkgLine}public enum ${className} {\n\n}\n`;
          break;
        case 'annotation':
          template = `${pkgLine}public @interface ${className} {\n\n}\n`;
          break;
        case 'class':
        default:
          template = `${pkgLine}public class ${className} {\n\n}\n`;
          break;
      }

      const filePath = path.join(finalDir, `${className}.java`);
      fs.writeFileSync(filePath, template, 'utf-8');

      res.writeHead(200);
      res.end(JSON.stringify({ success: true, filePath, name: `${className}.java` }));
      return true;
    }

    // Create Package (nested directories from dot-separated name)
    if (pathname === '/api/fs/create-package') {
      const body = await getBody();
      const { targetDir, packageName } = body;
      if (!targetDir || !packageName) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'targetDir and packageName required' }));
        return true;
      }

      const relativeParts = packageName.trim().split('.').filter(Boolean);
      const fullPackageDir = assertTrusted(path.join(targetDir, ...relativeParts), 'create a package');
      fs.mkdirSync(fullPackageDir, { recursive: true });

      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: fullPackageDir }));
      return true;
    }

    if (pathname === '/api/fs/recent-projects') {
      const extra = String(process.env.JETIDE_PROJECT_ROOTS || '').split(path.delimiter).filter(Boolean);
      const recents = loadRecent().filter((r) => fs.existsSync(r));
      // scan the folders YOU keep projects in (parents of recent workspaces), not a guessed list of names
      const roots = [...new Set([defaultDesktopDir, ...extra, ...recents.map((r) => path.dirname(r))])].filter((r) => fs.existsSync(r));
      const projects: any[] = [];
      const seenProj = new Set<string>();
      for (const root of roots) {
        const isDesktop = root === defaultDesktopDir;
        let entries: fs.Dirent[] = [];
        try { entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { continue; }
        const dirs = entries.filter((ent) => ent.isDirectory() && !ent.name.startsWith('.') && !isExcludedDir(ent.name) && ent.name !== '$RECYCLE.BIN');
        const found = await mapLimit(dirs, 16, async (ent) => {
          const fullPath = path.join(root, ent.name);
          const desc = await detectProjectType(fullPath);
          if (!isDesktop && desc === 'Project Folder') return null;
          const st = await fs.promises.stat(fullPath).catch(() => null);
          return st ? { name: ent.name, path: fullPath, desc, mtime: st.mtimeMs } : null;
        });
        for (const p of found) {
          if (!p) continue;
          const k = p.path.toLowerCase();
          if (seenProj.has(k)) continue;
          seenProj.add(k);
          projects.push(p);
        }
      }
      projects.sort((a, b) => b.mtime - a.mtime);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, projects: projects.slice(0, 60) }));
      return true;
    }

    if (pathname === '/api/run/configs') {
      const targetPath = url.searchParams.get('path') || defaultDesktopDir;
      const configs = detectAllWorkspaceConfigs(targetPath);
      let saved: Array<Record<string, any>> = [];
      try { saved = readRunConfigFile(assertTrusted(targetPath, 'read run configurations of')); } catch {}
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, configs, saved }));
      return true;
    }

    if (pathname === '/api/run/configs/save') {
      const b = await getBody();
      const ws = assertTrusted(b.workspace, 'save run configurations for');
      const list = (Array.isArray(b.configs) ? b.configs : []).slice(0, 100)
        .filter((c: any) => c && typeof c === 'object' && typeof c.name === 'string' && c.name.trim())
        .map((c: any) => {
          const { cwd, ...rest } = c;
          // paths inside the project are stored relative, so the file can be shared between machines
          const rel = typeof cwd === 'string' && cwd && insidePath(ws, cwd) ? (path.relative(ws, cwd).replace(/\\/g, '/') || '.') : cwd;
          return { ...rest, cwd: rel };
        });
      fs.mkdirSync(path.dirname(RUN_CONFIG_FILE(ws)), { recursive: true });
      await atomicWrite(RUN_CONFIG_FILE(ws), Buffer.from(JSON.stringify({ version: 1, configurations: list }, null, 2) + '\n'));
      res.writeHead(200);
      res.end('{"success":true}');
      return true;
    }

    if (pathname === '/api/fs/browse') {
      const home = os.homedir();
      const roots: Array<{ name: string; path: string }> = [{ name: 'Home', path: home }];
      const seenRoots = new Set<string>([normPathKey(home)]);
      const addRoot = async (name: string, p: string) => {
        const k = normPathKey(p);
        if (seenRoots.has(k) || !(await isDirAsync(p))) return;
        seenRoots.add(k);
        roots.push({ name, path: p });
      };
      await addRoot('Desktop', defaultDesktopDir);
      for (const d of ['Documents', 'Downloads']) await addRoot(d, path.join(home, d));
      // the folders YOU keep projects in: parents of recently opened workspaces
      for (const r of loadRecent().slice(0, 8)) await addRoot(path.basename(path.dirname(r)) || path.dirname(r), path.dirname(r));
      if (process.platform === 'win32') {
        const letters = Array.from({ length: 24 }, (_, i) => `${String.fromCharCode(67 + i)}:\\`);
        const present = await Promise.all(letters.map((d) => isDirAsync(d)));
        letters.forEach((d, i) => { if (present[i]) roots.push({ name: d, path: d }); });
      } else roots.push({ name: '/', path: '/' });

      let target = path.resolve(url.searchParams.get('path') || home);
      while (!(await isDirAsync(target)) && path.dirname(target) !== target) target = path.dirname(target);   // deleted folder: nearest existing parent
      if (!(await isDirAsync(target))) target = home;

      let dirents: fs.Dirent[] = [];
      try { dirents = await fs.promises.readdir(target, { withFileTypes: true }); } catch {}
      const HIDE = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information']);
      const MARKERS: string[][] = [['.git', 'Git'], ['pom.xml', 'Maven'], ['build.gradle', 'Gradle'], ['package.json', 'Node'], ['Cargo.toml', 'Rust'], ['go.mod', 'Go'], ['pyproject.toml', 'Python'], ['requirements.txt', 'Python']];
      const entries = await mapLimit(
        dirents
          .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !HIDE.has(e.name))
          .sort((a, b) => a.name.localeCompare(b.name))
          .slice(0, 500),
        24,
        async (e) => {
          const full = path.join(target, e.name);
          const names = new Set(await fs.promises.readdir(full).catch(() => [] as string[]));
          const kinds = [...new Set(MARKERS.filter(([f]) => names.has(f)).map(([, label]) => label))];
          return { name: e.name, path: full, project: kinds.slice(0, 2).join(' · ') || undefined };
        });
      const parent = path.dirname(target) !== target ? path.dirname(target) : null;
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: target, parent, roots, entries }));
      return true;
    }

    if (pathname === '/api/fs/grant') {
      const { path: p } = await getBody();
      const abs = typeof p === 'string' && p ? path.resolve(p) : '';
      let stat: fs.Stats | null = null;
      try { stat = abs ? fs.statSync(abs) : null; } catch {}
      if (!stat || isBroadRoot(abs)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Choose a project folder or file (not a drive root, your home or Desktop folder)' }));
        return true;
      }
      if (stat.isDirectory()) {
        grantedPaths.add(abs);
        watchRoot(abs);
      } else {
        openedFiles.add(normPathKey(abs));
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: abs }));
      return true;
    }

    if (pathname === '/api/fs/pick-folder') {
      const selectedPath = await openNativeFolderPicker();
      if (selectedPath) {
        const abs = path.resolve(selectedPath);
        grantedPaths.add(abs);
        watchRoot(abs);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: selectedPath }));
      return true;
    }

    if (pathname === '/api/fs/pick-file') {
      const selectedPath = await openNativeFilePicker();
      if (selectedPath) openedFiles.add(normPathKey(selectedPath));
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, path: selectedPath }));
      return true;
    }

    if (pathname === '/api/fs/reveal') {
      const targetPath = url.searchParams.get('path') || '';
      if (targetPath) revealInFileManager(targetPath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    if (pathname === '/api/history/list') {
      const file = url.searchParams.get('file');
      if (!file) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file is required' })); return true; }
      assertReadable(file);
      const snapshots = await listSnapshots(file);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, snapshots }));
      return true;
    }

    if (pathname === '/api/history/get') {
      const file = url.searchParams.get('file');
      const id = url.searchParams.get('id');
      if (!file || !id) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file and id are required' })); return true; }
      assertReadable(file);
      const buf = await readSnapshot(file, id);
      if (!buf) {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, error: 'Snapshot not found' }));
        return true;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, content: buf.toString('utf8') }));
      return true;
    }

    if (pathname === '/api/history/label') {
      const { file, id, label } = await getBody();
      if (!file || !id) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file and id are required' })); return true; }
      assertWritable(file);
      const buf = await readSnapshot(file, id);
      if (buf) await recordSnapshot(file, buf, typeof label === 'string' ? label : undefined);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    if (pathname === '/api/history/restore') {
      const { file, id } = await getBody();
      if (!file || !id) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file and id are required' })); return true; }
      assertWritable(file);
      const buf = await readSnapshot(file, id);
      if (!buf) {
        res.writeHead(404);
        res.end(JSON.stringify({ success: false, error: 'Snapshot not found' }));
        return true;
      }
      await snapshotExisting(file, 'Before rollback');
      await writeFileSerial(file, buf.toString('utf8'));
      notifyWatchedFiles([{ path: path.resolve(file), type: 2 }]);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    // Git credential prompts (askpass), answers and cancel
    if (pathname === '/api/git/askpass') {
      const b = await getBody();
      if (!secretOk(b.secret)) { res.writeHead(403); res.end('{"success":false}'); return true; }
      const r = await askClient(String(b.prompt || '').slice(0, 300), String(b.op || ''), broadcastDiag);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ...r }));
      return true;
    }
    if (pathname === '/api/git/prompt-answer') {
      const b = await getBody();
      const ok = answerPrompt(String(b.id || ''), typeof b.value === 'string' ? b.value : undefined, b.cancelled === true);
      res.writeHead(200);
      res.end(JSON.stringify({ success: ok }));
      return true;
    }
    if (pathname === '/api/git/cancel') {
      const b = await getBody();
      const a = activeGitOps.get(String(b.op || ''));
      if (a) { a.cancelled = true; killProcessTree(a.child.pid); }
      res.writeHead(200);
      res.end(JSON.stringify({ success: !!a }));
      return true;
    }

    // Git Endpoints
    if (pathname === '/api/git/init') {
      const body = await getBody();
      const repoPath = body.repoPath || url.searchParams.get('path') || defaultDesktopDir;
      const output = await execGit('init', repoPath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, output }));
      return true;
    }

    if (pathname === '/api/git/status') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ isGit: false }));
        return true;
      }

      // Ensure .jetide/ is in .git/info/exclude so git ignores it silently
      if (!excludePatched.has(gitDir)) {
        excludePatched.add(gitDir);
        try {
          const excludePath = path.join(gitDir, '.git', 'info', 'exclude');
          if (fs.existsSync(excludePath)) {
            const content = fs.readFileSync(excludePath, 'utf8');
            if (!content.includes('.jetide')) fs.appendFileSync(excludePath, '\n.jetide/\n.jetide\n');
          }
        } catch {}
      }

      const ignoredFlag = url.searchParams.get('ignored') === '0' ? '--ignored=no' : '--ignored=matching';
      const statusOutput = await runGit(['status', '--porcelain=v1', '-z', '-b', ignoredFlag], gitDir);
      const parsed = parseGitStatus(statusOutput, '', gitDir);
      const gd = realGitDir(gitDir);
      const has = (n: string) => !!gd && fs.existsSync(path.join(gd, n));
      const operation = has('rebase-merge') || has('rebase-apply') ? 'rebase' : has('MERGE_HEAD') ? 'merge'
        : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : null;
      res.writeHead(200);
      res.end(JSON.stringify({ isGit: true, ...parsed, operation }));
      return true;
    }

    if (pathname === '/api/git/branches') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ isGit: false, current: null, local: [], remote: [], recent: [] }));
        return true;
      }
      const [curR, refsR, headR, reflogR] = await Promise.all([
        runGitResult(['branch', '--show-current'], gitDir),
        runGitResult(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], gitDir),
        runGitResult(['rev-parse', '--short', 'HEAD'], gitDir),
        runGitResult(['reflog', '-n', '60', '--pretty=format:%gs'], gitDir),
      ]);
      const refs = refsR.out.split(/\r?\n/).filter(Boolean);
      const local = refs.filter((r) => r.startsWith('refs/heads/')).map((r) => r.slice('refs/heads/'.length));
      const remote = refs
        .filter((r) => r.startsWith('refs/remotes/') && !r.endsWith('/HEAD'))
        .map((r) => r.slice('refs/remotes/'.length));
      const current = curR.out.trim() || (headR.ok ? `(detached ${headR.out.trim()})` : null);

      const recentSet = new Set<string>();
      for (const rLine of reflogR.out.split('\n')) {
        const m = rLine.match(/checkout: moving from (\S+) to (\S+)/);
        if (!m) continue;
        for (const b of [m[2], m[1]]) if (local.includes(b)) recentSet.add(b);
      }
      const recent = Array.from(recentSet).slice(0, 5);

      res.writeHead(200);
      res.end(JSON.stringify({ isGit: true, current, local, remote, recent }));
      return true;
    }

    if (pathname === '/api/git/pull') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, error: 'Not a git repository' }));
        return true;
      }
      const pullRemote = url.searchParams.get('remote');
      const pullBranch = url.searchParams.get('branch');
      const pullMode = url.searchParams.get('mode');
      const pullArgs = ['pull', ...(pullMode === 'rebase' ? ['--rebase'] : pullMode === 'merge' ? ['--no-rebase'] : pullMode === 'ff-only' ? ['--ff-only'] : [])];
      if (pullRemote) { pullArgs.push(assertRemote(pullRemote)); if (pullBranch) pullArgs.push(assertRef(pullBranch)); }
      const r = await runGitResult(pullArgs, gitDir, { timeoutMs: 120_000 });
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/push') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, error: 'Not a git repository' }));
        return true;
      }
      const pRemote = url.searchParams.get('remote');
      const pBranch = url.searchParams.get('branch');
      const tagMode = url.searchParams.get('tags');
      const flags = [
        ...(url.searchParams.get('force') === '1' ? ['--force-with-lease'] : []),
        ...(tagMode === 'all' ? ['--tags'] : tagMode === 'current' || tagMode === '1' ? ['--follow-tags'] : []),
        ...(url.searchParams.get('hooks') === '0' ? ['--no-verify'] : []),     // "Run Git hooks" unticked
      ];
      let r: GitResult;
      if (pRemote && pBranch) {
        const hasUpstream = (await runGitResult(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], gitDir)).ok;
        r = await runGitResult(
          ['push', ...flags, ...(hasUpstream ? [] : ['--set-upstream']), assertRemote(pRemote), `HEAD:refs/heads/${assertRef(pBranch)}`],
          gitDir, { timeoutMs: 120_000 });
      } else {
        r = await runGitResult(['push', ...flags], gitDir, { timeoutMs: 120_000 });
        if (!r.ok && /no upstream branch|--set-upstream/i.test(r.err)) {
          const remote = (await runGitResult(['remote'], gitDir)).out.split(/\r?\n/).filter(Boolean)[0];
          if (remote) r = await runGitResult(['push', ...flags, '--set-upstream', remote, 'HEAD'], gitDir, { timeoutMs: 120_000 });
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/repos') {
      const root = path.resolve(url.searchParams.get('path') || defaultDesktopDir);
      const found = new Set<string>();
      const top = findGitRoot(root);
      if (top) found.add(path.resolve(top));
      // repositories below the workspace (monorepo packages, submodules, sibling checkouts)
      const queue: Array<[string, number]> = [[root, 0]];
      let budget = 4000;
      while (queue.length && budget > 0) {
        const [dir, depth] = queue.shift()!;
        let ents: fs.Dirent[] = [];
        try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
        budget -= ents.length;
        if (ents.some((e) => e.name === '.git')) found.add(path.resolve(dir));
        if (depth >= 4) continue;
        for (const e of ents) {
          if (e.isDirectory() && !e.name.startsWith('.') && !isExcludedDir(e.name)) queue.push([path.join(dir, e.name), depth + 1]);
        }
      }
      const repos = [...found].map((p) => ({ path: p, name: path.basename(p), rel: path.relative(root, p).replace(/\\/g, '/') }));
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, repos }));
      return true;
    }

    if (pathname === '/api/git/push-preview') {
      const gitDir = findGitRoot(url.searchParams.get('path') || defaultDesktopDir);
      if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
      const [curR, upR, remR, refsR] = await Promise.all([
        runGitResult(['branch', '--show-current'], gitDir),
        runGitResult(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], gitDir),
        runGitResult(['remote'], gitDir),
        runGitResult(['for-each-ref', '--format=%(refname:short)', 'refs/remotes'], gitDir),
      ]);
      const branch = curR.out.trim();
      if (!branch) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'HEAD is detached - check out a branch to push' })); return true; }
      const remotes = remR.out.split(/\r?\n/).filter(Boolean);
      const upstream = upR.ok ? upR.out.trim() : '';
      const remoteBranches = refsR.out.split(/\r?\n/).filter((x) => x && !x.endsWith('/HEAD'));
      const wantRemote = url.searchParams.get('remote') || '';
      const against = url.searchParams.get('against') || '';           // "origin/main": compare with THIS remote branch
      const upRemote = remotes.find((x) => upstream.startsWith(x + '/'));
      const remote = remotes.includes(wantRemote) ? wantRemote : (upRemote || (remotes.includes('origin') ? 'origin' : remotes[0] || ''));
      const targetBranch = upRemote && remote === upRemote ? upstream.slice(upRemote.length + 1) : branch;
      const fmt = '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1e';
      let logArgs: string[];
      if (against && remoteBranches.includes(against)) logArgs = ['log', `${against}..HEAD`, '-n300', fmt];
      else if (upstream && !wantRemote) logArgs = ['log', '@{u}..HEAD', '-n300', fmt];
      else logArgs = ['log', 'HEAD', '--not', remote ? `--remotes=${remote}` : '--remotes', '-n300', fmt];
      const logR = await runGitResult(logArgs, gitDir);
      const commits = logR.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
        const [hash, shortHash, author, date, message] = rec.split('\x1f');
        return { hash, shortHash, author, date, message };
      });
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, repoPath: gitDir, branch, upstream, remote, remotes, remoteBranches, targetBranch, commits }));
      return true;
    }

    if (pathname === '/api/git/head-message') {
      const gitDir = findGitRoot(url.searchParams.get('path') || defaultDesktopDir);
      if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, message: '' })); return true; }
      const r = await runGitResult(['log', '-1', '--pretty=format:%B'], gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, message: r.ok ? r.out : '' }));
      return true;
    }

    if (pathname === '/api/git/commit') {
      const body = await getBody();
      const { repoPath, message, amend, stageAll, files } = body;
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      const list: string[] = Array.isArray(files) ? files : [];
      const msg = String(message ?? '').trim();
      if (!amend && !msg) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Commit message is empty' })); return true; }
      if (!gitDir) { res.writeHead(400); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
      if (amend) {
        const hasHead = (await runGitResult(['rev-parse', '--verify', '-q', 'HEAD'], gitDir)).ok;
        if (!hasHead) {
          res.writeHead(200);
          res.end(JSON.stringify({ success: false, output: 'Cannot amend: repository has no commits yet.' }));
          return true;
        }
      }
      if (!amend && list.length === 0 && stageAll !== true) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, output: 'No files selected' }));
        return true;
      }
      const addR = stageAll === true && list.length === 0
        ? await runGitResult(['add', '-A'], gitDir)
        : list.length > 0 ? await runGitResult(['add', '-A', '--', ...list], gitDir) : null;
      if (addR && !addR.ok) {      // staging failed: committing now would silently commit the wrong set of files
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, output: (addR.out + addR.err).trim() || 'git add failed' }));
        return true;
      }

      // git refuses "-- paths" while a merge / cherry-pick / revert is in progress (partial commit): commit the index instead
      const midOp = (await Promise.all(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']
        .map((h) => runGitResult(['rev-parse', '-q', '--verify', h], gitDir)))).some((r) => r.ok);
      const args = ['commit', ...(amend ? ['--amend'] : []), ...(msg ? ['-m', msg] : ['--no-edit'])];
      if (list.length > 0 && !midOp) args.push('--', ...list);       // commit ONLY the chosen paths
      const r = await runGitResult(args, gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/checkout') {
      const body = await getBody();
      const { repoPath, branch, createFromRemote } = body;
      const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
      if (!gitDir) { res.writeHead(400); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
      assertRef(branch);
      const remotes = (await runGitResult(['remote'], gitDir)).out.split(/\r?\n/).filter(Boolean);
      const remoteName = remotes.find((r) => String(branch).startsWith(r + '/'));
      let r: GitResult;
      if (createFromRemote && remoteName) {
        const localName = String(branch).slice(remoteName.length + 1);
        const exists = (await runGitResult(['rev-parse', '--verify', '--quiet', `refs/heads/${localName}`], gitDir)).ok;
        r = exists
          ? await runGitResult(['checkout', localName], gitDir)
          : await runGitResult(['checkout', '-b', localName, '--track', branch], gitDir);
      } else {
        r = await runGitResult(['checkout', branch], gitDir);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/delete-branch') {
      const body = await getBody();
      const { repoPath, branchName, force } = body;
      assertRef(branchName);
      const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
      const r = await runGitResult(['branch', force ? '-D' : '-d', branchName], gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/create-branch') {
      const body = await getBody();
      const { repoPath, branchName, checkout = true, from } = body;
      assertRef(branchName);
      const startPoint = from ? [assertRef(from)] : [];          // "New Branch from Here" (commit / tag / branch)
      const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
      const r = await runGitResult(checkout ? ['checkout', '-b', branchName, ...startPoint] : ['branch', branchName, ...startPoint], gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/rename-branch') {
      const { repoPath, oldName, newName } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      const r = await runGitResult(['branch', '-m', assertRef(oldName), assertRef(newName)], gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    // Compare two refs: commits only on either side + the files that differ between the two tips
    if (pathname === '/api/git/compare') {
      const gitDir = findGitRoot(url.searchParams.get('path') || '');
      if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
      const base = assertRef(url.searchParams.get('base'));
      const target = assertRef(url.searchParams.get('target'));
      const fmt = '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1e';
      const commitsOf = (out: string) => out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
        const [hash, shortHash, author, date, message] = rec.split('\x1f');
        return { hash, shortHash, author, date, message };
      });
      const [ahead, behind, names, stat] = await Promise.all([
        runGitResult(['log', `${base}..${target}`, '-n300', fmt, '--'], gitDir),
        runGitResult(['log', `${target}..${base}`, '-n300', fmt, '--'], gitDir),
        runGitResult(['diff', '--name-status', '-M', base, target, '--'], gitDir),
        runGitResult(['diff', '--shortstat', base, target, '--'], gitDir),
      ]);
      if (!names.ok) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: (names.err || names.out).trim() })); return true; }
      const files = names.out.split(/\r?\n/).filter(Boolean).map((l) => {
        const p = l.split('\t');
        const status = p[0][0];
        return { status, path: p[p.length - 1], oldPath: status === 'R' || status === 'C' ? p[1] : undefined };
      });
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ahead: commitsOf(ahead.out), behind: commitsOf(behind.out), files, stat: stat.out.trim() }));
      return true;
    }

    if (pathname === '/api/git/merge') {
      const body = await getBody();
      const { repoPath, targetBranch } = body;
      assertRef(targetBranch);
      const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
      const r = await runGitResult(['merge', targetBranch], gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/merge-abort') {
      const body = await getBody();
      const { repoPath } = body;
      const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
      const has = async (h: string) => (await runGitResult(['rev-parse', '-q', '--verify', h], gitDir)).ok;
      const abortArgs = (await has('CHERRY_PICK_HEAD')) ? ['cherry-pick', '--abort']
        : (await has('REVERT_HEAD')) ? ['revert', '--abort']
        : (await has('MERGE_HEAD')) ? ['merge', '--abort']
        : ['rebase', '--abort'];
      const r = await runGitResult(abortArgs, gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/log') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ commits: [] }));
        return true;
      }
      const q = url.searchParams;
      const limit = Math.min(1000, Math.max(1, parseInt(q.get('limit') || '200', 10) || 200));
      const skip = Math.max(0, parseInt(q.get('skip') || '0', 10) || 0);
      const fileParam = q.get('file');
      const pathArgs = fileParam ? [fileParam] : q.getAll('paths');
      const histDir = pathArgs[0] && path.isAbsolute(pathArgs[0]) ? (findGitRoot(path.dirname(pathArgs[0])) || gitDir) : gitDir;
      const branch = q.get('branch');
      const author = q.get('author');
      const grep = q.get('grep');
      const rx = !!grep && q.get('regex') === '1';
      const logR = await runGitResult([
        'log', `-n${limit}`, `--skip=${skip}`, '--date=relative', '--date-order',
        '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%aI%x1f%P%x1f%D%x1f%s%x1e',
        ...(branch ? [assertRef(branch)] : fileParam ? [] : ['--branches', '--remotes', '--tags', 'HEAD']),
        ...(author || grep ? [rx ? '--extended-regexp' : '--fixed-strings'] : []),
        ...(author ? [`--author=${author}`] : []),
        ...(grep ? [`--grep=${grep}`, ...(q.get('case') === '1' ? [] : ['--regexp-ignore-case'])] : []),
        ...(q.get('since') ? [`--since=${q.get('since')}`] : []),
        ...(q.get('until') ? [`--until=${q.get('until')}`] : []),
        ...(fileParam ? ['--follow'] : []),
        ...(pathArgs.length ? ['--', ...pathArgs] : []),
      ], histDir);
      const commits = logR.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
        const [hash, shortHash, author, email, date, iso, parents, refs, message] = rec.split('\x1f');
        return {
          hash, shortHash, author, email, date, iso, message,
          parents: parents ? parents.split(' ') : [],
          refs: refs ? refs.split(', ').filter(Boolean) : [],
        };
      });

      res.writeHead(200);
      res.end(JSON.stringify({ commits }));
      return true;
    }

    if (pathname === '/api/git/log-meta') {
      const gitDir = findGitRoot(url.searchParams.get('path') || '');
      let tags: string[] = [];
      let authors: string[] = [];
      if (gitDir) {
        const [t, a] = await Promise.all([
          runGitResult(['tag', '--sort=-creatordate'], gitDir),
          runGitResult(['shortlog', '-sn', '--branches', '--remotes', 'HEAD'], gitDir),
        ]);
        tags = t.out.split(/\r?\n/).filter(Boolean);
        authors = a.out.split(/\r?\n/).map((l) => l.replace(/^\s*\d+\s+/, '').trim()).filter(Boolean);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, tags, authors }));
      return true;
    }

    if (pathname === '/api/git/commit-details') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const commitHash = url.searchParams.get('hash') || 'HEAD';
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, files: [], stat: '' }));
        return true;
      }
      assertRef(commitHash);
      const namesR = await runGitResult(['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', '--root', commitHash], gitDir);
      const parseNames = (out: string) => out.split(/\r?\n/).filter(Boolean).map((l) => {
        const p = l.split('\t');
        const status = p[0][0];
        return { status, path: p[p.length - 1], oldPath: status === 'R' || status === 'C' ? p[1] : undefined };
      });
      let files = parseNames(namesR.out);
      let statSummary = '';
      if (files.length === 0) {                 // merge commit: compare with the first parent
        const m = await runGitResult(['diff', '--name-status', '-M', `${commitHash}^1`, commitHash], gitDir);
        if (m.ok) {
          files = parseNames(m.out);
          statSummary = (await runGitResult(['diff', '--shortstat', `${commitHash}^1`, commitHash], gitDir)).out.trim();
        }
      }
      if (!statSummary) statSummary = (await runGitResult(['show', '--shortstat', '--format=', commitHash], gitDir)).out.trim();

      res.writeHead(200);
      res.end(JSON.stringify({ success: true, files, stat: statSummary }));
      return true;
    }

    if (pathname === '/api/git/diff') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const filePath = url.searchParams.get('file') || '';
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ diff: '' }));
        return true;
      }
      
      const diffOutput = await runGit(['diff', 'HEAD', '--', filePath], gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ diff: diffOutput }));
      return true;
    }

    // Add to VCS (git add)
    if (pathname === '/api/git/add') {
      const body = await getBody();
      const { repoPath, files } = body;
      const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
      const addR = await runGitResult(['add', '-A', '--', ...(files && files.length ? files : ['.'])], gitDir);
      if (!addR.ok) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, output: (addR.out + addR.err).trim() }));
        return true;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    // Rollback / Discard changes (git checkout / reset / clean)
    if (pathname === '/api/git/rollback') {
      const body = await getBody();
      const { repoPath, files, deleteLocalCopies = false } = body;
      const gitDir = findGitRoot(assertTrustedRepo(repoPath, 'roll back changes in')) || repoPath;
      const failures: string[] = [];
      const track = (r: GitResult, f: string) => { if (!r.ok) failures.push(`${f}: ${(r.err || r.out).trim().split('\n').pop()}`); };
      const entries = new Map<string, { x: string; y: string; orig?: string }>();
      const renamedFrom = new Map<string, string>();          // old path -> new path
      const handled = new Set<string>();
      if (files && files.length > 0) {
        const tok = (await runGit(['status', '--porcelain=v1', '-z'], gitDir)).split('\0');
        for (let i = 0; i < tok.length; i++) {
          const t = tok[i];
          if (t.length < 4 || t[2] !== ' ') continue;
          const x = t[0], y = t[1];
          const p = t.slice(3).replace(/\/$/, '');
          let orig: string | undefined;
          if (x === 'R' || x === 'C') orig = (tok[++i] || '').replace(/\/$/, '');
          entries.set(p, { x, y, orig });
          if (orig && x === 'R') renamedFrom.set(orig, p);
        }
        for (const file of files) {
          const absPath = path.isAbsolute(file) ? file : path.resolve(gitDir, file);
          const relToRepo = path.relative(gitDir, absPath);
          if (!relToRepo || relToRepo.startsWith('..') || path.isAbsolute(relToRepo)) continue;   // never touch the repo root or anything outside it
          const gitFileArg = relToRepo.replace(/\\/g, '/');
          if (handled.has(gitFileArg)) continue;
          const e = entries.get(gitFileArg.replace(/\/$/, ''));
          const movedTo = !e ? renamedFrom.get(gitFileArg) : undefined;
          if ((e && e.x === 'R' && e.orig) || movedTo) {
            // rolling back either half of a rename restores the old file and removes the new one
            const oldRel = e ? (e.orig as string) : gitFileArg;
            const newRel = e ? gitFileArg : (movedTo as string);
            track(await runGitResult(['reset', '-q', 'HEAD', '--', newRel, oldRel], gitDir), newRel);
            track(await runGitResult(['checkout', 'HEAD', '--', oldRel], gitDir), oldRel);
            const newAbs = path.resolve(gitDir, newRel);
            if (insidePath(gitDir, newAbs) && newAbs !== path.resolve(gitDir) && fs.existsSync(newAbs)) {
              await snapshotExisting(newAbs, 'Before rollback');
              await moveToTrash(newAbs);
            }
            handled.add(oldRel);
            handled.add(newRel);
            continue;
          }
          if (!e) continue;                                     // already clean: nothing to roll back
          const trimmedSt = e.x === '?' ? '??' : e.x === ' ' ? e.y : e.x;

          if (trimmedSt.startsWith('??')) {
            // Untracked: only delete if deleteLocalCopies is true
            if (deleteLocalCopies && fs.existsSync(absPath)) {
              await snapshotExisting(absPath, 'Before rollback');
              await moveToTrash(absPath);
            }
          } else if (trimmedSt.startsWith('A')) {
            // Staged newly added file: reset from index, optionally delete local copy
            track(await runGitResult(['reset', 'HEAD', '--', gitFileArg], gitDir), gitFileArg);
            if (deleteLocalCopies && fs.existsSync(absPath)) {
              await snapshotExisting(absPath, 'Before rollback');
              await moveToTrash(absPath);
            }
          } else {
            // Modified or deleted: checkout from HEAD
            if (fs.existsSync(absPath)) await snapshotExisting(absPath, 'Before rollback');
            track(await runGitResult(['checkout', 'HEAD', '--', gitFileArg], gitDir), gitFileArg);
          }
        }
      }
      refreshDiskDocs();
      res.writeHead(200);
      res.end(JSON.stringify({ success: failures.length === 0, output: failures.join('\n') }));
      return true;
    }

    if (pathname === '/api/git/file-at-head') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const filePath = url.searchParams.get('file') || '';
      const ref = url.searchParams.get('ref') || 'HEAD';
      const gitDir = findGitRoot(repoPath);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, existsInHead: false, content: '' }));
        return true;
      }
      
      let relPath = path.isAbsolute(filePath) ? path.relative(gitDir, filePath) : filePath;
      relPath = relPath.replace(/\\/g, '/');

      try {
        assertRef(ref);
        const headR = await runGitResult(['show', `${ref}:${relPath}`], gitDir);
        const existsInHead = headR.ok;
        const cleanHeadContent = headR.ok ? headR.out : '';

        const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(gitDir, relPath);
        const localContent = (await readTextFile(absPath))?.text ?? '';
        const hasDiff = !existsInHead || (cleanHeadContent !== localContent);

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          existsInHead,
          content: cleanHeadContent,
          hasDiff
        }));
      } catch (err: any) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, existsInHead: false, content: '', error: err.message }));
      }
      return true;
    }

    // Git Blame / Annotate endpoint (Full line-porcelain parsing with caching)
    if (pathname === '/api/git/blame') {
      const repoPath = url.searchParams.get('path') || defaultDesktopDir;
      const filePath = url.searchParams.get('file') || '';
      const gitDir = findGitRoot(repoPath) || (filePath ? findGitRoot(path.dirname(filePath)) : null);
      if (!gitDir) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, isGit: false, lines: [] }));
        return true;
      }

      let relPath = path.isAbsolute(filePath) ? path.relative(gitDir, filePath) : filePath;
      relPath = relPath.replace(/\\/g, '/');
      const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(gitDir, relPath);

      if (!(await exists(absPath))) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, isGit: true, untracked: true, lines: [] }));
        return true;
      }

      try {
        const stat = await fs.promises.stat(absPath);
        const [headR, userR] = await Promise.all([
          runGitResult(['rev-parse', 'HEAD'], gitDir),
          userNameCache.has(gitDir) ? Promise.resolve(null) : runGitResult(['config', 'user.name'], gitDir),
        ]);
        const head = headR.out.trim();
        if (userR) userNameCache.set(gitDir, userR.out.trim());
        const userName = userNameCache.get(gitDir) ?? '';
        const cacheKey = `${gitDir}:${relPath}`;
        const cached = blameCache.get(cacheKey);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.head === head) {
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, isGit: true, lines: cached.lines, content: cached.content, userName }));
          return true;
        }

        const contentBefore = (await readTextFile(absPath))?.text ?? '';
        let rawOutput = await runGit(['blame', '--line-porcelain', '--', relPath], gitDir);
        if (!rawOutput || rawOutput.includes('fatal: no such path') || rawOutput.includes('fatal: ambiguous argument')) {
          rawOutput = await runGit(['blame', '--line-porcelain', 'HEAD', '--', relPath], gitDir);
        }
        if (!rawOutput || rawOutput.includes('fatal: no such path') || rawOutput.includes('fatal: ambiguous argument')) {
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, isGit: true, untracked: true, lines: [] }));
          return true;
        }

        const lines = parseGitBlamePorcelain(rawOutput);
        if (((await readTextFile(absPath))?.text ?? '') === contentBefore) {
          blameCache.set(cacheKey, { mtimeMs: stat.mtimeMs, head, lines, content: contentBefore });
        }
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, isGit: true, lines, content: contentBefore, userName }));
      } catch (err: any) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, isGit: true, lines: [], error: err.message }));
      }
      return true;
    }

    if (pathname === '/api/env/shells') {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, shells: detectShells() }));
      return true;
    }

    if (pathname === '/api/env/detect') {
      const python = userSettings.pythonPath || resolveOnPathSync(process.platform === 'win32' ? 'python' : 'python3') || resolveOnPathSync('python') || '';
      const git = userSettings.gitPath || resolveOnPathSync('git') || '';
      const node = resolveOnPathSync('node') || '';
      let java = userSettings.javaPath || process.env.JAVA_HOME || '';
      if (!java) {
        const javac = resolveOnPathSync('javac');
        if (javac) { try { java = path.dirname(path.dirname(fs.realpathSync(javac))); } catch {} }
      }
      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        env: { python, git, java, node, home: os.homedir(), desktop: defaultDesktopDir, platform: process.platform, sep: path.sep, logFile: LOG_FILE },
      }));
      return true;
    }

    if (pathname === '/api/settings') {
      const b = await getBody();
      const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
      const prevJava = userSettings.javaPath;
      const prevPython = userSettings.pythonPath;
      const idle = Number(b.lspIdleMinutes);
      if (b.lspIdleMinutes !== undefined && Number.isFinite(idle) && idle >= 0) setLspIdleMinutes(idle);
      userSettings.pythonPath = clean(b.pythonPath);
      userSettings.javaPath = clean(b.javaPath);
      userSettings.gitPath = clean(b.gitPath);
      if (b.excludedFolders !== undefined) { setUserExcludes(String(b.excludedFolders).split(/[,\n]/)); fileListCache.clear(); }
      process.env.JETIDE_GIT_PATH = userSettings.gitPath || '';
      userNameCache.clear();
      process.env.JETIDE_JAVA_HOME = userSettings.javaPath || '';
      process.env.JETIDE_PYTHON_OVERRIDE = userSettings.pythonPath || '';
      invalidateJavaRuntimeCache();
      resetJdkInfoCache();
      resetLspFailures();
      // runtimes / interpreter are only read at server start, so a changed JDK or Python needs a restart to take effect
      const restart: string[] = [];
      const firstPush = !settingsSeen;      // the client re-sends saved settings on every start: that is not a "change"
      settingsSeen = true;
      if (!firstPush && prevJava !== userSettings.javaPath) restart.push('java');
      if (!firstPush && prevPython !== userSettings.pythonPath) restart.push('python');
      if (restart.length) {
        restartLanguageServers(restart);
        if (activeWorkspace) warmupWorkspace(activeWorkspace);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }


    // Universal Runner Endpoints
    if (pathname === '/api/run/execute') {
      const body = await getBody();
      const { filePath, cwd, config } = body;
      const append = body.append === true;      // compound run: keep what is already running

      if (!append) {
        runSeq++;                               // BEFORE killing: the old processes' exit events are now ignored (fixes a console-wipe race)
        const old = [...runProcs];
        runProcs.clear();
        activeRunProcess = null;
        await Promise.all(old.map((p) => new Promise<void>((r) => killProcessTree(p.pid, () => r()))));
      }

      if (!(config && config.command) && (typeof filePath !== 'string' || !filePath)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'No file or run configuration given' }));
        return true;
      }
      const runConfig: any = (config && config.command) ? config : await detectRunnerConfig(filePath, cwd);
      const quoteArg = (a: string) => (/\s/.test(a) && !/^".*"$/.test(a) ? `"${a}"` : a);
      const mainClassArgs = runConfig.command === 'java' && runConfig.mainClass ? [runConfig.mainClass] : [];
      const args: string[] = [
        ...(runConfig.args || []),
        ...mainClassArgs,
        ...((runConfig.programArgs || '').match(/"[^"]*"|'[^']*'|\S+/g) || []),
      ];
      const extraEnv: Record<string, string> = {};
      if (runConfig.env && typeof runConfig.env === 'object') {
        for (const [k, v] of Object.entries(runConfig.env)) if (/^[A-Za-z_]\w*$/.test(k)) extraEnv[k] = String(v);
      }
      for (const pair of String(runConfig.envVars || '').split(';')) {
        const i = pair.indexOf('=');
        if (i > 0) extraEnv[pair.slice(0, i).trim()] = pair.slice(i + 1).trim();
      }

      const startedAt = Date.now();
      runStartTime = startedAt;
      broadcastRunOutput('start', { command: runConfig.command, args, name: runConfig.name, append, cwd: runConfig.cwd || cwd });

      const commandLine = [runConfig.command, ...args.map(quoteArg)].join(' ');
      const runCwd: string = runConfig.cwd || cwd || '';
      // inside a running dev container the command runs there (docker exec), otherwise on the host as before
      const inContainer = runCwd ? execInContainer(runCwd, runCwd, commandLine, { PYTHONUNBUFFERED: '1', FORCE_COLOR: '1', ...extraEnv }) : null;
      const proc = inContainer
        ? spawn(inContainer.file, inContainer.args, { windowsHide: true, detached: process.platform !== 'win32', env: process.env })
        : spawn(process.platform === 'win32' ? `chcp 65001>nul & ${commandLine}` : commandLine, {
            cwd: runCwd,
            shell: true,
            windowsHide: true,
            detached: process.platform !== 'win32',
            env: { ...process.env, ...(userSettings.javaPath ? { JAVA_HOME: userSettings.javaPath } : {}), ...extraEnv, PYTHONUNBUFFERED: '1', FORCE_COLOR: '1' },
          });
      activeRunProcess = proc;
      runProcs.add(proc);
      proc.stdin?.on('error', () => {});      // EPIPE when the process already exited
      proc.stdout?.setEncoding('utf8');
      proc.stderr?.setEncoding('utf8');

      const myRun = runSeq;
      proc.stdout?.on('data', (chunk) => { if (myRun === runSeq) broadcastRunOutput('stdout', { data: String(chunk) }); });
      proc.stderr?.on('data', (chunk) => { if (myRun === runSeq) broadcastRunOutput('stderr', { data: String(chunk) }); });
      proc.on('error', (e) => { if (myRun === runSeq) broadcastRunOutput('stderr', { data: `${e.message}\n` }); });
      proc.on('close', (code) => {
        runProcs.delete(proc);
        if (activeRunProcess === proc) activeRunProcess = [...runProcs].pop() ?? null;
        if (myRun !== runSeq) return;                 // a newer run already took over the console
        const duration = ((Date.now() - startedAt) / 1000).toFixed(2);
        broadcastRunOutput('exit', { code, duration, name: runConfig.name, remaining: runProcs.size });
      });

      res.writeHead(200);
      res.end(JSON.stringify({ success: true, config: runConfig }));
      return true;
    }

    if (pathname === '/api/run/stdin') {
      const { data } = await getBody();
      const alive = !!activeRunProcess?.stdin && typeof data === 'string';
      if (alive) activeRunProcess!.stdin!.write(data);
      res.writeHead(200);
      res.end(JSON.stringify({ success: alive }));
      return true;
    }

    if (pathname === '/api/run/stop') {
      for (const p of runProcs) killProcessTree(p.pid);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    // Proactive background LSP server warmup for open tabs & newly active files
    if (pathname === '/api/lsp/warmup') {
      const body = await getBody();
      const { language, workspacePath, filePath } = body;
      if (typeof language === 'string' && typeof workspacePath === 'string') noteLanguage(workspacePath, language);   // next start boots what you actually use
      void warmupLspServer(language, workspacePath, filePath).catch(() => {});   // never hold the HTTP connection open
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, started: true }));
      return true;
    }

    if (pathname === '/api/lsp/warmup-workspace') {
      const { workspacePath, eager } = await getBody();
      resetLspFailures();
      if (typeof workspacePath === 'string' && workspacePath) {
        activeWorkspace = workspacePath;
        if (!isBroadRoot(workspacePath)) { rememberWorkspace(workspacePath); knownWorkspaces.add(path.resolve(workspacePath)); }
      }
      const languages = typeof workspacePath === 'string' ? warmupWorkspace(workspacePath, eager !== false) : [];
      if (languages.includes('java')) void jdkImportCandidates('Object');   // spawns `jar tf src.zip`: only worth it for Java projects
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, languages }));
      return true;
    }

    if (pathname === '/api/lsp/documentSymbols') {
      const { language, filePath, code, workspacePath } = await getBody();
      const r = await lspDocumentSymbols(language, filePath, code, workspacePath);
      res.writeHead(200);
      res.end(JSON.stringify(r));
      return true;
    }

    if (pathname === '/api/lsp/close') {
      const { filePath } = await getBody();
      if (typeof filePath === 'string') closeDocument(filePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    if (pathname === '/api/lsp/sync') {
      const { language, filePath, code, workspacePath } = await getBody();
      let synced = false;
      if (typeof language === 'string' && typeof filePath === 'string' && typeof code === 'string') {
        synced = await syncDocument(language, filePath, code, workspacePath || '');
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, synced }));
      return true;
    }

    // Completion: the language server is the answer. Boot fallback (keywords/snippets/symbols) only when it cannot answer.
    if (pathname === '/api/lsp/completion') {
      const body = await getBody();
      const language = typeof body.language === 'string' ? body.language : '';
      const code = typeof body.code === 'string' ? body.code : '';
      const line = typeof body.line === 'number' ? body.line : 1;
      const column = typeof body.column === 'number' ? body.column : 1;
      const filePath = typeof body.filePath === 'string' ? body.filePath : '';
      const workspacePath = typeof body.workspacePath === 'string' ? body.workspacePath : '';
      const ctx = typeof body.ctx === 'string' ? body.ctx : 'code';   // 'code' | 'string' | 'classname' | 'comment' (client tokenizer)

      let aborted = false;
      res.on('close', () => { if (!res.writableFinished) aborted = true; });
      const send = (payload: object): boolean => { res.writeHead(200); res.end(JSON.stringify(payload)); return true; };

      if (ctx === 'comment') return send({ success: true, completions: [] });

      if (ctx === 'classname' && projectUsesTailwind(filePath, workspacePath)) {
        try {
          const ext = path.extname(filePath).toLowerCase();
          const twLanguage = ({ '.tsx': 'typescriptreact', '.jsx': 'javascriptreact', '.ts': 'typescript', '.js': 'javascript', '.vue': 'vue', '.css': 'css' } as Record<string, string>)[ext] ?? 'html';
          const tw = await lspTailwindCompletions(filePath, code, line, column, workspacePath, twLanguage);
          if (tw.success && tw.completions.length > 0) return send({ success: true, source: 'lsp', completions: tw.completions.slice(0, 300) });
        } catch (e) { console.error('[backendServer] tailwind LSP completion failed:', e); }
        return send({ success: true, completions: [] });          // client keeps its bundled catalogue as the only static gap-filler
      }

      let lspResult: LspCompletionResult = { success: false, completions: [] };
      try { lspResult = await lspCompletion(language, filePath, code, line, column, workspacePath); } catch {}
      if (aborted) return true;

      // A warm server that says "nothing" is right. A cold / importing one is not trusted.
      if (lspResult.success && (lspResult.completions.length > 0 || isLspReady(language, filePath, workspacePath))) {
        return send({
          success: true, source: 'lsp', isIncomplete: !!lspResult.isIncomplete,
          completions: lspResult.completions.map((c: any, i: number) => ({ ...c, sortText: `0_${c.sortText ?? String(i).padStart(5, '0')}` })),
        });
      }
      if (ctx === 'string' || ctx === 'classname') return send({ success: true, completions: [] });

      // isIncomplete => Monaco re-queries on the next keystroke until the real server answers
      return send({
        success: true, source: 'boot',
        isIncomplete: isLspStarting(language, filePath, workspacePath),
        completions: bootCompletions(language, linePrefixOf(code, line, column), workspacePath),
      });
    }
        if (pathname === '/api/lsp/workspace-changed') {
      const { workspacePath } = await getBody();
      if (typeof workspacePath === 'string' && workspacePath) notifyWorkspaceChanged(workspacePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    if (pathname === '/api/lsp/restart') {
      const { workspacePath, clean } = await getBody();
      restartAllLanguageServers(typeof workspacePath === 'string' ? workspacePath : activeWorkspace, clean === true);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    if (pathname === '/api/lsp/uses-tailwind') {
      const fp = url.searchParams.get('filePath') || '';
      const ws = url.searchParams.get('workspacePath') || '';
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, usesTailwind: projectUsesTailwind(fp, ws) }));
      return true;
    }

    if (pathname === '/api/lsp/documentColor') {
      const { filePath, code, workspacePath } = await getBody();
      let colors: any[] = [];
      const ws = typeof workspacePath === 'string' && workspacePath ? workspacePath : activeWorkspace;
      if (typeof filePath === 'string' && typeof code === 'string' && projectUsesTailwind(filePath, ws)) {
        const ext = path.extname(filePath).toLowerCase();
        const twLanguage = ({ '.tsx': 'typescriptreact', '.jsx': 'javascriptreact', '.ts': 'typescript', '.js': 'javascript', '.vue': 'vue', '.css': 'css' } as Record<string, string>)[ext] ?? 'html';
        colors = await lspTailwindColors(filePath, code, ws, twLanguage);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, colors }));
      return true;
    }

    if (pathname === '/api/fs/symbols') {
      const root = url.searchParams.get('path') || '';
      const q = (url.searchParams.get('q') || '').toLowerCase();
      const out: Array<{ name: string; kind: string; filePath: string; line: number; column: number; rank: number }> = [];
      if (root && q && fs.existsSync(root) && !isBroadRoot(root)) {
        assertTrusted(root, 'search symbols in');
        const rank = (n: string) => { const l = n.toLowerCase(); return l === q ? 0 : l.startsWith(q) ? 1 : l.includes(q) ? 2 : -1; };
        const seen = new Set<string>();
        // 1) real servers (any language that has one)
        for (const s of await lspWorkspaceSymbols(root, url.searchParams.get('q') || '')) {
          const r = rank(s.name);
          if (r < 0) continue;
          seen.add(`${s.filePath.toLowerCase()}:${s.line}:${s.name}`);
          out.push({ name: s.name, kind: s.kind, filePath: s.filePath, line: s.line, column: s.column, rank: r });
          allowRead(s.filePath);
        }
        // 2) cold index fills the rest (servers still booting / languages without a server)
        for (const [name, defs] of indexWorkspaceSymbols(root).symbols) {
          const r = rank(name);
          if (r < 0) continue;
          for (const d of defs) {
            if (seen.has(`${d.filePath.toLowerCase()}:${d.line}:${name}`)) continue;
            out.push({ name, kind: d.kind, filePath: d.filePath, line: d.line, column: d.column, rank: r + 3 });
            allowRead(d.filePath);
          }
          if (out.length > 400) break;
        }
        out.sort((a, b) => a.rank - b.rank || a.name.length - b.name.length);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, symbols: out.slice(0, 50) }));
      return true;
    }

    if (pathname === '/api/fs/find-files') {
      const root = url.searchParams.get('path') || '';
      const q = (url.searchParams.get('q') || '').trim();
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      let out: Array<{ name: string; path: string }> = [];
      if (root && fs.existsSync(root) && !isBroadRoot(root)) {
        assertTrusted(root, 'list files in');
        const files = await listFilesAsync(root);
        let rows = findRows.get(root);
        if (!rows || rows.src !== files) {
          rows = { src: files, items: files.map((p) => { const nm = path.basename(p); return { name: nm, nameL: nm.toLowerCase(), path: p, pathL: p.toLowerCase() }; }) };
          findRows.set(root, rows);
        }
        const items = rows.items;
        if (!q) out = items.slice(0, limit).map((r) => ({ name: r.name, path: r.path }));
        else {
          const ql = q.toLowerCase();
          const hits: Array<{ i: number; s: number }> = [];
          for (let i = 0; i < items.length; i++) {
            const r = items[i];
            const s = Math.max(fuzzyScore(q, r.name, ql, r.nameL) * 2, fuzzyScore(q, r.path, ql, r.pathL));
            if (s >= 0) hits.push({ i, s });
          }
          hits.sort((a, b) => b.s - a.s || items[a.i].name.localeCompare(items[b.i].name));
          out = hits.slice(0, limit).map(({ i }) => ({ name: items[i].name, path: items[i].path }));
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, files: out }));
      return true;
    }

    if (pathname === '/api/fs/list-files') {
      const root = url.searchParams.get('path') || '';
      let files: string[] = [];
      if (root && fs.existsSync(root) && !isBroadRoot(root)) {
        assertTrusted(root, 'list files in');
        const hit = fileListCache.get(root);
        if (hit && Date.now() - hit.t < 3_000) files = hit.files;
        else {
          files = (await listFilesAsync(root)).slice(0, 50000);
          if (fileListCache.size > 20) fileListCache.clear();
          fileListCache.set(root, { t: Date.now(), files });
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, files: files.map((f) => ({ name: path.basename(f), path: f })) }));
      return true;
    }

    // Lazy LSP Completion Item Resolve Endpoint (on-demand Javadoc, documentation, auto-imports)
    if (pathname === '/api/lsp/resolve') {
      const body = await getBody();
      const { language, filePath, workspacePath, item } = body;
      const resolved = await lspResolveItem(language, filePath, workspacePath, item);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, item: resolved }));
      return true;
    }

    // Go to Definition (Ctrl+Click / F12)
    if (pathname === '/api/lsp/definition') {
      const body = await getBody();
      const { word, line, column, filePath, code, workspacePath, language } = body;
      // Try real LSP definition first
      const lspDef = await lspDefinition(language, filePath, code, line, column, workspacePath);
      if (lspDef.found && lspDef.filePath && fs.existsSync(lspDef.filePath)) {
        allowRead(lspDef.filePath);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, ...lspDef }));
        return true;
      }
      if (isLspReady(language, filePath, workspacePath)) {      // a ready server's "not found" is the answer
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, found: false }));
        return true;
      }
      // Fall back to regex engine (only while no real server can answer)
      const def = await resolveSymbolDefinition(word, line, column, filePath, code, workspacePath);
      if (def?.found && def.filePath) allowRead(def.filePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ...def }));
      return true;
    }

    // Number of type parameters of the type under the cursor (List -> 1, Map -> 2), read from its real declaration
    if (pathname === '/api/lsp/typeParams') {
      const { language, filePath, code, line, column, name, workspacePath } = await getBody();
      let arity = 0;
      try {
        let def: any = await lspDefinition(language, filePath, code, line, column, workspacePath);
        if (!def?.found) def = await resolveSymbolDefinition(name, line, column, filePath, code, workspacePath);
        if (def?.found && def.filePath && fs.existsSync(def.filePath)) {
          const key = `${def.filePath}|${name}`;
          if (!arityCache.has(key) && fs.statSync(def.filePath).size < 2_000_000) {
            arityCache.set(key, countTypeParams(fs.readFileSync(def.filePath, 'utf-8'), String(name)));
          }
          arity = arityCache.get(key) ?? 0;
        }
      } catch {}
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, arity }));
      return true;
    }

    // Hover Tooltip (Resolved Datatype, Javadocs, Docstrings)
    if (pathname === '/api/lsp/hover') {
      const body = await getBody();
      const { word, line, column, filePath, code, workspacePath, language } = body;
      const lspHov = await lspHover(language, filePath, code, line, column, workspacePath);
      if (lspHov.found) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, ...lspHov }));
        return true;
      }
      if (isLspReady(language, filePath, workspacePath)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, found: false }));
        return true;
      }
      const hover = resolveSymbolHover(word, line, column, filePath, code, workspacePath, language);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, ...hover }));
      return true;
    }

    // Signature Help (Parameter Hints for methods and annotations)
    if (pathname === '/api/lsp/signature') {
      const body = await getBody();
      const { word, line, column, filePath, code, workspacePath, language } = body;
      const lspSig = await lspSignature(language, filePath, code, line, column, workspacePath);
      if (lspSig.found && lspSig.signatures && lspSig.signatures.length > 0) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, ...lspSig }));
        return true;
      }
      if (isLspReady(language, filePath, workspacePath)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, found: false, signatures: [] }));
        return true;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, found: false, signatures: [] }));   // never a fabricated signature
      return true;
    }

    // Code Actions / Quick Fixes (Alt+Enter)
    if (pathname === '/api/lsp/codeAction') {
      const body = await getBody();
      const { language, filePath, code, range, workspacePath, only } = body;
      const result = await lspCodeAction(language, filePath, code, range, workspacePath, Array.isArray(only) ? only : undefined);
      res.writeHead(200);
      res.end(JSON.stringify(result));
      return true;
    }

    if (pathname === '/api/lsp/codeActionResolve') {
      const { language, filePath, workspacePath, raw } = await getBody();
      res.writeHead(200);
      res.end(JSON.stringify(await lspCodeActionResolve(language, filePath, workspacePath, raw)));
      return true;
    }

    if (pathname === '/api/lsp/triggers') {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, triggers: lspTriggerCharacters() }));
      return true;
    }

    if (pathname === '/api/lsp/semanticLegend') {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, legend: SEMANTIC_LEGEND }));
      return true;
    }

    if (pathname === '/api/lsp/semanticTokens') {
      const { language, filePath, code, workspacePath } = await getBody();
      res.writeHead(200);
      res.end(JSON.stringify(await lspSemanticTokens(language, filePath, code, workspacePath)));
      return true;
    }

    if (pathname === '/api/lsp/request') {
      const body = await getBody();
      const { method, params, language, filePath, timeoutMs } = body;
      const workspacePath = body.workspacePath || activeWorkspace;
      try {
        const result = await lspRequest(method, params, language, filePath, workspacePath, timeoutMs, typeof body.code === 'string' ? body.code : undefined);
        if (result) allowUris(result);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, result }));
      } catch (e: any) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, error: e.message, unsupported: e?.name === 'LspUnsupportedError' }));
      }
      return true;
    }

    // Document Formatting (Ctrl+Alt+L)
    if (pathname === '/api/lsp/format') {
      const body = await getBody();
      const { language, filePath, code, workspacePath, options, range } = body;
      const result = await lspFormat(language, filePath, code, workspacePath, options, range);
      res.writeHead(200);
      res.end(JSON.stringify(result));
      return true;
    }

    // Symbol Rename (Shift+F6)
    if (pathname === '/api/lsp/rename') {
      const body = await getBody();
      const { language, filePath, code, line, column, newName, workspacePath } = body;
      const result = await lspRename(language, filePath, code, line, column, newName, workspacePath);
      res.writeHead(200);
      res.end(JSON.stringify(result));
      return true;
    }

    // Unresolved References & Quick Fix Diagnostics (/api/lsp/unresolved)
    if (pathname === '/api/lsp/unresolved') {
      const body = await getBody();
      const { language, code, filePath, workspacePath } = body;
      if (isLspReady(language, filePath, workspacePath)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, unresolved: [], lspActive: true }));
        return true;
      }
      if (isLspStarting(language, filePath, workspacePath)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, unresolved: [], pending: true }));
        return true;
      }
      const unresolved = detectUnresolvedSymbols(language, code, filePath, workspacePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, unresolved }));
      return true;
    }

    // Find Usages / References (Alt+F7)
    if (pathname === '/api/lsp/references') {
      const body = await getBody();
      const { word, language, filePath, code, line, column, workspacePath } = body;
      if (language && filePath && code && typeof line === 'number' && typeof column === 'number') {
        const lspRef = await lspReferences(language, filePath, code, line, column, workspacePath);
        if (lspRef.success && lspRef.references.length > 0) {
          for (const r of lspRef.references) if (r.filePath) allowRead(r.filePath);
          res.writeHead(200);
          res.end(JSON.stringify({ success: true, references: lspRef.references }));
          return true;
        }
      }
      if (isLspReady(language, filePath, workspacePath)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, references: [] }));
        return true;
      }
      let references: Array<{ filePath: string; line: number; column: number; lineContent: string; relPath: string }> = [];
      if (word && workspacePath && !isBroadRoot(workspacePath)) {
        // async, time-sliced scan with word boundaries
        const esc = String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        references = await searchWorkspaceFiles(workspacePath, `(?<![\\w$])${esc}(?![\\w$])`, true, true, undefined, 100);
        for (const r of references) if (r.filePath) allowRead(r.filePath);
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, references }));
      return true;
    }

    // LSP File Diagnostics
    if (pathname === '/api/lsp/diagnostics') {
      const filePath = url.searchParams.get('filePath') || '';
      const diagnostics = getFileDiagnostics(filePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, diagnostics }));
      return true;
    }

    // LSP Servers Health Status
    if (pathname === '/api/lsp/status') {
      const wsParam = url.searchParams.get('workspacePath') || '';
      const workspacePath = wsParam || process.cwd();
      if (wsParam && !warmedFromStatus.has(wsParam)) {      // two windows polling alternately used to flip activeWorkspace and re-run detection every poll
        warmedFromStatus.add(wsParam);
        if (!activeWorkspace) activeWorkspace = wsParam;
        warmupWorkspace(wsParam);
      }
      const servers = getLspServersStatus(workspacePath);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, servers }));
      return true;
    }

    // Find in Files (Ctrl+Shift+F)
    if (pathname === '/api/fs/grep') {
      const body = await getBody();
      const { workspacePath, query, isRegex, fileMask } = body;
      assertTrusted(workspacePath, 'search in');
      const caseSensitive = body.caseSensitive ?? body.isCaseSensitive ?? false;
      let aborted = false;                                  // client typed another character: stop scanning
      res.on('close', () => { if (!res.writableFinished) aborted = true; });
      const limit = Math.min(5000, Math.max(1, Number(body.limit) || 250));
      const matches = isBroadRoot(workspacePath || '') ? [] : await searchWorkspaceFiles(workspacePath, query, caseSensitive, isRegex, fileMask, limit, () => aborted);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, matches }));
      return true;
    }

    // Replace in Files (Ctrl+Shift+R)
    if (pathname === '/api/fs/replace-in-files') {
      const body = await getBody();
      const { workspacePath, query, replacement = '', isRegex, fileMask, filePaths, dryRun } = body;
      const caseSensitive = body.caseSensitive ?? body.isCaseSensitive ?? false;
      assertTrusted(workspacePath, 'replace in');
      const flags = caseSensitive ? 'gm' : 'gim';
      let matcher: RegExp;
      try {
        matcher = new RegExp(isRegex ? query : String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
      } catch (e: any) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: `Invalid regular expression: ${e.message}` }));
        return true;
      }
      if (isRegex && !regexIsSafe(String(query))) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'This regular expression can backtrack catastrophically (nested quantifiers). Simplify it.' }));
        return true;
      }
      const matches = isBroadRoot(workspacePath || '') ? [] : await searchWorkspaceFiles(workspacePath, query, caseSensitive, isRegex, fileMask, 1_000_000);
      if (dryRun === true) {                       // preview: nothing is written
        const byFile = new Map<string, { filePath: string; relPath: string; count: number; samples: Array<{ line: number; before: string; after: string }> }>();
        for (const m of matches) {
          let f = byFile.get(m.filePath);
          if (!f) { f = { filePath: m.filePath, relPath: m.relPath, count: 0, samples: [] }; byFile.set(m.filePath, f); }
          f.count++;
          if (f.samples.length < 3) {
            matcher.lastIndex = 0;
            const after = isRegex ? m.lineContent.replace(matcher, replacement) : m.lineContent.replace(matcher, () => replacement);
            f.samples.push({ line: m.line, before: m.lineContent, after });
          }
        }
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, files: [...byFile.values()].slice(0, 2000), total: matches.length }));
        return true;
      }
      const targets = Array.isArray(filePaths) && filePaths.length
        ? new Set<string>((filePaths as string[]).filter((f) => insidePath(workspacePath, f)))
        : new Set<string>(matches.map(m => m.filePath));
      const changedFiles: string[] = [];
      const skipped: string[] = [];
      let totalReplacements = 0;
      for (const fp of targets) {
        try {
          const st = await fs.promises.stat(fp);
          if (!st.isFile() || st.size > 8 * 1024 * 1024) continue;
          const tf = await readTextFile(fp);
          if (!tf) continue;                    // binary / not decodable: never touch it
          const content = tf.text;
          matcher.lastIndex = 0;
          const count = (content.match(matcher) || []).length;
          if (!count) continue;
          // literal mode must NOT interpret $1 / $& / $$ in the replacement text
          const next = isRegex ? content.replace(matcher, replacement) : content.replace(matcher, () => replacement);
          if (next === content) continue;
          if ((await fs.promises.stat(fp)).mtimeMs !== st.mtimeMs) { skipped.push(fp); continue; }   // changed meanwhile: never clobber it
          await snapshotExisting(fp, 'Before replace in files');          // Local History is the undo for a project-wide replace
          await writeFileSerial(fp, next, { encoding: tf.encoding, bom: tf.bom });
          changedFiles.push(fp);
          totalReplacements += count;
        } catch { skipped.push(fp); }
      }
      notifyWatchedFiles(changedFiles.map(p => ({ path: p, type: 2 })));
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, filesModified: changedFiles.length, totalReplacements, changedFiles, skipped }));
      return true;
    }

    if (pathname === '/api/fs/apply-text-edits') {
      const { changes } = await getBody();
      const written: string[] = [];
      for (const [uri, edits] of Object.entries<any[]>(changes || {})) {
        let fp = '';
        try { fp = fileURLToPath(uri); assertWritable(fp); } catch { continue; }
        if (!fs.existsSync(fp)) continue;
        const tf = await readTextFile(fp);
        if (!tf) continue;
        await writeFileSerial(fp, applyLspTextEdits(tf.text, edits), { encoding: tf.encoding, bom: tf.bom });
        written.push(fp);
      }
      notifyWatchedFiles(written.map((p) => ({ path: p, type: 2 as const })));
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, files: written }));
      return true;
    }

    if (pathname === '/api/env/pty') {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, available: await ptyAvailable() }));
      return true;
    }

    // ---------------- Git stash ----------------
    if (pathname === '/api/git/stash/list') {
      const gitDir = findGitRoot(url.searchParams.get('path') || '');
      if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: true, stashes: [] })); return true; }
      const r = await runGitResult(['stash', 'list', '--pretty=format:%gd%x1f%s%x1f%ar%x1e'], gitDir);
      const stashes = r.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
        const [ref, message, date] = rec.split('\x1f');
        return { index: Number((ref.match(/\{(\d+)\}/) || [])[1]), ref, message, date };
      });
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, stashes }));
      return true;
    }

    if (/^\/api\/git\/stash\/(push|apply|pop|drop)$/.test(pathname)) {
      const { repoPath, index, message, includeUntracked } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      const op = pathname.split('/').pop()!;
      let args: string[];
      if (op === 'push') {
        args = ['stash', 'push', ...(includeUntracked ? ['-u'] : []), ...(message ? ['-m', String(message)] : [])];
      } else {
        const n = Number(index);
        if (!Number.isInteger(n) || n < 0) throw new Error('Invalid stash index');
        args = ['stash', op, `stash@{${n}}`];
      }
      const r = await runGitResult(args, gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    // ---------------- Merge conflicts ----------------
    if (pathname === '/api/git/conflict-file') {
      const gitDir = findGitRoot(url.searchParams.get('path') || '');
      const file = url.searchParams.get('file') || '';
      const abs = gitDir ? path.resolve(gitDir, file) : '';
      if (!gitDir || !insidePath(gitDir, abs) || !fs.existsSync(abs)) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, error: 'File not found (deleted on one side?)' }));
        return true;
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, content: (await readTextFile(abs))?.text ?? '' }));
      return true;
    }

    if (pathname === '/api/git/resolve') {
      const { repoPath, file, content, side } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      const abs = path.resolve(gitDir, String(file || ''));
      if (!insidePath(gitDir, abs) || abs === path.resolve(gitDir)) throw new Error('Invalid file');
      if (side === 'ours' || side === 'theirs') {
        const c = await runGitResult(['checkout', `--${side}`, '--', file], gitDir);
        if (!c.ok) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: (c.out + c.err).trim() })); return true; }
      } else if (typeof content === 'string') {
        await writeFileSerial(abs, content);
      } else throw new Error('content or side required');
      const r = await runGitResult(['add', '-A', '--', file], gitDir);          // marks it resolved
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    // ---------------- File tree cut / copy / paste ----------------
    if (pathname === '/api/fs/paste') {
      const { sources, targetDir, mode } = await getBody();
      if (!Array.isArray(sources) || typeof targetDir !== 'string' || !fs.existsSync(targetDir) ||
          !fs.statSync(targetDir).isDirectory() || (mode !== 'copy' && mode !== 'cut')) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Invalid paste request' }));
        return true;
      }
      assertTrusted(targetDir, 'paste into');
      for (const s of sources as string[]) {
        if (mode === 'cut') assertTrusted(String(s), 'move'); else assertReadable(String(s));
      }
      const results: Array<{ from: string; to: string }> = [];
      const skipped: string[] = [];
      const updatedFiles: string[] = [];
      for (const src of sources as string[]) {
        if (!src || !fs.existsSync(src) || isBroadRoot(src)) { skipped.push(String(src)); continue; }
        if (mode === 'cut' && isSameFile(path.dirname(path.resolve(src)), targetDir)) continue;   // already there
        if (insidePath(src, targetDir)) { skipped.push(`${path.basename(src)} (cannot paste a folder into itself)`); continue; }
        const dest = uniqueDest(targetDir, path.basename(src), fs.statSync(src).isDirectory());
        if (mode === 'cut') {
          const up = await moveWithRefactor(src, dest, true);
          updatedFiles.push(...up);
        } else {
          fs.cpSync(src, dest, { recursive: true, errorOnExist: true, force: false });
        }
        results.push({ from: src, to: dest });
      }
      notifyWatchedFiles([
        ...results.flatMap((r) =>
          mode === 'cut'
            ? [{ path: r.from, type: 3 as const }, { path: r.to, type: 1 as const }]
            : [{ path: r.to, type: 1 as const }]),
        ...updatedFiles.map((p) => ({ path: p, type: 2 as const })),
      ]);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, results, skipped, updatedFiles }));
      return true;
    }

    // ---------------- Themes (installable, like extensions) ----------------
    if (pathname === '/api/themes') {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, themes: listThemes() }));
      return true;
    }
    if (pathname === '/api/themes/search') {
      const results = await searchOpenVsx(url.searchParams.get('q') || '');
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, results }));
      return true;
    }
    if (pathname === '/api/themes/install') {
      const b = await getBody();
      let installed;
      if (typeof b.json === 'string') installed = [installThemeFromJson(b.json, b.name, 'file')];
      else if (typeof b.url === 'string') installed = [await installThemeFromUrl(b.url)];
      else if (b.extension?.namespace && b.extension?.name) installed = await installThemeFromOpenVsx(String(b.extension.namespace), String(b.extension.name));
      else throw new Error('Nothing to install');
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, installed, themes: listThemes() }));
      return true;
    }
    if (pathname === '/api/themes/delete') {
      const { id } = await getBody();
      removeTheme(String(id));
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, themes: listThemes() }));
      return true;
    }

    if (pathname === '/api/git/cherry-pick') {
      const { repoPath, hash, action, mainline } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      let args: string[];
      if (action === 'abort' || action === 'continue') args = ['cherry-pick', `--${action}`];
      else if (action === 'revert') args = ['revert', '--no-edit', ...(mainline ? ['-m', '1'] : []), assertRef(hash)];
      else args = ['cherry-pick', ...(mainline ? ['-m', '1'] : []), assertRef(hash)];
      const r = await runGitResult(args, gitDir, { timeoutMs: 120_000 });
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/fetch') {
      const gitDir = findGitRoot(url.searchParams.get('path') || defaultDesktopDir);
      if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
      const remote = url.searchParams.get('remote');
      const r = await runGitResult(remote ? ['fetch', '--prune', assertRemote(remote)] : ['fetch', '--all', '--prune'], gitDir,
        { timeoutMs: 120_000, background: url.searchParams.get('background') === '1' });
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/rebase') {
      const { repoPath, onto, action } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      // --autostash: a dirty working tree no longer makes the rebase fail (IntelliJ does the same)
      const args = action === 'abort' || action === 'continue' || action === 'skip' ? ['rebase', `--${action}`] : ['rebase', '--autostash', assertRef(onto)];
      const r = await runGitResult(args, gitDir, { timeoutMs: 120_000 });
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    // ---------------- Interactive rebase ----------------
    if (pathname === '/api/git/rebase-todo') {
      const done = (payload: object) => { res.writeHead(200); res.end(JSON.stringify(payload)); return true; };
      const gitDir = findGitRoot(url.searchParams.get('path') || '');
      if (!gitDir) return done({ success: false, output: 'Not a git repository' });
      const onto = assertRef(url.searchParams.get('onto'));
      if (!(await runGitResult(['merge-base', '--is-ancestor', onto, 'HEAD'], gitDir)).ok) return done({ success: false, output: `'${onto}' is not an ancestor of HEAD` });
      const fmt = '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1e';
      const [logR, mergesR, upR] = await Promise.all([
        runGitResult(['log', '--reverse', '--no-merges', '--topo-order', `${onto}..HEAD`, fmt, '--'], gitDir),
        runGitResult(['rev-list', '--count', '--merges', `${onto}..HEAD`], gitDir),
        runGitResult(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], gitDir),
      ]);
      const upstream = upR.ok ? upR.out.trim() : '';
      const unpushed = new Set(upstream ? (await runGitResult(['rev-list', `${upstream}..HEAD`], gitDir)).out.split(/\r?\n/).filter(Boolean) : []);
      const commits = logR.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
        const [hash, shortHash, author, date, message] = rec.split('\x1f');
        return { hash, shortHash, author, date, message, pushed: !!upstream && !unpushed.has(hash) };
      });
      if (!commits.length) return done({ success: false, output: 'There are no commits to rebase' });
      if (commits.length > 300) return done({ success: false, output: `${commits.length} commits is too many for the interactive editor. Choose a closer base commit.` });
      return done({ success: true, commits, merges: Number(mergesR.out.trim()) || 0, upstream });
    }

    if (pathname === '/api/git/rebase-interactive') {
      const { repoPath, onto, todo } = await getBody();
      const fail = (output: string) => { res.writeHead(200); res.end(JSON.stringify({ success: false, output })); return true; };
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      assertRef(onto);
      const ACTIONS = new Set(['pick', 'reword', 'squash', 'fixup', 'drop']);
      if (!Array.isArray(todo) || !todo.length || todo.length > 500) return fail('Nothing to rebase');
      for (const t of todo) if (!t || !ACTIONS.has(t.action) || !/^[0-9a-f]{40,64}$/i.test(String(t.hash))) return fail('Invalid rebase plan');
      // the plan must hold exactly the commits git would replay: a missing line would silently DROP a commit
      const current = (await runGitResult(['rev-list', '--reverse', '--no-merges', '--topo-order', `${onto}..HEAD`], gitDir)).out.split(/\r?\n/).filter(Boolean);
      const planned = new Set<string>(todo.map((t: any) => String(t.hash).toLowerCase()));
      if (current.length !== todo.length || planned.size !== todo.length || !current.every((h) => planned.has(h.toLowerCase()))) {
        return fail('The commit list changed since the dialog was opened. Reopen it.');
      }
      const planDir = path.join(findGitDir(gitDir) || path.join(gitDir, '.git'), 'jetide-rebase');
      fs.rmSync(planDir, { recursive: true, force: true });
      fs.mkdirSync(planDir, { recursive: true });
      const q = (p: string) => `'${p.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;
      const melds = (a: string) => a === 'squash' || a === 'fixup';
      const lines: string[] = [];
      todo.forEach((t: any, i: number) => {
        lines.push(`${t.action === 'reword' ? 'pick' : t.action} ${t.hash}`);
        if (t.action === 'drop') return;
        let n = i + 1;
        while (todo[n]?.action === 'drop') n++;
        if (todo[n] && melds(todo[n].action)) return;                       // the group continues
        let h = i;
        while (h > 0 && (melds(todo[h].action) || todo[h].action === 'drop')) h--;
        const msg = typeof todo[h].message === 'string' ? todo[h].message.trim() : '';
        if (!msg) return;                                                   // group message = head + squashed messages (git default)
        const f = path.join(planDir, `msg${i}.txt`);
        fs.writeFileSync(f, msg + '\n', 'utf8');
        lines.push(`exec git commit --amend --no-verify -q -F ${q(f)}`);
      });
      const planFile = path.join(planDir, 'todo.txt');
      fs.writeFileSync(planFile, lines.join('\n') + '\n', 'utf8');

      // git runs `cp "$JETIDE_REBASE_TODO" "<its todo file>"` through its own sh: no helper script, same on every OS
      const r = await runGitResult(['rebase', '-i', '--autostash', onto], gitDir, {
        timeoutMs: 120_000,
        env: { GIT_SEQUENCE_EDITOR: 'cp "$JETIDE_REBASE_TODO"', JETIDE_REBASE_TODO: planFile.replace(/\\/g, '/') },
      });
      if (r.ok) fs.rmSync(planDir, { recursive: true, force: true });
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/tag') {
      const { repoPath, name, ref, message } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      assertRef(name);
      const args = ['tag', ...(message ? ['-a', name, '-m', String(message)] : [name]), ...(ref ? [assertRef(ref)] : [])];
      const r = await runGitResult(args, gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/reset') {
      const { repoPath, mode, to } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      if (!['soft', 'mixed', 'hard', 'keep'].includes(mode)) throw new Error('Invalid reset mode');
      const r = await runGitResult(['reset', `--${mode}`, assertRef(to || 'HEAD')], gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/remotes') {
      const gitDir = findGitRoot(url.searchParams.get('path') || '');
      const map = new Map<string, { name: string; fetchUrl: string; pushUrl: string }>();
      if (gitDir) {
        const r = await runGitResult(['remote', '-v'], gitDir);
        for (const l of r.out.split(/\r?\n/)) {
          const m = l.match(/^(\S+)\s+(.+?)\s+\((fetch|push)\)$/);
          if (!m) continue;
          const e = map.get(m[1]) ?? { name: m[1], fetchUrl: '', pushUrl: '' };
          if (m[3] === 'fetch') e.fetchUrl = m[2]; else e.pushUrl = m[2];
          map.set(m[1], e);
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, remotes: [...map.values()] }));
      return true;
    }

    if (pathname === '/api/git/remote') {
      const { repoPath, action, name, url: remoteUrl, newName } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      let args: string[];
      if (action === 'add') args = ['remote', 'add', assertRemote(name), assertRepoUrl(remoteUrl)];
      else if (action === 'set-url') args = ['remote', 'set-url', assertRemote(name), assertRepoUrl(remoteUrl)];
      else if (action === 'remove') args = ['remote', 'remove', assertRemote(name)];
      else if (action === 'rename') args = ['remote', 'rename', assertRemote(name), assertRemote(newName)];
      else throw new Error('Unknown remote action');
      const r = await runGitResult(args, gitDir);
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/git/patch') {
      const gitDir = findGitRoot(url.searchParams.get('path') || '');
      if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
      const files = url.searchParams.getAll('file');
      const tail = files.length ? ['--', ...files] : [];
      let r = await runGitResult(['diff', 'HEAD', '--binary', '--no-color', ...tail], gitDir, { timeoutMs: 60_000 });
      if (!r.ok) r = await runGitResult(['diff', '--cached', '--binary', '--no-color', ...tail], gitDir, { timeoutMs: 60_000 });   // repository without commits
      res.writeHead(200);
      // `git diff HEAD` never lists untracked files: append each one as a "new file" diff (--no-index leaves the real index untouched)
      const untracked = (await runGitResult(['ls-files', '--others', '--exclude-standard', '-z', ...tail], gitDir)).out
        .split('\0').filter((f) => f && !/(^|\/)\.jetide\//.test(f)).slice(0, 300);
      const chunks = await mapLimit(untracked, 8, async (f) =>
        (await runGitResult(['diff', '--no-index', '--binary', '--no-color', '--', '/dev/null', f], gitDir)).out);   // exit 1 = "differs": the diff is still on stdout
      let patch = r.out;
      for (const c of chunks) if (c) patch += (patch && !patch.endsWith('\n') ? '\n' : '') + c;
      res.end(JSON.stringify({ success: r.ok || chunks.some(Boolean), patch, output: r.err.trim() }));
      return true;
    }

    if (pathname === '/api/git/apply-patch') {
      const { repoPath, patch } = await getBody();
      const gitDir = findGitRoot(repoPath || '') || repoPath;
      if (typeof patch !== 'string' || !patch.trim()) { res.writeHead(400); res.end(JSON.stringify({ success: false, output: 'Empty patch' })); return true; }
      const r = await runGitWithInput(['apply', '--whitespace=nowarn'], gitDir, patch.endsWith('\n') ? patch : patch + '\n');
      res.writeHead(200);
      res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
      return true;
    }

    if (pathname === '/api/env/open-url') {
      const { url: target } = await getBody();
      if (typeof target !== 'string' || target.length > 2000 || !/^https?:\/\//i.test(target)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Only http(s) links can be opened' }));
        return true;
      }
      openExternal(target);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true }));
      return true;
    }

    if (pathname === '/api/git/clone') {
      const { url: repoUrl, parentDir, name } = await getBody();
      if (typeof repoUrl !== 'string' || repoUrl.startsWith('-') || !/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(repoUrl)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Unsupported repository URL' }));
        return true;
      }
      const folder = String(name || repoUrl.split('/').pop() || 'repo').replace(/\.git$/, '').replace(/[<>:"|?*\\/]/g, '_').trim();
      if (!folder || /^\.+$/.test(folder)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Invalid folder name' }));
        return true;
      }
      const parent = path.resolve(String(parentDir || os.homedir()));
      const dest = path.join(parent, folder);
      if (!insidePath(parent, dest)) {
        res.writeHead(400);
        res.end(JSON.stringify({ success: false, error: 'Invalid clone target' }));
        return true;
      }
      // outside your home folder a clone may only land in a folder you already opened / granted
      if (!insidePath(os.homedir(), dest)) assertTrusted(dest, 'clone into');
      if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
        res.writeHead(409);
        res.end(JSON.stringify({ success: false, error: `'${dest}' already exists and is not empty` }));
        return true;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const r = await runGitResult(['clone', '--', repoUrl, dest], path.dirname(dest), { timeoutMs: 10 * 60_000 });
      res.writeHead(200);
      if (r.ok) grantedPaths.add(path.resolve(dest));
      res.end(JSON.stringify({ success: r.ok, path: dest, output: (r.out + r.err).trim() }));
      return true;
    }



  } catch (error: any) {
    logLine('error', `API error on ${pathname}: ${error?.message || error}`, error);
    if (error?.needCode) {            // "send me the text again" is a handshake, not an error
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, needCode: true }));
      return true;
    }
    if ((error?.status || 500) >= 500) console.error('[backendServer] API error on', pathname, ':\n', error?.stack || error);
    res.writeHead(error?.status || 500);
    res.end(JSON.stringify({ success: false, error: error?.message ?? String(error), needCode: !!error?.needCode }));
    return true;
  }

  return false;
}


function countTypeParams(text: string, name: string): number {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`\\b(?:class|interface|struct|enum|trait|record|type|typealias|protocol|object)\\s+${esc}\\s*<`).exec(text);
  if (!m) return 0;
  let angle = 1, nest = 0, count = 1;
  for (let i = m.index + m[0].length; i < text.length && i - m.index < 800; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') nest++;
    else if (c === ')' || c === ']' || c === '}') nest--;
    else if (nest === 0) {
      if (c === '<') angle++;
      else if (c === '>' && text[i - 1] !== '-' && text[i - 1] !== '=') { if (--angle === 0) return count; }
      else if (c === ',' && angle === 1) count++;
    }
  }
  return 0;
}

/** Text of `line` up to `column` without splitting the whole document (this runs on every keystroke). */
function linePrefixOf(code: string, line: number, column: number): string {
  let start = 0;
  for (let i = 1; i < line; i++) {
    const nl = code.indexOf('\n', start);
    if (nl < 0) return '';
    start = nl + 1;
  }
  let end = code.indexOf('\n', start);
  if (end < 0) end = code.length;
  return code.slice(start, Math.min(end, start + Math.max(0, column - 1))).replace(/\r$/, '');
}

const insidePath = (parent: string, child: string): boolean => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/** rename() fails across drives (EXDEV): fall back to copy + delete. */
function moveSync(src: string, dest: string): void {
  try { fs.renameSync(src, dest); }
  catch (e: any) {
    if (e?.code !== 'EXDEV') throw e;
    fs.cpSync(src, dest, { recursive: true, errorOnExist: true, force: false });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/** "a.txt" -> "a copy.txt" -> "a copy 2.txt" */
function uniqueDest(dir: string, base: string, isDir: boolean): string {
  let dest = path.join(dir, base);
  if (!fs.existsSync(dest)) return dest;
  const ext = isDir ? '' : path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (let i = 1; i < 1000; i++) {
    dest = path.join(dir, `${stem} copy${i > 1 ? ` ${i}` : ''}${ext}`);
    if (!fs.existsSync(dest)) return dest;
  }
  throw new Error('Could not find a free name');
}

function applyLspTextEdits(
  text: string,
  edits: Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>
): string {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) starts.push(i + 1);
  }
  const off = (p: { line: number; character: number }) =>
    p.line >= starts.length ? text.length : Math.min(text.length, starts[p.line] + p.character);
  const sorted = edits.map((e) => ({ s: off(e.range.start), e: off(e.range.end), t: e.newText })).sort((a, b) => b.s - a.s);
  let out = text;
  for (const x of sorted) out = out.slice(0, x.s) + x.t + out.slice(x.e);
  return out;
}

function workspaceOf(p: string): string {
  const abs = path.resolve(p);
  for (const w of [...knownWorkspaces, ...grantedPaths]) {
    if (insidePath(w, abs)) return w;
  }
  return path.dirname(abs);
}

function collectJavaFiles(dir: string): string[] {
  let res: string[] = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) res.push(...collectJavaFiles(full));
      else if (e.name.endsWith('.java')) res.push(full);
    }
  } catch {}
  return res;
}

async function fixJavaPackagesAfterMove(oldPath: string, newPath: string, updatedFiles: string[]): Promise<void> {
  const isDir = fs.existsSync(newPath) && fs.statSync(newPath).isDirectory();
  const javaFiles = isDir ? collectJavaFiles(newPath) : (newPath.endsWith('.java') ? [newPath] : []);
  for (const jf of javaFiles) {
    const pkg = javaPackageFromSourceRoot(jf) || detectJavaPackageForPath(path.dirname(jf));
    const cur = await readTextFile(jf);
    if (!cur) continue;
    let text = cur.text;
    const hasPkg = /^\s*package\s+[\w.]+\s*;/m.test(text);
    if (pkg) {
      if (hasPkg) {
        text = text.replace(/^\s*package\s+[\w.]+\s*;/m, `package ${pkg};`);
      } else {
        text = `package ${pkg};\n\n` + text;
      }
    } else if (hasPkg) {
      text = text.replace(/^\s*package\s+[\w.]+\s*;\r?\n?/m, '');
    }
    if (text !== cur.text) {
      await writeFileSerial(jf, text, { encoding: cur.encoding, bom: cur.bom });
      updatedFiles.push(jf);
    }
  }
}

async function moveWithRefactor(oldPath: string, targetNewPath: string, updateImports = true): Promise<string[]> {
  const edits = updateImports === false ? undefined : await lspWillRenameFiles(oldPath, targetNewPath).catch(() => undefined);
  const updated: string[] = [];
  if (edits) {
    for (const [uri, list] of Object.entries(edits)) {
      let fp = '';
      try { fp = fileURLToPath(uri); assertWritable(fp); } catch { continue; }
      const tf = await readTextFile(fp);
      if (!tf) continue;
      await writeFileSerial(fp, applyLspTextEdits(tf.text, list), { encoding: tf.encoding, bom: tf.bom });
      updated.push(fp);
    }
  }
  moveSync(oldPath, targetNewPath);
  const mapped = updated.map((f) => {
    const rel = path.relative(oldPath, f);
    return !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(targetNewPath, rel) : f;
  });
  await fixJavaPackagesAfterMove(oldPath, targetNewPath, mapped);
  return mapped;
}

// Helpers
async function readDirectoryTree(dirPath: string, maxDepth: number, currentDepth = 0, expand?: Set<string>): Promise<FileNode[]> {
  if (currentDepth > maxDepth && !expand?.has(dirPath)) return [];
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(dirPath, { withFileTypes: true }); } catch { return []; }

  const filtered = entries.filter((e) => !ALWAYS_HIDDEN.has(e.name) && !e.name.endsWith('.pyc') && !e.name.endsWith('.pyo'));
  const nodes = await mapLimit(
    filtered,
    32,
    async (entry): Promise<FileNode> => {
      const fullPath = path.join(dirPath, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) { try { isDir = (await fs.promises.stat(fullPath)).isDirectory(); } catch {} }
      const node: FileNode = {
        id: fullPath, name: entry.name, path: fullPath, isDir,
        extension: isDir ? undefined : path.extname(entry.name).toLowerCase(),
      };
      if (isDir && ((currentDepth < maxDepth && !HEAVY_DIRS.has(entry.name)) || expand?.has(fullPath))) {
        node.children = await readDirectoryTree(fullPath, maxDepth, currentDepth + 1, expand);
      }
      if (!isDir && entry.name.endsWith('.java')) node.javaKind = await javaKindOf(fullPath);
      return node;
    }
  );

  return nodes.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
}

function findGitRoot(startPath: string): string | null {
  let cur = startPath;
  while (cur && cur !== path.dirname(cur)) {
    if (fs.existsSync(path.join(cur, '.git'))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return null;
}

/** The real .git directory (a file in worktrees / submodules), without spawning git. */
function realGitDir(root: string): string {
  const g = path.join(root, '.git');
  try {
    if (fs.statSync(g).isDirectory()) return g;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8'));
    return m ? path.resolve(root, m[1].trim()) : '';
  } catch { return ''; }
}
function findGitDir(root: string): string { return realGitDir(root); }

function parseCommandLine(cmd: string): string[] {
  const args: string[] = [];
  let current = '';
  let inQuotes = false;
  let quoteChar = '';

  for (let i = 0; i < cmd.length; i++) {
    const char = cmd[i];
    if ((char === '"' || char === "'") && (!inQuotes || quoteChar === char)) {
      inQuotes = !inQuotes;
      quoteChar = inQuotes ? char : '';
    } else if (/\s/.test(char) && !inQuotes) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}

// GIT_EDITOR=true accepts the default message instead of opening an editor nobody can see
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_MESSAGES: 'C', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' };

interface GitResult { ok: boolean; out: string; err: string; code: number }

/** Like runGitResult, but feeds `input` to stdin (git apply, ...). */
function runGitWithInput(args: string[], cwd: string, input: string, timeoutMs = 60_000): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      userSettings.gitPath || 'git',
      ['-c', 'core.quotePath=false', ...args],
      { cwd, maxBuffer: 64 * 1024 * 1024, env: GIT_ENV, timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) refreshDiskDocs();
        resolve({ ok: !err, out: String(stdout), err: String(stderr), code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0 });
      }
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

const NETWORK_CMDS = new Set(['pull', 'push', 'fetch', 'clone', 'ls-remote']);
const PROGRESS_LINE = /^(?:remote:\s*)?([A-Za-z][A-Za-z ]*?):\s+(\d{1,3})%/;
const MAX_ERR = 256 * 1024;

const GIT_HINTS: Array<[RegExp, string]> = [
  [/Authentication failed|could not read (Username|Password)|Invalid username or password|HTTP Basic: Access denied|Support for password authentication was removed/i, 'Check your credentials. Hosts like GitHub need a personal access token instead of your account password.'],
  [/Permission denied \(publickey/i, 'The SSH key was not accepted. Add your public key to the host, or switch the remote to HTTPS (Git > Manage Remotes).'],
  [/Host key verification failed/i, 'Trust the host once from a terminal (ssh -T git@<host>), then retry.'],
  [/non-fast-forward|Updates were rejected because|failed to push some refs|fetch first/i, 'The remote has newer commits. Pull first (Ctrl+T), or use Force push only if you really intend to overwrite them.'],
  [/refusing to merge unrelated histories/i, 'The two branches share no history. Merge with --allow-unrelated-histories from a terminal if that is intended.'],
  [/would be overwritten by (merge|checkout)|Please commit your changes or stash them/i, 'Commit, stash or roll back your local changes first.'],
  [/CONFLICT|Automatic merge failed|fix conflicts/i, 'Resolve the conflicts in the Commit window, then commit.'],
  [/index\.lock/i, 'Another git process is running or crashed. If none is running, delete .git/index.lock.'],
  [/Could not resolve host|unable to access|Failed to connect|Connection timed out|Connection refused|Network is unreachable/i, 'Network problem: check your connection or proxy settings.'],
  [/no upstream branch|has no upstream/i, 'This branch has no remote branch yet. Use Push and choose the target branch once.'],
  [/Please tell me who you are|unable to auto-detect email address|empty ident name/i, 'Set your identity: git config --global user.name "Your Name" and user.email "you@example.com".'],
  [/hook (declined|failed)|pre-(commit|push) hook/i, 'A git hook rejected this. Fix what it reports, or untick "Run Git hooks" in the Push dialog.'],
  [/not a git repository/i, 'This folder is not a git repository (use "Enable VCS" in the toolbar).'],
  [/detached HEAD/i, 'You are on a detached HEAD: create a branch before committing, or the commits can get lost.'],
];
function gitHint(text: string): string | undefined {
  for (const [re, hint] of GIT_HINTS) if (re.test(text)) return hint;
  return undefined;
}
const withHint = (err: string): string => {
  const h = gitHint(err);
  return h ? `${err.trimEnd()}\nHint: ${h}\n` : err;
};

/** Network commands may ask for credentials: git/ssh call the askpass helper, which asks the open IDE window. Background fetches never prompt. */
function gitEnvFor(op: string, interactive: boolean): NodeJS.ProcessEnv {
  if (!interactive) return GIT_ENV;
  try {
    const f = askpassFiles();
    return {
      ...GIT_ENV,
      GIT_ASKPASS: f.sh, SSH_ASKPASS: f.sh, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0',
      JETIDE_ASKPASS_NODE: f.node, JETIDE_ASKPASS_MAIN: f.main, JETIDE_ASKPASS_SECRET: ASKPASS_SECRET,
      JETIDE_ASKPASS_PORT: String(backendPort || Number(process.env.JETIDE_PORT) || 5174), JETIDE_OP: op,
    };
  } catch { return GIT_ENV; }
}

/** pull / push / fetch / clone: streams stderr so `--progress` output becomes live progress; cancellable by operation id. */
function runGitStreaming(args: string[], cwd: string, opts: { timeoutMs?: number; background?: boolean }): Promise<GitResult> {
  return new Promise((resolve) => {
    const op = opStore.getStore()?.op || '';
    const full = args[0] !== 'ls-remote' && !args.includes('--progress') ? [args[0], '--progress', ...args.slice(1)] : args;
    let child: ChildProcess;
    try {
      child = spawn(userSettings.gitPath || 'git', ['-c', 'core.quotePath=false', ...full], {
        cwd,
        env: gitEnvFor(op, !opts.background),
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e: any) { resolve({ ok: false, out: '', err: withHint(String(e.message)), code: 1 }); return; }
    const entry = { child, cancelled: false };
    if (op) activeGitOps.set(op, entry);
    let out = '', err = '', tail = '', timedOut = false, lastSent = 0, done = false;
    const clip = (s: string) => (s.length > MAX_ERR ? s.slice(-MAX_ERR) : s);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => { out = clip(out + d); });
    const onLine = (line: string) => {
      const m = PROGRESS_LINE.exec(line.trim());
      if (m) {
        const now = Date.now();
        if (op && now - lastSent > 150) { lastSent = now; broadcastDiag({ type: 'git-progress', op, label: m[1].trim(), percent: Number(m[2]) }); }
        return;                                           // progress is not an error message
      }
      if (line.trim()) err = clip(err + line + '\n');
    };
    child.stderr?.on('data', (d: string) => {
      tail += d;
      const parts = tail.split(/[\r\n]+/);
      tail = parts.pop() || '';
      parts.forEach(onLine);
    });
    const timer = setTimeout(() => { timedOut = true; killProcessTree(child.pid); }, opts.timeoutMs ?? 10 * 60_000);
    const finish = (code: number | null, spawnErr?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (tail) onLine(tail);
      if (op) activeGitOps.delete(op);
      if (spawnErr) err += spawnErr.message + '\n';
      if (entry.cancelled) err += 'Cancelled by user\n';
      else if (timedOut) err += 'git timed out\n';
      const ok = code === 0 && !spawnErr && !entry.cancelled && !timedOut;
      if (ok) refreshDiskDocs();
      resolve({ ok, out, err: ok ? err : withHint(err), code: code ?? 1 });
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  });
}

function runGitResult(args: string[], cwd: string, opts: { timeoutMs?: number; background?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<GitResult> {
  const cleanArgs = args.filter((a) => a !== undefined && a !== null && a !== '');
  if (NETWORK_CMDS.has(cleanArgs[0] || '')) {
    return runGitStreaming(cleanArgs, cwd, { ...opts, timeoutMs: Math.max(opts.timeoutMs ?? 0, 10 * 60_000) });
  }
  return new Promise((resolve) => {
    execFile(
      userSettings.gitPath || 'git',
      ['-c', 'core.quotePath=false', ...cleanArgs],
      { cwd, maxBuffer: 64 * 1024 * 1024, env: opts.env ? { ...GIT_ENV, ...opts.env } : GIT_ENV, timeout: opts.timeoutMs ?? 30_000, windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
        if (/^(pull|checkout|merge|reset|rebase|stash|cherry-pick|revert)$/.test(cleanArgs[0] || '')) refreshDiskDocs();   // a CONFLICTED merge / rebase also rewrites files
        resolve({ ok: !err, out: String(stdout), err: err ? withHint(String(stderr)) : String(stderr), code });
      }
    );
  });
}

/** Legacy string API kept for the read-only callers. */
function runGit(args: string[], cwd: string): Promise<string> {
  return runGitResult(args, cwd).then((r) => (r.ok ? r.out : r.err || r.out));
}

// Safe wrapper that parses command string into argument vector
function execGit(cmd: string, cwd: string): Promise<string> {
  return runGit(parseCommandLine(cmd.trim()), cwd);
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

const blameCache = new BoundedMap<string, { mtimeMs: number; head: string; lines: GitBlameLine[]; content: string }>(200);
const userNameCache = new BoundedMap<string, string>(50);

function formatRelativeTime(epochSeconds: number): string {
  if (!epochSeconds) return '';
  const now = Math.floor(Date.now() / 1000);
  const diffSec = Math.max(0, now - epochSeconds);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return 'yesterday';
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo ago`;
  const diffYear = Math.floor(diffDay / 365);
  return `${diffYear}y ago`;
}

export function parseGitBlamePorcelain(raw: string): GitBlameLine[] {
  const lines: GitBlameLine[] = [];
  const rawLines = raw.split(/\r?\n/);
  let i = 0;
  const commitMeta = new Map<string, { author: string; authorMail: string; authorTime: number; summary: string }>();

  while (i < rawLines.length) {
    const headerLine = rawLines[i];
    if (!headerLine.trim()) {
      i++;
      continue;
    }

    const headerMatch = headerLine.match(/^([0-9a-fA-F]{40,64})\s+(\d+)\s+(\d+)/);
    if (!headerMatch) {
      i++;
      continue;
    }

    const hash = headerMatch[1];
    const finalLine = parseInt(headerMatch[3], 10);
    let author = 'Unknown';
    let authorMail = '';
    let authorTime = 0;
    let summary = '';

    i++;
    while (i < rawLines.length && !rawLines[i].startsWith('\t')) {
      const line = rawLines[i];
      if (line.startsWith('author ')) {
        author = line.substring(7).trim();
      } else if (line.startsWith('author-mail ')) {
        authorMail = line.substring(12).replace(/[<>]/g, '').trim();
      } else if (line.startsWith('author-time ')) {
        authorTime = parseInt(line.substring(12).trim(), 10) || 0;
      } else if (line.startsWith('summary ')) {
        summary = line.substring(8).trim();
      }
      i++;
    }

    if (i < rawLines.length && rawLines[i].startsWith('\t')) {
      i++;
    }

    if (/^0+$/.test(hash)) {
      author = 'Uncommitted changes';
      summary = 'Not committed';
      authorTime = 0;
    } else if (author === 'Unknown' && commitMeta.has(hash)) {
      const cached = commitMeta.get(hash)!;
      author = cached.author;
      authorMail = cached.authorMail;
      authorTime = cached.authorTime;
      summary = cached.summary;
    } else {
      commitMeta.set(hash, { author, authorMail, authorTime, summary });
    }

    lines.push({
      line: finalLine,
      hash,
      shortHash: hash.substring(0, 7),
      author,
      authorMail,
      authorTime,
      relativeTime: formatRelativeTime(authorTime),
      dateStr: authorTime ? new Date(authorTime * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '',
      summary,
    });
  }

  return lines;
}

function isSameFile(p1: string, p2: string): boolean {
  if (!p1 || !p2) return false;
  try {
    const n1 = path.resolve(p1).replace(/\\/g, '/').toLowerCase();
    const n2 = path.resolve(p2).replace(/\\/g, '/').toLowerCase();
    return n1 === n2;
  } catch {
    return false;
  }
}

/** Blanks out comments and string literals (same length, newlines kept) so regex scanners only see code. */
function maskNonCode(code: string, language: string): string {
  const py = language === 'python';
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  let out = '';
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    let end = -1;
    if (!py && c === '/' && n === '/') {
      end = code.indexOf('\n', i); if (end < 0) end = code.length;
    } else if (!py && c === '/' && n === '*') {
      end = code.indexOf('*/', i + 2); end = end < 0 ? code.length : end + 2;
    } else if (py && c === '#') {
      end = code.indexOf('\n', i); if (end < 0) end = code.length;
    } else if ((py || language === 'java') && (code.startsWith('"""', i) || (py && code.startsWith("'''", i)))) {
      const q = code.substr(i, 3);
      end = code.indexOf(q, i + 3); end = end < 0 ? code.length : end + 3;
    } else if (c === '"' || c === "'" || (c === '`' && language !== 'java' && !py)) {
      let j = i + 1;
      while (j < code.length && code[j] !== c && (code[j] !== '\n' || c === '`')) { if (code[j] === '\\') j++; j++; }
      end = Math.min(code.length, j + 1);
    }
    if (end < 0) { out += c; i++; } else { out += blank(code.slice(i, end)); i = end; }
  }
  return out;
}

function detectUnresolvedSymbols(
  language: string,
  code: string,
  filePath: string,
  workspacePath: string
): Array<{
  symbol: string;
  line: number;
  startColumn: number;
  endColumn: number;
  candidates: Array<{ label: string; importStatement: string }>;
}> {
  if (!code || !language) return [];
  const results: Array<{
    symbol: string;
    line: number;
    startColumn: number;
    endColumn: number;
    candidates: Array<{ label: string; importStatement: string }>;
  }> = [];

  const lines = maskNonCode(code, language).split('\n');

  // JAVA
  if (language === 'java') {
    const importedSimpleNames = new Set<string>();
    const wildcardPackages = new Set<string>();

    for (const l of lines) {
      const impMatch = l.match(/^\s*import\s+(?:static\s+)?([^;]+);/);
      if (impMatch) {
        const full = impMatch[1].trim();
        if (full.endsWith('.*')) {
          wildcardPackages.add(full.slice(0, -2));
        } else {
          const parts = full.split('.');
          importedSimpleNames.add(parts[parts.length - 1]);
        }
      }
    }

    const inScopeLocal = new Set<string>();
    for (const l of lines) {
      const declMatch = l.match(/\b(?:class|interface|enum|record|@interface)\s+([A-Za-z0-9_]+)/);
      if (declMatch) inScopeLocal.add(declMatch[1]);
    }

    const javaLangDefaults = { has: (n: string) => isJdkLangClass(n) };   // the call sites keep using .has()

    const javaKeywords = new Set([
      'public', 'private', 'protected', 'static', 'final', 'abstract', 'void', 'int',
      'long', 'double', 'float', 'boolean', 'byte', 'short', 'char', 'return', 'new',
      'this', 'super', 'class', 'interface', 'enum', 'record', 'extends', 'implements',
      'throws', 'throw', 'try', 'catch', 'finally', 'if', 'else', 'while', 'for',
      'switch', 'case', 'default', 'break', 'continue', 'instanceof', 'null', 'true',
      'false', 'var', 'const', 'goto', 'native', 'synchronized', 'transient', 'volatile'
    ]);

    const jdkCandidates = (n: string) =>
      jdkImportCandidates(n).map((fqn) => ({ label: fqn, importStatement: `import ${fqn};` }));
    const fqnOfStmt = (s: string) => /^import\s+(?:static\s+)?([\w.]+);/.exec(s)?.[1] ?? '';
    const pkgOfStmt = (s: string) => fqnOfStmt(s).replace(/\.[^.]+$/, '');

    let currentPackage = '';
    const pkgMatch = code.match(/^\s*package\s+([^;]+);/m);
    if (pkgMatch) {
      currentPackage = pkgMatch[1].trim();
    }

    const effectiveRoot = findProjectRoot(filePath, workspacePath, 'java');
    const wsSymbols = effectiveRoot ? indexWorkspaceAllSymbols(effectiveRoot) : (workspacePath ? indexWorkspaceAllSymbols(workspacePath) : new Map());

    for (let i = 0; i < lines.length; i++) {
      const lineStr = lines[i];
      if (lineStr.trim().startsWith('//') || lineStr.trim().startsWith('*') || lineStr.trim().startsWith('import ') || lineStr.trim().startsWith('package ')) {
        continue;
      }

      // Annotations
      const annRegex = /@([A-Za-z0-9_]+)\b/g;
      let m: RegExpExecArray | null;
      while ((m = annRegex.exec(lineStr)) !== null) {
        const name = m[1];
        if (importedSimpleNames.has(name) || inScopeLocal.has(name) || javaLangDefaults.has(name)) continue;

        const learned = importCandidates(workspacePath, 'java', name);
        if (learned.some((s) => wildcardPackages.has(pkgOfStmt(s)))) continue;
        const candidates = [...jdkCandidates(name), ...learned.map((s) => ({ label: fqnOfStmt(s) || name, importStatement: s }))];
        const isCoveredByWildcard = candidates.some(c => {
          const match = c.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
          return match && wildcardPackages.has(match[1]);
        });
        if (isCoveredByWildcard) continue;

        const wsSym = wsSymbols.get(name) || wsSymbols.get(`@${name}`);
        if (wsSym && wsSym.language === 'java' && wsSym.importStatement) {
          const wsMatch = wsSym.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
          if (wsMatch && (wildcardPackages.has(wsMatch[1]) || (currentPackage && wsMatch[1] === currentPackage))) {
            continue;
          }
          if (!candidates.some((c: any) => c.importStatement === wsSym.importStatement)) {
            candidates.push({ label: wsSym.name, importStatement: wsSym.importStatement });
          }
        }
        if (candidates.length > 0) {
          results.push({
            symbol: `@${name}`,
            line: i + 1,
            startColumn: m.index + 1,
            endColumn: m.index + 1 + m[0].length,
            candidates,
          });
        }
      }

      // Types & Classes
      const idRegex = /\b([A-Z][a-zA-Z0-9_]*)\b/g;
      while ((m = idRegex.exec(lineStr)) !== null) {
        if (m.index > 0 && (lineStr[m.index - 1] === '@' || lineStr[m.index - 1] === '.')) continue;
        const name = m[1];
        if (importedSimpleNames.has(name) || inScopeLocal.has(name) || javaLangDefaults.has(name) || javaKeywords.has(name)) continue;

        // how THIS project already imports the name (Spring / Lombok / JPA ... are learned from its own sources)
        const seen = importCandidates(workspacePath, 'java', name);
        if (seen.some((s) => wildcardPackages.has(pkgOfStmt(s)))) continue;
        if (currentPackage && seen.some((s) => pkgOfStmt(s) === currentPackage)) continue;   // same package: no import needed

        const candidates = jdkCandidates(name);
        for (const s of seen) {
          if (!candidates.some((c) => c.importStatement === s)) candidates.push({ label: fqnOfStmt(s) || name, importStatement: s });
        }
        const isCoveredByWildcard = candidates.some(c => {
          const match = c.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
          return match && wildcardPackages.has(match[1]);
        });
        if (isCoveredByWildcard) continue;

        const wsSym = wsSymbols.get(name);
        if (wsSym && wsSym.language === 'java' && wsSym.importStatement) {
          if (isSameFile(wsSym.filePath, filePath)) {
            continue;
          }
          const wsMatch = wsSym.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
          if (wsMatch && (wildcardPackages.has(wsMatch[1]) || (currentPackage && wsMatch[1] === currentPackage))) {
            continue;
          }
          if (!candidates.some((c: any) => c.importStatement === wsSym.importStatement)) {
            candidates.push({ label: wsSym.name, importStatement: wsSym.importStatement });
          }
        }
        if (candidates.length > 0) {
          results.push({
            symbol: name,
            line: i + 1,
            startColumn: m.index + 1,
            endColumn: m.index + 1 + m[0].length,
            candidates,
          });
        }
      }
    }
  }

  // TYPESCRIPT / JAVASCRIPT / REACT
  else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
    // 1. Index local in-scope declarations so local variables, components, types are never flagged
    const inScopeLocal = new Set<string>();
    for (const l of lines) {
      // Declarations: function, class, interface, type, enum
      const declMatches = l.matchAll(/\b(?:function\*?|class|interface|type|enum)\s+([A-Za-z0-9_]+)/g);
      for (const dm of declMatches) {
        if (dm[1]) inScopeLocal.add(dm[1]);
      }

      // Variable declarations: const, let, var
      const varMatches = l.matchAll(/\b(?:const|let|var)\s+([A-Za-z0-9_]+)/g);
      for (const vm of varMatches) {
        if (vm[1]) inScopeLocal.add(vm[1]);
      }

      // Destructured variable declarations: const { foo, bar: alias } = ...
      const destructureMatches = l.matchAll(/\b(?:const|let|var)\s+\{([^}]+)\}/g);
      for (const dm of destructureMatches) {
        dm[1].split(',').forEach((s: string) => {
          const sym = s.trim().split(/\s*:\s*/)[0].trim().split(/\s+as\s+/)[0].trim();
          if (/^[a-zA-Z0-9_]+$/.test(sym)) inScopeLocal.add(sym);
        });
      }
    }

    // 2. Collect all imported symbols (single & multi-line imports)
    const importedSymbols = new Set<string>();
    const impRegex = /import\s+(?:([a-zA-Z0-9_]+)\s*,?\s*)?(?:\{([^}]+)\})?\s*from/g;
    let impM: RegExpExecArray | null;
    while ((impM = impRegex.exec(code)) !== null) {
      if (impM[1]) importedSymbols.add(impM[1].trim());
      if (impM[2]) {
        impM[2].split(',').forEach((s: string) => {
          const sym = s.trim().split(/\s+as\s+/)[0].trim();
          if (sym) importedSymbols.add(sym);
        });
      }
    }
    const starImpRegex = /import\s+\*\s+as\s+([a-zA-Z0-9_]+)\s+from/g;
    while ((impM = starImpRegex.exec(code)) !== null) {
      if (impM[1]) importedSymbols.add(impM[1].trim());
    }

    const effectiveRoot = findProjectRoot(filePath, workspacePath, 'typescript');
    const root = effectiveRoot || workspacePath;
    const globalNames = tsGlobalNames(root);                // lib.dom / lib.es* / @types/node, read from the real .d.ts files
    const reactNames = typesExportNames(root, 'react');     // hooks, FC, ReactNode ... from @types/react
    const wsSymbols = effectiveRoot ? indexWorkspaceAllSymbols(effectiveRoot) : (workspacePath ? indexWorkspaceAllSymbols(workspacePath) : new Map());

    for (let i = 0; i < lines.length; i++) {
      const lineStr = lines[i];
      if (lineStr.trim().startsWith('//') || lineStr.trim().startsWith('*') || lineStr.trim().startsWith('import ')) continue;

      const idRegex = /\b([A-Z][a-zA-Z0-9_]*|use[A-Z][a-zA-Z0-9_]*)\b/g;
      let m: RegExpExecArray | null;
      while ((m = idRegex.exec(lineStr)) !== null) {
        if (m.index > 0 && (lineStr[m.index - 1] === '.' || lineStr[m.index - 1] === '@')) continue;
        const name = m[1];
        if (importedSymbols.has(name) || inScopeLocal.has(name) || globalNames.has(name)) continue;

        // Skip if this token is on the left-hand side of a declaration
        const prefix = lineStr.substring(0, m.index).trim();
        if (/(?:const|let|var|function\*?|class|interface|type|enum)\s*$/.test(prefix)) continue;
        if (/(?:export\s+(?:default\s+)?(?:const|let|var|function\*?|class|interface|type|enum))\s*$/.test(prefix)) continue;

        // Skip if it's an object property key, e.g. `{ Name: value }`
        const afterPrefix = lineStr.substring(m.index + m[0].length).trim();
        if (afterPrefix.startsWith(':') && !afterPrefix.startsWith('::')) {
          if (prefix.endsWith('{') || prefix.endsWith(',')) continue;
        }

        const candidates: Array<{ label: string; importStatement: string }> = [];
        if (reactNames.has(name)) candidates.push({ label: `react.${name}`, importStatement: `import { ${name} } from 'react';` });
        for (const stmt of importCandidates(workspacePath, 'js', name)) {
          if (!candidates.some((c) => c.importStatement === stmt)) {
            candidates.push({ label: /from '([^']+)'/.exec(stmt)?.[1] ?? name, importStatement: stmt });
          }
        }

        const wsSym = wsSymbols.get(name);
        if (wsSym && ['typescript', 'javascript'].includes(wsSym.language)) {
          // Guard: Never import from the same file!
          if (isSameFile(wsSym.filePath, filePath)) {
            continue;
          }
          const fromDir = path.dirname(path.resolve(filePath));
          const toFile = path.resolve(wsSym.filePath);
          let cleanRel = path.relative(fromDir, toFile).replace(/\\/g, '/').replace(/\.(tsx?|jsx?)$/, '');
          if (/^[a-zA-Z]:/.test(cleanRel) || cleanRel.startsWith('/')) {
            continue;
          }
          const importPath = cleanRel.startsWith('.') ? cleanRel : `./${cleanRel}`;
          candidates.push({ label: `${name} (${importPath})`, importStatement: `import { ${name} } from '${importPath}';` });
        }

        if (candidates.length > 0) {
          results.push({
            symbol: name,
            line: i + 1,
            startColumn: m.index + 1,
            endColumn: m.index + 1 + m[0].length,
            candidates,
          });
        }
      }
    }
  }

  else if (language === 'python') {
    const facts = pythonFactsFor(workspacePath);       // builtins + stdlib module names from the REAL interpreter
    const text = lines.join('\n');                     // already masked (no strings / comments)
    const importedSymbols = new Set<string>();
    const local = new Set<string>();

    for (const l of lines) {
      const impMatch = l.match(/^\s*(?:from\s+[\w\.]+\s+import\s+([\w,\s\*]+)|import\s+([\w,\s]+))/);
      if (impMatch) (impMatch[1] || impMatch[2] || '').split(',').forEach((s) => importedSymbols.add(s.trim().split(/\s+as\s+/).pop()!.trim()));
      const cls = /^\s*class\s+(\w+)/.exec(l);
      if (cls) local.add(cls[1]);
      for (const m of l.matchAll(/(?:^|[;,(\s])(\w+)\s*(?::[^=\n]+)?=(?!=)/g)) local.add(m[1]);      // assignments and kwargs
      for (const m of l.matchAll(/\bfor\s+([\w,\s]+?)\s+in\b/g)) m[1].split(',').forEach((n) => local.add(n.trim()));
      for (const m of l.matchAll(/\bas\s+(\w+)/g)) local.add(m[1]);
    }
    for (const m of text.matchAll(/\bdef\s+(\w+)\s*\(([^)]*)\)/g)) {                                   // may span lines
      local.add(m[1]);
      for (const p of m[2].split(',')) { const n = p.trim().replace(/^\*+/, '').split(/[:=]/)[0].trim(); if (n) local.add(n); }
    }
    for (const m of text.matchAll(/\blambda\s+([^:]*):/g)) m[1].split(',').forEach((p) => local.add(p.trim().split('=')[0].trim()));

    for (let i = 0; i < lines.length; i++) {
      const lineStr = lines[i];
      if (/^\s*(#|from\s|import\s)/.test(lineStr)) continue;
      const idRegex = /\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g;
      let m: RegExpExecArray | null;
      while ((m = idRegex.exec(lineStr)) !== null) {
        const name = m[1];
        if (m.index > 0 && lineStr[m.index - 1] === '.') continue;
        if (importedSymbols.has(name) || local.has(name) || facts.builtins.has(name)) continue;
        if (/^\s*=(?!=)/.test(lineStr.slice(m.index + name.length))) continue;                           // assignment / kwarg
        if (/\b(?:def|class|import|from|as|global|nonlocal)\s+$/.test(lineStr.slice(0, m.index))) continue;

        const candidates = importCandidates(workspacePath, 'py', name)
          .map((s) => ({ label: s.replace(/^from\s+/, '').replace(/\s+import\s+/, '.'), importStatement: s }));
        if (facts.stdlib.has(name) && !candidates.some((c) => c.importStatement === `import ${name}`)) {
          candidates.push({ label: `${name} (stdlib)`, importStatement: `import ${name}` });
        }
        if (candidates.length) {
          results.push({ symbol: name, line: i + 1, startColumn: m.index + 1, endColumn: m.index + 1 + name.length, candidates });
        }
      }
    }
  }

  return results;
}



function javaPackageFromSourceRoot(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/');
  const srcRootMarkers = ['/src/main/java/', '/src/test/java/', '/src/java/', '/src/'];
  for (const marker of srcRootMarkers) {
    const idx = norm.indexOf(marker);
    if (idx !== -1) {
      const dir = norm.substring(idx + marker.length);
      const parts = dir.split('/').filter(Boolean);
      parts.pop(); // remove file name if present
      return parts.join('.');
    }
  }
  return '';
}

function detectJavaPackageForPath(dirPath: string): string {
  if (!dirPath) return '';
  if (fs.existsSync(dirPath)) {
    try {
      const entries = fs.readdirSync(dirPath);
      for (const entry of entries) {
        if (entry.endsWith('.java')) {
          const content = fs.readFileSync(path.join(dirPath, entry), 'utf-8');
          const pkgMatch = content.match(/package\s+([a-zA-Z0-9_.]+)\s*;/);
          if (pkgMatch) return pkgMatch[1];
        }
      }
    } catch {}
  }
  return javaPackageFromSourceRoot(path.join(dirPath, 'Dummy.java'));
}

function newFileTemplate(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const baseName = path.basename(filePath, ext);
  if (ext === '.java') {
    const pkg = javaPackageFromSourceRoot(filePath) || detectJavaPackageForPath(path.dirname(filePath));
    const pkgHeader = pkg ? `package ${pkg};\n\n` : '';
    return `${pkgHeader}public class ${baseName} {\n\n}\n`;
  }
  return '';
}

function parseGitStatus(statusOutput: string, branchesOutput: string, gitDir: string) {
  type St = 'untracked' | 'modified' | 'added' | 'deleted' | 'ignored' | 'conflicted';
  let branch = 'main';
  let ahead = 0, behind = 0, upstream = '';
  const staged = new Set<string>();
  const unstaged = new Set<string>();
  const changes = new Set<string>();
  const conflicted = new Set<string>();
  const unversioned = new Set<string>();
  const renames: Record<string, string> = {};
  const fileStatuses: Record<string, St> = {};
  const isInternal = (p: string) => { const n = p.replace(/\\/g, '/'); return n === '.jetide' || n.startsWith('.jetide/'); };

  const mark = (rawPath: string, status: St) => {
    const normRel = rawPath.replace(/\\/g, '/');
    const absPath = path.resolve(gitDir, rawPath);
    const normAbs = absPath.replace(/\\/g, '/');
    const winAbs = absPath.replace(/\//g, '\\');
    fileStatuses[normRel] = status;
    fileStatuses[normAbs] = status;
    fileStatuses[winAbs] = status;
    if (status === 'ignored' || normRel.endsWith('/')) {     // folders are listed as one entry: children inherit it
      fileStatuses[normRel.replace(/\/$/, '')] = status;
      fileStatuses[normAbs.replace(/\/$/, '')] = status;
      fileStatuses[winAbs.replace(/\\$/, '')] = status;
    }
  };

  const tokens = statusOutput.split('\0');          // -z: NUL separated, never quoted; renames are "XY new\0old\0"
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry) continue;
    if (entry.startsWith('##')) {
      const m = entry.match(/^##\s+(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?:\s+\[(.*)\])?$/);
      if (m) {
        branch = m[1].startsWith('HEAD (no branch)') ? 'HEAD' : m[1];
        upstream = m[2] || '';
        ahead = Number(/ahead (\d+)/.exec(m[3] || '')?.[1] ?? 0);
        behind = Number(/behind (\d+)/.exec(m[3] || '')?.[1] ?? 0);
      }
      continue;
    }
    if (!/^[ MADRCU?!]{2} /.test(entry)) continue;
    const x = entry[0];
    const y = entry[1];
    const rawPath = entry.slice(3);
    const origPath = x === 'R' || x === 'C' || y === 'R' || y === 'C' ? tokens[++i] || '' : '';

    const isConflicted = /^(DD|AU|UD|UA|DU|AA|UU)$/.test(x + y);
    if (isConflicted) conflicted.add(rawPath);
    if (isInternal(rawPath)) continue;

    let status: St = isConflicted ? 'conflicted' : 'modified';
    if (x === '?' || y === '?') status = 'untracked';
    else if (x === '!' || y === '!') status = 'ignored';
    else if (x === 'A' || y === 'A' || x === 'R' || x === 'C') status = 'added';
    else if (x === 'D' || y === 'D') status = 'deleted';

    if (status === 'untracked') unversioned.add(rawPath);
    else if (status !== 'ignored') changes.add(rawPath);

    if (x !== ' ' && x !== '?' && x !== '!') staged.add(rawPath);
    if (y !== ' ' && y !== '!') unstaged.add(rawPath);
    else if (x === '?') unstaged.add(rawPath);

    mark(rawPath, status);
    if (origPath && x !== 'C' && y !== 'C') {          // a rename also deletes the old path: list it so it can be committed / rolled back too
      renames[rawPath] = origPath;
      if (!isInternal(origPath)) { changes.add(origPath); staged.add(origPath); mark(origPath, 'deleted'); }
    }
  }

  return {
    branch,
    repoName: path.basename(gitDir),
    repoPath: gitDir,
    staged: [...staged],
    unstaged: [...unstaged],
    changes: [...changes],
    unversioned: [...unversioned],
    conflicted: [...conflicted],
    renames,
    fileStatuses,
    ahead,
    behind,
    upstream,
    hasChanges: staged.size > 0 || unstaged.size > 0 || unversioned.size > 0,
  };
}

const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';

function runTmpDir(name: string): string {
  const d = path.join(os.tmpdir(), 'jetide-run', name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function pythonCommand(dir?: string): string {
  const q = (p: string) => (/\s/.test(p) ? `"${p}"` : p);
  const stored = dir ? storedPythonFor(dir) : null;            // 1. interpreter picked in the status bar
  if (stored) return q(stored);
  if (userSettings.pythonPath) return q(userSettings.pythonPath);   // 2. Settings
  if (dir) {
    const venv = findProjectVenvPython(dir);
    if (venv) return q(venv);
  }
  if (process.platform === 'win32') return 'python';
  return resolveOnPathSync('python3') ? 'python3' : 'python';
}

function mvnWrapper(dir: string, parentDir?: string): string {
  const win = process.platform === 'win32';
  const name = win ? 'mvnw.cmd' : 'mvnw';
  if (fs.existsSync(path.join(dir, name))) return win ? `.\\${name}` : `./${name}`;
  if (parentDir && fs.existsSync(path.join(parentDir, name))) return path.relative(dir, path.join(parentDir, name));
  return 'mvn';
}

function mavenRunArgs(dir: string): { args: string[]; label: string } {
  let pom = '';
  try { pom = fs.readFileSync(path.join(dir, 'pom.xml'), 'utf-8'); } catch {}
  if (/spring-boot/.test(pom)) return { args: ['spring-boot:run'], label: 'Spring Boot' };
  if (/quarkus/.test(pom)) return { args: ['quarkus:dev'], label: 'Quarkus' };
  if (/exec-maven-plugin/.test(pom)) return { args: ['exec:java'], label: 'Maven exec' };
  return { args: ['compile'], label: 'Maven' };
}

function gradleWrapper(dir: string, parentDir?: string): string {
  const win = process.platform === 'win32';
  const name = win ? 'gradlew.bat' : 'gradlew';
  if (fs.existsSync(path.join(dir, name))) return win ? `.\\${name}` : `./${name}`;
  if (parentDir && fs.existsSync(path.join(parentDir, name))) return path.relative(dir, path.join(parentDir, name));
  return 'gradle';
}

function gradleRunArgs(dir: string): { args: string[]; label: string } {
  let text = '';
  for (const f of ['build.gradle.kts', 'build.gradle']) { try { text = fs.readFileSync(path.join(dir, f), 'utf-8'); break; } catch {} }
  if (/spring-boot|org\.springframework\.boot/.test(text)) return { args: ['bootRun'], label: 'Spring Boot (Gradle)' };
  if (/quarkus/.test(text)) return { args: ['quarkusDev'], label: 'Quarkus (Gradle)' };
  if (/\bapplication\b/.test(text)) return { args: ['run'], label: 'Gradle application' };
  return { args: ['build'], label: 'Gradle' };
}

function detectRunnerConfig(filePath: string, cwd?: string): { command: string; args: string[]; name: string; cwd: string } {
  const ext = path.extname(filePath).toLowerCase();
  const dir = path.dirname(filePath);
  const fileName = path.basename(filePath);
  const baseName = path.basename(filePath, ext);
  const effectiveCwd = cwd || dir;

  // Python
  if (ext === '.py') {
    return {
      command: pythonCommand(effectiveCwd),
      args: ['-u', `"${filePath}"`],
      name: `Python: ${fileName}`,
      cwd: effectiveCwd
    };
  }

  // Java / Maven / Spring Boot
  if (ext === '.java') {
    let parent = dir;
    let mavenRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'pom.xml'))) {
        mavenRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }

    if (mavenRoot) {
      const mvnCmd = mvnWrapper(mavenRoot);
      const mv = mavenRunArgs(mavenRoot);
      let mvArgs = mv.args;
      if (mv.label === 'Maven') {   // plain Maven (no Spring/Quarkus/exec plugin): run THIS file's main class
        try {
          const src = fs.readFileSync(filePath, 'utf-8');
          const pk = (src.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1];
          if (/static\s+void\s+main\s*\(/.test(src)) mvArgs = ['compile', 'exec:java', `-Dexec.mainClass=${pk ? pk + '.' : ''}${baseName}`];
        } catch {}
      }
      return {
        command: mvnCmd,
        args: mvArgs,
        name: `${mv.label} (${path.basename(mavenRoot)})`,
        cwd: mavenRoot
      };
    }

    for (let g = dir; g && g !== path.dirname(g); g = path.dirname(g)) {
      if (fs.existsSync(path.join(g, 'build.gradle')) || fs.existsSync(path.join(g, 'build.gradle.kts'))) {
        const gr = gradleRunArgs(g);
        return { command: gradleWrapper(g), args: gr.args, name: `${gr.label} (${path.basename(g)})`, cwd: g };
      }
    }
    let pkg = '';
    try { pkg = (fs.readFileSync(filePath, 'utf-8').match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1] || ''; } catch {}
    const srcRoot = pkg ? path.resolve(dir, ...pkg.split('.').map(() => '..')) : dir;
    const outDir = runTmpDir('java');
    return {
      command: 'javac',
      args: ['-d', `"${outDir}"`, '-sourcepath', `"${srcRoot}"`, `"${filePath}"`, '&&', 'java', '-cp', `"${outDir}"`, pkg ? `${pkg}.${baseName}` : baseName],
      name: `Java: ${baseName}`,
      cwd: srcRoot
    };
  }

  // Rust
  if (ext === '.rs') {
    let parent = dir;
    let cargoRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'Cargo.toml'))) {
        cargoRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }
    if (cargoRoot) {
      return {
        command: 'cargo',
        args: ['run'],
        name: `Cargo: ${path.basename(cargoRoot)}`,
        cwd: cargoRoot
      };
    }
    return {
      command: 'rustc',
      args: [`"${filePath}"`, '-o', `"${path.join(runTmpDir('rust'), baseName + EXE_SUFFIX)}"`, '&&', `"${path.join(runTmpDir('rust'), baseName + EXE_SUFFIX)}"`],
      name: `Rust: ${baseName}`,
      cwd: dir
    };
  }

  // Go
  if (ext === '.go') {
    return {
      command: 'go',
      args: ['run', `"${filePath}"`],
      name: `Go: ${fileName}`,
      cwd: dir
    };
  }

  // C# / .NET
  if (ext === '.cs') {
    return {
      command: 'dotnet',
      args: ['run'],
      name: `.NET: ${baseName}`,
      cwd: dir
    };
  }

  // TypeScript / JavaScript
  if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
    let parent = dir;
    let pkgRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'package.json'))) {
        pkgRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }
    if (pkgRoot) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf-8'));
        if (pkg.scripts && pkg.scripts.dev) {
          return {
            command: 'npm',
            args: ['run', 'dev'],
            name: `npm dev (${pkg.name || path.basename(pkgRoot)})`,
            cwd: pkgRoot
          };
        }
      } catch {}
    }
    return {
      command: 'npx',
      args: ['tsx', `"${filePath}"`],
      name: `Node/TS: ${fileName}`,
      cwd: dir
    };
  }

  // C / C++
  if (['.c', '.cpp'].includes(ext)) {
    const compiler = ext === '.cpp' ? 'g++' : 'gcc';
    return {
      command: compiler,
      args: [`"${filePath}"`, '-o', `"${path.join(runTmpDir('c'), baseName + EXE_SUFFIX)}"`, '&&', `"${path.join(runTmpDir('c'), baseName + EXE_SUFFIX)}"`],
      name: `C/C++: ${fileName}`,
      cwd: dir
    };
  }

  // If XML / POM / Config in a project, run the project toolchain instead of node!
  if (['.xml', '.json', '.yaml', '.yml', '.md', '.txt', '.properties'].includes(ext)) {
    // Check if Maven project
    let cur = dir;
    while (cur && cur !== path.dirname(cur)) {
      if (fs.existsSync(path.join(cur, 'pom.xml'))) {
        const mvn = mvnWrapper(cur);
        const mv2 = mavenRunArgs(cur);
        return {
          command: mvn,
          args: mv2.args,
          name: `${mv2.label} (${path.basename(cur)})`,
          cwd: cur
        };
      }
      if (fs.existsSync(path.join(cur, 'package.json'))) {
        return {
          command: 'npm',
          args: ['run', 'dev'],
          name: `npm dev (${path.basename(cur)})`,
          cwd: cur
        };
      }
      cur = path.dirname(cur);
    }

    return {
      command: 'echo',
      args: [`"File ${fileName} is a configuration/data file. To run this project, select a code file or launch your project service."`],
      name: `Info: ${fileName}`,
      cwd: dir
    };
  }

  // Script interpreters
  const scriptInterpreters: Record<string, { cmd: string; args?: string[] }> = {
    '.sh': { cmd: 'bash' },
    '.bash': { cmd: 'bash' },
    '.zsh': { cmd: 'zsh' },
    '.rb': { cmd: 'ruby' },
    '.php': { cmd: 'php' },
    '.lua': { cmd: 'lua' },
    '.pl': { cmd: 'perl' },
    '.pm': { cmd: 'perl' },
    '.r': { cmd: 'Rscript' },
    '.kts': { cmd: 'kotlinc', args: ['-script'] },
    '.swift': { cmd: 'swift' },
    '.dart': { cmd: 'dart', args: ['run'] },
    '.ps1': { cmd: process.platform === 'win32' ? 'powershell' : 'pwsh', args: ['-ExecutionPolicy', 'Bypass', '-File'] },
    '.bat': { cmd: 'cmd.exe', args: ['/c'] },
    '.cmd': { cmd: 'cmd.exe', args: ['/c'] },
  };
  if (scriptInterpreters[ext]) {
    const inter = scriptInterpreters[ext];
    return {
      command: inter.cmd,
      args: [...(inter.args || []), `"${filePath}"`],
      name: `${inter.cmd}: ${fileName}`,
      cwd: effectiveCwd
    };
  }

  // Default fallback
  return {
    command: 'node',
    args: [`"${filePath}"`],
    name: `Run: ${fileName}`,
    cwd: dir
  };
}

const openNativeFolderPicker = (title = 'Select Project Folder') => pickPath('folder', title);
const openNativeFilePicker = (title = 'Select File') => pickPath('file', title);

function ecRegex(glob: string): RegExp {
  let s = '^';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i++];
    if (c === '*') {
      if (glob[i] === '*') { i++; if (glob[i] === '/') { i++; s += '(?:.*/)?'; } else s += '.*'; } else s += '[^/]*';
    } else if (c === '?') s += '[^/]';
    else if (c === '{') {
      let depth = 1, opts = '';
      while (i < glob.length && depth > 0) {
        const ch = glob[i++];
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) break; }
        opts += ch;
      }
      s += '(' + opts.split(',').map((p) => ecRegex(p).source.slice(1, -1)).join('|') + ')';
    } else if (c === '[') {
      let cls = '';
      while (i < glob.length && glob[i] !== ']') cls += glob[i++];
      i++;
      s += '[' + cls + ']';
    } else if (/[.+^$()|{}]/.test(c)) s += '\\' + c;
    else s += c;
  }
  return new RegExp(s + '$');
}

export async function editorConfigFor(targetFile: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const configs: Array<{ dir: string; content: string }> = [];
  let cur = path.dirname(path.resolve(targetFile));
  while (cur && cur !== path.dirname(cur)) {
    const p = path.join(cur, '.editorconfig');
    if (await exists(p)) {
      try {
        const text = await fs.promises.readFile(p, 'utf-8');
        configs.unshift({ dir: cur, content: text });
        if (/^\s*root\s*=\s*true/im.test(text)) break;
      } catch {}
    }
    cur = path.dirname(cur);
  }
  for (const { dir, content } of configs) {
    const rel = path.relative(dir, targetFile).replace(/\\/g, '/');
    let sectionApplies = false;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/^[;#].*$/, '').trim();
      if (!line) continue;
      const sec = line.match(/^\[(.*)\]$/);
      if (sec) {
        const pat = sec[1].trim();
        // spec: no "/" => the file name at any depth; with "/" => relative to the folder of this .editorconfig
        sectionApplies = pat.includes('/')
          ? ecRegex(pat.replace(/^\//, '')).test(rel)
          : ecRegex(pat).test(path.basename(targetFile));
        continue;
      }
      if (sectionApplies) {
        const kv = line.match(/^([\w.-]+)\s*=\s*(.+)$/);
        if (kv) result[kv[1].toLowerCase()] = kv[2].trim().toLowerCase();
      }
    }
  }
  return result;
}

async function detectProjectType(dirPath: string): Promise<string> {
  const parts: string[] = [];
  try {
    const files = await fs.promises.readdir(dirPath).catch(() => [] as string[]);
    const fileSet = new Set(files.map((f) => f.toLowerCase()));
    if (fileSet.has('pom.xml')) {
      const pom = await fs.promises.readFile(path.join(dirPath, 'pom.xml'), 'utf-8').catch(() => '');
      if (/quarkus/i.test(pom)) parts.push('Maven / Quarkus');
      else parts.push(/spring-boot/.test(pom) ? 'Maven / Spring Boot' : 'Maven');
    }
    if (fileSet.has('build.gradle') || fileSet.has('build.gradle.kts')) {
      const grad = await fs.promises.readFile(path.join(dirPath, fileSet.has('build.gradle.kts') ? 'build.gradle.kts' : 'build.gradle'), 'utf-8').catch(() => '');
      parts.push(/spring-boot|springframework\.boot/.test(grad) ? 'Gradle / Spring Boot' : 'Gradle');
    }
    if (fileSet.has('package.json')) {
      try {
        const pkg = JSON.parse(await fs.promises.readFile(path.join(dirPath, 'package.json'), 'utf-8'));
        const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
        if (deps['next']) parts.push('Next.js');
        else if (deps['@angular/core']) parts.push('Angular');
        else if (deps['svelte']) parts.push('Svelte');
        else if (deps['vue']) parts.push('Vue');
        else if (deps['react']) parts.push('React');
        else if (deps['electron']) parts.push('Electron');
        else if (deps['express']) parts.push('Express / Node');
        else parts.push('Node.js');
      } catch {
        parts.push('Node.js');
      }
    }
    if (fileSet.has('cargo.toml')) parts.push('Rust');
    if (fileSet.has('requirements.txt') || fileSet.has('pyproject.toml') || fileSet.has('setup.py') || files.some((f) => f.endsWith('.py'))) parts.push('Python');
    if (fileSet.has('go.mod')) parts.push('Go');
    if (files.some((f) => f.endsWith('.sln') || f.endsWith('.csproj'))) parts.push('.NET / C#');
    if (fileSet.has('docker-compose.yml') || fileSet.has('docker-compose.yaml') || fileSet.has('dockerfile')) parts.push('Docker');
    if (fileSet.has('.git')) parts.push('Git');
  } catch {}

  return parts.length > 0 ? parts.join(', ') : 'Project Folder';
}

// ---- persistent run configurations (.jetide/runConfigurations.json) ----
const RUN_CONFIG_FILE = (ws: string) => path.join(ws, '.jetide', 'runConfigurations.json');
const expandVars = (s: string, ws: string) =>
  s.replace(/\$\{workspaceFolder\}/g, ws).replace(/\$\{workspaceFolderBasename\}/g, path.basename(ws));

/** Accepts the hand-written file format ({type:'npm',script}, {type:'python',file}, plain {command,args}, compounds) and returns what the runner executes. */
function normalizeRunConfig(raw: any, ws: string): Record<string, any> | null {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const out: Record<string, any> = { name: raw.name.trim().slice(0, 120) };
  for (const k of ['id', 'type', 'script', 'file', 'pythonPath', 'mainClass', 'programArgs', 'envVars']) {
    if (typeof raw[k] === 'string') out[k] = raw[k];
  }
  if (Array.isArray(raw.compound)) {
    return { ...out, compound: raw.compound.map(String).slice(0, 20), command: '', args: [], cwd: ws };
  }
  const cwd = path.resolve(ws, expandVars(String(raw.cwd || '.'), ws));
  const userArgs: string[] = Array.isArray(raw.args) ? raw.args.map((a: unknown) => expandVars(String(a), ws)) : [];
  out.cwd = cwd;

  if (raw.type === 'npm' && typeof raw.script === 'string' && raw.script) {
    const pm = packageManagerFor(cwd);
    out.command = pm.cmd;
    out.args = [...pm.run(raw.script), ...(userArgs.length ? [...(pm.cmd === 'npm' || pm.cmd === 'bun' ? ['--'] : []), ...userArgs] : [])];
  } else if (raw.type === 'python' && typeof raw.file === 'string' && raw.file) {
    out.command = typeof raw.pythonPath === 'string' && raw.pythonPath
      ? path.resolve(ws, expandVars(raw.pythonPath, ws))
      : pythonCommand(cwd);
    out.args = ['-u', raw.file, ...userArgs];
  } else if (raw.type === 'node' && typeof raw.file === 'string' && raw.file) {
    out.command = 'node';
    out.args = [raw.file, ...userArgs];
  } else if (raw.type === 'java' && typeof raw.mainClass === 'string' && raw.mainClass) {
    out.command = 'java';
    out.args = Array.isArray(raw.classpath) && raw.classpath.length ? ['-cp', raw.classpath.map((c: unknown) => path.resolve(ws, expandVars(String(c), ws))).join(path.delimiter)] : [];
    out.mainClass = raw.mainClass;
    if (userArgs.length) out.programArgs = userArgs.join(' ');
  } else {
    out.command = expandVars(String(raw.command || ''), ws);
    if (!out.command) return null;
    out.args = userArgs;
  }
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    out.env = Object.fromEntries(Object.entries(raw.env)
      .filter(([k]) => /^[A-Za-z_]\w*$/.test(k))
      .map(([k, v]) => [k, expandVars(String(v), ws)]));
  }
  return out;
}

function readRunConfigFile(ws: string): Array<Record<string, any>> {
  try {
    const parsed = JSON.parse(stripJsonc(fs.readFileSync(RUN_CONFIG_FILE(ws), 'utf8')));
    const list: unknown[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.configurations) ? parsed.configurations : [];
    return list.slice(0, 100).map((c) => normalizeRunConfig(c, ws)).filter((c): c is Record<string, any> => !!c);
  } catch { return []; }
}

function detectEditorConfigs(dirPath: string): Array<{ name: string; command: string; args: string[]; cwd: string }> {
  const out: Array<{ name: string; command: string; args: string[]; cwd: string }> = [];
  // .vscode/launch.json and tasks.json
  const launchPath = path.join(dirPath, '.vscode', 'launch.json');
  if (fs.existsSync(launchPath)) {
    try {
      const text = fs.readFileSync(launchPath, 'utf-8');
      const data = JSON.parse(stripJsonc(text));
      for (const c of Array.isArray(data.configurations) ? data.configurations : []) {
        if (c.name && (c.program || c.runtimeExecutable || c.command)) {
          const cmd = c.runtimeExecutable || (c.type === 'node' ? 'node' : (c.type === 'python' ? 'python' : ''));
          if (cmd || c.program) {
            out.push({
              name: `launch: ${c.name}`,
              command: cmd || c.program,
              args: Array.isArray(c.args) ? c.args : (c.program && cmd ? [c.program] : []),
              cwd: c.cwd ? path.resolve(dirPath, c.cwd) : dirPath,
            });
          }
        }
      }
    } catch {}
  }
  const tasksPath = path.join(dirPath, '.vscode', 'tasks.json');
  if (fs.existsSync(tasksPath)) {
    try {
      const text = fs.readFileSync(tasksPath, 'utf-8');
      const data = JSON.parse(stripJsonc(text));
      for (const t of Array.isArray(data.tasks) ? data.tasks : []) {
        if (t.label && t.command) {
          out.push({
            name: `task: ${t.label}`,
            command: t.command,
            args: Array.isArray(t.args) ? t.args : [],
            cwd: t.options?.cwd ? path.resolve(dirPath, t.options.cwd) : dirPath,
          });
        }
      }
    } catch {}
  }
  return out;
}

function packageManagerFor(dir: string): { cmd: string; run: (s: string) => string[] } {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  const cmd = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : (has('bun.lockb') || has('bun.lock')) ? 'bun' : 'npm';
  return { cmd, run: (s) => (cmd === 'npm' || cmd === 'bun' ? ['run', s] : [s]) };
}

function detectAllWorkspaceConfigs(dirPath: string): Array<{ name: string; command: string; args: string[]; cwd: string }> {
  const configs: Array<{ name: string; command: string; args: string[]; cwd: string }> = [];

  try {
    if (!fs.existsSync(dirPath)) return configs;
    configs.push(...detectEditorConfigs(dirPath));
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });

    // Root-level checks
    const files = entries.filter(e => !e.isDirectory()).map(e => e.name);
    const fileSet = new Set(files.map(f => f.toLowerCase()));

    // 1. Maven / Spring Boot Root
    if (fileSet.has('pom.xml')) {
      const mvnCmd = mvnWrapper(dirPath);
      const mvRoot = mavenRunArgs(dirPath);
      configs.push({
        name: `${mvRoot.label}: ${path.basename(dirPath)}`,
        command: mvnCmd,
        args: mvRoot.args,
        cwd: dirPath,
      });
    }

    // 1b. Gradle root
    if (fileSet.has('build.gradle') || fileSet.has('build.gradle.kts')) {
      const gr = gradleRunArgs(dirPath);
      configs.push({ name: `${gr.label}: ${path.basename(dirPath)}`, command: gradleWrapper(dirPath), args: gr.args, cwd: dirPath });
    }

    // 2. Node.js Root
    if (fileSet.has('package.json')) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dirPath, 'package.json'), 'utf-8'));
        if (pkg.scripts) {
          const pm = packageManagerFor(dirPath);
          const label = pkg.name || path.basename(dirPath);
          const order = ['dev', 'start', 'serve', 'build', 'test', 'lint'];
          const names = Object.keys(pkg.scripts).sort((a, b) => ((order.indexOf(a) + 1) || 99) - ((order.indexOf(b) + 1) || 99));
          for (const s of names.slice(0, 25)) {
            configs.push({ name: `${pm.cmd} ${s} (${label})`, command: pm.cmd, args: pm.run(s), cwd: dirPath });
          }
        }
      } catch {}
    }

    // 3. Cargo Root
    if (fileSet.has('cargo.toml')) {
      configs.push({
        name: `cargo run (${path.basename(dirPath)})`,
        command: 'cargo',
        args: ['run'],
        cwd: dirPath,
      });
    }

    // 4. Docker Compose
    if (fileSet.has('docker-compose.yml') || fileSet.has('docker-compose.yaml')) {
      configs.push({
        name: `Docker Compose (${path.basename(dirPath)})`,
        command: 'docker',
        args: ['compose', 'up'],
        cwd: dirPath,
      });
    }

    // 5. Python entrypoints in root
    for (const f of files) {
      if (f.endsWith('.py')) {
        configs.push({
          name: `Python: ${f}`,
          command: pythonCommand(dirPath),
          args: ['-u', f],
          cwd: dirPath,
        });
      }
    }

    // 6. Subdirectory modules (e.g. multi-service Maven / Node apps like service-gateway, service-ingestor)
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.') || isExcludedDir(ent.name)) continue;

      const subPath = path.join(dirPath, ent.name);
      try {
        const subFiles = fs.readdirSync(subPath);
        const subSet = new Set(subFiles.map(f => f.toLowerCase()));

        if (subSet.has('pom.xml')) {
          const mvnCmd = mvnWrapper(subPath, dirPath);
          const mvSub = mavenRunArgs(subPath);
          configs.push({
            name: `${mvSub.label}: ${ent.name}`,
            command: mvnCmd,
            args: mvSub.args,
            cwd: subPath,
          });
        } else if (subSet.has('build.gradle') || subSet.has('build.gradle.kts')) {
          const gr = gradleRunArgs(subPath);
          configs.push({ name: `${gr.label}: ${ent.name}`, command: gradleWrapper(subPath, dirPath), args: gr.args, cwd: subPath });
        } else if (subSet.has('package.json')) {
          configs.push({
            name: `npm run dev (${ent.name})`,
            command: 'npm',
            args: ['run', 'dev'],
            cwd: subPath,
          });
        } else if (subSet.has('cargo.toml')) {
          configs.push({
            name: `cargo run (${ent.name})`,
            command: 'cargo',
            args: ['run'],
            cwd: subPath,
          });
        }
      } catch {}
    }
  } catch {}

  return configs;
}