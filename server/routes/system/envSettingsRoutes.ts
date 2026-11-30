import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { RouteContext } from '../routeContext';
import {
  defaultDesktopDir,
  getActiveWorkspace,
  isSettingsSeen,
  markSettingsSeen,
  fileListCache,
  userSettings,
  cppToolchain,
  applyToolPath,
} from '../../core/state';
import { userNameCache } from '../../services/gitService';
import { setUserExcludes } from '../../fs/excludes';
import { syncToHost } from '../../platform/hostSync';
import { detectShells, openExternal } from '../../platform/platform';
import { resolveOnPathSync, resolveOnPathAsync, invalidateJavaRuntimeCache } from '../../lspBootstrap/lspBootstrap';
import { warmupWorkspace, resetLspFailures, restartLanguageServers, setLspIdleMinutes } from '../../lsp/lspManager';
import { resetJdkInfoCache } from '../../languageEngine/libraryClassResolver';
import { ptyAvailable } from '../../terminal/ptyManager';
import { setDebugToolchain } from '../../debug/debugManager';
import { listThemes, installThemeFromUrl, installThemeFromJson, installThemeFromOpenVsx, searchOpenVsx, removeTheme } from '../../extensions/themeManager';
import { LOG_FILE } from '../../platform/crashLog';
import { resolveSpawn } from '../../platform/spawnUtil';
import { sanitizeFormatters } from '../../projects/formatters';
import { setUserTerminalProfiles } from '../../terminal/terminalProfiles';

