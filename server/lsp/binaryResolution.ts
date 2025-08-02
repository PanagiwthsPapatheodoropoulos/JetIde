import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';
import { BoundedMap } from '../platform/boundedMap';
import { type ExtraServer } from './lspExtraServers';
import { ensureClangdFallback } from './clangdFallback';
import { notice } from '../platform/crashLog';
import {
  ensureKotlinLs, getCachedKotlinLs,
  ensureLuaLs, getCachedLuaLs,
  ensureGemTool, findSourcekit, findDart,
  ensureJavaLsp, getCachedJavaLsp,
  ensureRustAnalyzer, getCachedRustAnalyzer,
  ensureGopls, getCachedGopls,
  ensureCsharpLs, getCachedCsharpLs,
  ensureClangd, getCachedClangd,
  detectPythonInterpreter,
  resolveOnPathAsync,
  resolveOnPathSync,
  findJavaRuntime,
  findNpmPackageJs,
  resolveNpmPackageDir,
  getBootstrapError,
  javaLspRequiredVersion,
  findPackageUp,
  pkgBinFile,
  pkgVersion,
  ensureNpmServer,
  getCachedNpmServer,
} from '../lspBootstrap/lspBootstrap';
import { IS_WIN } from './types';
import { jdkNoticed, lastErrors, lombokBroken, cleanBoot, lockedWorkspaces } from './state';
import { extraFor, isFolderTrusted } from './registry';
import { killPidTree, pidIsJdtls, killOrphanedJdtls, runsOk } from './jsonRpc';

const nodeRequire = createRequire(import.meta.url);

// ==========================================
// 4. LANGUAGE SERVER BINARY RESOLUTION
// ==========================================

const extraSpec = (s: ExtraServer) => process.env[`JETIDE_LS_SPEC_${s.lang.toUpperCase()}`] || s.spec || 'latest';

function localExtraBin(s: ExtraServer, root: string): string | null {
  let dir = isFolderTrusted(root) ? findPackageUp(root, s.pkg) : null;
  if (!dir) {
    try {
      const resolved = nodeRequire.resolve(`${s.pkg}/package.json`, { paths: [path.dirname(fileURLToPath(import.meta.url)), process.cwd()] });
      dir = path.dirname(resolved);
    } catch {}
  }
  if (!dir) return null;
  if (s.localOk) { const v = pkgVersion(dir); if (!v || !s.localOk(v)) return null; }
  return pkgBinFile(dir, s.bin);
}

export function findTsserverLibPath(workspacePath?: string): string {
  if (workspacePath && isFolderTrusted(workspacePath)) {
    const wsPath = path.join(workspacePath, 'node_modules', 'typescript', 'lib');
    if (fs.existsSync(path.join(wsPath, 'tsserver.js'))) return wsPath;
  }
  const ideDir = resolveNpmPackageDir('typescript');
  return ideDir ? path.join(ideDir, 'lib') : path.join(process.cwd(), 'node_modules', 'typescript', 'lib');
}

export function tsserverOption(workspacePath: string): { path?: string } {
  if (!isFolderTrusted(workspacePath)) return {};      // untrusted workspace: use bundled typescript only
  const local = path.join(workspacePath, 'node_modules', 'typescript', 'lib', 'tsserver.js');
  return fs.existsSync(local) ? { path: local } : {};      // otherwise the server uses its own bundled TypeScript
}

