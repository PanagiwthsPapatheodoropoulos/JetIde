import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { resolveSpawn } from '../platform/spawnUtil';
import { JETIDE_LSP_HOME, bootstrapErrors, dedupe, ensureDir, resolveOnPathAsync, runAsync, setStatus } from './common';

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
