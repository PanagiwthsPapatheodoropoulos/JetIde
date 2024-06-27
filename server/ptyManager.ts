import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import type { WebSocket } from 'ws';
import { ptyShellFor, resolveDesktopDir } from './platform';
import { devContainerShell } from './devcontainer';

let mod: any | null | undefined;

async function loadPty(): Promise<any | null> {
  if (mod !== undefined) return mod;
  for (const name of ['@lydell/node-pty', 'node-pty', '@homebridge/node-pty-prebuilt-multiarch']) {
    try {
      const m: any = await import(name);
      const api = m.default ?? m;
      if (typeof api.spawn === 'function') return (mod = api);
    } catch {}
  }
  console.error('[pty] no PTY module could be loaded - using the line terminal. Fix: npm i @lydell/node-pty');
  return (mod = null);
}

let probe: Promise<boolean> | undefined;

/** True only if a PTY can really be spawned (the module can load while its native binary is missing). */
export function ptyAvailable(): Promise<boolean> {
  return (probe ??= (async () => {
    const pty = await loadPty();
    if (!pty) return false;
    try {
      const { file, args } = ptyShellFor(process.platform === 'win32' ? 'cmd' : 'sh');
      const t = pty.spawn(file, args, { name: 'xterm-256color', cols: 80, rows: 24, cwd: os.homedir(), env: process.env as any });
      try { t.kill(); } catch {}
      return true;
    } catch (e: any) {
      console.error(`[pty] module loaded but cannot spawn (${String(e?.message).split('\n')[0]}). Using the line terminal instead. Fix: npm i @lydell/node-pty`);
      return false;
    }
  })());
}

export async function setupPtySession(ws: WebSocket, cwd: string | undefined, shell: string, cols: number, rows: number) {
  ws.on('error', () => {});
  const pty = (await ptyAvailable()) ? await loadPty() : null;
  if (!pty) { ws.send(JSON.stringify({ type: 'error', message: 'PTY unavailable - run: npm i @lydell/node-pty (the line terminal is used meanwhile)' })); ws.close(); return; }

  // a running dev container serves every terminal opened inside its workspace
  const { file, args } = (cwd ? devContainerShell(cwd) : null) ?? ptyShellFor(shell);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';

  let term: any;
  try {
    term = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: Math.max(2, cols), rows: Math.max(1, rows),
      cwd: cwd && fs.existsSync(cwd) ? cwd : resolveDesktopDir(),
      env,
    });
  } catch (e: any) {
    probe = Promise.resolve(false);          // next terminal falls back to the line terminal
    ws.send(JSON.stringify({ type: 'error', message: `Could not start ${file}: ${String(e.message).split('\n')[0]}` }));
    ws.close();
    return;
  }

  let lastActivity = Date.now();                    // last byte in or out: the busy probe only runs while something is happening
  term.onData((d: string) => { lastActivity = Date.now(); if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'data', data: d })); });

  // ---- "is something running in this terminal?" (like the VS Code spinner on the tab) ----
  const IS_WIN = process.platform === 'win32';
  const shellName = path.basename(file).toLowerCase().replace(/\.exe$/, '');
  const SHELLS = /^-?(bash|zsh|fish|sh|dash|pwsh|powershell|cmd|wsl)$/;
  let armed = !IS_WIN, lastBusy = false, probing = false, idleTicks = 0, quietTicks = 0;
  const probeRunning = (): Promise<boolean> => new Promise((resolve) => {
    if (!IS_WIN) {                                  // foreground process of the pty differs from the shell => a command runs
      const p = String(term.process || '').toLowerCase().replace(/\.exe$/, '');
      resolve(!!p && p !== shellName && !SHELLS.test(p));
      return;
    }
    execFile('powershell', ['-NoProfile', '-Command',
      `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${term.pid}" | Where-Object { $_.Name -notmatch 'conhost|OpenConsole' } | Measure-Object).Count`],
      { windowsHide: true, timeout: 4000 }, (e, so) => resolve(!e && parseInt(String(so).trim(), 10) > 0));
  });
  const busyTimer = setInterval(async () => {
    if (probing || !armed || ws.readyState !== 1) return;
    // Windows spawns PowerShell per probe: while a long-running command is quiet, probe every 4th tick (12 s) instead of every 3 s
    if (IS_WIN && Date.now() - lastActivity > 4000 && ++quietTicks % 4 !== 0) return;
    probing = true;
    const b = await probeRunning().catch(() => false);
    probing = false;
    if (b !== lastBusy) { lastBusy = b; ws.send(JSON.stringify({ type: 'busy', busy: b })); }
    if (IS_WIN) { idleTicks = b ? 0 : idleTicks + 1; if (idleTicks > 3) armed = false; }
  }, IS_WIN ? 3000 : 1500);

  term.onExit(({ exitCode }: { exitCode: number }) => {
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'exit', code: exitCode }));
    try { ws.close(); } catch {}
  });
  ws.on('message', (raw) => {
    try {
      const m = JSON.parse(raw.toString());
      if (m.type === 'input' && typeof m.data === 'string') { lastActivity = Date.now(); if (m.data.includes('\r')) armed = true; term.write(m.data); }
      else if (m.type === 'resize') term.resize(Math.max(2, m.cols | 0), Math.max(1, m.rows | 0));
    } catch {}
  });
  ws.on('close', () => { clearInterval(busyTimer); try { term.kill(); } catch {} });
}
