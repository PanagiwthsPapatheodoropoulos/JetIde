import { execFile, spawn, ChildProcess } from 'child_process';
import { findAndroidTools } from './sdk';

export const SERIAL_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,99}$/;
export const PKG_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)*$/;
export const httpErr = (message: string, status = 400) => Object.assign(new Error(message), { status });
export function assertSerial(s: unknown): string {
  if (typeof s !== 'string' || !SERIAL_RE.test(s)) throw httpErr('Invalid device serial');
  return s;
}

export interface AdbResult { ok: boolean; out: string; err: string }
export function adb(args: string[], opts: { timeout?: number; maxBuffer?: number } = {}): Promise<AdbResult> {
  const bin = findAndroidTools().adb;
  if (!bin) return Promise.resolve({ ok: false, out: '', err: 'adb was not found. Install the Android SDK platform-tools.' });
  return new Promise((resolve) =>
    execFile(bin, args, { timeout: opts.timeout ?? 15_000, maxBuffer: opts.maxBuffer ?? 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' },
      (e, so, se) => resolve({ ok: !e, out: String(so ?? ''), err: String(se || e?.message || '') })));
}

export interface AdbDevice {
  serial: string; state: string; name: string; model: string; manufacturer: string; release: string; sdk: string; abi: string;
  emulator: boolean; avd?: string; booted: boolean; transport: 'usb' | 'wifi' | 'emulator';
}
interface Props { model: string; manufacturer: string; release: string; sdk: string; abi: string }

const props = new Map<string, Props>();
const avdNames = new Map<string, string>();
const booted = new Set<string>();
let inflight: Promise<AdbDevice[]> | null = null;

async function loadDynamic(serial: string): Promise<void> {
  if (!props.has(serial)) {
    const r = await adb(['-s', serial, 'shell', 'getprop'], { timeout: 8000 });
    if (r.ok) {
      const m = new Map<string, string>();
      for (const l of r.out.split(/\r?\n/)) { const x = /^\[([^\]]+)\]: \[(.*)\]$/.exec(l); if (x) m.set(x[1], x[2]); }
      props.set(serial, {
        model: m.get('ro.product.model') ?? '', manufacturer: m.get('ro.product.manufacturer') ?? '',
        release: m.get('ro.build.version.release') ?? '', sdk: m.get('ro.build.version.sdk') ?? '', abi: m.get('ro.product.cpu.abi') ?? '',
      });
    }
  }
  if (serial.startsWith('emulator-') && !avdNames.has(serial)) {
    const r = await adb(['-s', serial, 'emu', 'avd', 'name'], { timeout: 4000 });
    const n = r.out.split(/\r?\n/)[0].trim();
    if (r.ok && /^[\w.-]{1,64}$/.test(n) && n !== 'OK') avdNames.set(serial, n);
  }
  if (!booted.has(serial)) {
    const r = await adb(['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { timeout: 4000 });
    if (r.out.trim() === '1') booted.add(serial);
  }
}

async function doList(): Promise<AdbDevice[]> {
  const r = await adb(['devices', '-l']);
  if (!r.ok) return [];
  const raw: Array<{ serial: string; state: string; model: string }> = [];
  for (const line of r.out.split(/\r?\n/)) {
    const m = /^(\S+)\s+(device|offline|unauthorized|authorizing|recovery|sideload|bootloader|host|no permissions)\b(.*)$/.exec(line);
    if (!m || !SERIAL_RE.test(m[1])) continue;
    raw.push({ serial: m[1], state: m[2], model: /\bmodel:(\S+)/.exec(m[3])?.[1]?.replace(/_/g, ' ') ?? '' });
  }
  await Promise.all(raw.filter((d) => d.state === 'device').map((d) => loadDynamic(d.serial)));
  const live = new Set(raw.map((d) => d.serial));
  for (const m of [props, avdNames]) for (const k of [...m.keys()]) if (!live.has(k)) m.delete(k);
  for (const k of [...booted]) if (!live.has(k)) booted.delete(k);
  return raw.map((d): AdbDevice => {
    const p = props.get(d.serial);
    const emulator = d.serial.startsWith('emulator-');
    const avd = avdNames.get(d.serial);
    const model = p?.model || d.model;
    const name = emulator && avd ? avd.replace(/_/g, ' ') : `${p?.manufacturer ?? ''} ${model}`.trim() || d.serial;
    return {
      serial: d.serial, state: d.state, name, model, manufacturer: p?.manufacturer ?? '', release: p?.release ?? '', sdk: p?.sdk ?? '', abi: p?.abi ?? '',
      emulator, avd, booted: d.state === 'device' && booted.has(d.serial),
      transport: emulator ? 'emulator' : /:\d+$|_adb-tls/.test(d.serial) ? 'wifi' : 'usb',
    };
  });
}

export function listDevices(): Promise<AdbDevice[]> {
  if (!inflight) inflight = doList().finally(() => { inflight = null; });
  return inflight;
}

// ------------------------------- selection (the debug plan and the runner read it) -------------------------------
let selected = '';
export const getSelected = (): string => selected;
export const setSelected = (s: string): void => { selected = s && SERIAL_RE.test(s) ? s : ''; };

// ------------------------------- live device tracking (`adb track-devices`) -------------------------------
type Listener = (d: AdbDevice[]) => void;
const listeners = new Set<Listener>();
let tracker: ChildProcess | null = null;
let restartTimer: NodeJS.Timeout | null = null;
let refreshTimer: NodeJS.Timeout | null = null;
let pollTimer: NodeJS.Timeout | null = null;
let lastKey = '';

async function emitAll(force = false): Promise<void> {
  const d = await listDevices();
  const key = JSON.stringify(d);
  if (force || key !== lastKey) { lastKey = key; for (const l of listeners) { try { l(d); } catch { } } }
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = d.some((x) => x.state === 'device' && !x.booted) && listeners.size ? setTimeout(() => void emitAll(), 2000) : null;   // boot completion is not an adb state change
}
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; void emitAll(); }, 150);
}
function startTracking() {
  const bin = findAndroidTools().adb;
  if (!bin) { restartTimer = setTimeout(() => { if (listeners.size) startTracking(); }, 5000); return; }
  const p = spawn(bin, ['track-devices'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  tracker = p;
  p.stdout?.on('data', scheduleRefresh);          // any frame means "something changed": re-list instead of parsing frames
  const again = () => {
    if (tracker === p) tracker = null;
    if (listeners.size && !restartTimer) restartTimer = setTimeout(() => { restartTimer = null; if (listeners.size && !tracker) startTracking(); }, 2000);
  };
  p.on('error', again);
  p.on('close', again);
}
function stopTracking() {
  for (const t of [restartTimer, refreshTimer, pollTimer]) if (t) clearTimeout(t);
  restartTimer = refreshTimer = pollTimer = null;
  try { tracker?.kill(); } catch { }
  tracker = null;
}
export function subscribeDevices(fn: Listener): () => void {
  listeners.add(fn);
  if (listeners.size === 1) startTracking();
  void listDevices().then((d) => { if (listeners.has(fn)) fn(d); });
  return () => { listeners.delete(fn); if (!listeners.size) stopTracking(); };
}
process.on('exit', stopTracking);