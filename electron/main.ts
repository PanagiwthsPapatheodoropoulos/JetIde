import { app, BrowserWindow, ipcMain, dialog, shell, session } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as crypto from 'crypto';
import { fileURLToPath } from 'url';
import { fork, execFile, ChildProcess } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let PORT = Number(process.env.JETIDE_PORT) || 5174;
const DEV_URL = process.env.JETIDE_DEV_URL || '';                   // set by scripts/start-app.mjs
let BASE_URL = DEV_URL || `http://127.0.0.1:${PORT}`;
let ORIGIN = new URL(BASE_URL).origin;
const SHOW_DEVTOOLS = !!DEV_URL || process.env.JETIDE_DEVTOOLS === '1';
const PROTOCOL = 'jetide';
const SESSION_TOKEN = crypto.randomBytes(32).toString('hex');   // per launch, memory only
/** Every UI origin a window may show (the local backend + remote backends behind an SSH tunnel) -> its session token. */
const targets = new Map<string, { token: string; remote: boolean; label: string; port?: number }>();
const windowTarget = new WeakMap<BrowserWindow, string>();
const isIdeUrl = (u: string | undefined | null): boolean => { try { return !!u && targets.has(new URL(u).origin); } catch { return false; } };
const ALLOWED_PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'keyboardLock', 'local-fonts']);

function freePort(preferred: number): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => {
      const srv2 = net.createServer();
      srv2.unref();
      srv2.listen(0, '127.0.0.1', () => {
        const p = (srv2.address() as net.AddressInfo).port;
        srv2.close(() => resolve(p));
      });
    });
    srv.listen(preferred, '127.0.0.1', () => {
      srv.close(() => resolve(preferred));
    });
  });
}

function loadLoginShellEnv(): Promise<void> {
  // started from a terminal (TERM set) => the environment is already complete: skip the up-to-4 s login-shell probe
  if (process.platform === 'win32' || !process.env.SHELL || process.env.TERM) return Promise.resolve();
  return new Promise((resolve) => {
    execFile(process.env.SHELL!, ['-ilc', 'env'], { timeout: 4000, maxBuffer: 4 * 1024 * 1024 }, (_err, stdout) => {
      const env: Record<string, string> = {};
      for (const line of String(stdout || '').split('\n')) {   // rc-file noise is ignored; only KEY=VALUE lines count
        const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
        if (m) env[m[1]] = m[2];
      }
      if (env.PATH) process.env.PATH = env.PATH;
      for (const [k, v] of Object.entries(env)) if (!process.env[k]) process.env[k] = v;
      resolve();
    });
  });
}

const windows = new Set<BrowserWindow>();
const forceClose = new WeakSet<BrowserWindow>();
const closeTimers = new WeakMap<BrowserWindow, NodeJS.Timeout>();
let mainWindow: BrowserWindow | null = null;
let backend: ChildProcess | null = null;
let quitting = false;
const crashes: number[] = [];

