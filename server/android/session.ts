import { execFile, spawn } from 'child_process';
import { StringDecoder } from 'string_decoder';
import { createHash } from 'crypto';
import { WebSocket } from 'ws';
import { findAndroidTools } from './sdk';
import { adb, assertSerial, PKG_RE, subscribeDevices } from './adb';

const send = (ws: WebSocket, m: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m)); };
const KEYS = new Set([3, 4, 19, 20, 21, 22, 23, 24, 25, 26, 61, 66, 67, 82, 111, 112, 122, 123, 164, 187, 223, 224]);
const int = (v: unknown, max = 20000): number | null => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(Math.max(n, 0), max) : null; };

export function setupAndroidSession(ws: WebSocket, q: URLSearchParams): void {
  ws.on('error', () => { });
  try {
    const channel = q.get('channel');
    if (channel === 'devices') return attachDevices(ws);
    const serial = assertSerial(q.get('serial'));
    if (channel === 'logcat') return attachLogcat(ws, serial, q.get('package') || '');
    if (channel === 'mirror') return attachMirror(ws, serial);
  } catch (e: any) { send(ws, { type: 'error', message: e?.message || 'Bad request' }); }
  try { ws.close(); } catch { }
}

function attachDevices(ws: WebSocket) {
  const off = subscribeDevices((devices) => send(ws, { type: 'devices', devices, adb: !!findAndroidTools().adb }));
  ws.on('close', off);
}

// ------------------------------------------------------------------ logcat
const LINE = /^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3})\s+(\d+)\s+(\d+)\s+([VDIWEFA])\s+(.+?)\s*:(?: (.*))?$/;