export async function resolveServerCommand(
  language: string,
  workspacePath: string
): Promise<{ binary: string; args: string[]; name: string; env?: Record<string, string>; usedLombok?: boolean; dataDir?: string; cfgDir?: string } | null> {
  const lang = language.toLowerCase();
  const home = os.homedir();

  // npm-distributed servers: project copy first, otherwise a managed copy (installed once, refreshed every 30 days)
  const extra = extraFor(language);
  if (extra?.command) {
    const bin = path.isAbsolute(extra.command) && fs.existsSync(extra.command) ? extra.command : await resolveOnPathAsync(extra.command);
    if (!bin) {
      lastErrors.set(extra.lang, `${extra.name}: '${extra.command}' was not found on PATH. Install it or fix ~/.jetide/language-servers.json`);
      return null;
    }
    return { binary: bin, args: extra.args({ root: workspacePath, tsLib: '' }), name: extra.name };
  }
  if (extra) {
    const entry = localExtraBin(extra, workspacePath) || await ensureNpmServer(extra.lang, extra.pkg, extra.bin, extraSpec(extra));
    if (!entry) {
      lastErrors.set(extra.lang, `${extra.name} unavailable: ${getBootstrapError(extra.lang) || 'install failed'}. Retrying automatically.`);
      return null;
    }
    return {
      binary: 'node',
      args: [entry, ...extra.args({ root: workspacePath, tsLib: findTsserverLibPath(workspacePath) })],
      name: extra.name,
    };
  }

  // 1. JAVA — Eclipse JDT.LS (downloaded on first use if not already installed)
  if (lang === 'java') {
    const javaLsp = await ensureJavaLsp();
    if (javaLsp) {
      const hash = crypto.createHash('md5')
        .update(`${workspacePath}|${path.basename(javaLsp.launcherJar)}${lockedWorkspaces.has(workspacePath) ? `|run-${process.pid}` : ''}`)
        .digest('hex').slice(0, 10);
      const dataDir = path.join(home, '.jetide', 'jdtls-data', hash);
      fs.mkdirSync(dataDir, { recursive: true });

      // Clean up stale lock files from a previous crash / ungraceful termination.
      // If a JDT.LS JVM still holds the workspace, kill the orphaned java.exe first
      // so we don't exit with code 13 (Workspace locked) and leak a 1GB process.
      // No live server exists for this workspace (we are spawning), so anything still holding the data dir is an
      // orphan from a previous backend run. Always reap it and wait for the lock to be releasable.
      const lock = path.join(dataDir, '.metadata', '.lock');
      const pidFile = path.join(dataDir, '.jetide-pid');
      try {                                                   // a pid file exists only if the previous JVM did not exit cleanly
        const old = Number(fs.readFileSync(pidFile, 'utf8'));
        if (old && await pidIsJdtls(old, dataDir)) {
          killPidTree(old);
          for (let i = 0; i < 20 && await pidIsJdtls(old, dataDir); i++) await new Promise((r) => setTimeout(r, 150));
        }
      } catch {}
      fs.rmSync(pidFile, { force: true });
      if (fs.existsSync(lock)) {
        let gone = false;
        try { fs.unlinkSync(lock); gone = true; } catch {}
        if (!gone) {                                          // held by something unknown: slow path
          await killOrphanedJdtls(dataDir);
          for (let i = 0; i < 20 && fs.existsSync(lock); i++) {
            try { fs.unlinkSync(lock); } catch { await new Promise((r) => setTimeout(r, 300)); }
          }
        }
      }

      if (cleanBoot.delete(workspacePath)) {          // previous start died: stale OSGi/.metadata caches are the usual suspect
        fs.rmSync(path.join(dataDir, '.metadata'), { recursive: true, force: true });
        fs.rmSync(path.join(home, '.jetide', 'jdtls-config', hash), { recursive: true, force: true });
      }

      // Per-workspace writable configuration copy. JDT.LS writes into its config
      // dir, so it must never be the shared, installed location.
      const cfgDir = path.join(home, '.jetide', 'jdtls-config', hash);
      if (!fs.existsSync(cfgDir) && fs.existsSync(javaLsp.configDir)) {
        try { fs.cpSync(javaLsp.configDir, cfgDir, { recursive: true }); } catch {}
      }
      const configurationDir = fs.existsSync(cfgDir) ? cfgDir : javaLsp.configDir;

      // derived from the downloaded bundles' own manifests (JETIDE_JDTLS_MIN_JAVA still overrides)
      const minJava = Number(process.env.JETIDE_JDTLS_MIN_JAVA) || Math.max(17, javaLspRequiredVersion() || 21);
      const runtime = await findJavaRuntime(minJava);
      if (!runtime) {
        lastErrors.set('java', `Eclipse JDT.LS needs a JDK ${minJava}+ to run and the automatic JDK download failed (offline / proxy?). Install one, pick it in Settings, or set JETIDE_JDTLS_URL + JETIDE_JDTLS_MIN_JAVA for an older JDT.LS build. Retries automatically.`);
        console.error(`[lspManager] No JDK ${minJava}+ found for JDT.LS.`);
        if (!jdkNoticed.has(workspacePath)) {       // a visible banner instead of a silent failure
          jdkNoticed.add(workspacePath);
          notice('error', `Java language support needs a JDK ${minJava}+ and none could be found or downloaded. Install one or set it in Settings > SDKs & Toolchains.`);
        }
        return null;
      }
      const javaBin = runtime.bin;

      // Heap sized to the machine (min 1G, max 3G, ~1/4 of physical RAM) instead of
      // a fixed 1G that thrashes on large Maven/Gradle imports.
      const xmx = Number(process.env.JETIDE_JDTLS_XMX) ||
        Math.min(1536, Math.max(1024, Math.floor(os.totalmem() / 1048576 / 4)));
      // Lombok agent: if it crashed JDT.LS at boot once, retry without it.
      const useLombok = !!javaLsp.lombokJar && !lombokBroken.has(workspacePath);

      const args = [
        '-Declipse.application=org.eclipse.jdt.ls.core.id1',
        '-Dosgi.bundles.defaultStartLevel=4',
        '-Declipse.product=org.eclipse.jdt.ls.core.product',
        '-Dsun.zip.disableMemoryMapping=true',
        // G1 + periodic GC returns idle heap to the OS (JDK 12+, JDT.LS needs 17+). ParallelGC never shrinks.
        '-XX:+UseG1GC', '-XX:G1PeriodicGCInterval=30000', '-XX:MinHeapFreeRatio=10', '-XX:MaxHeapFreeRatio=30',
        '-Xms128m', `-Xmx${xmx}m`,
        ...(useLombok ? [`-javaagent:${javaLsp.lombokJar}`] : []),
      ];
      args.push(
        '--add-modules=ALL-SYSTEM',
        '--add-opens', 'java.base/java.util=ALL-UNNAMED',
        '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
        '-jar', javaLsp.launcherJar,
        '-configuration', configurationDir,
        '-data', dataDir
      );

      return { binary: javaBin, args, name: 'Eclipse JDT.LS (Java)', usedLombok: useLombok, dataDir, cfgDir: configurationDir };
    }
    lastErrors.set('java', 'Could not download Eclipse JDT.LS (check internet / proxy). Will retry automatically.');
    return null;
  }

  // 2. TYPESCRIPT / JAVASCRIPT
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    const tsJs = findNpmPackageJs('typescript-language-server', ['lib/cli.mjs', 'lib/cli.js']);
    if (tsJs) return { binary: 'node', args: [tsJs, '--stdio'], name: 'typescript-language-server' };
    const globalCmd = await resolveOnPathAsync('typescript-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'typescript-language-server' };
    return null;
  }

  // 3. PYTHON — pyright (bundled npm dep) + real venv/poetry/pipenv interpreter
  if (lang === 'python') {
    const pyJs = findNpmPackageJs('pyright', ['langserver.index.js', 'dist/pyright-langserver.js']);
    const pythonPath = isFolderTrusted(workspacePath) ? await detectPythonInterpreter(workspacePath) : undefined;
    const env = pythonPath ? { JETIDE_PYTHON_PATH: pythonPath } : undefined;
    if (pyJs) return { binary: 'node', args: [pyJs, '--stdio'], name: 'pyright-langserver', env };
    const globalCmd = await resolveOnPathAsync('pyright-langserver');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'pyright-langserver', env };
    return null;
  }

  // 4. RUST — rust-analyzer (downloaded prebuilt binary if missing)
  if (lang === 'rust') {
    let bin: string | null = getCachedRustAnalyzer();
    if (!bin) {
      const onPath = await resolveOnPathAsync('rust-analyzer');
      bin = onPath && (await runsOk(onPath)) ? onPath : await ensureRustAnalyzer();   // rustup shims without the component exit 1
    }
    if (bin) return { binary: bin, args: [], name: 'rust-analyzer' };
    lastErrors.set('rust', `rust-analyzer unavailable: ${getBootstrapError('rust') || 'no working binary found'}. Retrying automatically every 2 minutes. Manual fix: rustup component add rust-analyzer`);
    return null;
  }

  // 5. GO — gopls (go install if missing but a Go toolchain exists)
  if (lang === 'go') {
    const bin = getCachedGopls() || await resolveOnPathAsync('gopls') || await ensureGopls();
    if (bin) return { binary: bin, args: [], name: 'gopls' };
    return null;
  }

  // 6. C# — csharp-ls (dotnet tool install if missing but the SDK exists)
  if (lang === 'csharp') {
    const bin = getCachedCsharpLs() || await resolveOnPathAsync('csharp-ls') || await ensureCsharpLs();
    if (bin) return { binary: bin, args: [], name: 'csharp-ls' };
    return null;
  }

  // 7. HTML
  if (lang === 'html') {
    const htmlJs = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-html-language-server']);
    if (htmlJs) return { binary: 'node', args: [htmlJs, '--stdio'], name: 'vscode-html-language-server' };
    const globalCmd = await resolveOnPathAsync('vscode-html-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'vscode-html-language-server' };
    return null;
  }

  // 8. CSS / SCSS / LESS
  if (['css', 'scss', 'less'].includes(lang)) {
    const cssJs = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-css-language-server']);
    if (cssJs) return { binary: 'node', args: [cssJs, '--stdio'], name: 'vscode-css-language-server' };
    const globalCmd = await resolveOnPathAsync('vscode-css-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'vscode-css-language-server' };
    return null;
  }

  // 9. JSON
  if (lang === 'json') {
    const jsonJs = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-json-language-server']);
    if (jsonJs) return { binary: 'node', args: [jsonJs, '--stdio'], name: 'vscode-json-language-server' };
    const globalCmd = await resolveOnPathAsync('vscode-json-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'vscode-json-language-server' };
    return null;
  }

  // 10. TAILWIND CSS
  if (lang === 'tailwindcss' || lang === 'tailwind') {
    const twJs = findNpmPackageJs('@tailwindcss/language-server', ['bin/tailwindcss-language-server']);
    if (twJs) return { binary: 'node', args: [twJs, '--stdio'], name: 'tailwindcss-language-server' };
    const globalCmd = await resolveOnPathAsync('tailwindcss-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'tailwindcss-language-server' };
    return null;
  }

  // 12. YAML
  if (lang === 'yaml') {
    const js = findNpmPackageJs('yaml-language-server', ['bin/yaml-language-server']);
    if (js) return { binary: 'node', args: [js, '--stdio'], name: 'yaml-language-server' };
    const globalCmd = await resolveOnPathAsync('yaml-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['--stdio'], name: 'yaml-language-server' };
    return null;
  }

  // 13. Shell scripts
  if (lang === 'shell' || lang === 'bash') {
    const js = findNpmPackageJs('bash-language-server', ['out/cli.js']);
    if (js) return { binary: 'node', args: [js, 'start'], name: 'bash-language-server' };
    const globalCmd = await resolveOnPathAsync('bash-language-server');
    if (globalCmd) return { binary: globalCmd, args: ['start'], name: 'bash-language-server' };
    return null;
  }

  // 14. Kotlin / Lua / Ruby / PHP / Swift / Dart
  if (lang === 'kotlin') {
    const bin = getCachedKotlinLs() || await resolveOnPathAsync('kotlin-language-server') || await ensureKotlinLs();
    if (bin) return { binary: bin, args: [], name: 'kotlin-language-server' };
    lastErrors.set('kotlin', `Kotlin language server unavailable: ${getBootstrapError('kotlin') || 'download failed'}`);
    return null;
  }
  if (lang === 'lua') {
    const bin = getCachedLuaLs() || await resolveOnPathAsync('lua-language-server') || await ensureLuaLs();
    if (bin) return { binary: bin, args: [], name: 'lua-language-server' };
    lastErrors.set('lua', `Lua language server unavailable: ${getBootstrapError('lua') || 'download failed'}`);
    return null;
  }
  if (lang === 'ruby') {
    const bin = await ensureGemTool('solargraph', 'solargraph', 'ruby');
    if (bin) return { binary: bin, args: ['stdio'], name: 'solargraph' };
    lastErrors.set('ruby', getBootstrapError('ruby') || 'Install Ruby (gem) to enable Solargraph');
    return null;
  }
  if (lang === 'php') {
    const js = findNpmPackageJs('intelephense', ['lib/intelephense.js']);
    if (js) return { binary: 'node', args: [js, '--stdio'], name: 'intelephense' };
    const g = await resolveOnPathAsync('intelephense');
    return g ? { binary: g, args: ['--stdio'], name: 'intelephense' } : null;
  }
  if (lang === 'swift') {
    const bin = await findSourcekit();
    if (bin) return { binary: bin, args: [], name: 'sourcekit-lsp' };
    lastErrors.set('swift', 'sourcekit-lsp not found (install the Swift toolchain / Xcode)');
    return null;
  }
  if (lang === 'dart') {
    const dart = await findDart();
    if (dart) return { binary: dart, args: ['language-server', '--protocol=lsp'], name: 'dart language-server' };
    lastErrors.set('dart', 'Dart SDK not found (install Dart or Flutter and add it to PATH)');
    return null;
  }

  // 11. C / C++ (clangd)
  if (['c', 'cpp', 'c++', 'h', 'hpp'].includes(lang)) {
    const bin = findClangdSync() || await resolveOnPathAsync('clangd') || await ensureClangd();
    // raw folder without compile_commands.json: give clangd the system include dirs of the compiler on PATH
    const fallbackDir = bin ? await ensureClangdFallback(workspacePath) : null;
    if (bin) return {
      binary: bin,
      args: [
        '--background-index',
        '--header-insertion-decorators=false',
        '--query-driver=**/*',
        '--fallback-style={BasedOnStyle: LLVM, ColumnLimit: 140, IndentWidth: 4, ContinuationIndentWidth: 4, AllowShortFunctionsOnASingleLine: Inline, BinPackArguments: true, BinPackParameters: true}',
        '--function-arg-placeholders=0',
        ...(fallbackDir ? [`--compile-commands-dir=${fallbackDir}`] : []),
      ],
      name: 'clangd',
    };
  }

  return null;
}

/**
 * Non-installing, synchronous-feeling variant for the status widget/polling endpoint.
 * Never triggers a download — only reports what's already cached or on PATH — so
 * the 8s StatusBar poll can't accidentally kick off a JDT.LS download loop.
 */
export function resolveServerCommandQuick(
  language: string,
  workspacePath: string
): { binary: string; name: string } | null {
  const lang = language.toLowerCase();
  const extra = extraFor(language);
  if (extra) {
    const b = extra.command
      ? (path.isAbsolute(extra.command) && fs.existsSync(extra.command) ? extra.command : resolveOnPathSyncSafe(extra.command))
      : localExtraBin(extra, workspacePath) || getCachedNpmServer(extra.lang, extra.pkg, extra.bin);
    return b ? { binary: b, name: extra.name } : null;
  }
  if (lang === 'java') {
    const cached = getCachedJavaLsp();
    return cached ? { binary: cached.launcherJar, name: 'Eclipse JDT.LS (Java)' } : null;
  }
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    const js = findNpmPackageJs('typescript-language-server', ['lib/cli.mjs', 'lib/cli.js']);
    return js ? { binary: js, name: 'typescript-language-server' } : null;
  }
  if (lang === 'python') {
    const js = findNpmPackageJs('pyright', ['langserver.index.js', 'dist/pyright-langserver.js']);
    return js ? { binary: js, name: 'pyright-langserver' } : null;
  }
  if (lang === 'rust') {
    const bin = getCachedRustAnalyzer() || resolveOnPathSyncSafe('rust-analyzer');
    return bin ? { binary: bin, name: 'rust-analyzer' } : null;
  }
  if (lang === 'go') {
    const bin = getCachedGopls() || resolveOnPathSyncSafe('gopls');
    return bin ? { binary: bin, name: 'gopls' } : null;
  }
  if (lang === 'csharp') {
    const bin = getCachedCsharpLs() || resolveOnPathSyncSafe('csharp-ls');
    return bin ? { binary: bin, name: 'csharp-ls' } : null;
  }
  if (lang === 'html') {
    const js = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-html-language-server']);
    return js ? { binary: js, name: 'vscode-html-language-server' } : null;
  }
  if (['css', 'scss', 'less'].includes(lang)) {
    const js = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-css-language-server']);
    return js ? { binary: js, name: 'vscode-css-language-server' } : null;
  }
  if (lang === 'json') {
    const js = findNpmPackageJs('vscode-langservers-extracted', ['bin/vscode-json-language-server']);
    return js ? { binary: js, name: 'vscode-json-language-server' } : null;
  }
  if (lang === 'tailwindcss' || lang === 'tailwind') {
    const js = findNpmPackageJs('@tailwindcss/language-server', ['bin/tailwindcss-language-server']);
    return js ? { binary: js, name: 'tailwindcss-language-server' } : null;
  }
  if (lang === 'yaml') {
    const js = findNpmPackageJs('yaml-language-server', ['bin/yaml-language-server']);
    return js ? { binary: js, name: 'yaml-language-server' } : null;
  }
  if (lang === 'shell' || lang === 'bash') {
    const js = findNpmPackageJs('bash-language-server', ['out/cli.js']);
    return js ? { binary: js, name: 'bash-language-server' } : null;
  }
  if (lang === 'kotlin') { const b = getCachedKotlinLs() || resolveOnPathSyncSafe('kotlin-language-server'); return b ? { binary: b, name: 'kotlin-language-server' } : null; }
  if (lang === 'lua') { const b = getCachedLuaLs() || resolveOnPathSyncSafe('lua-language-server'); return b ? { binary: b, name: 'lua-language-server' } : null; }
  if (lang === 'ruby') { const b = resolveOnPathSyncSafe('solargraph'); return b ? { binary: b, name: 'solargraph' } : null; }
  if (lang === 'php') { const js = findNpmPackageJs('intelephense', ['lib/intelephense.js']); return js ? { binary: js, name: 'intelephense' } : null; }
  if (lang === 'swift') { const b = resolveOnPathSyncSafe('sourcekit-lsp'); return b ? { binary: b, name: 'sourcekit-lsp' } : null; }
  if (lang === 'dart') { const b = resolveOnPathSyncSafe('dart'); return b ? { binary: b, name: 'dart language-server' } : null; }
  if (['c', 'cpp', 'c++'].includes(lang)) {
    const bin = findClangdSync();
    return bin ? { binary: bin, name: 'clangd' } : null;       // was missing: status always said "not installed"
  }
  return null;
}

function findClangdSync(): string | null {
  const managed = getCachedClangd();
  if (managed) return managed;
  const exe = IS_WIN ? 'clangd.exe' : 'clangd';
  const dirs = [
    process.env.LLVM_HOME && path.join(process.env.LLVM_HOME, 'bin'),
    process.env['ProgramFiles'] && path.join(process.env['ProgramFiles'] as string, 'LLVM', 'bin'),
    process.env.HOMEBREW_PREFIX && path.join(process.env.HOMEBREW_PREFIX, 'opt', 'llvm', 'bin'),
  ].filter(Boolean) as string[];
  for (const d of dirs) { const f = path.join(d, exe); if (fs.existsSync(f)) return f; }
  return resolveOnPathSyncSafe('clangd');
}

const pathProbeCache = new BoundedMap<string, { v: string | null; t: number }>(200);
export function resolveOnPathSyncSafe(cmd: string): string | null {
  const hit = pathProbeCache.get(cmd);
  if (hit && Date.now() - hit.t < (hit.v ? 60_000 : 5_000)) return hit.v;
  let v: string | null = null;
  try { v = resolveOnPathSync(cmd); } catch {}
  pathProbeCache.set(cmd, { v, t: Date.now() });
  return v;
}
