import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { WebSocketServer, WebSocket } from 'ws';
import {
  shutdownAllServers,
  cachedDocText,
  onDiagnosticsChange,
  getLspServersStatus,
  getCachedDiagnosticsSnapshot,
  onLspStatusChange,
  warmupWorkspace,
  notifyWatchedFiles,
  setKeptWorkspaces,
  routeLanguage,
  pruneStaleJdtlsData,
} from './lsp/lspManager';
import { killProcessTree } from './platform/platform';
import { setupPtySession } from './terminal/ptyManager';
import { attachDebugClient } from './debug/debugManager';
import { handleDevRequest } from './devtools/devTools';
import { handleAiRequest } from './ai/ai';
import { handleExtRequest } from './extensions/extensions';
import { STRICT_TOKEN, tokenOk } from './security/auth';
import { openedFiles, normPathKey } from './security/trustStore';
import { logLine, onNotice } from './platform/crashLog';
import { onWorkspaceChange } from './fs/workspaceWatch';
import {
  getActiveWorkspace,
  setActiveWorkspace,
  setBackendPort,
  knownWorkspaces,
  windowWs,
  userSettings,
  diagClients,
  opStore,
  activeGitOps,
  insidePath,
  inLiveWorkspace,
  registerWindow,
} from './core/state';
import {
  realpathLoose,
  isBroadRoot,
  grantRoot,
  LAST_WS_FILE,
  isTrustedRequest,
  loadRecent,
  assertTrusted,
} from './core/security';
import { editorConfigFor } from './core/fsHelpers';
import {
  assertRef,
  assertRemote,
  assertRepoUrl,
  type GitBlameLine,
  parseGitBlamePorcelain,
  parseGitStatus,
} from './services/gitService';
import { setupRunnerSession, cleanupAllRunsOnExit } from './services/runService';
import { setupTerminalSession } from './services/terminalLegacy';
import type { RouteContext } from './routes/routeContext';
import { handleSystemRoutes } from './routes/systemRoutes';
import { handleGitRoutes } from './routes/gitRoutes';
import { handleFsRoutes } from './routes/fsRoutes';
import { handleLspRoutes } from './routes/lspRoutes';
import { handleAndroidRoutes } from './android/routes';
import { setupAndroidSession } from './android/session';

export {
  shutdownAllServers,
  realpathLoose,
  grantRoot,
  isTrustedRequest,
  registerWindow,
  assertRef,
  assertRemote,
  assertRepoUrl,
  type GitBlameLine,
  parseGitBlamePorcelain,
  parseGitStatus,
  editorConfigFor,
};

setKeptWorkspaces(() => {
  const cutoff = Date.now() - 180_000;     // hidden windows are throttled to ~1 timer tick per minute
  for (const [id, w] of windowWs.entries()) {
    if (w.t < cutoff) windowWs.delete(id);
  }
  return [...new Set(Array.from(windowWs.values()).map((v) => v.ws).filter(Boolean))];
});

export function bootWarmup(): void {
  setTimeout(() => pruneStaleJdtlsData(), 60_000).unref?.();
  try {
    const p = fs.readFileSync(LAST_WS_FILE, 'utf8').trim();
    if (p && fs.existsSync(p) && !isBroadRoot(p)) {
      setActiveWorkspace(p);
      knownWorkspaces.add(path.resolve(p));
      warmupWorkspace(p, true);
    }
  } catch {}
  for (const r of loadRecent()) {
    try { if (fs.existsSync(r) && !isBroadRoot(r)) knownWorkspaces.add(path.resolve(r)); } catch {}
  }
}

export function setupBackend(server: http.Server) {
  if ((server as any).__jetide_backend_initialized) {
    return;
  }
  (server as any).__jetide_backend_initialized = true;
  const noteListening = () => { const a = server.address(); if (a && typeof a === 'object') setBackendPort((a as AddressInfo).port); };
  server.on('listening', noteListening);
  noteListening();

  onWorkspaceChange((changes, { repo }) => {
    notifyWatchedFiles(changes);
    const payload = JSON.stringify({ type: 'fs-change', changes, repo });
    for (const c of diagClients) if (c.readyState === WebSocket.OPEN) c.send(payload);
  });

  onNotice((n) => {
    const payload = JSON.stringify({ type: 'notice', notice: n });
    for (const c of diagClients) if (c.readyState === WebSocket.OPEN) c.send(payload);
  });

  process.on('exit', () => {
    shutdownAllServers();
    cleanupAllRunsOnExit();
    for (const entry of activeGitOps.values()) if (entry.child?.pid) killProcessTree(entry.child.pid);
  });
  // SIGINT / SIGTERM are handled once in server/index.ts (it also stops extension hosts)
  attachWebSocketServer(server);
}

