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
    } finally {
      setStatus('java', 'idle');
    }
  });
}

// ============================================================================
// Download helper (follows redirects, no extra npm dependency)
// ============================================================================
/** HTTPS_PROXY / HTTP_PROXY / NO_PROXY support via a CONNECT tunnel (no extra dependency). */
function proxyAgentFor(target: string): https.Agent | undefined {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!raw) return undefined;
  const host = new URL(target).hostname.toLowerCase();
  const skip = (process.env.NO_PROXY || process.env.no_proxy || '').split(',')
    .map((s) => s.trim().toLowerCase().replace(/^\*?\./, '')).filter(Boolean);
  if (skip.includes('*') || skip.some((s) => host === s || host.endsWith('.' + s))) return undefined;
  let proxy: URL;
  try { proxy = new URL(/^\w+:\/\//.test(raw) ? raw : `http://${raw}`); } catch { return undefined; }
  const agent = new https.Agent();
  (agent as any).createConnection = (opts: any, cb: (err: Error | null, socket?: any) => void) => {
    const headers: Record<string, string> = {};
    if (proxy.username) {
      headers['Proxy-Authorization'] = 'Basic ' +
        Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
    }
    const req = http.request({ host: proxy.hostname, port: Number(proxy.port) || 80, method: 'CONNECT', path: `${opts.host}:${opts.port || 443}`, headers });
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); cb(new Error(`Proxy CONNECT failed (${res.statusCode})`)); return; }
      cb(null, tls.connect({ socket, servername: opts.servername || opts.host }));
    });
    req.once('error', (e) => cb(e));
    req.end();
  };
  return agent;
}

