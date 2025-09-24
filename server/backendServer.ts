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