function attachDiagnosticsSocket(ws: WebSocket, url: URL): void {
  ws.on('error', () => {});
  diagClients.add(ws);
  const scopeParam = url.searchParams.get('workspacePath');
  const scopeRoot = scopeParam ? path.resolve(scopeParam) : '';
  const inScope = (fp: string): boolean =>
    scopeRoot ? insidePath(scopeRoot, fp) || openedFiles.has(normPathKey(fp)) : inLiveWorkspace(fp);

  for (const snap of getCachedDiagnosticsSnapshot()) {
    if (!inScope(snap.filePath)) continue;
    ws.send(JSON.stringify({ type: 'diagnostics', ...snap }));
  }
  ws.send(JSON.stringify({ type: 'lsp-status', servers: getLspServersStatus(scopeRoot || getActiveWorkspace() || process.cwd()) }));

  const offDiag = onDiagnosticsChange((uri, filePath, diagnostics) => {
    if (ws.readyState === WebSocket.OPEN && (diagnostics.length === 0 || inScope(filePath))) {
      ws.send(JSON.stringify({ type: 'diagnostics', uri, filePath, diagnostics }));
    }
  });
  let statusTimer: NodeJS.Timeout | null = null;
  const offStatus = onLspStatusChange(() => {
    if (statusTimer) return;
    statusTimer = setTimeout(() => {
      statusTimer = null;
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'lsp-status', servers: getLspServersStatus(getActiveWorkspace() || process.cwd()) }));
      }
    }, 250);
  });
  ws.on('close', () => {
    diagClients.delete(ws);
    offDiag();
    offStatus();
    if (statusTimer) clearTimeout(statusTimer);
  });
}

function attachWebSocketServer(server: http.Server): void {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  const WS_PATHS = new Set(['/ws/terminal', '/ws/runner', '/ws/lsp-diagnostics', '/ws/pty', '/ws/debug', '/ws/android']);

  server.on('upgrade', (request, socket, head) => {
    socket.on('error', () => {});
    try {
      const url = new URL(request.url || '', `http://${request.headers.host}`);
      if (!WS_PATHS.has(url.pathname) || !isTrustedRequest(request) || !tokenOk(url.searchParams.get('token'))) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', (ws: WebSocket, request: http.IncomingMessage) => {
    const url = new URL(request.url || '', `http://${request.headers.host}`);
    switch (url.pathname) {
      case '/ws/terminal':
        setupTerminalSession(ws, url.searchParams.get('cwd') || undefined, url.searchParams.get('shell') || '');
        break;
      case '/ws/runner':
        setupRunnerSession(ws);
        break;
      case '/ws/android':
        setupAndroidSession(ws, url.searchParams);
        break;
      case '/ws/pty':
        void setupPtySession(
          ws,
          url.searchParams.get('cwd') || undefined,
          url.searchParams.get('shell') || '',
          Number(url.searchParams.get('cols')) || 80,
          Number(url.searchParams.get('rows')) || 24
        ).catch(() => { try { ws.close(); } catch {} });
        break;
      case '/ws/debug':
        if (!isTrustedRequest(request)) { try { ws.close(1008, 'Forbidden origin'); } catch {} return; }
        attachDebugClient(ws);
        break;
      case '/ws/lsp-diagnostics':
        attachDiagnosticsSocket(ws, url);
        break;
    }
  });
}

// REST API Request Dispatcher
export function handleApiRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const op = String(req.headers['x-jetide-op'] || '').slice(0, 40).replace(/[^\w-]/g, '');
  return opStore.run({ op }, () => handleApiRequestInner(req, res));
}