function downloadFile(url: string, destPath: string, redirectCount = 0): Promise<void> {
  if (redirectCount > 5) return Promise.reject(new Error(`Too many redirects: ${url}`));
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'JetIDE-Bootstrap' }, agent: proxyAgentFor(url) }, (res) => {
      if (res.statusCode && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        downloadFile(res.headers.location, destPath, redirectCount + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download failed (${res.statusCode}): ${url}`));
        return;
      }
      const partPath = `${destPath}.part`;
      const fileStream = fs.createWriteStream(partPath);
      const fail = (e: Error) => { try { fs.rmSync(partPath, { force: true }); } catch {} reject(e); };
      res.pipe(fileStream);
      res.on('error', fail);
      res.on('close', () => { if (!res.complete) fail(new Error(`Download aborted: ${url}`)); });
      fileStream.on('finish', () => fileStream.close(() => {
        try { fs.renameSync(partPath, destPath); resolve(); } catch (e: any) { fail(e); }
      }));
      fileStream.on('error', fail);
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error(`Download timed out: ${url}`)));
  });
}

/** Extracts .tar.gz or .zip (bsdtar auto-detects). The archive must live inside destDir. */
function extractTarGz(archivePath: string, destDir: string): Promise<void> {
  ensureDir(destDir);
  if (/\.zip$/i.test(archivePath) && process.platform === 'linux') {
    return new Promise((resolve, reject) =>
      execFile('unzip', ['-q', '-o', archivePath, '-d', destDir], { windowsHide: true }, (e) => (e ? reject(new Error('unzip is required to extract .zip archives')) : resolve())));
  }
  const rel = path.relative(destDir, archivePath);
  const sameDir = !rel.startsWith('..') && !path.isAbsolute(rel);
  return new Promise((resolve, reject) =>
    execFile('tar', ['-xf', sameDir ? rel : archivePath, '-C', '.'], { cwd: destDir, windowsHide: true }, (e) => (e ? reject(e) : resolve()))
  );
}


// ---- download integrity ----
const MAVEN = 'https://repo1.maven.org/maven2';

function hashFile(file: string, algo: 'sha256' | 'sha1'): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

async function httpsGetText(url: string, max = 64 * 1024): Promise<string | null> {
  let cur = url;
  for (let i = 0; i < 5; i++) {
    const r = await httpsGetBuffer(cur, max, 15000).catch(() => null);
    if (!r) return null;
    if (r.status >= 300 && r.status < 400 && r.location) { cur = new URL(r.location, cur).href; continue; }
    return r.status === 200 ? r.body.toString('utf8') : null;
  }
  return null;
}

/** "<url>.sha256" / "<url>.sha1" sidecar (Eclipse, Maven Central ...). Returns "sha256:<hex>" or null. */
async function fetchSidecarDigest(url: string): Promise<string | null> {
  for (const algo of ['sha256', 'sha1'] as const) {
    const t = await httpsGetText(`${url}.${algo}`);
    const m = t && /\b([a-f0-9]{40,64})\b/i.exec(t);
    if (m && m[1].length === (algo === 'sha256' ? 64 : 40)) return `${algo}:${m[1]}`;
  }
  return null;
}

/** Deletes the file and throws when the digest is missing (unless overridden) or wrong. `expected` = "sha256:<hex>" | "<hex>". */
async function assertDigest(file: string, expected: string | undefined | null, label: string): Promise<void> {
  if (!expected) {
    if (process.env.JETIDE_ALLOW_UNVERIFIED === '1') { console.warn(`[lspBootstrap] ${label}: no checksum published - installing UNVERIFIED (JETIDE_ALLOW_UNVERIFIED=1)`); return; }
    fs.rmSync(file, { force: true });
    throw new Error(`${label}: no checksum available, refusing an unverified download (set JETIDE_ALLOW_UNVERIFIED=1 to override)`);
  }
  const m = /^(?:(sha256|sha1):)?([a-f0-9]{40,64})$/i.exec(expected.trim());
  if (!m) { fs.rmSync(file, { force: true }); throw new Error(`${label}: unreadable checksum`); }
  const algo = (m[1]?.toLowerCase() as 'sha256' | 'sha1' | undefined) ?? (m[2].length === 40 ? 'sha1' : 'sha256');
  const actual = await hashFile(file, algo);
  if (actual.toLowerCase() !== m[2].toLowerCase()) {
    fs.rmSync(file, { force: true });
    throw new Error(`${label}: checksum mismatch (expected ${m[2].slice(0, 12)}..., got ${actual.slice(0, 12)}...)`);
  }
}

/** Latest Lombok from Maven Central, verified against its published sidecar. One code path for first install AND refresh. */
async function ensureLombokJar(refresh = false): Promise<string | null> {
  const dir = path.join(JETIDE_LSP_HOME, 'lombok');
  const jar = path.join(dir, 'lombok.jar');
  if (!refresh && fs.existsSync(jar)) return jar;
  const tmp = `${jar}.new`;
  try {
    ensureDir(dir);
    const meta = await httpsGetText(`${MAVEN}/org/projectlombok/lombok/maven-metadata.xml`, 256 * 1024);
    const v = meta && (/<release>([^<]+)<\/release>/.exec(meta)?.[1] || /<latest>([^<]+)<\/latest>/.exec(meta)?.[1]);
    if (!v) throw new Error('cannot read the latest Lombok version from Maven Central');
    const url = `${MAVEN}/org/projectlombok/lombok/${v}/lombok-${v}.jar`;
    await downloadFile(url, tmp);
    await assertDigest(tmp, await fetchSidecarDigest(url), `Lombok ${v}`);
    fs.renameSync(tmp, jar);                                    // a jar locked by a running JVM fails here: retried next start
    return jar;
  } catch (e: any) {
    console.error(`[lspBootstrap] Lombok: ${e?.message || e}`);
    try { fs.rmSync(tmp, { force: true }); } catch {}
    return fs.existsSync(jar) ? jar : null;
  }
}

// Dedupe concurrent bootstrap calls for the same tool (e.g. two files opened at once)
const inFlight = new Map<string, Promise<any>>();
function dedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (inFlight.has(key)) return inFlight.get(key)!;
  const p = fn().finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

function runAsync(cmd: string, args: string[], timeout = 120000): Promise<boolean> {
  return new Promise((resolve) =>
    (() => { const sp = resolveSpawn(cmd, args); return execFile(sp.file, sp.args, { windowsHide: true, timeout, windowsVerbatimArguments: sp.verbatim }, (e) => resolve(!e)); })()
  );
}

export function isPrivateAddr(ip: string): boolean {
  if (!ip) return true;
  if (ip === '::1' || ip === '0.0.0.0') return true;
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts;
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function publicOnlyLookup(hostname: string, options: any, cb: (err: Error | null, address: string | any[], family: number) => void): void {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) { cb(err, address, family); return; }
    const addrs = Array.isArray(address) ? address : [{ address: address as string, family }];
    for (const a of addrs) {
      if (isPrivateAddr(a.address)) {
        cb(new Error(`DNS rebinding rejected: ${hostname} resolved to private address ${a.address}`), '', 4);
        return;
      }
    }
    cb(null, address, family);
  });
}

/** Proxy-aware GET that does NOT follow redirects (callers validate each hop). */
export function httpsGetBuffer(url: string, maxBytes = 2 * 1024 * 1024, timeoutMs = 20000): Promise<{ status: number; location?: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'JetIDE' }, agent: proxyAgentFor(url), lookup: publicOnlyLookup }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new Error('Response too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode || 0, location: res.headers.location, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timed out')));
  });
}

function httpsGetJson(url: string, redirects = 0): Promise<any> {
  return new Promise((resolve, reject) => {
    if (redirects > 5) { reject(new Error('Too many redirects')); return; }
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    const auth = token && new URL(url).hostname === 'api.github.com' ? { Authorization: `Bearer ${token}` } : {};
    const req = https.get(url, { headers: { 'User-Agent': 'JetIDE-Bootstrap', Accept: 'application/vnd.github+json', ...auth }, agent: proxyAgentFor(url) }, (res) => {
      if (res.statusCode && [301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        httpsGetJson(res.headers.location, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}: ${url}${res.statusCode === 403 ? ' (GitHub rate limit? set GITHUB_TOKEN)' : ''}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error(`Timed out: ${url}`)));
  });
}

// In-memory status so the UI can show "Installing..." instead of "Not Found"
export type BootstrapStatus = 'idle' | 'installing' | 'failed';
const bootstrapStatus = new Map<string, BootstrapStatus>();
const bootstrapErrors = new Map<string, string>();
export function getBootstrapError(tool: string): string | undefined {
  return bootstrapErrors.get(tool);
}
export function getBootstrapStatus(tool: string): BootstrapStatus {
  return bootstrapStatus.get(tool) || 'idle';
}
function setStatus(tool: string, status: BootstrapStatus) {
  bootstrapStatus.set(tool, status);
}

// ============================================================================
// JAVA — Eclipse JDT.LS + Lombok agent
// ============================================================================
export interface JavaLspInfo {
  launcherJar: string;
  configDir: string;
  lombokJar?: string;
}

/** Non-installing check: does a cached JDT.LS already exist? Used for status display. */
export function getCachedJavaLsp(allowLegacy = false): JavaLspInfo | null {
  const jdtlsDir = path.join(JETIDE_LSP_HOME, 'jdtls');
  const pluginsDir = path.join(jdtlsDir, 'plugins');
  const marker = path.join(jdtlsDir, '.complete');
  if (!fs.existsSync(pluginsDir) || !fs.existsSync(marker)) return null;
  // old installs came from the unstable snapshot channel (no "v2" marker): replace them once with a stable milestone
  try {
    if (!allowLegacy && !process.env.JETIDE_JDTLS_URL && !fs.readFileSync(marker, 'utf8').startsWith('v2')) return null;
  } catch { return null; }
  try {
    const pluginNames = fs.readdirSync(pluginsDir);
    const launcherJarName = pluginNames.find(
      (f) => f.startsWith('org.eclipse.equinox.launcher_') && f.endsWith('.jar')
    );
    if (!launcherJarName) return null;
    // a partial extraction without the core bundle is exactly what produces "application ... id1 not found"
    if (!pluginNames.some((f) => f.startsWith('org.eclipse.jdt.ls.core_'))) return null;
    const configName = process.platform === 'win32' ? 'config_win' : process.platform === 'darwin' ? 'config_mac' : 'config_linux';
    const lombokJar = path.join(JETIDE_LSP_HOME, 'lombok', 'lombok.jar');
    return {
      launcherJar: path.join(pluginsDir, launcherJarName),
      configDir: path.join(jdtlsDir, configName),
      lombokJar: fs.existsSync(lombokJar) ? lombokJar : undefined,
    };
  } catch {
    return null;
  }
}

/** Newest stable JDT.LS *milestone* (the "latest snapshot" nightly is what produced the NPE / Flexible-Constructor errors). */
async function resolveJdtlsUrl(): Promise<string> {
  const SNAPSHOT = 'https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz';
  const get = async (u: string, max: number) => {
    let r = await httpsGetBuffer(u, max, 15000);
    if (r.status >= 300 && r.status < 400 && r.location) r = await httpsGetBuffer(new URL(r.location, u).href, max, 15000);
    return r;
  };
  try {
    const idx = (await get('https://download.eclipse.org/jdtls/milestones/', 2 * 1024 * 1024)).body.toString('utf8');
    const versions = [...new Set([...idx.matchAll(/(\d+\.\d+\.\d+)\/["']/g)].map((m) => m[1]))].sort((a, b) => {
      const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
      for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pb[i] - pa[i];
      return 0;
    });
    for (const v of versions.slice(0, 4)) {
      const r = await get(`https://download.eclipse.org/jdtls/milestones/${v}/latest.txt`, 4096).catch(() => null);
      const file = r && r.status === 200 ? r.body.toString('utf8').trim() : '';
      if (/^jdt-language-server-.*\.tar\.gz$/.test(file)) return `https://download.eclipse.org/jdtls/milestones/${v}/${file}`;
    }
  } catch {}
  return SNAPSHOT;
}

