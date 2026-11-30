import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as http from 'http';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import {
  defaultDesktopDir,
  getActiveWorkspace,
  knownWorkspaces,
  grantedPaths,
  userSettings,
  insidePath,
  isSameFile,
  findGitRoot,
} from './state';
import { openedFiles, normPathKey, readAllowed, allowRead } from '../security/trustStore';
import { setFolderTrusted } from '../lsp/lspManager';
import { findDevContainerConfig } from '../projects/devcontainer';
import { stripJsonc } from '../extensions/themeManager';
import { readProjectSettings } from '../projects/projectSettings';
import { syncToHost } from '../platform/hostSync';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
// only the IDE's own web UI / backend ports may call the API (JETIDE_ALLOWED_PORTS="3000,8080" adds more)
const ALLOWED_PORTS = new Set([
  String(Number(process.env.JETIDE_WEB_PORT) || 5173),
  String(Number(process.env.JETIDE_PORT) || 5174),
  ...String(process.env.JETIDE_ALLOWED_PORTS || '').split(',').map((s) => s.trim()).filter(Boolean),
]);

export function realpathLoose(p: string): string {
  try { return fs.realpathSync(p); }
  catch {
    const parent = path.dirname(p);
    if (parent && parent !== p) {
      try { return path.join(fs.realpathSync(parent), path.basename(p)); } catch {}
    }
    return path.resolve(p);
  }
}

/** openedFiles holds the REAL path: a file swapped for a symlink to ~/.ssh/... no longer matches. */
export const openedKey = (p: string): string => normPathKey(realpathLoose(p));
export function markOpened(p: string): void {
  openedFiles.add(normPathKey(p));
  openedFiles.add(openedKey(p));
  syncToHost('opened', p);
}
/** Same, without the echo back: the host is the one that asked (/api/internal/trust). */
export function markOpenedFromHost(p: string): void {
  openedFiles.add(normPathKey(p));
  openedFiles.add(openedKey(p));
}

const SENSITIVE_HOME_DIRS = new Set([
  '.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker',
  '.config/gcloud', '.config/gh', '.npmrc', '.netrc',
  '.git-credentials', '.pgpass', 'library/keychains'
]);
const SENSITIVE_FILES = new Set([
  '.npmrc', '.netrc', '.git-credentials', '.pgpass', 'id_rsa', 'id_ed25519',
  '.bashrc', '.bash_profile', '.profile', '.zshrc', '.zprofile', '.zshenv',
]);
const SYSTEM_DIRS = new Set([
  '/etc', '/usr', '/var', '/proc', '/sys', '/boot', '/root', '/bin', '/sbin',
  'c:\\windows', 'c:\\program files', 'c:\\program files (x86)'
]);
// exact match only: the folders that CONTAIN every user's projects (children stay allowed)
const BROAD_EXACT = new Set(['/home', '/users', '/mnt', '/media', '/volumes', '/opt', '/srv', 'c:\\users', 'c:\\users\\public', 'c:\\programdata']);

/** Home, Desktop, drive root, system dirs, or sensitive credential folders: never grant / recursively scan / search / delete these. */
export const isBroadRoot = (p: string): boolean => {
  try {
    const abs = realpathLoose(p);
    const n = abs.toLowerCase();
    if (n === os.homedir().toLowerCase() || n === defaultDesktopDir.toLowerCase() || n === path.parse(n).root.toLowerCase()) return true;
    const homeL = os.homedir().toLowerCase();
    for (const sys of SYSTEM_DIRS) {
      if (homeL === sys || homeL.startsWith(sys + path.sep)) continue;   // running as root: /root IS the home, projects live below it
      if (n === sys || n.startsWith(sys + path.sep)) return true;
    }
    if (BROAD_EXACT.has(n)) return true;
    const relToHome = path.relative(os.homedir(), abs).replace(/\\/g, '/').toLowerCase();
    if (!relToHome.startsWith('..') && !path.isAbsolute(relToHome)) {
      const parts = relToHome.split('/');
      const topSegment = parts[0];
      if (SENSITIVE_HOME_DIRS.has(topSegment) || (parts[1] && SENSITIVE_HOME_DIRS.has(`${topSegment}/${parts[1]}`))) return true;
      if (SENSITIVE_FILES.has(topSegment)) return true;
    }
    return false;
  } catch { return true; }
};