// ---------------------------------------------------------------- backend supervisor
function startBackend() {
  if (DEV_URL) return;                                              // `npm start` runs the server under concurrently
  const entry = ['index.mjs', 'index.js'].map((f) => path.join(__dirname, '../dist-server', f)).find((f) => fs.existsSync(f));
  if (!entry) { console.error('[jetide] dist-server/index.mjs not found - run `npm run build`'); return; }
  backend = fork(entry, [], {
    env: { ...process.env, JETIDE_PORT: String(PORT), JETIDE_SERVE_UI: '1', JETIDE_STATIC_DIR: path.join(__dirname, '../dist'), JETIDE_TOKEN: SESSION_TOKEN, JETIDE_STRICT_TOKEN: '1' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  backend.on('message', (m: any) => { if (m?.type === 'open-remote') openRemote(m); });
  backend.on('exit', (code) => {
    backend = null;
    if (quitting || code === 0) return;
    const now = Date.now();
    while (crashes.length && now - crashes[0] > 60_000) crashes.shift();
    crashes.push(now);
    if (crashes.length > 5) { dialog.showErrorBox('JetIDE', 'The background service keeps crashing. See ~/.jetide/logs/backend.log'); return; }
    setTimeout(startBackend, 1000);                                 // the renderer's fetch watchdog reconnects by itself
  });
}

function backendUp(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.get({ host: new URL(BASE_URL).hostname, port: Number(new URL(BASE_URL).port) || PORT, path: '/api/health', timeout: 1500 },
      (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
async function waitUntilUp(ms = 30_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await backendUp()) return true; await new Promise((r) => setTimeout(r, 300)); }
  return false;
}

// ---------------------------------------------------------------- windows
const openExternalSafe = (url: string) => { if (/^https?:\/\//i.test(url)) void shell.openExternal(url); };

function createWindow(query = '', targetOrigin: string = ORIGIN): BrowserWindow {
  const preload = [path.join(__dirname, 'preload.cjs'), path.join(__dirname, '../electron/preload.cjs')].find((p) => fs.existsSync(p)) || path.join(__dirname, 'preload.cjs');
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: '#1e1f22', frame: false, titleBarStyle: 'hidden', show: false,
    icon: path.join(__dirname, '../public/icon.png'),
    webPreferences: {
      preload, nodeIntegration: false, contextIsolation: true, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, spellcheck: false,
    },
  });
  windows.add(win);
  windowTarget.set(win, targetOrigin);
  if (!mainWindow) mainWindow = win;
  win.once('ready-to-show', () => win.show());

  win.on('close', (e) => {
    // The renderer owns the unsaved-changes decision (autosave flush + confirm). Let it close freely when it cannot answer.
    if (forceClose.has(win) || win.webContents.isCrashed() || win.webContents.isLoading() || !isIdeUrl(win.webContents.getURL())) return;
    e.preventDefault();
    win.webContents.send('window:request-close');
    const timer = setTimeout(() => {
      forceClose.add(win);
      if (!win.isDestroyed()) win.close();
    }, 2000);
    closeTimers.set(win, timer);
  });
  win.on('unresponsive', () => forceClose.add(win));
  win.on('closed', () => {
    windows.delete(win);
    if (win === mainWindow) mainWindow = windows.values().next().value || null;
    const t = targets.get(targetOrigin);
    if (t?.remote && ![...windows].some((w) => windowTarget.get(w) === targetOrigin)) {   // last window of a remote host: drop the tunnel
      targets.delete(targetOrigin);
      try { backend?.send({ type: 'remote-closed', port: t.port }); } catch {}
    }
  });

  // lock navigation: the only page this window may show is the IDE itself
  win.webContents.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== targetOrigin) { e.preventDefault(); openExternalSafe(url); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.origin === targetOrigin) createWindow(u.search, targetOrigin);   // "New Window" / "Open in new window"
      else openExternalSafe(url);
    } catch {}
    return { action: 'deny' };
  });
  if (SHOW_DEVTOOLS) {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) win.webContents.toggleDevTools();
    });
  }

  const q = query ? (query.startsWith('?') ? query : `?${query}`) : '';
  const isLocal = targetOrigin === ORIGIN;
  void (isLocal ? waitUntilUp() : Promise.resolve(true)).then((ok) => {
    if (win.isDestroyed()) return;
    if (ok) void win.loadURL(`${isLocal ? BASE_URL : targetOrigin}/${q}`);
    else void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
      '<body style="font:14px sans-serif;background:#1e1f22;color:#dfe1e5;padding:32px"><h3>JetIDE backend did not start</h3><p>See ~/.jetide/logs/backend.log</p></body>'));
  });
  return win;
}

// ---------------------------------------------------------------- open requests: jetide://open?path=..., `jetide <folder>`, second instance
function pathFromArg(arg: string): string | null {
  let p: string | null = null;
  if (arg.toLowerCase().startsWith(`${PROTOCOL}://`)) { try { p = new URL(arg).searchParams.get('path'); } catch { return null; } }
  else if (!arg.startsWith('-')) p = arg;
  try { return p && path.isAbsolute(p) && fs.statSync(p).isDirectory() ? p : null; } catch { return null; }
}
async function openRequested(arg: string) {
  const p = pathFromArg(arg);
  if (!p) return;
  if (arg.toLowerCase().startsWith(`${PROTOCOL}://`)) {            // a link from outside: ask first
    const { response } = await dialog.showMessageBox({ type: 'question', buttons: ['Open', 'Cancel'], defaultId: 1, cancelId: 1, message: 'Open this folder in JetIDE?', detail: p });
    if (response !== 0) return;
  }
  createWindow(`?newwin=1&open=${encodeURIComponent(p)}`);
}

// ---------------------------------------------------------------- IPC
const fromIDE = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => isIdeUrl(e.senderFrame?.url);
const isRemoteSender = (wc: Electron.WebContents): boolean => {
  const w = BrowserWindow.fromWebContents(wc);
  const o = w && windowTarget.get(w);
  return !!o && !!targets.get(o)?.remote;
};
/** The backend (forked) reports a ready SSH tunnel: open a window on it. Only loopback origins with a token are accepted. */
function openRemote(m: { url?: string; token?: string; label?: string; port?: number }) {
  try {
    const origin = new URL(String(m.url)).origin;
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || !m.token) return;
    targets.set(origin, { token: m.token, remote: true, label: String(m.label || 'remote'), port: m.port });
    createWindow('?newwin=1', origin);
  } catch {}
}