/** Lombok must match the ECJ inside JDT.LS: refresh the agent jar every 2 weeks (it was downloaded once, forever). */
let lombokTriedAt = 0;
async function refreshLombokIfStale(): Promise<void> {
  const jar = path.join(JETIDE_LSP_HOME, 'lombok', 'lombok.jar');
  try {
    if (fs.existsSync(jar) && Date.now() - fs.statSync(jar).mtimeMs < 14 * 86_400_000) return;
    if (Date.now() - lombokTriedAt < 30 * 60_000) return;      // offline / blocked: don't stall every start
    lombokTriedAt = Date.now();
    await ensureLombokJar(true);
  } catch {}
}

export async function ensureJavaLsp(): Promise<JavaLspInfo | null> {
  const cached = getCachedJavaLsp();
  if (cached) {
    void refreshLombokIfStale();      // network call: never on the boot path, the fresh jar is used from the next start
    return cached;
  }

  return dedupe('java', async () => {
    const jdtlsDir = path.join(JETIDE_LSP_HOME, 'jdtls');
    setStatus('java', 'installing');
    try {
      ensureDir(jdtlsDir);
      const tarPath = path.join(jdtlsDir, 'jdtls.tar.gz');
      // Stable "latest" snapshot URL — same one nvim-jdtls and other tools rely on.
      // JETIDE_JDTLS_URL lets you pin a build that matches your JDK (e.g. an older milestone for JDK 17)
      const jdtlsUrl = process.env.JETIDE_JDTLS_URL || await resolveJdtlsUrl();
      await downloadFile(jdtlsUrl, tarPath);
      await assertDigest(tarPath, process.env.JETIDE_JDTLS_SHA256 ? `sha256:${process.env.JETIDE_JDTLS_SHA256}` : await fetchSidecarDigest(jdtlsUrl), 'Eclipse JDT.LS');
      fs.rmSync(path.join(jdtlsDir, '.complete'), { force: true });
      for (const name of fs.readdirSync(jdtlsDir)) {                                  // never mix an old and a new build
        if (name === 'plugins' || name === 'features' || name.startsWith('config_')) {
          fs.rmSync(path.join(jdtlsDir, name), { recursive: true, force: true });
        }
      }
      await extractTarGz(tarPath, jdtlsDir);
      fs.rmSync(tarPath, { force: true });
      fs.writeFileSync(path.join(jdtlsDir, '.complete'), `v2 ${jdtlsUrl} ${new Date().toISOString()}`);

      await ensureLombokJar();       // separate cache, so a JDT.LS re-download never loses it

      setStatus('java', 'idle');
      return getCachedJavaLsp();
    } catch (e) {
      console.error('[lspBootstrap] JDT.LS install failed:', e);
      const legacy = getCachedJavaLsp(true);
      setStatus('java', legacy ? 'idle' : 'failed');
      return legacy;
    }
  });
}