/** Sensitive credential/system dirs that folder-picker / autocomplete must never list (allows $HOME/Desktop/drives). */
export function isSensitiveLocation(p: string): boolean {
  try {
    const abs = realpathLoose(p);
    const n = abs.toLowerCase();
    const homeL = os.homedir().toLowerCase();
    for (const sys of SYSTEM_DIRS) {
      if (homeL === sys || homeL.startsWith(sys + path.sep)) continue;
      if (n === sys || n.startsWith(sys + path.sep)) return true;
    }
    const relToHome = path.relative(os.homedir(), abs).replace(/\\/g, '/').toLowerCase();
    if (!relToHome.startsWith('..') && !path.isAbsolute(relToHome)) {
      const parts = relToHome.split('/');
      const top = parts[0];
      if (SENSITIVE_HOME_DIRS.has(top) || (parts[1] && SENSITIVE_HOME_DIRS.has(`${top}/${parts[1]}`))) return true;
      if (SENSITIVE_FILES.has(top)) return true;
    }
    return false;
  } catch { return true; }
}

/** New project folders are granted without a native dialog: never inside hidden dirs of $HOME or autostart locations. */
export function assertSafeNewDir(p: string): void {
  const real = realpathLoose(p);
  const rel = path.relative(os.homedir(), real);
  const inHome = !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  if ((inHome && rel.split(/[\\/]/).some((s) => s.startsWith('.'))) ||
      /(^|[\\/])(Library[\\/](LaunchAgents|LaunchDaemons)|Start Menu|Startup|AppData)([\\/]|$)/i.test(real)) {
    throw Object.assign(new Error(`Refusing to create a project in a hidden or autostart location: ${p}`), { status: 403 });
  }
}

export function grantRoot(p: string): string {
  const real = realpathLoose(p);
  if (isBroadRoot(real)) throw Object.assign(new Error(`Refusing to grant broad or sensitive path: ${p}`), { status: 403 });
  grantedPaths.add(real);
  setFolderTrusted(real, true);
  syncToHost('grant', real);
  return real;
}

// Remember the last project so the language servers start with the BACKEND, before the browser even loads.
export const LAST_WS_FILE = path.join(os.homedir(), '.jetide', 'last-workspace.txt');
export function rememberWorkspace(p: string) {
  try {
    const abs = path.resolve(p);
    if (!isBroadRoot(abs)) {
      knownWorkspaces.add(abs);
      setFolderTrusted(abs, true);
      syncToHost('known', abs);
    }
    fs.mkdirSync(path.dirname(LAST_WS_FILE), { recursive: true });
    fs.writeFileSync(LAST_WS_FILE, p);
  } catch {}
}

/** Rejects DNS-rebinding (bad Host) and cross-site calls (non-loopback Origin).
 *  Packaged Electron (file:// => Origin "null") must opt in: set JETIDE_ALLOW_NULL_ORIGIN=1 from main.ts. */
export function isTrustedRequest(req: http.IncomingMessage): boolean {
  const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!LOOPBACK.has(host)) return false;
  if (req.method === 'GET' && req.url?.startsWith('/api/ext/webview/')) return true;   // sandboxed (opaque-origin) webview assets; token-exempt, host already checked
  if (req.headers['sec-fetch-site'] === 'cross-site') return false;   // img/link/form triggered GETs carry no Origin but do carry this
  const origin = req.headers.origin;
  if (!origin) return true;                      // same-origin / non-browser clients
  if (origin === 'null' || origin === 'file://') {
    if (process.env.JETIDE_ALLOW_NULL_ORIGIN === '1') return true;
    // Allow sandboxed null-origin webviews to load static webview assets via GET
    if (req.method === 'GET' && (req.url?.startsWith('/api/ext/webview/') || req.url?.startsWith('/api/ext/file'))) {
      return true;
    }
    return false;
  }
  try {
    const u = new URL(origin);
    if (!LOOPBACK.has(u.hostname.toLowerCase())) return false;
    return ALLOWED_PORTS.has(u.port || (u.protocol === 'https:' ? '443' : '80'));
  } catch { return false; }
}

