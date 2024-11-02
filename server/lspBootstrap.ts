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
 * Find the best available JDK for running language servers.
 * Preference: highest version >= minVersion (JDT.LS requires 17+).
 * Fully dynamic — nothing is hardcoded to a specific install path.
 */
export async function findJavaRuntime(minVersion = 17): Promise<{ bin: string; version: number } | null> {
  const forced = process.env.JETIDE_JAVA_HOME;           // JDK chosen in Settings wins
  if (forced) {
    const bin = path.join(forced, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
    if (fs.existsSync(bin)) {
      const v = await getJavaMajorVersion(bin);
      if (v >= minVersion) return { bin, version: v };
    }
  }
  const now = Date.now();
  // Cache a *positive* result for the long TTL, but only briefly cache a negative
  // result, so a JDK the user installs / points JAVA_HOME at right after a failure
  // is picked up within seconds instead of after 10 minutes.
  const ttl = javaRuntimeCache.bin ? JAVA_RUNTIME_CHECK_TTL_MS : 15_000;
  if (javaRuntimeCache.checkedAt && now - javaRuntimeCache.checkedAt < ttl) {
    if (javaRuntimeCache.bin && javaRuntimeCache.version >= minVersion) {
      return { bin: javaRuntimeCache.bin, version: javaRuntimeCache.version };
    }
    if (!javaRuntimeCache.bin) return null;      // negative result: short TTL
    // cached JDK is too old for this (newer) requirement: fall through and re-scan / download
  }

  const candidates = [...new Set(collectJavaCandidates().filter((c) => fs.existsSync(c)))];
  let best: { bin: string; version: number } | null = null;
  const versions = await Promise.all(candidates.map((bin) => getJavaMajorVersion(bin)));
  for (let i = 0; i < candidates.length; i++) {
    const version = versions[i];
    if (version >= minVersion && (!best || version > best.version)) best = { bin: candidates[i], version };
  }
  if (!best) best = await ensureManagedJdk(minVersion);   // nothing suitable installed: fetch one once, reuse forever

  javaRuntimeCache.bin = best?.bin ?? null;
  javaRuntimeCache.version = best?.version ?? 0;
  javaRuntimeCache.checkedAt = now;
  return best;
}

/**
 * Enumerate every installed JDK (deduped by home dir), newest first. Used to build
 * the JDT.LS `java.configuration.runtimes` list and to pick a default. JDK-only:
 * entries without `bin/javac` (bare JREs) are skipped.
 */
export async function listJavaRuntimes(): Promise<Array<{ home: string; bin: string; version: number }>> {
  const javac = process.platform === 'win32' ? 'javac.exe' : 'javac';
  const byHome = new Map<string, { home: string; bin: string; version: number }>();
  for (const bin of new Set(collectJavaCandidates().filter((c) => fs.existsSync(c)))) {
    let real = bin;
    try { real = fs.realpathSync(bin); } catch {}
    const home = path.dirname(path.dirname(real));
    if (byHome.has(home) || !fs.existsSync(path.join(home, 'bin', javac))) continue;
    const version = await getJavaMajorVersion(bin);
    if (version > 0) byHome.set(home, { home, bin, version });
  }
  return [...byHome.values()].sort((a, b) => b.version - a.version);
}

/** Invalidate the cached runtime (call when a spawn fails with a bad JDK). */
export function invalidateJavaRuntimeCache(): void {
  javaRuntimeCache.checkedAt = 0;
}

/** Reads one text entry out of a .jar/.zip (central directory + inflate, no dependencies). */
function readZipText(file: string, entry: string): string | null {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) return null;
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOff = tail.readUInt32LE(eocd + 16);
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOff);
    let p = 0;
    for (let i = 0; i < total && p + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      const method = cd.readUInt16LE(p + 10);
      const csize = cd.readUInt32LE(p + 20);
      const nlen = cd.readUInt16LE(p + 28), elen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
      const lho = cd.readUInt32LE(p + 42);
      if (cd.toString('utf8', p + 46, p + 46 + nlen) === entry) {
        const lh = Buffer.alloc(30);
        fs.readSync(fd, lh, 0, 30, lho);
        const dataOff = lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
        const data = Buffer.alloc(csize);
        fs.readSync(fd, data, 0, csize, dataOff);
        return (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
      }
      p += 46 + nlen + elen + clen;
    }
  } catch {} finally {
    if (fd >= 0) try { fs.closeSync(fd); } catch {}
  }
  return null;
}