async function handleApiRequestInner(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || '', `http://${req.headers.host}`);
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    return false;
  }

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!isTrustedRequest(req)) {
    res.writeHead(403);
    res.end(JSON.stringify({ success: false, error: 'Forbidden origin' }));
    return true;
  }
  if (req.headers.origin) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin as string);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-JetIDE-Token, X-JetIDE-Window, X-JetIDE-Op, X-JetIDE-Request');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return true;
  }

  const winId = req.headers['x-jetide-window'] as string | undefined;
  if (winId) {
    const w = windowWs.get(winId);
    if (w) w.t = Date.now();
  }

  // /api/git/askpass is called by the git helper process: it proves itself with ASKPASS_SECRET instead of the session token
  // packaged Electron (strict): /api/session also needs the secret Electron injects, so another local user's `curl` gets a 401
  const isWebviewAssetGet = req.method === 'GET' && pathname.startsWith('/api/ext/webview/');
  const TOKEN_EXEMPT = new Set(['/api/health', ...(STRICT_TOKEN ? [] : ['/api/session']), '/api/fs/raw', '/api/ext/file', '/api/git/askpass']);
  const BEACON_ROUTES = new Set(['/api/store', '/api/recovery/save', '/api/recovery/clear']);   // sendBeacon cannot set headers
  const headerToken = req.headers['x-jetide-token'];

  let bodyPromise: Promise<any> | null = null;
  const getBody = (): Promise<any> => (bodyPromise ??= readBody());
  const readBody = async (): Promise<any> => {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let size = 0;
      const MAX_BODY_BYTES = 64 * 1024 * 1024;
      req.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY_BYTES) {
          reject(Object.assign(new Error('Request body too large'), { status: 413 }));
          chunks.length = 0;
          req.removeAllListeners('data');
          req.resume();                       // drain, so the 413 can still be delivered
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const text = Buffer.concat(chunks).toString('utf-8');   // decode once: multi-byte chars can't be split
          const parsed = JSON.parse(text || '{}');
          if (pathname.startsWith('/api/lsp/') && parsed && typeof parsed.language === 'string' && typeof parsed.filePath === 'string') {
            parsed.language = routeLanguage(parsed.language, parsed.filePath, String(parsed.workspacePath || getActiveWorkspace()));   // Angular templates -> Angular server
          }
          if (pathname.startsWith('/api/lsp/') && parsed && parsed.code === undefined && parsed.noCode) {
            const cached = cachedDocText(String(parsed.language || ''), String(parsed.filePath || ''), String(parsed.workspacePath || getActiveWorkspace()));
            if (cached === undefined) { reject(Object.assign(new Error('Document not synced'), { status: 409, needCode: true })); return; }
            parsed.code = cached;
          }
          resolve(parsed);
        } catch (e) {
          // Malformed JSON must not silently become `{}` — that produces
          // cryptic downstream crashes (undefined code/language). Surface it.
          reject(new Error(`Invalid JSON request body: ${(e as Error).message}`));
        }
      });
      req.on('error', reject);
    });
  };

  if (!TOKEN_EXEMPT.has(pathname) && !isWebviewAssetGet) {
    let token: any = headerToken;
    if (!token && req.method === 'POST' && BEACON_ROUTES.has(pathname)) {
      try { token = (await getBody())?.token; } catch {}
    }
    if (!tokenOk(token)) {
      res.writeHead(401);
      res.end(JSON.stringify({ success: false, error: 'Unauthorized: missing or invalid session token' }));
      return true;
    }
  }

  const ctx: RouteContext = { req, res, url, pathname, getBody };

  try {
    if (await handleSystemRoutes(ctx)) return true;
    if (await handleGitRoutes(ctx)) return true;
    if (await handleAndroidRoutes(ctx)) return true;

    if (pathname.startsWith('/api/ai/')) {
      return await handleAiRequest(pathname, getBody, res, req, { trust: assertTrusted });
    }

    if (pathname === '/api/dev/http-test' && req.headers['x-jetide-request'] !== '1') {
      res.writeHead(403);
      res.end(JSON.stringify({ success: false, error: 'Missing X-JetIDE-Request header' }));
      return true;
    }

    if (pathname.startsWith('/api/dev/')) {
      return await handleDevRequest(pathname, url, getBody, res, {
        trust: assertTrusted,
        userPython: () => userSettings.pythonPath,
      });
    }

    if (pathname.startsWith('/api/ext/')) {
      return await handleExtRequest(pathname, url, getBody, res, req, { trust: assertTrusted });
    }

    if (await handleFsRoutes(ctx)) return true;
    if (await handleLspRoutes(ctx)) return true;
  } catch (error: any) {
    logLine('error', `API error on ${pathname}: ${error?.message || error}`, error);
    if (error?.needCode) {            // "send me the text again" is a handshake, not an error
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, needCode: true }));
      return true;
    }
    if ((error?.status || 500) >= 500) console.error('[backendServer] API error on', pathname, ':\n', error?.stack || error);
    res.writeHead(error?.status || 500);
    res.end(JSON.stringify({ success: false, error: error?.message ?? String(error), needCode: !!error?.needCode }));
    return true;
  }

  return { args: ['build'], label: 'Gradle' };
}

