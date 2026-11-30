import * as fs from 'fs';
import * as path from 'path';
import { AsyncLocalStorage } from 'async_hooks';
import { ChildProcess } from 'child_process';
import { WebSocket } from 'ws';
import { resolveDesktopDir } from '../platform/platform';
import { BoundedMap } from '../platform/boundedMap';
import { syncToHost } from '../platform/hostSync';

export const defaultDesktopDir = resolveDesktopDir();

let activeWorkspace = '';
let settingsSeen = false;
let backendPort = 0;
let recentProjectsCache: { t: number; body: string } | null = null;

export const getActiveWorkspace = (): string => activeWorkspace;
export const setActiveWorkspace = (ws: string): void => { activeWorkspace = ws; syncToHost('active', ws); };

export const isSettingsSeen = (): boolean => settingsSeen;
export const markSettingsSeen = (): void => { settingsSeen = true; };

export const getBackendPort = (): number => backendPort;
export const setBackendPort = (port: number): void => { backendPort = port; };

export const getRecentProjectsCache = (): { t: number; body: string } | null => recentProjectsCache;
export const setRecentProjectsCache = (cache: { t: number; body: string } | null): void => {
  recentProjectsCache = cache;
};

export const warmedFromStatus = new Set<string>();
export const knownWorkspaces = new Set<string>();
export const grantedPaths = new Set<string>();
export const windowWs = new Map<string, { ws: string; t: number }>();

export const fileListCache = new BoundedMap<string, { t: number; files: string[] }>(20);
export const findRows = new BoundedMap<string, { src: string[]; items: Array<{ name: string; nameL: string; path: string; pathL: string }> }>(6);
export const excludePatched = new Set<string>();

export const userSettings: {
  gitPath?: string; pythonPath?: string; javaPath?: string;
  mavenHome?: string; cmakePath?: string; cCompilerPath?: string; formatters?: Record<string, string>;
} = {};

// JDK / Maven / CMake / compiler folders chosen in Settings go in front of PATH for EVERYTHING we spawn (runs, LSP, git, build tools)
const BASE_PATH = process.env.PATH ?? '';
const BASE_MAVEN_HOME = process.env.MAVEN_HOME;

/** One "C/C++ compiler" setting serves both languages: derive the sibling driver (gcc <-> g++, clang <-> clang++). */
export function cppToolchain(): { cmake?: string; cc?: string; cxx?: string } {
  const out: { cmake?: string; cc?: string; cxx?: string } = { cmake: userSettings.cmakePath };
  const p = userSettings.cCompilerPath;
  if (!p) return out;
  try { if (fs.statSync(p).isDirectory()) return out; } catch { return out; }   // a folder is only added to PATH; auto-detect does the rest
  const dir = path.dirname(p), base = path.basename(p);
  const sibling = (name: string) => { const f = path.join(dir, name); return fs.existsSync(f) ? f : undefined; };
  if (/\+\+/.test(base)) {
    out.cxx = p;
    out.cc = sibling(base.replace(/g\+\+/i, 'gcc').replace(/clang\+\+/i, 'clang'));
  } else {
    out.cc = p;
    out.cxx = sibling(base.replace(/gcc/i, 'g++').replace(/clang(?!\+)/i, 'clang++'));
  }
  return out;
}

export function applyToolPath(): void {
  const dirs: string[] = [];
  const add = (p?: string, bin = false) => {
    if (!p) return;
    try {
      const d = bin ? path.join(p, 'bin') : (fs.statSync(p).isDirectory() ? p : path.dirname(p));
      if (fs.existsSync(d) && !dirs.includes(d)) dirs.push(d);
    } catch {}
  };
  add(userSettings.javaPath, true);
  add(userSettings.mavenHome, true);
  add(userSettings.cmakePath);
  add(userSettings.cCompilerPath);
  process.env.PATH = [...dirs, BASE_PATH].filter(Boolean).join(path.delimiter);
  if (userSettings.mavenHome) process.env.MAVEN_HOME = userSettings.mavenHome;
  else if (BASE_MAVEN_HOME) process.env.MAVEN_HOME = BASE_MAVEN_HOME;
  else delete process.env.MAVEN_HOME;
}

// ---- workspace file watcher & diagnostics clients ----
export const diagClients = new Set<WebSocket>();

/** Sends one message to every connected window; returns how many got it. */
export function broadcastDiag(msg: object): number {
  const s = JSON.stringify(msg);
  let n = 0;
  for (const c of diagClients) if (c.readyState === WebSocket.OPEN) { c.send(s); n++; }
  return n;
}

/** The request's git operation id (X-JetIDE-Op), visible to runGitResult without threading it through every handler. */
export const opStore = new AsyncLocalStorage<{ op: string }>();
export const activeGitOps = new Map<string, { child: ChildProcess; cancelled: boolean }>();

export const insidePath = (parent: string, child: string): boolean => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

export function isSameFile(p1: string, p2: string): boolean {
  if (!p1 || !p2) return false;
  try {
    const ci = process.platform === 'win32' || process.platform === 'darwin';
    const norm = (s: string) => { const x = path.resolve(s).replace(/\\/g, '/'); return ci ? x.toLowerCase() : x; };
    if (norm(p1) === norm(p2)) return true;
    if (process.platform === 'win32') return false;                       // inode numbers are unreliable there
    const a = fs.statSync(p1, { throwIfNoEntry: false }), b = fs.statSync(p2, { throwIfNoEntry: false });
    return !!a && !!b && a.ino !== 0 && a.ino === b.ino && a.dev === b.dev;
  } catch {
    return false;
  }
}

/** Folders that are open right now (all windows). Diagnostics outside them are never sent to a client. */
export const liveRoots = (): string[] => {
  const w = [...windowWs.values()].map((v) => v.ws).filter(Boolean);
  return w.length ? w : (activeWorkspace ? [activeWorkspace] : []);
};

export const inLiveWorkspace = (fp: string): boolean => {
  const roots = liveRoots();
  return roots.length === 0 || roots.some((r) => insidePath(r, fp));
};

export function registerWindow(winId: string, ws: string) {
  if (!winId) return;
  windowWs.set(winId, { ws: ws ? path.resolve(ws) : '', t: Date.now() });
}

export function workspaceOf(p: string): string {
  const abs = path.resolve(p);
  for (const w of [...knownWorkspaces, ...grantedPaths]) {
    if (insidePath(w, abs)) return w;
  }
  return path.dirname(abs);
}

export function findGitRoot(startPath: string): string | null {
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
export function realGitDir(root: string): string {
  const g = path.join(root, '.git');
  try {
    if (fs.statSync(g).isDirectory()) return g;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, 'utf8'));
    return m ? path.resolve(root, m[1].trim()) : '';
  } catch { return ''; }
}

export function findGitDir(root: string): string { return realGitDir(root); }