/** Minimum Java a single bundle accepts (BREE lists alternatives => the smallest one counts). */
function bundleJavaRequirement(manifest: string): number {
  const mf = manifest.replace(/\r?\n /g, '');
  const nums: number[] = [];
  const bree = mf.match(/^Bundle-RequiredExecutionEnvironment:\s*(.+)$/m);
  if (bree) for (const m of bree[1].matchAll(/JavaSE-(?:1\.)?(\d+)/g)) nums.push(parseInt(m[1], 10));
  if (!nums.length) {
    const rc = mf.match(/^Require-Capability:\s*(.+)$/m);
    if (rc) {
      for (const m of rc[1].matchAll(/osgi\.ee=JavaSE\)\(version(?:>=|=)(\d+(?:\.\d+)?)/g)) {
        const v = parseFloat(m[1]);
        nums.push(v < 2 ? Math.round((v - 1) * 10) : Math.floor(v));
      }
    }
  }
  return nums.length ? Math.min(...nums) : 0;
}

let jdtlsReqCache: { key: string; v: number } | null = null;

/** Highest Java version any installed JDT.LS bundle needs (0 = unknown). Fully derived from the downloaded build. */
export function javaLspRequiredVersion(): number {
  try {
    const dir = path.join(JETIDE_LSP_HOME, 'jdtls', 'plugins');
    const jars = fs.readdirSync(dir).filter((f) => f.endsWith('.jar'));
    const key = `${jars.length}:${jars.find((f) => f.startsWith('org.eclipse.equinox.launcher_')) ?? ''}`;
    if (jdtlsReqCache?.key === key) return jdtlsReqCache.v;
    let need = 0;
    for (const j of jars) {
      const mf = readZipText(path.join(dir, j), 'META-INF/MANIFEST.MF');
      if (mf) need = Math.max(need, bundleJavaRequirement(mf));
    }
    jdtlsReqCache = { key, v: need };
    return need;
  } catch { return 0; }
}

// ---- Managed JDK (used only to RUN JDT.LS; your projects keep using their own JDKs) ----
const MANAGED_JDK_DIR = path.join(JETIDE_LSP_HOME, 'jdk');

function managedJavaBin(): string | null {
  if (!fs.existsSync(path.join(MANAGED_JDK_DIR, '.complete'))) return null;
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const walk = (dir: string, depth: number): string | null => {
    if (depth > 4) return null;
    try {
      const direct = path.join(dir, 'bin', exe);
      if (fs.existsSync(direct)) return direct;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const r = walk(path.join(dir, e.name), depth + 1);
        if (r) return r;
      }
    } catch {}
    return null;
  };
  return walk(MANAGED_JDK_DIR, 0);
}

export async function ensureManagedJdk(minVersion: number): Promise<{ bin: string; version: number } | null> {
  const existing = managedJavaBin();
  if (existing) {
    const v = await getJavaMajorVersion(existing);
    if (v >= minVersion) return { bin: existing, version: v };
  }
  if (process.env.JETIDE_NO_JDK_DOWNLOAD === '1') return null;
  const osName = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x64' : null;
  if (!arch) return null;
  let LTS = [17, 21];                                              // offline fallback only
  try {
    const info = await httpsGetJson('https://api.adoptium.net/v3/info/available_releases');
    if (Array.isArray(info?.available_lts_releases)) LTS = info.available_lts_releases;
  } catch {}
  const major = LTS.filter((v) => v >= minVersion).sort((a, b) => a - b)[0] ?? minVersion;   // smallest LTS that satisfies the bundles

  return dedupe('managed-jdk', async () => {
    setStatus('java', 'installing');
    try {
      fs.rmSync(MANAGED_JDK_DIR, { recursive: true, force: true });
      ensureDir(MANAGED_JDK_DIR);
      const archive = path.join(MANAGED_JDK_DIR, process.platform === 'win32' ? 'jdk.zip' : 'jdk.tar.gz');
      const assets = await httpsGetJson(`https://api.adoptium.net/v3/assets/latest/${major}/hotspot?architecture=${arch}&image_type=jdk&os=${osName}&vendor=eclipse`);
      const pkg = Array.isArray(assets) ? assets[0]?.binary?.package : null;     // { link, checksum (sha256), name, size }
      if (!pkg?.link) throw new Error(`Adoptium has no JDK ${major} for ${osName}/${arch}`);
      await downloadFile(pkg.link, archive);
      await assertDigest(archive, pkg.checksum, `JDK ${major}`);
      await extractTarGz(archive, MANAGED_JDK_DIR);
      fs.rmSync(archive, { force: true });
      fs.writeFileSync(path.join(MANAGED_JDK_DIR, '.complete'), new Date().toISOString());
      const bin = managedJavaBin();
      if (!bin) throw new Error('JDK archive extracted but bin/java was not found');
      javaVersionCache.delete(bin);
      return { bin, version: await getJavaMajorVersion(bin) };
    } catch (e) {
      console.error('[lspBootstrap] managed JDK install failed:', e);
      return null;
