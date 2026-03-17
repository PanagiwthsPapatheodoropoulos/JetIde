import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import type { WebSocket } from 'ws';
import { ptyShellFor, resolveDesktopDir } from '../platform/platform';
import { devContainerShell } from '../projects/devcontainer';
import { getTerminalProfile } from './terminalProfiles';
import { withProjectVenv } from './venvEnv';

let mod: any | null | undefined;
let modFailedAt = 0;

async function loadPty(): Promise<any | null> {
  if (mod || (mod === null && Date.now() - modFailedAt < 30_000)) return mod;   // a failed load is retried after 30 s
  for (const name of ['@lydell/node-pty', 'node-pty', '@homebridge/node-pty-prebuilt-multiarch']) {
    try {
      const m: any = await import(name);
      const api = m.default ?? m;
      if (typeof api.spawn === 'function') return (mod = api);
    } catch {}
  }
  console.error('[pty] no PTY module could be loaded - using the line terminal. Fix: npm i @lydell/node-pty');
  modFailedAt = Date.now();
  return (mod = null);
}

let probe: Promise<boolean> | undefined;
let probeAt = 0;
const PROBE_RETRY_MS = 30_000;

/** True only if a PTY can really be spawned. Success is permanent; a failure is remembered for 30 s, then probed again. */
export function ptyAvailable(): Promise<boolean> {
  if (probe) {
    const cur = probe;
    return cur.then((ok) => {
      if (ok || Date.now() - probeAt < PROBE_RETRY_MS) return ok;
      if (probe === cur) probe = undefined;
      return ptyAvailable();
    });
  }
  probeAt = Date.now();
  const p = (async () => {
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
  })();
  probe = p;
  return p;
}

// One process-table snapshot shared by every terminal (was: one PowerShell per terminal every 3 s)
let winSnap: { t: number; byParent: Map<number, string[]> } | null = null;
let winSnapInflight: Promise<Map<number, string[]>> | null = null;
function winChildNames(): Promise<Map<number, string[]>> {
  if (winSnap && Date.now() - winSnap.t < 2500) return Promise.resolve(winSnap.byParent);
  if (winSnapInflight) return winSnapInflight;
  winSnapInflight = new Promise<Map<number, string[]>>((resolve) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ParentProcessId)|$($_.Name)" }'],
      { windowsHide: true, timeout: 6000, maxBuffer: 8 * 1024 * 1024 }, (e, so) => {
        if (e) { resolve(winSnap?.byParent ?? new Map()); return; }
        const byParent = new Map<number, string[]>();
        for (const line of String(so).split(/\r?\n/)) {
          const i = line.indexOf('|');
          if (i < 1) continue;
          const ppid = Number(line.slice(0, i));
          (byParent.get(ppid) ?? byParent.set(ppid, []).get(ppid)!).push(line.slice(i + 1).trim());
        }
        winSnap = { t: Date.now(), byParent };
        resolve(byParent);
      });
  }).finally(() => { winSnapInflight = null; });
  return winSnapInflight;
}