// ============================================================================
// PYTHON — venv/poetry/pipenv interpreter detection (pyright itself ships as an
// npm devDependency now — see package.json — so no download step is needed for it).
// ============================================================================
/** Interpreter chosen with the status-bar switcher, per workspace (applies to everything below it). */
export function storedPythonFor(dir: string): string | null {
  try {
    const map = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.jetide', 'python-interpreters.json'), 'utf8'));
    for (let d = path.resolve(dir); ; d = path.dirname(d)) {
      const v = map[d.replace(/\\/g, '/').toLowerCase()];
      if (v && fs.existsSync(v)) return v;
      if (path.dirname(d) === d) break;
    }
  } catch {}
  return null;
}

export function findProjectVenvPython(dir: string): string | null {
  const exe = (d: string) => path.join(d, process.platform === 'win32' ? 'Scripts\\python.exe' : 'bin/python');
  const conventional = ['.venv', 'venv', 'env', '.env'];
  let names: string[] = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return null; }
  for (const n of [...conventional.filter((c) => names.includes(c)), ...names.filter((c) => !conventional.includes(c))]) {
    const d = path.join(dir, n);
    if ((conventional.includes(n) || fs.existsSync(path.join(d, 'pyvenv.cfg'))) && fs.existsSync(exe(d))) return exe(d);
  }
  return null;
}

export async function detectPythonInterpreter(workspacePath: string): Promise<string | null> {
  const stored = storedPythonFor(workspacePath);
  if (stored) return stored;
  const forced = process.env.JETIDE_PYTHON_OVERRIDE;
  if (forced && fs.existsSync(forced)) return forced;
  const isWin = process.platform === 'win32';
  const venv = findProjectVenvPython(workspacePath);
  if (venv) return venv;

  const fromEnvManager = async (cmd: string, args: string[]) => {
    const bin = await resolveOnPathAsync(cmd);
    if (!bin) return null;
    const sp = resolveSpawn(bin, args);
    const out = await new Promise<string>((resolve) =>
      execFile(sp.file, sp.args, { cwd: workspacePath, windowsHide: true, timeout: 5000, windowsVerbatimArguments: sp.verbatim }, (e, so) => resolve(e ? '' : String(so).trim())));
    const py = out ? path.join(out, isWin ? 'Scripts\\python.exe' : 'bin/python') : '';
    return py && fs.existsSync(py) ? py : null;
  };
  if (fs.existsSync(path.join(workspacePath, 'pyproject.toml'))) {
    const py = await fromEnvManager('poetry', ['env', 'info', '--path']);
    if (py) return py;
  }
  if (fs.existsSync(path.join(workspacePath, 'Pipfile'))) {
    const py = await fromEnvManager('pipenv', ['--venv']);
    if (py) return py;
  }

  return (await resolveOnPathAsync(isWin ? 'python' : 'python3')) || (await resolveOnPathAsync('python'));
}

// ============================================================================
// RUST — rust-analyzer prebuilt binary from GitHub releases
// ============================================================================
/** Asset base name for this platform, without extension (.gz and .zip are both accepted). */
function rustAnalyzerAssetBase(): string | null {
  const a = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : null;
  if (!a) return null;
  if (process.platform === 'win32') return `rust-analyzer-${a}-pc-windows-msvc`;
  if (process.platform === 'darwin') return `rust-analyzer-${a}-apple-darwin`;
  if (process.platform === 'linux') return `rust-analyzer-${a}-unknown-linux-gnu`;
  return null;
}

let rustFailedAt = 0;
let rustupBin: string | null = null;

/** rustup-managed rust-analyzer (installs the component if it is missing). */
async function rustAnalyzerViaRustup(): Promise<string | null> {
  if (rustupBin && fs.existsSync(rustupBin)) return rustupBin;
  const rustup = await resolveOnPathAsync('rustup');
  if (!rustup) return null;
  const which = () => new Promise<string | null>((resolve) =>
    execFile(rustup, ['which', 'rust-analyzer'], { windowsHide: true, timeout: 15000 }, (err, so) => {
      const p = String(so || '').trim().split(/\r?\n/).pop() || '';
      resolve(!err && p && fs.existsSync(p) ? p : null);
    }));
  let bin = await which();
  if (!bin) {
    await runAsync(rustup, ['component', 'add', 'rust-analyzer'], 180000);
    bin = await which();
  }
  if (bin) rustupBin = bin;
  return bin;
}

export function getCachedRustAnalyzer(): string | null {
  const binPath = path.join(JETIDE_LSP_HOME, 'rust-analyzer', process.platform === 'win32' ? 'rust-analyzer.exe' : 'rust-analyzer');
  return fs.existsSync(binPath) ? binPath : null;
}