function registerIpc() {
  const winOf = (e: Electron.IpcMainEvent) => BrowserWindow.fromWebContents(e.sender) || BrowserWindow.getFocusedWindow() || mainWindow;
  ipcMain.on('window:minimize', (e) => { if (fromIDE(e)) winOf(e)?.minimize(); });
  ipcMain.on('window:maximize', (e) => { if (!fromIDE(e)) return; const w = winOf(e); if (w) (w.isMaximized() ? w.unmaximize() : w.maximize()); });
  ipcMain.on('window:close', (e) => { if (fromIDE(e)) winOf(e)?.close(); });
  ipcMain.on('window:new', (e) => { if (fromIDE(e)) createWindow('?newwin=1'); });
  ipcMain.on('window:close-ack', (e) => {
    const w = winOf(e);
    if (w && closeTimers.has(w)) {
      clearTimeout(closeTimers.get(w)!);
      closeTimers.delete(w);
    }
  });
  ipcMain.on('window:confirm-close', (e) => {                       // the renderer checked unsaved work and agreed
    if (!fromIDE(e)) return;
    const w = winOf(e);
    if (w) {
      if (closeTimers.has(w)) {
        clearTimeout(closeTimers.get(w)!);
        closeTimers.delete(w);
      }
      forceClose.add(w);
      w.close();
    }
  });

  const pick = (kind: 'openDirectory' | 'openFile', title: string) => async (event: Electron.IpcMainInvokeEvent, defaultPath?: string) => {
    if (!fromIDE(event)) return null;
    if (isRemoteSender(event.sender)) return null;      // a remote window browses the REMOTE disk through its backend, never the local one
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (!win) return null;
    const r = await dialog.showOpenDialog(win, { title, properties: [kind], defaultPath: defaultPath && fs.existsSync(defaultPath) ? defaultPath : undefined });
    return !r.canceled && r.filePaths[0] ? r.filePaths[0] : null;
  };
  ipcMain.handle('dialog:openDirectory', pick('openDirectory', 'Select Project Folder'));
  ipcMain.handle('dialog:openFile', pick('openFile', 'Select File'));
}

// ---------------------------------------------------------------- auto-update (signature-verified by electron-updater)
async function setupUpdates() {
  if (!app.isPackaged || process.env.JETIDE_NO_UPDATE === '1') return;
  try {
    const pkg = 'electron-updater';
    const mod: any = await import(pkg);
    const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater;
    if (!autoUpdater) return;
    autoUpdater.autoDownload = true;
    autoUpdater.on('error', (e: Error) => console.error('[update]', e?.message));
    autoUpdater.on('update-downloaded', async (info: { version: string }) => {
      const { response } = await dialog.showMessageBox({ type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, message: `JetIDE ${info.version} is ready`, detail: 'It will be installed when you restart.' });
      if (response === 0) autoUpdater.quitAndInstall();
    });
    await autoUpdater.checkForUpdates();
  } catch (e) { console.error('[update] unavailable', e); }
}

// ---------------------------------------------------------------- lifecycle
app.on('open-url', (e, url) => { e.preventDefault(); void openRequested(url); });   // macOS protocol links (must be registered before ready)
app.on('web-contents-created', (_e, contents) => contents.on('will-attach-webview', (ev) => ev.preventDefault()));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const arg = argv.slice(1).find((a) => pathFromArg(a));
    if (arg) { void openRequested(arg); return; }
    const w = mainWindow ?? windows.values().next().value;
    if (w) { if (w.isMinimized()) w.restore(); w.focus(); } else createWindow();
  });

  app.whenReady().then(async () => {
    await loadLoginShellEnv().catch(() => {});
    if (!DEV_URL) {
      PORT = await freePort(PORT);
      BASE_URL = `http://127.0.0.1:${PORT}`;
      ORIGIN = new URL(BASE_URL).origin;
    }
    targets.set(ORIGIN, { token: SESSION_TOKEN, remote: false, label: 'local' });
    // only this app's own windows carry a secret, chosen per origin (local backend or a remote one); the backend refuses /api/session and index.html without it
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['http://127.0.0.1:*/*'] }, (details, cb) => {
      let t: { token: string; remote: boolean } | undefined;
      try { t = targets.get(new URL(details.url).origin); } catch {}
      cb({ requestHeaders: t && (t.remote || !DEV_URL) ? { ...details.requestHeaders, 'X-JetIDE-Token': t.token } : details.requestHeaders });
    });
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission) && isIdeUrl(wc.getURL())));
    registerIpc();
    startBackend();
    if (app.isPackaged) app.setAsDefaultProtocolClient(PROTOCOL);
    const arg = process.argv.slice(1).find((a) => pathFromArg(a));
    if (arg) void openRequested(arg); else createWindow();
    void setupUpdates();
  });
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', (e) => {
  quitting = true;
  const b = backend;
  if (!b) return;
  backend = null;
  e.preventDefault();                                   // let the backend stop its language servers first
  const force = setTimeout(() => { try { b.kill(); } catch {} app.quit(); }, 3000);
  b.once('exit', () => { clearTimeout(force); app.quit(); });
  try { b.send({ type: 'shutdown' }); } catch { clearTimeout(force); b.kill(); app.quit(); }
});
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
