/**
 * lspBootstrap.ts
 *
 * Dynamic, on-demand installer for real language servers — the same idea VS Code
 * extensions and JetBrains plugins use: don't assume the tool is preinstalled,
 * fetch it once into a cache directory and reuse it forever after.
 *
 * Everything here is idempotent: each ensure* function checks a cache location
 * first and only downloads/installs when it's actually missing. No hardcoded
 * completion tables anywhere — once the real server is running it answers from
 * the project's actual dependencies (Maven/Gradle jars, venv site-packages,
 * Cargo.toml crates, go.mod modules, .csproj packages).
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as dns from 'dns';
import * as https from 'https';
import * as http from 'http';
import * as tls from 'tls';
import * as zlib from 'zlib';
import * as crypto from 'crypto';
import { fileURLToPath } from 'url';
import { exec, execFile, execSync } from 'child_process';
import { resolveSpawn } from './spawnUtil';
import { BoundedMap } from './boundedMap';

const JETIDE_LSP_HOME = path.join(os.homedir(), '.jetide', 'lsp');

function ensureDir(p: string) {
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
    exec(`${finder} ${cmd}`, { windowsHide: true, timeout: 5000 }, (err, stdout) => {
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

// ============================================================================
// Dynamic JDK discovery for language servers (JDT.LS needs a real JDK 17+).
// Never hardcodes a path: probes JAVA_HOME, PATH, then every installed JDK we
// can find in the OS-specific install roots, and picks the best (highest
// version >= 17). Results are cached and invalidated automatically on failure.
// ============================================================================

const javaRuntimeCache = { bin: null as string | null, version: 0, checkedAt: 0 };
const JAVA_RUNTIME_CHECK_TTL_MS = 10 * 60 * 1000; // re-probe every 10 min
const javaVersionCache = new Map<string, number>();

export function getJavaMajorVersionFromOutput(output: string): number {
  // Handles "1.8.0_392", "11.0.21", "17.0.9", "21.0.9+7", -XshowSettings dumps
  const m = output.match(/(?:version\s+"|java\.version\s*=\s*"?)([0-9]+)(?:\.([0-9]+))?/i)
    || output.match(/"([0-9]+)(?:\.([0-9]+))?[^"]*"/);
  if (!m) return 0;
  const first = parseInt(m[1], 10);
  const second = m[2] ? parseInt(m[2], 10) : 0;
  // Legacy scheme: 1.8.0 means Java 8
  if (first === 1) return second;
  return first;
}

export async function getJavaMajorVersion(javaBin: string): Promise<number> {
  const cached = javaVersionCache.get(javaBin);
  if (cached !== undefined) return cached;
  const version = await new Promise<number>((resolve) => {
    exec(`"${javaBin}" -XshowSettings:properties -version 2>&1`, { windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (!err && stdout) { resolve(getJavaMajorVersionFromOutput(stdout)); return; }
      exec(`"${javaBin}" -version 2>&1`, { windowsHide: true, timeout: 8000 }, (err2, stdout2) => {
        resolve(err2 && !stdout2 ? 0 : getJavaMajorVersionFromOutput(stdout2 || ''));
      });
    });
  });
  javaVersionCache.set(javaBin, version);
  return version;
}

export function collectJavaCandidates(): string[] {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const candidates: string[] = [];
  const push = (p: string | undefined) => { if (p) candidates.push(p); };

  // 1. JAVA_HOME first (usually the user's configured project JDK)
  if (process.env.JAVA_HOME) push(path.join(process.env.JAVA_HOME, 'bin', exe));

  // 2. Everything already on PATH + the JDK JetIDE downloaded itself
  push(resolveOnPathSync('java') ?? undefined);
  push(managedJavaBin() ?? undefined);

  // 3. Common OS install roots (any vendor, any version — scanned dynamically)
  if (process.platform === 'win32') {
    const programDirs = [process.env['ProgramFiles'], process.env['ProgramW6432'], process.env['ProgramFiles(x86)']].filter(Boolean) as string[];
    const vendors = ['Java', 'Eclipse Adoptium', 'Microsoft', 'Amazon Corretto', 'Zulu', 'BellSoft', 'Semeru', 'Eclipse Foundation', 'RedHat', 'SapMachine'];
    const roots = [
      ...programDirs.flatMap((p) => vendors.map((v) => path.join(p, v))),
      path.join(os.homedir(), '.jdks'), // IntelliJ-managed JDKs
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Eclipse Adoptium') : '',
    ].filter(Boolean);
    for (const root of roots) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          if (/jdk|jre|zulu|corretto|temurin/i.test(entry)) {
            push(path.join(root, entry, 'bin', exe));
          }
        }
      } catch {}
    }
  } else if (process.platform === 'darwin') {
    try {
      const jvmRoot = '/Library/Java/JavaVirtualMachines';
      if (fs.existsSync(jvmRoot)) {
        for (const entry of fs.readdirSync(jvmRoot)) {
          push(path.join(jvmRoot, entry, 'Contents', 'Home', 'bin', exe));
        }
      }
    } catch {}
  } else {
    for (const root of ['/usr/lib/jvm', '/opt/java', '/usr/java']) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root)) {
          push(path.join(root, entry, 'bin', exe));
        }
      } catch {}
    }
  }
  // Version managers / IDE-managed JDKs (all platforms)
  for (const root of [
    path.join(os.homedir(), '.sdkman', 'candidates', 'java'),
    path.join(os.homedir(), '.jdks'),
    path.join(os.homedir(), '.asdf', 'installs', 'java'),
  ]) {
    try { for (const e of fs.readdirSync(root)) push(path.join(root, e, 'bin', exe)); } catch {}
  }
  if (process.platform === 'darwin') {                       // Homebrew (Apple Silicon and Intel)
    for (const root of ['/opt/homebrew/opt', '/usr/local/opt']) {
      try { for (const e of fs.readdirSync(root)) if (/^openjdk/i.test(e)) push(path.join(root, e, 'bin', exe)); } catch {}
    }
  }
  return candidates;
}

/**