export async function ensureRustAnalyzer(): Promise<string | null> {
  const cached = getCachedRustAnalyzer();
  if (cached) return cached;
  if (Date.now() - rustFailedAt < 120_000) return null;      // don't hammer GitHub on every completion / warmup

  const base = rustAnalyzerAssetBase();
  if (!base) return null;

  return dedupe('rust', async () => {
    setStatus('rust', 'installing');
    const dir = path.join(JETIDE_LSP_HOME, 'rust-analyzer');
    const exe = process.platform === 'win32' ? 'rust-analyzer.exe' : 'rust-analyzer';
    const binPath = path.join(dir, exe);
    try {
      // 1. rustup already knows the right build for this machine
      const viaRustup = await rustAnalyzerViaRustup();
      if (viaRustup) { setStatus('rust', 'idle'); return viaRustup; }

      // 2. Newest release that actually contains an asset for this platform
      //    ("latest" is sometimes published without all binaries -> 404).
      const releases: any[] = await httpsGetJson('https://api.github.com/repos/rust-lang/rust-analyzer/releases?per_page=15');
      let asset: { name: string; url: string; digest?: string } | null = null;
      for (const rel of releases || []) {
        if (rel.draft) continue;
        const list: any[] = rel.assets || [];
        const hit = list.find((a) => a.name === `${base}.gz`) || list.find((a) => a.name === `${base}.zip`);
        if (hit) { asset = { name: hit.name, url: hit.browser_download_url, digest: hit.digest }; break; }
      }
      if (!asset) throw new Error(`no rust-analyzer build for ${base} in the latest releases`);

      fs.rmSync(dir, { recursive: true, force: true });
      ensureDir(dir);
      const archive = path.join(dir, asset.name);
      await downloadFile(asset.url, archive);
      await assertDigest(archive, asset.digest, 'rust-analyzer');

      if (asset.name.endsWith('.gz')) {
        fs.writeFileSync(binPath, zlib.gunzipSync(fs.readFileSync(archive)), { mode: 0o755 });
      } else {
        const ok = process.platform === 'linux'
          ? await runAsync('unzip', ['-q', '-o', archive, '-d', dir])
          : await extractTarGz(archive, dir).then(() => true, () => false);
        if (!ok) throw new Error('could not extract the rust-analyzer zip');
      }
      fs.rmSync(archive, { force: true });
      if (!fs.existsSync(binPath)) throw new Error('rust-analyzer binary missing after extraction');
      if (process.platform !== 'win32') fs.chmodSync(binPath, 0o755);
      setStatus('rust', 'idle');
      return binPath;
    } catch (e) {
      rustFailedAt = Date.now();
      console.error(`[lspBootstrap] rust-analyzer install failed: ${(e as any)?.message || e}`);   // one line, no stack spam
      bootstrapErrors.set('rust', String((e as any)?.message || e));
      setStatus('rust', 'failed');
      return null;
    }
  });
}

// ============================================================================
// GO — gopls via `go install` (requires an existing Go toolchain; we don't
// bootstrap Go itself, only the language server on top of it)
// ============================================================================
export function getCachedGopls(): string | null {
  const goPath = process.env.GOPATH || path.join(os.homedir(), 'go');
  const binPath = path.join(goPath, 'bin', process.platform === 'win32' ? 'gopls.exe' : 'gopls');
  return fs.existsSync(binPath) ? binPath : null;
}

export async function ensureGopls(): Promise<string | null> {
  const cached = getCachedGopls();
  if (cached) return cached;

  const goBin = await resolveOnPathAsync('go');
  if (!goBin) return null;

  return dedupe('go', async () => {
    setStatus('go', 'installing');
    try {
      await runAsync(goBin, ['install', 'golang.org/x/tools/gopls@latest']);
      const result = getCachedGopls();
      setStatus('go', result ? 'idle' : 'failed');
      return result;
    } catch (e) {
      console.error('[lspBootstrap] gopls install failed:', e);
      setStatus('go', 'failed');
      return null;
    }
  });
}

// ============================================================================
// C# — csharp-ls via `dotnet tool install --global` (requires an existing .NET SDK)
// ============================================================================
export function getCachedCsharpLs(): string | null {
  const toolsDir = path.join(os.homedir(), '.dotnet', 'tools');
  const binPath = path.join(toolsDir, process.platform === 'win32' ? 'csharp-ls.exe' : 'csharp-ls');
  return fs.existsSync(binPath) ? binPath : null;
}

export async function ensureCsharpLs(): Promise<string | null> {
  const cached = getCachedCsharpLs();
  if (cached) return cached;

  const dotnetBin = await resolveOnPathAsync('dotnet');
  if (!dotnetBin) return null;

  return dedupe('csharp', async () => {
    setStatus('csharp', 'installing');
    try {
      if (!(await runAsync(dotnetBin, ['tool', 'install', '--global', 'csharp-ls']))) {
        await runAsync(dotnetBin, ['tool', 'update', '--global', 'csharp-ls']);
      }
      const result = getCachedCsharpLs();
      setStatus('csharp', result ? 'idle' : 'failed');
      return result;
    } catch (e) {
      // Most common cause: already installed as a stale/broken version. Try updating once.
      try {
        execSync('dotnet tool update --global csharp-ls', { windowsHide: true, timeout: 120000, stdio: 'ignore' });
        const result = getCachedCsharpLs();
        setStatus('csharp', result ? 'idle' : 'failed');
        return result;
      } catch (e2) {
        console.error('[lspBootstrap] csharp-ls install failed:', e2);
        setStatus('csharp', 'failed');
        return null;
      }
    }
  });
}

// ============================================================================
// C / C++ — clangd prebuilt from GitHub releases (nothing to install manually)
// ============================================================================
export function getCachedClangd(): string | null {
  const root = path.join(JETIDE_LSP_HOME, 'clangd');
  if (!fs.existsSync(path.join(root, '.complete'))) return null;
  const exe = process.platform === 'win32' ? 'clangd.exe' : 'clangd';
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
  return walk(root, 0);
}

