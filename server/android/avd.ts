import { spawn, execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveSpawn } from '../platform/spawnUtil';
import { avdHome, findAndroidTools, sdkEnv } from './sdk';
import { httpErr, listDevices } from './adb';

export const AVD_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const IMAGE_RE = /^system-images;[A-Za-z0-9._-]+;[A-Za-z0-9._-]+;[A-Za-z0-9._-]+$/;
const DEVICE_RE = /^[A-Za-z0-9][A-Za-z0-9_. -]{0,63}$/;

export interface AvdInfo { name: string; display: string; path: string; device: string; api: string; tag: string; abi: string; playStore: boolean }

const parseIni = (text: string): Record<string, string> => {
  const o: Record<string, string> = {};
  for (const l of text.split(/\r?\n/)) { const i = l.indexOf('='); if (i > 0 && !l.startsWith('#')) o[l.slice(0, i).trim()] = l.slice(i + 1).trim(); }
  return o;
};

export function listAvds(): AvdInfo[] {
  const home = avdHome();
  let files: string[] = [];
  try { files = fs.readdirSync(home).filter((f) => f.endsWith('.ini')); } catch { return []; }
  const out: AvdInfo[] = [];
  for (const f of files) {
    const name = f.slice(0, -4);
    if (!AVD_NAME_RE.test(name)) continue;
    try {
      const ini = parseIni(fs.readFileSync(path.join(home, f), 'utf8'));
      const dir = [ini.path, ini['path.rel'] && path.join(path.dirname(home), ini['path.rel']), path.join(home, `${name}.avd`)]
        .find((p) => p && fs.existsSync(path.join(p, 'config.ini')));
      if (!dir) continue;
      const cfg = parseIni(fs.readFileSync(path.join(dir, 'config.ini'), 'utf8'));
      const sysdir = (cfg['image.sysdir.1'] || '').replace(/\\/g, '/');
      out.push({
        name, display: cfg['avd.ini.displayname'] || name.replace(/_/g, ' '), path: dir,
        device: cfg['hw.device.name'] || '', api: /android-([^/]+)\//.exec(sysdir)?.[1] ?? '', tag: cfg['tag.id'] || sysdir.split('/')[2] || '',
        abi: cfg['abi.type'] || sysdir.split('/')[3] || '', playStore: cfg['PlayStore.enabled'] === 'true',
      });
    } catch { }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function listSystemImages(): Array<{ id: string; api: string; tag: string; abi: string }> {
  const root = findAndroidTools().sdkRoot;
  const out: Array<{ id: string; api: string; tag: string; abi: string }> = [];
  if (!root) return out;
  const ls = (d: string) => { try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } };
  const base = path.join(root, 'system-images');
  for (const api of ls(base)) for (const tag of ls(path.join(base, api))) for (const abi of ls(path.join(base, api, tag))) {
    const id = `system-images;${api};${tag};${abi}`;
    if (IMAGE_RE.test(id)) out.push({ id, api: api.replace(/^android-/, ''), tag, abi });
  }
  return out;
}

function runSdkTool(bin: string, args: string[], input?: string, timeout = 120_000): Promise<{ ok: boolean; out: string; err: string }> {
  const sp = resolveSpawn(bin, args);
  const t = findAndroidTools();
  return new Promise((resolve) => {
    const p = spawn(sp.file, sp.args, { windowsHide: true, windowsVerbatimArguments: sp.verbatim, env: sdkEnv(t) });
    let out = '', err = '';
    const timer = setTimeout(() => { try { p.kill(); } catch { } }, timeout);
    p.stdout?.on('data', (c) => { if (out.length < 1e6) out += String(c); });
    p.stderr?.on('data', (c) => { if (err.length < 1e6) err += String(c); });
    p.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, out, err: err || e.message }); });
    p.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out, err }); });
    p.stdin?.on('error', () => { });
    p.stdin?.end(input ?? '');
  });
}

export async function listDeviceProfiles(): Promise<string[]> {
  const bin = findAndroidTools().avdmanager;
  if (!bin) return [];
  const r = await runSdkTool(bin, ['list', 'device', '-c'], undefined, 30_000);
  return r.ok ? r.out.split(/\r?\n/).map((s) => s.trim()).filter((s) => DEVICE_RE.test(s)) : [];
}

