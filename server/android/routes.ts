import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { RouteContext } from '../routes/routeContext';
import { assertReadable, assertTrusted } from '../core/security';
import { adb, assertSerial, httpErr, listDevices, PKG_RE, setSelected, getSelected } from './adb';
import { createAvd, deleteAvd, listAvds, listDeviceProfiles, listSystemImages, startAvd, stopEmulator } from './avd';
import { findAndroidTools, looksLikeSdk, saveSdkOverride } from './sdk';
import { mobileKinds } from './project';

const ADDR_RE = /^[A-Za-z0-9.\-]{1,100}:\d{1,5}$/;

export async function handleAndroidRoutes({ req, res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  if (!pathname.startsWith('/api/android/')) return false;
  const q = url.searchParams;
  const send = (body: unknown, status = 200) => { res.writeHead(status); res.end(JSON.stringify(body)); return true; };
  const needPost = () => { if (req.method !== 'POST') throw httpErr('Use POST', 405); };

  switch (pathname) {
    case '/api/android/env': {
      let ws = '';
      const raw = q.get('path');
      if (raw) { try { ws = assertTrusted(raw, 'inspect'); } catch { } }
      const t = findAndroidTools(ws || undefined);
      const kinds = ws ? mobileKinds(ws) : { android: [], flutter: [], reactNative: [] };
      return send({
        success: true,
        env: { sdkRoot: t.sdkRoot, adb: !!t.adb, emulator: !!t.emulator, avdmanager: !!t.avdmanager, sdkmanager: !!t.sdkmanager, scrcpy: !!t.scrcpy, flutter: !!t.flutter },
        project: {
          android: kinds.android.map((a) => ({ rel: a.rel, applicationId: a.applicationId, launcher: a.launcher })),
          flutter: kinds.flutter.map((f) => f.name), reactNative: kinds.reactNative.map((r) => r.name),
        },
      });
    }
    case '/api/android/sdk': {
      needPost();
      const b = await getBody();
      const p = typeof b.path === 'string' && b.path.trim() ? path.resolve(b.path.trim()) : null;
      if (p && !looksLikeSdk(p)) throw httpErr('That folder does not look like an Android SDK (no platform-tools / cmdline-tools / emulator)');
      saveSdkOverride(p);
      return send({ success: true });
    }
    case '/api/android/devices':
      return send({ success: true, devices: await listDevices(), avds: listAvds(), selected: getSelected() });
    case '/api/android/avds':
      return send({ success: true, avds: listAvds() });
    case '/api/android/select': {
      needPost();
      const b = await getBody();
      setSelected(typeof b.serial === 'string' ? b.serial : '');
      return send({ success: true });
    }
    case '/api/android/avd/images':
      return send({ success: true, images: listSystemImages(), devices: await listDeviceProfiles() });
    case '/api/android/avd/start': {
      needPost();
      const b = await getBody();
      await startAvd(String(b.name || ''), { coldBoot: b.coldBoot === true, wipeData: b.wipeData === true });
      return send({ success: true });
    }
    case '/api/android/avd/stop': {
      needPost();
      await stopEmulator(assertSerial((await getBody()).serial));
      return send({ success: true });
    }
    case '/api/android/avd/create': {
      needPost();
      const b = await getBody();
      await createAvd(String(b.name || ''), String(b.image || ''), b.device ? String(b.device) : undefined);
      return send({ success: true, avds: listAvds() });
    }
    case '/api/android/avd/delete': {
      needPost();
      await deleteAvd(String((await getBody()).name || ''));
      return send({ success: true, avds: listAvds() });
    }
    case '/api/android/connect': {
      needPost();
      const addr = String((await getBody()).address || '').trim();
      if (!ADDR_RE.test(addr)) throw httpErr('Use host:port (e.g. 192.168.1.20:5555)');
      const r = await adb(['connect', addr], { timeout: 15_000 });
      const msg = (r.out || r.err).trim();
      if (!r.ok || /failed|cannot|unable/i.test(msg)) throw httpErr(msg || 'Could not connect');
      return send({ success: true, message: msg });
    }
    case '/api/android/pair': {
      needPost();
      const b = await getBody();
      const addr = String(b.address || '').trim(), code = String(b.code || '').trim();
      if (!ADDR_RE.test(addr) || !/^\d{6}$/.test(code)) throw httpErr('Need host:port and the 6-digit pairing code');
      const r = await adb(['pair', addr, code], { timeout: 20_000 });
      const msg = (r.out || r.err).trim();
      if (!r.ok || !/success/i.test(msg)) throw httpErr(msg || 'Pairing failed');
      return send({ success: true, message: msg });
    }
    case '/api/android/packages': {
      const serial = assertSerial(q.get('serial'));
      const r = await adb(['-s', serial, 'shell', 'pm', 'list', 'packages', '-3'], { timeout: 10_000 });
      const packages = r.out.split(/\r?\n/).map((l) => l.replace(/^package:/, '').trim()).filter((p) => PKG_RE.test(p)).sort();
      return send({ success: r.ok, packages, error: r.ok ? undefined : r.err });
    }
    case '/api/android/install': {
      needPost();
      const b = await getBody();
      const serial = assertSerial(b.serial);
      const apk = assertReadable(String(b.file || ''));
      if (!/\.apk$/i.test(apk) || !fs.existsSync(apk)) throw httpErr('Not an .apk file');
      const r = await adb(['-s', serial, 'install', '-r', '-t', apk], { timeout: 180_000 });
      if (!r.ok || !/Success/i.test(r.out)) throw httpErr((r.out || r.err).trim().split(/\r?\n/).slice(-2).join(' ') || 'Install failed', 500);
      return send({ success: true });
    }
    case '/api/android/scrcpy': {
      needPost();
      const serial = assertSerial((await getBody()).serial);
      const bin = findAndroidTools().scrcpy;
      if (!bin) throw httpErr('scrcpy was not found on PATH', 404);
      const p = spawn(bin, ['-s', serial], { detached: true, stdio: 'ignore' });
      p.on('error', () => { });
      p.unref();
      return send({ success: true });
    }
    default:
      return false;
  }
}