export async function ensureClangd(): Promise<string | null> {
  const cached = getCachedClangd();
  if (cached) return cached;
  if (process.env.JETIDE_NO_LSP_DOWNLOAD === '1') return null;
  const plat = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux';

  return dedupe('clangd', async () => {
    setStatus('cpp', 'installing');
    const dir = path.join(JETIDE_LSP_HOME, 'clangd');
    try {
      const rel = await httpsGetJson('https://api.github.com/repos/clangd/clangd/releases/latest');
      const re = new RegExp(`^clangd-${plat}-[\\d.]+\\.zip$`);
      const asset = (rel.assets || []).find((a: any) => re.test(a.name));
      if (!asset) throw new Error(`no clangd build for ${plat}`);
      fs.rmSync(dir, { recursive: true, force: true });
      ensureDir(dir);
      const zip = path.join(dir, asset.name);
      await downloadFile(asset.browser_download_url, zip);
      await assertDigest(zip, asset.digest, 'clangd');
      // bsdtar (Windows 10+, macOS) reads zips; Linux needs unzip
      const ok = plat === 'linux'
        ? await runAsync('unzip', ['-q', '-o', zip, '-d', dir])
        : await extractTarGz(zip, dir).then(() => true, () => false);
      fs.rmSync(zip, { force: true });
      if (!ok) throw new Error('could not extract clangd archive');
      fs.writeFileSync(path.join(dir, '.complete'), new Date().toISOString());
      const bin = getCachedClangd();
      if (bin && process.platform !== 'win32') fs.chmodSync(bin, 0o755);
      setStatus('cpp', bin ? 'idle' : 'failed');
      return bin;
    } catch (e) {
      console.error('[lspBootstrap] clangd install failed:', e);
      bootstrapErrors.set('cpp', String((e as any)?.message || e));
      setStatus('cpp', 'failed');
      return null;
    }
  });
}

// ============================================================================
// Locate a JS entry point inside an npm package (used for pyright,
// typescript-language-server, vscode-langservers-extracted, tailwindcss LS —
// all bundled as devDependencies so they behave exactly like typescript already does)
// ============================================================================
const npmDirCache = new Map<string, string>();
const npmMissAt = new Map<string, number>();
export function resolveNpmPackageDir(packageName: string): string | null {
  const hit = npmDirCache.get(packageName);
  if (hit && fs.existsSync(hit)) return hit;
  const missAt = npmMissAt.get(packageName);
  if (missAt && Date.now() - missAt < 30_000) return null;   // misses are re-probed every 30s, not on every status poll
  const found = resolveNpmPackageDirUncached(packageName);
  if (found) { npmDirCache.set(packageName, found); npmMissAt.delete(packageName); }
  else npmMissAt.set(packageName, Date.now());
  return found;
}