export async function setupPtySession(ws: WebSocket, cwd: string | undefined, shell: string, cols: number, rows: number) {
  ws.on('error', () => {});
  let term: any = null;
  let busyTimer: NodeJS.Timeout | null = null;
  let closed = false;

  const cleanup = () => {
    closed = true;
    if (busyTimer) { clearInterval(busyTimer); busyTimer = null; }
    if (term) { try { term.kill(); } catch {} term = null; }
  };
  ws.on('close', cleanup);

  // buffer messages that arrive while the PTY is still being set up
  const queued: string[] = [];
  let onMsg: ((s: string) => void) | null = null;
  ws.on('message', (raw) => { const s = raw.toString(); if (onMsg) onMsg(s); else if (queued.length < 200) queued.push(s); });

  const safeSend = (msg: unknown) => {
    if (ws.readyState === 1 && !closed) {
      try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch {}
    }
  };

  const isAvail = await ptyAvailable();
  if (closed || ws.readyState !== 1) return;
  const pty = isAvail ? await loadPty() : null;
  if (closed || ws.readyState !== 1) return;
  if (!pty) {
    safeSend({ type: 'error', message: 'PTY unavailable - run: npm i @lydell/node-pty (the line terminal is used meanwhile)' });
    try { ws.close(); } catch {}
    return;
  }

  // a running dev container serves every terminal opened inside its workspace
  const container = cwd ? devContainerShell(cwd) : null;
  const { file, args } = container ?? ptyShellFor(shell);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string' && !k.startsWith('JETIDE_')) env[k] = v;
  }
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  const profile = getTerminalProfile(shell);
  if (profile && !container) Object.assign(env, profile.env);

  try {
    term = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: Math.min(1000, Math.max(2, cols)),
      rows: Math.min(1000, Math.max(1, rows)),
      cwd: cwd && fs.existsSync(cwd) ? cwd : resolveDesktopDir(),
      // host venv paths mean nothing inside a dev container
      env: container ? env : (withProjectVenv(env, cwd && fs.existsSync(cwd) ? cwd : undefined) as Record<string, string>),
    });
  } catch (e: any) {
    // only a broken NATIVE module disables the PTY; a bad cwd / shell must not
    if (/dlopen|NODE_MODULE_VERSION|Cannot find module|conpty|winpty|prebuild/i.test(String(e?.message))) { probe = Promise.resolve(false); probeAt = Date.now(); }
    safeSend({ type: 'error', message: `Could not start ${file}: ${String(e.message).split('\n')[0]}` });
    try { ws.close(); } catch {}
    return;
  }

  if (closed || ws.readyState !== 1) { cleanup(); return; }

  let lastActivity = Date.now();                    // last byte in or out: the busy probe only runs while something is happening
  term.onData((d: string) => {
    lastActivity = Date.now();
    if (ws.bufferedAmount > 1024 * 1024 && typeof term?.pause === 'function') {
      try {
        term.pause();
        const drain = setInterval(() => {
          if (closed || ws.bufferedAmount < 256 * 1024) {
            clearInterval(drain);
            if (!closed && typeof term?.resume === 'function') {
              try { term.resume(); } catch {}
            }
          }
        }, 50);
      } catch {}
    }
    safeSend({ type: 'data', data: d });
  });

  // ---- "is something running in this terminal?" (like the VS Code spinner on the tab) ----
  const IS_WIN = process.platform === 'win32';
  const shellName = path.basename(file).toLowerCase().replace(/\.exe$/, '');
  const SHELLS = /^-?(bash|zsh|fish|sh|dash|pwsh|powershell|cmd|wsl)$/;
  let armed = !IS_WIN, lastBusy = false, probing = false, idleTicks = 0, quietTicks = 0;
  const probeRunning = (): Promise<boolean> => new Promise((resolve) => {
    if (!IS_WIN) {                                  // foreground process of the pty differs from the shell => a command runs
      const p = String(term?.process || '').toLowerCase().replace(/\.exe$/, '');
      resolve(!!p && p !== shellName && !SHELLS.test(p));
      return;
    }
    const pid = term?.pid;
    void winChildNames().then((m) => resolve(!!pid && (m.get(pid) ?? []).some((n) => !/^(conhost|OpenConsole)/i.test(n))));
  });
  busyTimer = setInterval(async () => {
    if (closed || probing || !armed || ws.readyState !== 1 || !term) return;
    // Windows spawns PowerShell per probe: while a long-running command is quiet, probe every 4th tick (12 s) instead of every 3 s
    if (IS_WIN && Date.now() - lastActivity > 4000 && ++quietTicks % 4 !== 0) return;
    probing = true;
    const b = await probeRunning().catch(() => false);
    probing = false;
    if (closed || ws.readyState !== 1) return;                       // client left while the probe was running
    if (b !== lastBusy) {
      lastBusy = b;
      safeSend({ type: 'busy', busy: b });
    }
    if (IS_WIN) { idleTicks = b ? 0 : idleTicks + 1; if (idleTicks > 3) armed = false; }
  }, IS_WIN ? 3000 : 1500);

  term.onExit(({ exitCode }: { exitCode: number }) => {
    safeSend({ type: 'exit', code: exitCode });
    try { ws.close(); } catch {}
  });
  onMsg = (s: string) => {
    try {
      const m = JSON.parse(s);
      if (m.type === 'input' && typeof m.data === 'string' && term) {
        lastActivity = Date.now();
        if (m.data.includes('\r')) armed = true;
        term.write(m.data);
      } else if (m.type === 'resize' && term) {
        term.resize(Math.min(1000, Math.max(2, m.cols | 0)), Math.min(1000, Math.max(1, m.rows | 0)));
      }
    } catch {}
  };
  for (const q of queued.splice(0)) onMsg(q);
}
