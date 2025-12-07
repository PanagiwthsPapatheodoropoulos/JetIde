import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execFile } from 'child_process';
import { JETIDE_LSP_HOME, MAVEN, dedupe, ensureDir, resolveOnPathSync, setStatus, bootstrapErrors } from './common';
import {
  assertDigest,
  downloadFile,
  extractTarGz,
  fetchSidecarDigest,
  httpsGetBuffer,
  httpsGetJson,
  httpsGetText,
  readZipText,
} from './network';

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
  const run = (args: string[]) => new Promise<string>((resolve) =>
    execFile(javaBin, args, { windowsHide: true, timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (_e, so, se) => resolve(`${so}\n${se}`)));
  let version = getJavaMajorVersionFromOutput(await run(['-XshowSettings:properties', '-version']));
  if (!version) version = getJavaMajorVersionFromOutput(await run(['-version']));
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
// CFR decompiler (arbitrary .class files)
// ============================================================================
export function getCachedCfr(): string | null {
  const f = path.join(JETIDE_LSP_HOME, 'cfr', 'cfr.jar');
  return fs.existsSync(f) ? f : null;
}

export async function ensureCfr(): Promise<string | null> {
  const cached = getCachedCfr();
  if (cached) return cached;
  if (process.env.JETIDE_NO_LSP_DOWNLOAD === '1') return null;
  return dedupe('cfr', async () => {
    const dir = path.join(JETIDE_LSP_HOME, 'cfr');
    const jar = path.join(dir, 'cfr.jar');
    const tmp = `${jar}.new`;
    try {
      ensureDir(dir);
      const base = `${MAVEN}/org/benf/cfr`;
      const meta = await httpsGetText(`${base}/maven-metadata.xml`, 256 * 1024);
      const v = meta && (/<release>([^<]+)<\/release>/.exec(meta)?.[1] || /<latest>([^<]+)<\/latest>/.exec(meta)?.[1]);
      if (!v) throw new Error('cannot read the latest CFR version from Maven Central');
      const url = `${base}/${v}/cfr-${v}.jar`;
      await downloadFile(url, tmp);
      await assertDigest(tmp, await fetchSidecarDigest(url), `CFR ${v}`);
      fs.renameSync(tmp, jar);
      return jar;
    } catch (e: any) {
      bootstrapErrors.set('cfr', String(e?.message || e));
      try { fs.rmSync(tmp, { force: true }); } catch {}
      return null;
    }
  });
}