function resolveNpmPackageDirUncached(packageName: string): string | null {
  const unpacked = (p: string) => { const u = p.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1'); return u !== p && fs.existsSync(u) ? u : p; };
  const starts = [
    path.dirname(fileURLToPath(import.meta.url)),
    process.cwd(),
    process.argv[1] ? path.dirname(path.resolve(process.argv[1])) : '',
  ].filter(Boolean);
  for (const start of starts) {
    let dir = start;
    while (true) {
      const cand = path.join(dir, 'node_modules', packageName);
      if (fs.existsSync(path.join(cand, 'package.json'))) return unpacked(cand);
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  const globalRoots = [
    process.env.APPDATA && path.join(process.env.APPDATA, 'npm', 'node_modules'),
    path.join(path.dirname(process.execPath), 'node_modules'),
    path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules'),
    path.join(os.homedir(), '.npm-global', 'lib', 'node_modules'),
    '/usr/local/lib/node_modules', '/usr/lib/node_modules', '/opt/homebrew/lib/node_modules',
  ].filter(Boolean) as string[];
  for (const root of globalRoots) {
    const cand = path.join(root, packageName);
    if (fs.existsSync(path.join(cand, 'package.json'))) return unpacked(cand);
  }
  return null;
}

export function findNpmPackageJs(packageName: string, relPaths: string[]): string | null {
  const searchBases = [resolveNpmPackageDir(packageName)].filter(Boolean) as string[];
  for (const base of searchBases) {
    for (const rel of relPaths) {
      const full = path.join(base, rel);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

// ============================================================================
// Generic GitHub-release tools + debug adapters + extra language servers
// ============================================================================
function findFileIn(dir: string, names: string[], depth = 5): string | null {
  if (depth < 0) return null;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isFile() && names.includes(e.name)) return full;
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const r = findFileIn(path.join(dir, e.name), names, depth - 1);
      if (r) return r;
    }
  } catch {}
  return null;
}

async function ensureGithubTool(o: {
  key: string; dirName: string; repo: string; pick: (assetName: string) => boolean; find: () => string | null;
}): Promise<string | null> {
  const cached = o.find();
  if (cached) return cached;
  if (process.env.JETIDE_NO_LSP_DOWNLOAD === '1') return null;
  return dedupe(o.key, async () => {
    setStatus(o.key, 'installing');
    const dir = path.join(JETIDE_LSP_HOME, o.dirName);
    try {
      const rel = await httpsGetJson(`https://api.github.com/repos/${o.repo}/releases/latest`);
      const asset = (rel.assets || []).find((a: any) => o.pick(a.name));
      if (!asset) throw new Error(`no ${o.key} build for ${process.platform}-${process.arch}`);
      fs.rmSync(dir, { recursive: true, force: true });
      ensureDir(dir);
      const archive = path.join(dir, asset.name);
      await downloadFile(asset.browser_download_url, archive);
      let digest: string | undefined = asset.digest;
      if (!digest) {   // older releases have no API digest: use the checksum file the project publishes instead of a hardcoded (soon stale) hash
        const side = (rel.assets || []).find((a: any) => a.name === `${asset.name}.sha256` || a.name === `${asset.name}.sha256sum` || a.name === 'checksums.txt' || a.name === 'SHA256SUMS');
        const text = side ? await httpsGetText(side.browser_download_url, 256 * 1024) : null;
        const line = side && side.name.startsWith(asset.name) ? text : text?.split(/\r?\n/).find((l) => l.includes(asset.name));
        const m = line && /\b([a-f0-9]{64})\b/i.exec(line);
        if (m) digest = `sha256:${m[1]}`;
      }
      await assertDigest(archive, digest, o.key);
      await extractTarGz(archive, dir);                      // bsdtar reads .zip and .tar.gz
      fs.rmSync(archive, { force: true });
      fs.writeFileSync(path.join(dir, '.complete'), new Date().toISOString());
      const bin = o.find();
      if (bin && process.platform !== 'win32') { try { fs.chmodSync(bin, 0o755); } catch {} }
      setStatus(o.key, bin ? 'idle' : 'failed');
      return bin;
    } catch (e: any) {
      console.error(`[lspBootstrap] ${o.key} install failed: ${e?.message || e}`);
      bootstrapErrors.set(o.key, String(e?.message || e));
      setStatus(o.key, 'failed');
      return null;
    }
  });
}

const EXE = process.platform === 'win32' ? '.exe' : '';

// ---- Kotlin ----
export function getCachedKotlinLs(): string | null {
  const dir = path.join(JETIDE_LSP_HOME, 'kotlin-ls');
  if (!fs.existsSync(path.join(dir, '.complete'))) return null;
  return findFileIn(dir, [process.platform === 'win32' ? 'kotlin-language-server.bat' : 'kotlin-language-server']);
}
export const ensureKotlinLs = () => ensureGithubTool({
  key: 'kotlin', dirName: 'kotlin-ls', repo: 'fwcd/kotlin-language-server',
  pick: (n) => n === 'server.zip', find: getCachedKotlinLs,
});

// ---- Lua ----
export function getCachedLuaLs(): string | null {
  const dir = path.join(JETIDE_LSP_HOME, 'lua-ls');
  if (!fs.existsSync(path.join(dir, '.complete'))) return null;
  return findFileIn(dir, [`lua-language-server${EXE}`]);
}
export const ensureLuaLs = () => {
  const plat = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return ensureGithubTool({
    key: 'lua', dirName: 'lua-ls', repo: 'LuaLS/lua-language-server',
    pick: (n) => n.includes(`-${plat}-${arch}`) && /\.(zip|tar\.gz)$/.test(n), find: getCachedLuaLs,
  });
};

// ---- Ruby (gem) ----
export async function ensureGemTool(gem: string, bin: string, key: string): Promise<string | null> {
  const onPath = await resolveOnPathAsync(bin);
  if (onPath) return onPath;
  const gemBin = await resolveOnPathAsync('gem');
  if (!gemBin) return null;
  return dedupe(key, async () => {
    setStatus(key, 'installing');
    const ok = await runAsync(gemBin, ['install', gem, '--no-document'], 300000);
    const found = await resolveOnPathAsync(bin);
    if (!found) bootstrapErrors.set(key, ok ? `${gem} installed but "${bin}" is not on PATH (add the gem bin dir to PATH)` : `gem install ${gem} failed`);
    setStatus(key, found ? 'idle' : 'failed');
    return found;
  });
}

// ---- Swift / Dart ----
export async function findSourcekit(): Promise<string | null> {
  const onPath = await resolveOnPathAsync('sourcekit-lsp');
  if (onPath) return onPath;
  if (process.platform !== 'darwin') return null;
  return new Promise((resolve) => execFile('xcrun', ['--find', 'sourcekit-lsp'], { timeout: 8000 }, (e, so) => {
    const p = String(so || '').trim();
    resolve(!e && p && fs.existsSync(p) ? p : null);
  }));
}
export async function findDart(): Promise<string | null> {
  const dart = await resolveOnPathAsync('dart');
  if (dart) return dart;
  const flutter = await resolveOnPathAsync('flutter');          // Flutter bundles its own Dart SDK
  if (flutter) {
    const d = path.join(path.dirname(flutter), 'cache', 'dart-sdk', 'bin', `dart${EXE}`);
    if (fs.existsSync(d)) return d;
  }
  return null;
}

// ---- Debug adapters ----
export function getCachedJsDebug(): string | null {
  const dir = path.join(JETIDE_LSP_HOME, 'js-debug');
  if (!fs.existsSync(path.join(dir, '.complete'))) return null;
  return findFileIn(dir, ['dapDebugServer.js']);
}
export const ensureJsDebug = () => ensureGithubTool({
  key: 'jsdebug', dirName: 'js-debug', repo: 'microsoft/vscode-js-debug',
  pick: (n) => /^js-debug-dap-.*\.tar\.gz$/.test(n), find: getCachedJsDebug,
});

export async function ensureDlv(): Promise<string | null> {
  const goPath = process.env.GOPATH || path.join(os.homedir(), 'go');
  const installed = path.join(goPath, 'bin', `dlv${EXE}`);
  if (fs.existsSync(installed)) return installed;
  const onPath = await resolveOnPathAsync('dlv');
  if (onPath) return onPath;
  const goBin = await resolveOnPathAsync('go');
  if (!goBin) return null;
  return dedupe('dlv', async () => {
    await runAsync(goBin, ['install', 'github.com/go-delve/delve/cmd/dlv@latest'], 300000);
    return fs.existsSync(installed) ? installed : null;
  });
}

/** java-debug plugin: cached path if already downloaded. */
export function getCachedJavaDebugBundle(): string | null {
  const dir = path.join(JETIDE_LSP_HOME, 'java-debug');
  try {
    const have = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => /^com\.microsoft\.java\.debug\.plugin-.*\.jar$/.test(f)) : undefined;
    return have ? path.join(dir, have) : null;
  } catch {
    return null;
  }
}

/** java-debug plugin: a JDT.LS bundle that adds the vscode.java.* debug commands. */
export async function ensureJavaDebugBundle(): Promise<string | null> {
  const dir = path.join(JETIDE_LSP_HOME, 'java-debug');
  const have = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => /^com\.microsoft\.java\.debug\.plugin-.*\.jar$/.test(f)) : undefined;
  if (have) return path.join(dir, have);
  if (process.env.JETIDE_NO_LSP_DOWNLOAD === '1') return null;
  return dedupe('java-debug', async () => {
    try {
      ensureDir(dir);
      const base = 'https://repo1.maven.org/maven2/com/microsoft/java/com.microsoft.java.debug.plugin';
      let version = '0.53.1';
      try {
        const meta = (await httpsGetBuffer(`${base}/maven-metadata.xml`, 1024 * 1024, 15000)).body.toString('utf8');
        const m = meta.match(/<release>([^<]+)<\/release>/) || meta.match(/<latest>([^<]+)<\/latest>/);
        if (m) version = m[1];
      } catch {}
      const dest = path.join(dir, `com.microsoft.java.debug.plugin-${version}.jar`);
      const jarUrl = `${base}/${version}/com.microsoft.java.debug.plugin-${version}.jar`;
      await downloadFile(jarUrl, dest);
      await assertDigest(dest, await fetchSidecarDigest(jarUrl), 'java-debug');
      return dest;
    } catch (e: any) {
      console.error(`[lspBootstrap] java-debug download failed: ${e?.message || e}`);
      return null;
    }
  });
}


// ============================================================================
// npm-distributed language servers (Svelte, Vue, Angular, Prisma, Dockerfile, SQL ...)
// 1. the project's own copy (exact compiler version)  2. managed copy in ~/.jetide/lsp/npm/<key>
// npm verifies the registry integrity hashes; --ignore-scripts keeps install scripts from running.
// ============================================================================
export function findPackageUp(start: string, pkg: string): string | null {
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    const cand = path.join(d, 'node_modules', pkg);
    if (fs.existsSync(path.join(cand, 'package.json'))) return cand;
    if (path.dirname(d) === d) return null;
  }
}