// ---- path trust: what the mutating endpoints may touch ----
const RECENT_FILE = path.join(os.homedir(), '.jetide', 'recent-workspaces.json');
let lastRecent = '';
export function loadRecent(): string[] {
  try { const v = JSON.parse(fs.readFileSync(RECENT_FILE, 'utf8')); return Array.isArray(v) ? v.filter((p) => typeof p === 'string') : []; } catch { return []; }
}
export function pushRecent(p: string): void {
  try {
    const abs = path.resolve(p);
    if (lastRecent === abs) return;                       // the tree refreshes constantly: write only on change
    lastRecent = abs;
    const next = [abs, ...loadRecent().filter((x) => normPathKey(x) !== normPathKey(abs))].slice(0, 30);
    fs.mkdirSync(path.dirname(RECENT_FILE), { recursive: true });
    fs.writeFileSync(RECENT_FILE, JSON.stringify(next));
  } catch {}
}

export function trustedRoots(): string[] {
  const extra = String(process.env.JETIDE_PROJECT_ROOTS || '').split(path.delimiter).filter(Boolean);
  const ws = getActiveWorkspace();
  const active = ws && !isBroadRoot(ws) ? [path.resolve(ws)] : [];
  return [
    ...active,
    ...knownWorkspaces,
    ...grantedPaths,
    ...extra,
    path.join(os.homedir(), '.jetide', 'scratches'),
    path.join(os.homedir(), '.jetide', 'libraries'),
  ];
}
let rootsCache: { t: number; key: string; v: string[] } | null = null;
function realTrustedRoots(): string[] {
  const raw = trustedRoots();
  const key = raw.join('\0');
  if (rootsCache && rootsCache.key === key && Date.now() - rootsCache.t < 5000) return rootsCache.v;
  const v = raw.map(realpathLoose);
  rootsCache = { t: Date.now(), key, v };
  return v;
}
export function assertTrusted(p: unknown, what: string): string {
  if (typeof p !== 'string' || !p) throw Object.assign(new Error(`Cannot ${what}: path required`), { status: 400 });
  if (/^[\\/]{2}/.test(p.trim())) throw Object.assign(new Error(`Refusing UNC path: ${p}`), { status: 400 });
  const abs = realpathLoose(p);
  const roots = realTrustedRoots();
  if (!roots.some((r) => insidePath(r, abs))) {
    throw Object.assign(new Error(`Refusing to ${what} outside your project folders: ${abs}`), { status: 403 });
  }
  return abs;
}
const LIB_PATH_RE = /(?:^|[\\/])(node_modules|site-packages|dist-packages|\.jetide[\\/]libraries|\.cargo[\\/]registry|go[\\/]pkg[\\/]mod)(?:[\\/]|$)/i;

function isScopedLibPath(p: string): boolean {
  if (!LIB_PATH_RE.test(p) || isBroadRoot(p)) return false;
  if (insidePath(os.homedir(), p)) return true;
  return realTrustedRoots().some((r) => insidePath(r, p));
}

/** Saving: project files, or a file the user opened in the editor (Ctrl+O). */
export function assertWritable(p: string): string {
  if (typeof p !== 'string' || !p || /^[\\/]{2}/.test(p.trim())) throw Object.assign(new Error(`Invalid or UNC path: ${p}`), { status: 400 });
  const abs = path.resolve(p);
  return openedFiles.has(openedKey(abs)) ? abs : assertTrusted(abs, 'write');
}

export function assertReadable(p: string): string {
  if (typeof p !== 'string' || !p || /^[\\/]{2}/.test(p.trim())) throw Object.assign(new Error(`Invalid or UNC path: ${p}`), { status: 400 });
  const abs = path.resolve(p);
  if (openedFiles.has(openedKey(abs)) || readAllowed(abs)) return abs;
  if (isScopedLibPath(abs) && isScopedLibPath(realpathLoose(abs))) return abs;   // the REAL path must also be a scoped library path
  return assertTrusted(abs, 'read');
}