function attachLogcat(ws: WebSocket, serial: string, initialPkg: string) {
  const bin = findAndroidTools().adb;
  if (!bin) { send(ws, { type: 'error', message: 'adb was not found' }); try { ws.close(); } catch { } return; }
  let pkg = PKG_RE.test(initialPkg) ? initialPkg : '';
  const pids = new Set<number>();
  let seq = 0, dropped = 0, rest = '';
  let pending: any[] = [];
  let flushTimer: NodeJS.Timeout | null = null;
  const child = spawn(bin, ['-s', serial, 'logcat', '-v', 'threadtime', '-T', '500'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const dec = new StringDecoder('utf8');

  const flush = () => {
    flushTimer = null;
    if (!pending.length) return;
    const entries = pending; pending = [];
    if (ws.bufferedAmount > 8 * 1024 * 1024) { dropped += entries.length; return; }   // slow client: drop instead of growing memory
    send(ws, { type: 'logs', entries, dropped }); dropped = 0;
  };
  const onLine = (line: string) => {
    const m = LINE.exec(line);
    if (!m) return;
    const pid = Number(m[2]);
    if (pkg && !pids.has(pid)) return;
    pending.push({ id: ++seq, t: m[1], pid, tid: Number(m[3]), level: m[4], tag: m[5], msg: m[6] ?? '' });
    if (pending.length >= 400) flush(); else if (!flushTimer) flushTimer = setTimeout(flush, 100);
  };
  child.stdout?.on('data', (c: Buffer) => {
    rest += dec.write(c);
    const lines = rest.split('\n');
    rest = lines.pop() ?? '';
    if (rest.length > 65536) rest = '';
    for (const l of lines) onLine(l.replace(/\r$/, ''));
  });
  child.stderr?.on('data', (c) => send(ws, { type: 'error', message: String(c).slice(0, 300) }));

  let busy = false;
  const refreshPids = async () => {
    if (!pkg || busy) return;
    busy = true;
    try {
      const want = pkg;
      let found: number[] = [];
      const ps = await adb(['-s', serial, 'shell', 'ps', '-A', '-o', 'PID,NAME'], { timeout: 4000, maxBuffer: 4 * 1024 * 1024 });
      if (ps.ok) for (const l of ps.out.split(/\r?\n/)) { const m = /^\s*(\d+)\s+(\S+)\s*$/.exec(l); if (m && (m[2] === want || m[2].startsWith(want + ':'))) found.push(Number(m[1])); }
      if (!found.length) { const r = await adb(['-s', serial, 'shell', 'pidof', want], { timeout: 3000 }); found = r.out.split(/\s+/).filter(Boolean).map(Number).filter(Number.isInteger); }
      if (want !== pkg) return;
      if (pids.size > 300) pids.clear();
      for (const p of found) pids.add(p);                // pids are kept so the log of a process that just crashed stays visible
    } finally { busy = false; }
  };
  const pidTimer = setInterval(() => void refreshPids(), 1500);
  void refreshPids();

  ws.on('message', (raw) => {
    let m: any; try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.cmd === 'package') {
      const p = String(m.package || '');
      if (p && !PKG_RE.test(p)) return;
      pkg = p; pids.clear(); void refreshPids();
    } else if (m.cmd === 'clear') {
      void adb(['-s', serial, 'logcat', '-c'], { timeout: 5000 }).then(() => send(ws, { type: 'cleared' }));
    }
  });
  const cleanup = () => { clearInterval(pidTimer); if (flushTimer) clearTimeout(flushTimer); try { child.kill(); } catch { } };
  child.on('close', (code) => { flush(); send(ws, { type: 'ended', code }); cleanup(); try { ws.close(); } catch { } });
  child.on('error', (e) => send(ws, { type: 'error', message: e.message }));
  ws.on('close', cleanup);
  send(ws, { type: 'ready' });
}

// ------------------------------------------------------------------ screen mirror + input
function capture(bin: string, serial: string): Promise<Buffer | null> {
  return new Promise((resolve) =>
    execFile(bin, ['-s', serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 48 * 1024 * 1024, timeout: 8000, windowsHide: true },
      (e, so) => resolve(!e && so.length > 24 && so[0] === 0x89 && so[1] === 0x50 ? so : null)));
}

function attachMirror(ws: WebSocket, serial: string) {
  const bin = findAndroidTools().adb;
  if (!bin) { send(ws, { type: 'error', message: 'adb was not found' }); try { ws.close(); } catch { } return; }
  let alive = true, fps = 5, errs = 0, lastHash = '', dims = '';
  let wake: (() => void) | null = null;
  const nap = (ms: number) => new Promise<void>((r) => { const t = setTimeout(() => { wake = null; r(); }, ms); wake = () => { clearTimeout(t); wake = null; r(); }; });

  const queue: string[][] = [];
  let busy = false;
  const pump = async () => {
    if (busy) return;
    busy = true;
    while (alive && queue.length) {
      await adb(['-s', serial, 'shell', 'input', ...queue.shift()!], { timeout: 8000 });
      setTimeout(() => wake?.(), 120);                   // show the result of the gesture quickly
    }
    busy = false;
  };
  const enqueue = (a: string[]) => { if (queue.length >= 20) queue.shift(); queue.push(a); void pump(); };

  void (async () => {
    while (alive && ws.readyState === WebSocket.OPEN) {
      if (fps <= 0 || ws.bufferedAmount > 2 * 1024 * 1024) { await nap(250); continue; }
      const t0 = Date.now();
      const png = await capture(bin, serial);
      if (!png) { if (++errs === 3) send(ws, { type: 'error', message: 'Cannot capture the screen (device offline, locked or screen capture is blocked).' }); await nap(1000); continue; }
      errs = 0;
      const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
      if (`${w}x${h}` !== dims) { dims = `${w}x${h}`; lastHash = ''; send(ws, { type: 'meta', width: w, height: h }); }
      const hash = createHash('md5').update(png).digest('hex');      // change detection only
      if (hash !== lastHash && ws.readyState === WebSocket.OPEN) { lastHash = hash; ws.send(png, { binary: true }); }
      await nap(Math.max(15, 1000 / fps - (Date.now() - t0)));
    }
  })();

  ws.on('message', (raw) => {
    let m: any; try { m = JSON.parse(String(raw)); } catch { return; }
    switch (m.cmd) {
      case 'tap': { const x = int(m.x), y = int(m.y); if (x !== null && y !== null) enqueue(['tap', String(x), String(y)]); break; }
      case 'swipe': {
        const v = [int(m.x1), int(m.y1), int(m.x2), int(m.y2)]; const ms = int(m.ms, 2000);
        if (v.every((n) => n !== null)) enqueue(['swipe', ...v.map(String), String(Math.max(30, ms ?? 200))]);
        break;
      }
      case 'key': { const k = Number(m.code); if (KEYS.has(k)) enqueue(['keyevent', String(k)]); break; }
      case 'text': {
        // `input text` is parsed by the device shell: only characters that are inert there are let through
        const t = String(m.text ?? '').slice(0, 200).replace(/[^A-Za-z0-9 .,_@:\/+=-]/g, '').replace(/ /g, '%s');
        if (t) enqueue(['text', t]);
        break;
      }
      case 'fps': { const n = Number(m.fps); if (Number.isFinite(n)) { fps = Math.min(Math.max(n, 0), 10); wake?.(); } break; }
    }
  });
  ws.on('close', () => { alive = false; queue.length = 0; wake?.(); });
}