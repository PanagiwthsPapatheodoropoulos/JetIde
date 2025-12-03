import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';
import { resolveSpawn } from '../platform/spawnUtil';
import { BoundedMap } from '../platform/boundedMap';

export const JETIDE_LSP_HOME = path.join(os.homedir(), '.jetide', 'lsp');
export const EXE = process.platform === 'win32' ? '.exe' : '';
export const MAVEN = 'https://repo1.maven.org/maven2';

export function ensureDir(p: string) {
  fs.mkdirSync(p, { recursive: true });
}

// ============================================================================
// Fast, non-blocking PATH resolution (replaces the old synchronous execSync
// `where`/`which` call that stalled the entire event loop on first request).
// ============================================================================
const resolvedBinCache = new Map<string, string | null>();
const pathHits = new BoundedMap<string, { v: string; t: number }>(200);

export function resolveOnPathSync(cmd: string): string | null {
  const hit = pathHits.get(cmd);
  if (hit && Date.now() - hit.t < 60_000 && fs.existsSync(hit.v)) return hit.v;
  const found = resolveOnPathSyncUncached(cmd);
  if (found) pathHits.set(cmd, { v: found, t: Date.now() });
  return found;
}

function resolveOnPathSyncUncached(cmd: string): string | null {
  const pathDirs = (process.env.PATH || (process.env as any).Path || '').split(path.delimiter);
  const exts = process.platform === 'win32' ? ['.cmd', '.exe', '.bat', ''] : [''];
  for (const dir of pathDirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const full = path.join(dir, cmd + ext);
      if (process.platform === 'win32' && /[\\/]WindowsApps[\\/]/i.test(full) && /^python3?$/i.test(cmd)) continue;   // Store stub, not an interpreter
      try {
        if (fs.existsSync(full)) return full;
      } catch {}
    }
  }
  return null;
}

export async function resolveOnPathAsync(cmd: string): Promise<string | null> {
  const cachedBin = resolvedBinCache.get(cmd);
  if (cachedBin !== undefined && (cachedBin === null || fs.existsSync(cachedBin))) {
    return cachedBin;
  }

  const quick = resolveOnPathSync(cmd);
  if (quick) {
    resolvedBinCache.set(cmd, quick);
    return quick;
  }

  const result = await new Promise<string | null>((resolve) => {
    const finder = process.platform === 'win32' ? 'where' : 'which';
    execFile(finder, [cmd], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err || !stdout.trim()) { resolve(null); return; }
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
        .filter((l) => !(process.platform === 'win32' && /[\\/]WindowsApps[\\/]/i.test(l) && /^python3?$/i.test(cmd)));
      const preferred = process.platform === 'win32'
        ? lines.find((p) => /\.(cmd|exe|bat)$/i.test(p)) || lines[0]
        : lines[0];
      resolve(preferred || null);
    });
  });

  if (result) resolvedBinCache.set(cmd, result);   // never cache a miss: the user may install the tool later
  return result;
}

// Dedupe concurrent bootstrap calls for the same tool (e.g. two files opened at once)
const inFlight = new Map<string, Promise<any>>();
export function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (inFlight.has(key)) return inFlight.get(key)!;
  const p = fn().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

export function runAsync(cmd: string, args: string[], timeout = 120000): Promise<boolean> {
  return new Promise((resolve) =>
    (() => { const sp = resolveSpawn(cmd, args); return execFile(sp.file, sp.args, { windowsHide: true, timeout, windowsVerbatimArguments: sp.verbatim }, (e) => resolve(!e)); })()
  );
}

// In-memory status so the UI can show "Installing..." instead of "Not Found"
export type BootstrapStatus = 'idle' | 'installing' | 'failed';
const bootstrapStatus = new Map<string, BootstrapStatus>();
export const bootstrapErrors = new Map<string, string>();

export function getBootstrapError(tool: string): string | undefined {
  return bootstrapErrors.get(tool);
}

export function getBootstrapStatus(tool: string): BootstrapStatus {
  return bootstrapStatus.get(tool) || 'idle';
}

export function setStatus(tool: string, status: BootstrapStatus) {
  bootstrapStatus.set(tool, status);
}
