import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as zlib from 'zlib';
import { execFile } from 'child_process';
import { EXE, JETIDE_LSP_HOME, bootstrapErrors, dedupe, ensureDir, resolveOnPathAsync, runAsync, setStatus } from './common';
import { assertDigest, downloadFile, ensureGithubTool, extractTarGz, findFileIn, httpsGetJson } from './network';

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
        await runAsync(dotnetBin, ['tool', 'update', '--global', 'csharp-ls'], 120000);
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