function detectRunnerConfig(filePath: string, cwd?: string): { command: string; args: string[]; name: string; cwd: string } {
  const ext = path.extname(filePath).toLowerCase();
  const dir = path.dirname(filePath);
  const fileName = path.basename(filePath);
  const baseName = path.basename(filePath, ext);
  const effectiveCwd = cwd || dir;

  // Python
  if (ext === '.py') {
    return {
      command: pythonCommand(effectiveCwd),
      args: ['-u', `"${filePath}"`],
      name: `Python: ${fileName}`,
      cwd: effectiveCwd
    };
  }

  // Java / Maven / Spring Boot
  if (ext === '.java') {
    let parent = dir;
    let mavenRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'pom.xml'))) {
        mavenRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }

    if (mavenRoot) {
      const mvnCmd = mvnWrapper(mavenRoot);
      const mv = mavenRunArgs(mavenRoot);
      let mvArgs = mv.args;
      if (mv.label === 'Maven') {   // plain Maven (no Spring/Quarkus/exec plugin): run THIS file's main class
        try {
          const src = fs.readFileSync(filePath, 'utf-8');
          const pk = (src.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1];
          if (/static\s+void\s+main\s*\(/.test(src)) mvArgs = ['compile', 'exec:java', `-Dexec.mainClass=${pk ? pk + '.' : ''}${baseName}`];
        } catch {}
      }
      return {
        command: mvnCmd,
        args: mvArgs,
        name: `${mv.label} (${path.basename(mavenRoot)})`,
        cwd: mavenRoot
      };
    }

    for (let g = dir; g && g !== path.dirname(g); g = path.dirname(g)) {
      if (fs.existsSync(path.join(g, 'build.gradle')) || fs.existsSync(path.join(g, 'build.gradle.kts'))) {
        const gr = gradleRunArgs(g);
        return { command: gradleWrapper(g), args: gr.args, name: `${gr.label} (${path.basename(g)})`, cwd: g };
      }
    }
    let pkg = '';
    try { pkg = (fs.readFileSync(filePath, 'utf-8').match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1] || ''; } catch {}
    const srcRoot = pkg ? path.resolve(dir, ...pkg.split('.').map(() => '..')) : dir;
    const outDir = runTmpDir('java');
    return {
      command: 'javac',
      args: ['-d', `"${outDir}"`, '-sourcepath', `"${srcRoot}"`, `"${filePath}"`, '&&', 'java', '-cp', `"${outDir}"`, pkg ? `${pkg}.${baseName}` : baseName],
      name: `Java: ${baseName}`,
      cwd: srcRoot
    };
  }

  // Rust
  if (ext === '.rs') {
    let parent = dir;
    let cargoRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'Cargo.toml'))) {
        cargoRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }
    if (cargoRoot) {
      return {
        command: 'cargo',
        args: ['run'],
        name: `Cargo: ${path.basename(cargoRoot)}`,
        cwd: cargoRoot
      };
    }
    return {
      command: 'rustc',
      args: [`"${filePath}"`, '-o', `"${path.join(runTmpDir('rust'), baseName + EXE_SUFFIX)}"`, '&&', `"${path.join(runTmpDir('rust'), baseName + EXE_SUFFIX)}"`],
      name: `Rust: ${baseName}`,
      cwd: dir
    };
  }

  // Go
  if (ext === '.go') {
    return {
      command: 'go',
      args: ['run', `"${filePath}"`],
      name: `Go: ${fileName}`,
      cwd: dir
    };
  }

  // C# / .NET
  if (ext === '.cs') {
    return {
      command: 'dotnet',
      args: ['run'],
      name: `.NET: ${baseName}`,
      cwd: dir
    };
  }

  // TypeScript / JavaScript
  if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
    let parent = dir;
    let pkgRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'package.json'))) {
        pkgRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }
    if (pkgRoot) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf-8'));
        if (pkg.scripts && pkg.scripts.dev) {
          return {
            command: 'npm',
            args: ['run', 'dev'],
            name: `npm dev (${pkg.name || path.basename(pkgRoot)})`,
            cwd: pkgRoot
          };
        }
      } catch {}
    }
    return {
      command: 'npx',
      args: ['tsx', `"${filePath}"`],
      name: `Node/TS: ${fileName}`,
      cwd: dir
    };
  }

  // C / C++
  if (['.c', '.cpp'].includes(ext)) {
    const compiler = ext === '.cpp' ? 'g++' : 'gcc';
    return {
      command: compiler,
      args: [`"${filePath}"`, '-o', `"${path.join(runTmpDir('c'), baseName + EXE_SUFFIX)}"`, '&&', `"${path.join(runTmpDir('c'), baseName + EXE_SUFFIX)}"`],
      name: `C/C++: ${fileName}`,
      cwd: dir
    };
  }

  // If XML / POM / Config in a project, run the project toolchain instead of node!
  if (['.xml', '.json', '.yaml', '.yml', '.md', '.txt', '.properties'].includes(ext)) {
    // Check if Maven project
    let cur = dir;
    while (cur && cur !== path.dirname(cur)) {
      if (fs.existsSync(path.join(cur, 'pom.xml'))) {
        const mvn = mvnWrapper(cur);
        const mv2 = mavenRunArgs(cur);
        return {
          command: mvn,
          args: mv2.args,
          name: `${mv2.label} (${path.basename(cur)})`,
          cwd: cur
        };
      }
      if (fs.existsSync(path.join(cur, 'package.json'))) {
        return {
          command: 'npm',
          args: ['run', 'dev'],
          name: `npm dev (${path.basename(cur)})`,
          cwd: cur
        };
      }
      cur = path.dirname(cur);
    }

    return {
      command: 'echo',
      args: [`"File ${fileName} is a configuration/data file. To run this project, select a code file or launch your project service."`],
      name: `Info: ${fileName}`,
      cwd: dir
    };
  }

  // Script interpreters
  const scriptInterpreters: Record<string, { cmd: string; args?: string[] }> = {
    '.sh': { cmd: 'bash' },
    '.bash': { cmd: 'bash' },
    '.zsh': { cmd: 'zsh' },
    '.rb': { cmd: 'ruby' },
    '.php': { cmd: 'php' },
    '.lua': { cmd: 'lua' },
    '.pl': { cmd: 'perl' },
    '.pm': { cmd: 'perl' },
    '.r': { cmd: 'Rscript' },
    '.kts': { cmd: 'kotlinc', args: ['-script'] },
    '.swift': { cmd: 'swift' },
    '.dart': { cmd: 'dart', args: ['run'] },
    '.ps1': { cmd: process.platform === 'win32' ? 'powershell' : 'pwsh', args: ['-ExecutionPolicy', 'Bypass', '-File'] },
    '.bat': { cmd: 'cmd.exe', args: ['/c'] },
    '.cmd': { cmd: 'cmd.exe', args: ['/c'] },
  };
  if (scriptInterpreters[ext]) {
    const inter = scriptInterpreters[ext];
    return {
      command: inter.cmd,
      args: [...(inter.args || []), `"${filePath}"`],
      name: `${inter.cmd}: ${fileName}`,
      cwd: effectiveCwd
    };
  }

  // Default fallback
  return {
    command: 'node',
    args: [`"${filePath}"`],
    name: `Run: ${fileName}`,
    cwd: dir
  };
}