export const fileUriToPath = (u: string): string => {
  try { if (u.startsWith('file://')) return fileURLToPath(u); } catch {}
  return u;
};

export const allowUris = (uris: unknown) => {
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

/** A repo root is trusted when it is inside a trusted folder OR is the git root of one (workspace = a sub-folder of a repo). */
export function assertTrustedRepo(p: string, what: string): string {
  try { return assertTrusted(p, what); } catch (e) {
    const abs = path.resolve(p);
    for (const r of trustedRoots()) { const g = findGitRoot(r); if (g && isSameFile(g, abs)) return abs; }
    throw e;
  }
}

// ---- dev container consent: the user approves the EXACT config (hash of devcontainer.json + its Dockerfile) ----
const DC_TRUST_FILE = path.join(os.homedir(), '.jetide', 'devcontainer-trust.json');
export const dcTrusted = (): Set<string> => {
  try { const v = JSON.parse(fs.readFileSync(DC_TRUST_FILE, 'utf8')); return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []); } catch { return new Set(); }
};
export const dcTrust = (hash: string): void => {
  try {
    const s = dcTrusted(); s.add(hash);
    fs.mkdirSync(path.dirname(DC_TRUST_FILE), { recursive: true });
    fs.writeFileSync(DC_TRUST_FILE, JSON.stringify([...s].slice(-500)), { mode: 0o600 });
  } catch {}
};
export function devContainerFingerprint(ws: string): { hash: string; commands: string[] } | null {
  const cfgPath = findDevContainerConfig(ws);
  if (!cfgPath) return null;
  const text = fs.readFileSync(cfgPath, 'utf8');
  const h = createHash('sha256').update(path.resolve(ws)).update('\0').update(text);
  const commands: string[] = [];
  try {
    const cfg = JSON.parse(stripJsonc(text));
    const df = cfg?.build?.dockerfile ?? cfg?.dockerFile;
    if (typeof df === 'string') { try { h.update('\0').update(fs.readFileSync(path.resolve(path.dirname(cfgPath), df))); } catch {} }
    for (const k of ['onCreateCommand', 'postCreateCommand', 'postStartCommand']) {
      const v = cfg?.[k];
      if (v) commands.push(`${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`.slice(0, 500));
    }
  } catch {}
  return { hash: h.digest('hex'), commands };
}

// ---- grants: inside the desktop app the main process asks the user with a native dialog (renderer code cannot click it) ----
const grantWaiters = new Map<string, (ok: boolean) => void>();
process.on('message', (m: any) => { if (m?.type === 'grant-result') grantWaiters.get(m.id)?.(!!m.ok); });
function confirmGrantNative(p: string): Promise<boolean> {
  if (typeof process.send !== 'function') return Promise.resolve(true);      // browser / dev server: nothing native to ask
  return new Promise((resolve) => {
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const done = (ok: boolean) => { grantWaiters.delete(id); clearTimeout(t); resolve(ok); };
    const t = setTimeout(() => done(false), 60_000);
    grantWaiters.set(id, done);
    try { process.send!({ type: 'confirm-grant', id, path: p }); } catch { done(false); }
  });
}
export async function grantAllowed(abs: string): Promise<boolean> {
  try { assertTrusted(abs, 'grant'); return true; } catch {}                        // already inside a trusted root
  if (loadRecent().some((r) => isSameFile(r, abs))) return true;                    // chosen in an earlier session
  return confirmGrantNative(abs);
}

/** Formatter chosen for a language: project file first, then user settings. 'auto' / nothing = the language server. */
export function pickFormatter(canon: string, ws: unknown): string | undefined {
  let proj: unknown;
  if (typeof ws === 'string' && ws) {
    try { proj = readProjectSettings(assertTrusted(ws, 'read settings of'))[`formatter.${canon}`]; } catch {}
  }
  const choice = typeof proj === 'string' ? proj : userSettings.formatters?.[canon];
  return choice && choice !== 'auto' ? choice : undefined;
}
