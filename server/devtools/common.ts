import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as http from 'http';
import { resolveOnPathAsync } from '../lspBootstrap/lspBootstrap';
import { resolveSpawn } from '../platform/spawnUtil';
import { isExcludedDir } from '../fs/excludes';

export const IS_WIN = process.platform === 'win32';
export const STORE_DIR = path.join(os.homedir(), '.jetide');
export const PY_STORE = path.join(STORE_DIR, 'python-interpreters.json');
export const SKIP = { has: (name: string, parent?: string) => isExcludedDir(name, parent) } as unknown as Set<string>;   // item 11: also honours your "Excluded folders"
export const NO_SKIP_HIDDEN = new Set(['node_modules', '.git']);
export const MAVEN_PHASES = ['clean', 'validate', 'compile', 'test', 'package', 'verify', 'install', 'deploy'];   // Maven's own lifecycle

export interface DevCtx {
  trust: (p: unknown, what: string) => string;
  userPython: () => string | undefined;
}

export const send = (res: http.ServerResponse, payload: object, status = 200): boolean => {
  res.writeHead(status);
  res.end(JSON.stringify(payload));
  return true;
};

export const wsKey = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
export const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

export function exec(cmd: string, args: string[], cwd: string, timeout = 30_000, env?: NodeJS.ProcessEnv): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const sp = resolveSpawn(cmd, args);
    execFile(sp.file, sp.args,
      { cwd, timeout, maxBuffer: 128 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: sp.verbatim, env: { ...process.env, ...(env || {}) } },
      (e, so, se) => resolve({ ok: !e, out: String(so), err: String(se) }));
  });
}

export const bin = async (cmd: string) => (/[\\/]/.test(cmd) ? cmd : (await resolveOnPathAsync(cmd)) || cmd);

export function findFiles(root: string, match: (name: string) => boolean, maxDepth = 3, limit = 200, skip: Set<string> = SKIP): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= limit) return;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isFile() && match(e.name)) out.push(path.join(dir, e.name));
      else if (e.isDirectory() && depth < maxDepth && !(skip as any).has(e.name, dir) && (!e.name.startsWith('.') || skip === NO_SKIP_HIDDEN)) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

export function wrapper(dir: string, stop: string, unixName: string, winName: string, fallback: string): string {
  const name = IS_WIN ? winName : unixName;
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, name))) {
      const rel = path.relative(dir, path.join(d, name)) || name;
      return IS_WIN ? (rel.startsWith('..') ? rel : '.\\' + rel) : (rel.startsWith('.') ? rel : './' + rel);
    }
    if (d.toLowerCase() === stop.toLowerCase() || path.dirname(d) === d) break;
  }
  return fallback;
}