const openNativeFolderPicker = (title = 'Select Project Folder') => pickPath('folder', title);
const openNativeFilePicker = (title = 'Select File') => pickPath('file', title);

function ecRegex(glob: string): RegExp {
  let s = '^';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i++];
    if (c === '*') {
      if (glob[i] === '*') { i++; if (glob[i] === '/') { i++; s += '(?:.*/)?'; } else s += '.*'; } else s += '[^/]*';
    } else if (c === '?') s += '[^/]';
    else if (c === '{') {
      let depth = 1, opts = '';
      while (i < glob.length && depth > 0) {
        const ch = glob[i++];
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) break; }
        opts += ch;
      }
      s += '(' + opts.split(',').map((p) => ecRegex(p).source.slice(1, -1)).join('|') + ')';
    } else if (c === '[') {
      let cls = '';
      while (i < glob.length && glob[i] !== ']') cls += glob[i++];
      i++;
      s += '[' + cls + ']';
    } else if (/[.+^$()|{}]/.test(c)) s += '\\' + c;
    else s += c;
  }
  return new RegExp(s + '$');
}

export async function editorConfigFor(targetFile: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const configs: Array<{ dir: string; content: string }> = [];
  let cur = path.dirname(path.resolve(targetFile));
  while (cur && cur !== path.dirname(cur)) {
    const p = path.join(cur, '.editorconfig');
    if (await exists(p)) {
      try {
        const text = await fs.promises.readFile(p, 'utf-8');
        configs.unshift({ dir: cur, content: text });
        if (/^\s*root\s*=\s*true/im.test(text)) break;
      } catch {}
    }
    cur = path.dirname(cur);
  }
  for (const { dir, content } of configs) {
    const rel = path.relative(dir, targetFile).replace(/\\/g, '/');
    let sectionApplies = false;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/^[;#].*$/, '').trim();
      if (!line) continue;
      const sec = line.match(/^\[(.*)\]$/);
      if (sec) {
        const pat = sec[1].trim();
        // spec: no "/" => the file name at any depth; with "/" => relative to the folder of this .editorconfig
        sectionApplies = pat.includes('/')
          ? ecRegex(pat.replace(/^\//, '')).test(rel)
          : ecRegex(pat).test(path.basename(targetFile));
        continue;
      }
      if (sectionApplies) {
        const kv = line.match(/^([\w.-]+)\s*=\s*(.+)$/);
        if (kv) result[kv[1].toLowerCase()] = kv[2].trim().toLowerCase();
      }
    }
  }
  return result;
}

async function detectProjectType(dirPath: string): Promise<string> {
  const parts: string[] = [];
  try {
    const files = await fs.promises.readdir(dirPath).catch(() => [] as string[]);
    const fileSet = new Set(files.map((f) => f.toLowerCase()));
    if (fileSet.has('pom.xml')) {
      const pom = await fs.promises.readFile(path.join(dirPath, 'pom.xml'), 'utf-8').catch(() => '');
      if (/quarkus/i.test(pom)) parts.push('Maven / Quarkus');
      else parts.push(/spring-boot/.test(pom) ? 'Maven / Spring Boot' : 'Maven');
    }
    if (fileSet.has('build.gradle') || fileSet.has('build.gradle.kts')) {
      const grad = await fs.promises.readFile(path.join(dirPath, fileSet.has('build.gradle.kts') ? 'build.gradle.kts' : 'build.gradle'), 'utf-8').catch(() => '');
      parts.push(/spring-boot|springframework\.boot/.test(grad) ? 'Gradle / Spring Boot' : 'Gradle');
    }
    if (fileSet.has('package.json')) {
      try {
        const pkg = JSON.parse(await fs.promises.readFile(path.join(dirPath, 'package.json'), 'utf-8'));
        const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
        if (deps['next']) parts.push('Next.js');
        else if (deps['@angular/core']) parts.push('Angular');
        else if (deps['svelte']) parts.push('Svelte');
        else if (deps['vue']) parts.push('Vue');
        else if (deps['react']) parts.push('React');
        else if (deps['electron']) parts.push('Electron');
        else if (deps['express']) parts.push('Express / Node');
        else parts.push('Node.js');
      } catch {
        parts.push('Node.js');
      }
    }
    if (fileSet.has('cargo.toml')) parts.push('Rust');
    if (fileSet.has('requirements.txt') || fileSet.has('pyproject.toml') || fileSet.has('setup.py') || files.some((f) => f.endsWith('.py'))) parts.push('Python');
    if (fileSet.has('go.mod')) parts.push('Go');
    if (files.some((f) => f.endsWith('.sln') || f.endsWith('.csproj'))) parts.push('.NET / C#');
    if (fileSet.has('docker-compose.yml') || fileSet.has('docker-compose.yaml') || fileSet.has('dockerfile')) parts.push('Docker');
    if (fileSet.has('.git')) parts.push('Git');
  } catch {}

  return parts.length > 0 ? parts.join(', ') : 'Project Folder';
}

// ---- persistent run configurations (.jetide/runConfigurations.json) ----
const RUN_CONFIG_FILE = (ws: string) => path.join(ws, '.jetide', 'runConfigurations.json');
const expandVars = (s: string, ws: string) =>
  s.replace(/\$\{workspaceFolder\}/g, ws).replace(/\$\{workspaceFolderBasename\}/g, path.basename(ws));

/** Accepts the hand-written file format ({type:'npm',script}, {type:'python',file}, plain {command,args}, compounds) and returns what the runner executes. */
function normalizeRunConfig(raw: any, ws: string): Record<string, any> | null {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const out: Record<string, any> = { name: raw.name.trim().slice(0, 120) };
  for (const k of ['id', 'type', 'script', 'file', 'pythonPath', 'mainClass', 'programArgs', 'envVars']) {
    if (typeof raw[k] === 'string') out[k] = raw[k];
  }
  if (Array.isArray(raw.compound)) {
    return { ...out, compound: raw.compound.map(String).slice(0, 20), command: '', args: [], cwd: ws };
  }
  const cwd = path.resolve(ws, expandVars(String(raw.cwd || '.'), ws));
  const userArgs: string[] = Array.isArray(raw.args) ? raw.args.map((a: unknown) => expandVars(String(a), ws)) : [];
  out.cwd = cwd;

  if (raw.type === 'npm' && typeof raw.script === 'string' && raw.script) {
    const pm = packageManagerFor(cwd);
    out.command = pm.cmd;
    out.args = [...pm.run(raw.script), ...(userArgs.length ? [...(pm.cmd === 'npm' || pm.cmd === 'bun' ? ['--'] : []), ...userArgs] : [])];
  } else if (raw.type === 'python' && typeof raw.file === 'string' && raw.file) {
    out.command = typeof raw.pythonPath === 'string' && raw.pythonPath
      ? path.resolve(ws, expandVars(raw.pythonPath, ws))
      : pythonCommand(cwd);
    out.args = ['-u', raw.file, ...userArgs];
  } else if (raw.type === 'node' && typeof raw.file === 'string' && raw.file) {
    out.command = 'node';
    out.args = [raw.file, ...userArgs];
  } else if (raw.type === 'java' && typeof raw.mainClass === 'string' && raw.mainClass) {
    out.command = 'java';
    out.args = Array.isArray(raw.classpath) && raw.classpath.length ? ['-cp', raw.classpath.map((c: unknown) => path.resolve(ws, expandVars(String(c), ws))).join(path.delimiter)] : [];
    out.mainClass = raw.mainClass;
    if (userArgs.length) out.programArgs = userArgs.join(' ');
  } else {
    out.command = expandVars(String(raw.command || ''), ws);
    if (!out.command) return null;
    out.args = userArgs;
  }
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    out.env = Object.fromEntries(Object.entries(raw.env)
      .filter(([k]) => /^[A-Za-z_]\w*$/.test(k))
      .map(([k, v]) => [k, expandVars(String(v), ws)]));
  }
  return out;
}

function readRunConfigFile(ws: string): Array<Record<string, any>> {
  try {
    const parsed = JSON.parse(stripJsonc(fs.readFileSync(RUN_CONFIG_FILE(ws), 'utf8')));
    const list: unknown[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.configurations) ? parsed.configurations : [];
    return list.slice(0, 100).map((c) => normalizeRunConfig(c, ws)).filter((c): c is Record<string, any> => !!c);
  } catch { return []; }
}

function detectEditorConfigs(dirPath: string): Array<{ name: string; command: string; args: string[]; cwd: string }> {
  const out: Array<{ name: string; command: string; args: string[]; cwd: string }> = [];
  // .vscode/launch.json and tasks.json
  const launchPath = path.join(dirPath, '.vscode', 'launch.json');
  if (fs.existsSync(launchPath)) {
    try {
      const text = fs.readFileSync(launchPath, 'utf-8');
      const data = JSON.parse(stripJsonc(text));
      for (const c of Array.isArray(data.configurations) ? data.configurations : []) {
        if (c.name && (c.program || c.runtimeExecutable || c.command)) {
          const cmd = c.runtimeExecutable || (c.type === 'node' ? 'node' : (c.type === 'python' ? 'python' : ''));
          if (cmd || c.program) {
            out.push({
              name: `launch: ${c.name}`,
              command: cmd || c.program,
              args: Array.isArray(c.args) ? c.args : (c.program && cmd ? [c.program] : []),
              cwd: c.cwd ? path.resolve(dirPath, c.cwd) : dirPath,
            });
          }
        }
      }
    } catch {}
  }
  const tasksPath = path.join(dirPath, '.vscode', 'tasks.json');
  if (fs.existsSync(tasksPath)) {
    try {
      const text = fs.readFileSync(tasksPath, 'utf-8');
      const data = JSON.parse(stripJsonc(text));
      for (const t of Array.isArray(data.tasks) ? data.tasks : []) {
        if (t.label && t.command) {
          out.push({
            name: `task: ${t.label}`,
            command: t.command,
            args: Array.isArray(t.args) ? t.args : [],
            cwd: t.options?.cwd ? path.resolve(dirPath, t.options.cwd) : dirPath,
          });
        }
      }
    } catch {}
  }
  return out;
}

function packageManagerFor(dir: string): { cmd: string; run: (s: string) => string[] } {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  const cmd = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : (has('bun.lockb') || has('bun.lock')) ? 'bun' : 'npm';
  return { cmd, run: (s) => (cmd === 'npm' || cmd === 'bun' ? ['run', s] : [s]) };
}

function detectAllWorkspaceConfigs(dirPath: string): Array<{ name: string; command: string; args: string[]; cwd: string }> {
  const configs: Array<{ name: string; command: string; args: string[]; cwd: string }> = [];

  try {
    if (!fs.existsSync(dirPath)) return configs;
    configs.push(...detectEditorConfigs(dirPath));
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });

    // Root-level checks
    const files = entries.filter(e => !e.isDirectory()).map(e => e.name);
    const fileSet = new Set(files.map(f => f.toLowerCase()));

    // 1. Maven / Spring Boot Root
    if (fileSet.has('pom.xml')) {
      const mvnCmd = mvnWrapper(dirPath);
      const mvRoot = mavenRunArgs(dirPath);
      configs.push({
        name: `${mvRoot.label}: ${path.basename(dirPath)}`,
        command: mvnCmd,
        args: mvRoot.args,
        cwd: dirPath,
      });
    }

    // 1b. Gradle root
    if (fileSet.has('build.gradle') || fileSet.has('build.gradle.kts')) {
      const gr = gradleRunArgs(dirPath);
      configs.push({ name: `${gr.label}: ${path.basename(dirPath)}`, command: gradleWrapper(dirPath), args: gr.args, cwd: dirPath });
    }

    // 2. Node.js Root
    if (fileSet.has('package.json')) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dirPath, 'package.json'), 'utf-8'));
        if (pkg.scripts) {
          const pm = packageManagerFor(dirPath);
          const label = pkg.name || path.basename(dirPath);
          const order = ['dev', 'start', 'serve', 'build', 'test', 'lint'];
          const names = Object.keys(pkg.scripts).sort((a, b) => ((order.indexOf(a) + 1) || 99) - ((order.indexOf(b) + 1) || 99));
          for (const s of names.slice(0, 25)) {
            configs.push({ name: `${pm.cmd} ${s} (${label})`, command: pm.cmd, args: pm.run(s), cwd: dirPath });
          }
        }
      } catch {}
    }

    // 3. Cargo Root
    if (fileSet.has('cargo.toml')) {
      configs.push({
        name: `cargo run (${path.basename(dirPath)})`,
        command: 'cargo',
        args: ['run'],
        cwd: dirPath,
      });
    }

    // 4. Docker Compose
    if (fileSet.has('docker-compose.yml') || fileSet.has('docker-compose.yaml')) {
      configs.push({
        name: `Docker Compose (${path.basename(dirPath)})`,
        command: 'docker',
        args: ['compose', 'up'],
        cwd: dirPath,
      });
    }

    // 5. Python entrypoints in root
    for (const f of files) {
      if (f.endsWith('.py')) {
        configs.push({
          name: `Python: ${f}`,
          command: pythonCommand(dirPath),
          args: ['-u', f],
          cwd: dirPath,
        });
      }
    }

    // 6. Subdirectory modules (e.g. multi-service Maven / Node apps like service-gateway, service-ingestor)
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.') || isExcludedDir(ent.name)) continue;

      const subPath = path.join(dirPath, ent.name);
      try {
        const subFiles = fs.readdirSync(subPath);
        const subSet = new Set(subFiles.map(f => f.toLowerCase()));

        if (subSet.has('pom.xml')) {
          const mvnCmd = mvnWrapper(subPath, dirPath);
          const mvSub = mavenRunArgs(subPath);
          configs.push({
            name: `${mvSub.label}: ${ent.name}`,
            command: mvnCmd,
            args: mvSub.args,
            cwd: subPath,
          });
        } else if (subSet.has('build.gradle') || subSet.has('build.gradle.kts')) {
          const gr = gradleRunArgs(subPath);
          configs.push({ name: `${gr.label}: ${ent.name}`, command: gradleWrapper(subPath, dirPath), args: gr.args, cwd: subPath });
        } else if (subSet.has('package.json')) {
          configs.push({
            name: `npm run dev (${ent.name})`,
            command: 'npm',
            args: ['run', 'dev'],
            cwd: subPath,
          });
        } else if (subSet.has('cargo.toml')) {
          configs.push({
            name: `cargo run (${ent.name})`,
            command: 'cargo',
            args: ['run'],
            cwd: subPath,
          });
        }
      } catch {}
    }
  } catch {}

  return configs;
}