export function pkgVersion(pkgDir: string): string {
  try { return String(JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version || ''); } catch { return ''; }
}

/** The executable file declared in the package's own "bin" field (no hardcoded relative paths). */
export function pkgBinFile(pkgDir: string, binName: string): string | null {
  try {
    const b = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).bin;
    const rel = typeof b === 'string' ? b : (b?.[binName] ?? Object.values(b ?? {})[0]);
    if (typeof rel !== 'string') return null;
    const full = path.resolve(pkgDir, rel);
    return fs.existsSync(full) ? full : null;
  } catch { return null; }
}

const npmFailedAt = new Map<string, number>();
const npmRefreshAt = new Map<string, number>();
const NPM_REFRESH_MS = 30 * 86_400_000;
const npmDir = (key: string) => path.join(JETIDE_LSP_HOME, 'npm', key);

export function getCachedNpmServer(key: string, pkg: string, bin: string): string | null {
  if (!fs.existsSync(path.join(npmDir(key), '.complete'))) return null;
  return pkgBinFile(path.join(npmDir(key), 'node_modules', pkg), bin);
}

async function npmInstall(npm: string, key: string, pkg: string, spec: string): Promise<boolean> {
  const dir = npmDir(key);
  ensureDir(dir);
  const manifest = path.join(dir, 'package.json');
  if (!fs.existsSync(manifest)) fs.writeFileSync(manifest, '{"private":true}');   // npm must not walk up into another project
  return runAsync(npm, ['install', '--prefix', dir, '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error', `${pkg}@${spec}`], 300_000);
}

/** Background refresh (the fresh copy is used from the next start); never on the boot path. */
async function refreshNpmServerIfStale(key: string, pkg: string, spec: string): Promise<void> {
  const marker = path.join(npmDir(key), '.complete');
  try {
    if (Date.now() - fs.statSync(marker).mtimeMs < NPM_REFRESH_MS) return;
    if (Date.now() - (npmRefreshAt.get(key) ?? 0) < 30 * 60_000) return;
    npmRefreshAt.set(key, Date.now());
    const npm = await resolveOnPathAsync('npm');
    if (npm && (await npmInstall(npm, key, pkg, spec))) fs.writeFileSync(marker, new Date().toISOString());
  } catch {}
}

export async function ensureNpmServer(key: string, pkg: string, bin: string, spec = 'latest'): Promise<string | null> {
  const cached = getCachedNpmServer(key, pkg, bin);
  if (cached) { void refreshNpmServerIfStale(key, pkg, spec); return cached; }
  if (process.env.JETIDE_NO_LSP_DOWNLOAD === '1') return null;
  if (Date.now() - (npmFailedAt.get(key) ?? 0) < 120_000) return null;
  const npm = await resolveOnPathAsync('npm');
  if (!npm) { bootstrapErrors.set(key, 'npm was not found on PATH (install Node.js)'); return null; }
  return dedupe(`npm:${key}`, async () => {
    setStatus(key, 'installing');
    try {
      fs.rmSync(path.join(npmDir(key), '.complete'), { force: true });
      if (!(await npmInstall(npm, key, pkg, spec))) throw new Error(`npm install ${pkg}@${spec} failed`);
      const entry = pkgBinFile(path.join(npmDir(key), 'node_modules', pkg), bin);
      if (!entry) throw new Error(`${pkg} installed but declares no "${bin}" executable`);
      fs.writeFileSync(path.join(npmDir(key), '.complete'), new Date().toISOString());
      bootstrapErrors.delete(key);
      setStatus(key, 'idle');
      return entry;
    } catch (e: any) {
      npmFailedAt.set(key, Date.now());
      bootstrapErrors.set(key, String(e?.message || e));
      setStatus(key, 'failed');
      return null;
    }
  });
}