export async function handleEnvAndThemeRoutes({ res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  // first-run environment check
  if (pathname === '/api/env/check') {
    const probe = async (id: string, label: string, cmd: string, args: string[], need: string) => {
      let bin = await resolveOnPathAsync(cmd);
      if (id === 'git' && userSettings.gitPath) bin = userSettings.gitPath;
      else if (id === 'python' && userSettings.pythonPath) bin = userSettings.pythonPath;
      else if (id === 'java' && userSettings.javaPath) {
        const j = fs.existsSync(userSettings.javaPath) && fs.statSync(userSettings.javaPath).isFile()
          ? userSettings.javaPath
          : path.join(userSettings.javaPath, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        if (fs.existsSync(j)) bin = j;
      }
      if (!bin) return { id, label, need, ok: false };
      const sp = resolveSpawn(bin, args);
      const out = await new Promise<string>((resolve) =>
        execFile(sp.file, sp.args, { timeout: 5000, windowsHide: true, windowsVerbatimArguments: sp.verbatim },
          (e, so, se) => resolve(e ? '' : String(so || se).split(/\r?\n/)[0].trim())));
      return { id, label, need, ok: true, version: out };
    };
    const tools = await Promise.all([
      probe('git', 'Git', 'git', ['--version'], 'required'),
      probe('node', 'Node.js', 'node', ['--version'], 'JavaScript / TypeScript projects'),
      probe('java', 'JDK', 'java', ['-version'], 'Java projects (JetIDE downloads a JDK for its own language server)'),
      probe('python', 'Python', process.platform === 'win32' ? 'python' : 'python3', ['--version'], 'Python projects'),
      probe('cargo', 'Rust (cargo)', 'cargo', ['--version'], 'Rust projects'),
      probe('go', 'Go', 'go', ['version'], 'Go projects'),
      probe('dotnet', '.NET SDK', 'dotnet', ['--version'], 'C# projects'),
    ]);
    res.writeHead(200); res.end(JSON.stringify({ success: true, tools }));
    return true;
  }

  if (pathname === '/api/env/shells') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, shells: detectShells() }));
    return true;
  }

  if (pathname === '/api/env/detect') {
    const python = userSettings.pythonPath || resolveOnPathSync(process.platform === 'win32' ? 'python' : 'python3') || resolveOnPathSync('python') || '';
    const git = userSettings.gitPath || resolveOnPathSync('git') || '';
    const node = resolveOnPathSync('node') || '';
    let java = userSettings.javaPath || process.env.JAVA_HOME || '';
    if (!java) {
      const javac = resolveOnPathSync('javac');
      if (javac) { try { java = path.dirname(path.dirname(fs.realpathSync(javac))); } catch {} }
    }
    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      env: { python, git, java, node, home: os.homedir(), desktop: defaultDesktopDir, platform: process.platform, sep: path.sep, logFile: LOG_FILE },
    }));
    return true;
  }

  if (pathname === '/api/settings') {
    const rawBody = await getBody();
    const b = rawBody && typeof rawBody === 'object' ? rawBody : {};
    const has = (k: string) => Object.prototype.hasOwnProperty.call(b, k);
    const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
    const prevJava = userSettings.javaPath;
    const prevPython = userSettings.pythonPath;
    const prevCc = userSettings.cCompilerPath;
    if (has('lspIdleMinutes')) {
      const idle = Number(b.lspIdleMinutes);
      if (b.lspIdleMinutes !== undefined && Number.isFinite(idle) && idle >= 0) setLspIdleMinutes(idle);
    }
    if (has('pythonPath')) userSettings.pythonPath = clean(b.pythonPath);
    if (has('javaPath')) userSettings.javaPath = clean(b.javaPath);
    if (has('gitPath')) userSettings.gitPath = clean(b.gitPath);
    const existingPath = (v: unknown) => { const s = clean(v); return s && fs.existsSync(s) ? s : undefined; };
    if (has('mavenHome')) userSettings.mavenHome = existingPath(b.mavenHome);
    if (has('cmakePath')) userSettings.cmakePath = existingPath(b.cmakePath);
    if (has('cCompilerPath')) userSettings.cCompilerPath = existingPath(b.cCompilerPath);
    if (has('formatters')) userSettings.formatters = sanitizeFormatters(b.formatters);
    if (has('terminalProfiles')) setUserTerminalProfiles(b.terminalProfiles);
    setDebugToolchain(cppToolchain());
    applyToolPath();
    if (b.excludedFolders !== undefined) {
      const raw = String(b.excludedFolders);
      setUserExcludes(raw.split(/[,\n]/));
      syncToHost('excludes', raw);            // the native tree + watcher use the same list
      fileListCache.clear();
    }
    process.env.JETIDE_GIT_PATH = userSettings.gitPath || '';
    userNameCache.clear();
    process.env.JETIDE_JAVA_HOME = userSettings.javaPath || '';
    process.env.JETIDE_PYTHON_OVERRIDE = userSettings.pythonPath || '';
    invalidateJavaRuntimeCache();
    resetJdkInfoCache();
    resetLspFailures();
    // runtimes / interpreter are only read at server start, so a changed JDK or Python needs a restart to take effect
    const restart: string[] = [];
    const firstPush = !isSettingsSeen();      // the client re-sends saved settings on every start: that is not a "change"
    markSettingsSeen();
    if (!firstPush && prevJava !== userSettings.javaPath) restart.push('java');
    if (!firstPush && prevCc !== userSettings.cCompilerPath) restart.push('cpp');
    if (!firstPush && prevPython !== userSettings.pythonPath) restart.push('python');
    if (restart.length) {
      restartLanguageServers(restart);
      const ws = getActiveWorkspace();
      if (ws) warmupWorkspace(ws);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/env/pty') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, available: await ptyAvailable() }));
    return true;
  }

  // ---------------- Themes (installable, like extensions) ----------------
  if (pathname === '/api/themes') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, themes: listThemes() }));
    return true;
  }
  if (pathname === '/api/themes/search') {
    const results = await searchOpenVsx(url.searchParams.get('q') || '');
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, results }));
    return true;
  }
  if (pathname === '/api/themes/install') {
    const b = await getBody();
    let installed;
    if (typeof b.json === 'string') installed = [installThemeFromJson(b.json, b.name, 'file')];
    else if (typeof b.url === 'string') installed = [await installThemeFromUrl(b.url)];
    else if (b.extension?.namespace && b.extension?.name) installed = await installThemeFromOpenVsx(String(b.extension.namespace), String(b.extension.name));
    else throw new Error('Nothing to install');
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, installed, themes: listThemes() }));
    return true;
  }
  if (pathname === '/api/themes/delete') {
    const { id } = await getBody();
    removeTheme(String(id));
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, themes: listThemes() }));
    return true;
  }

  if (pathname === '/api/env/open-url') {
    const { url: target } = await getBody();
    if (typeof target !== 'string' || target.length > 2000 || !/^https?:\/\//i.test(target)) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Only http(s) links can be opened' }));
      return true;
    }
    openExternal(target);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  return false;
}