export async function createAvd(name: string, image: string, device?: string): Promise<void> {
  const bin = findAndroidTools().avdmanager;
  if (!bin) throw httpErr('avdmanager was not found. Install "Android SDK Command-line Tools" in the SDK Manager.', 404);
  if (!AVD_NAME_RE.test(name)) throw httpErr('Invalid AVD name (letters, digits, "_", "-", ".")');
  if (!listSystemImages().some((i) => i.id === image)) throw httpErr('That system image is not installed');
  if (listAvds().some((a) => a.name === name)) throw httpErr(`An AVD named "${name}" already exists`, 409);
  const args = ['create', 'avd', '-n', name, '-k', image];
  if (device) { if (!DEVICE_RE.test(device)) throw httpErr('Invalid device profile'); args.push('-d', device); }
  const r = await runSdkTool(bin, args, 'no\n');                    // "no" = do not customize the hardware profile
  if (!r.ok) throw httpErr((r.err || r.out).trim().split(/\r?\n/).slice(-3).join(' ') || 'avdmanager failed', 500);
}

export async function deleteAvd(name: string): Promise<void> {
  const bin = findAndroidTools().avdmanager;
  if (!bin) throw httpErr('avdmanager was not found', 404);
  if (!AVD_NAME_RE.test(name) || !listAvds().some((a) => a.name === name)) throw httpErr('Unknown AVD', 404);
  if ((await listDevices()).some((d) => d.avd === name)) throw httpErr('Stop the emulator first', 409);
  const r = await runSdkTool(bin, ['delete', 'avd', '-n', name], undefined, 30_000);
  if (!r.ok) throw httpErr((r.err || r.out).trim().slice(0, 300) || 'avdmanager failed', 500);
}

export async function startAvd(name: string, o: { coldBoot?: boolean; wipeData?: boolean }): Promise<void> {
  if (!AVD_NAME_RE.test(name) || !listAvds().some((a) => a.name === name)) throw httpErr(`Unknown AVD "${name}"`, 404);
  const t = findAndroidTools();
  if (!t.emulator) throw httpErr('The Android Emulator is not installed. Install "Android Emulator" in the SDK Manager.', 404);
  if ((await listDevices()).some((d) => d.avd === name)) throw httpErr(`"${name}" is already running`, 409);
  const args = ['-avd', name, '-netdelay', 'none', '-netspeed', 'full'];
  if (o.coldBoot) args.push('-no-snapshot-load');
  if (o.wipeData) args.push('-wipe-data');
  const logDir = path.join(os.homedir(), '.jetide', 'logs');
  fs.mkdirSync(logDir, { recursive: true });
  const log = path.join(logDir, `emulator-${name}.log`);
  const fd = fs.openSync(log, 'w');                                  // a file (not a pipe): the emulator must outlive us without SIGPIPE
  let child;
  try {
    child = spawn(t.emulator, args, { detached: true, stdio: ['ignore', fd, fd], env: sdkEnv(t) });
  } finally { fs.closeSync(fd); }
  child.unref();
  const result = await new Promise<number | null | 'ok'>((resolve) => {
    const timer = setTimeout(() => resolve('ok'), 2500);
    child.once('exit', (c) => { clearTimeout(timer); resolve(c ?? -1); });
    child.once('error', () => { clearTimeout(timer); resolve(-1); });
  });
  if (result !== 'ok') {
    let tail = '';
    try { tail = fs.readFileSync(log, 'utf8').trim().split(/\r?\n/).slice(-4).join(' '); } catch { }
    throw httpErr(`The emulator exited immediately${tail ? `: ${tail.slice(0, 400)}` : ''}`, 500);
  }
}

export function stopEmulator(serial: string): Promise<void> {
  const bin = findAndroidTools().adb;
  if (!bin || !serial.startsWith('emulator-')) return Promise.reject(httpErr('Only emulators can be stopped'));
  return new Promise((resolve) => execFile(bin, ['-s', serial, 'emu', 'kill'], { timeout: 10_000, windowsHide: true }, () => resolve()));
}