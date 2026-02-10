import * as path from 'path';
import type { RouteContext } from './routeContext';
import { windowWs, registerWindow } from '../core/state';
import {
  assertTrusted,
  assertWritable,
  dcTrusted,
  dcTrust,
  devContainerFingerprint,
} from '../core/security';
import { SESSION_TOKEN } from '../security/auth';
import { applyStoreChanges, getStoreValues, getStoreStamps } from '../platform/settingsStore';
import { saveJournal, listJournal, clearJournal } from '../fs/recovery';
import { pruneServersOutside } from '../lsp/lspManager';
import { logLine, notice } from '../platform/crashLog';
import { connectSsh, parseRemoteTarget } from '../remote/remote';
import { upDevContainer, downDevContainer, devContainerStatus } from '../projects/devcontainer';
import { handleEnvAndThemeRoutes } from './system/envSettingsRoutes';
import { handleRunAndProjectRoutes } from './system/runAndProjectRoutes';

export async function handleSystemRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, url, pathname, getBody } = ctx;

  if (pathname === '/api/health') {
    res.writeHead(200);
    res.end('{"success":true}');
    return true;
  }

  if (pathname === '/api/session') {
    const b = req.method === 'POST' ? await getBody() : {};
    const wId = String(b.windowId || req.headers['x-jetide-window'] || '');
    const ws = typeof b.workspace === 'string' ? b.workspace : (url.searchParams.get('workspace') || '');
    if (wId) {
      const prev = windowWs.get(wId)?.ws;
      registerWindow(wId, ws);
      const next = ws ? path.resolve(ws) : '';
      // this window moved to another project: stop the servers (and drop the diagnostics) of the one it left
      if (prev !== undefined && prev !== next) pruneServersOutside(next);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, token: SESSION_TOKEN }));
    return true;
  }

  if (pathname === '/api/store') {
    if (req.method === 'POST') {
      const b = await getBody();
      await applyStoreChanges(b.set, b.remove, b.times);
      res.writeHead(200); res.end('{"success":true}');
    } else {
      res.writeHead(200); res.end(JSON.stringify({ success: true, values: getStoreValues(), stamps: getStoreStamps() }));
    }
    return true;
  }

  if (pathname === '/api/recovery/save') {
    const b = await getBody();
    const ws = assertTrusted(b.workspace, 'keep recovery data for');
    const incoming: any[] = Array.isArray(b.files) ? b.files : [];
    const files = incoming
      .filter((f) => typeof f?.path === 'string' && typeof f?.content === 'string')
      .filter((f) => { try { assertWritable(f.path); return true; } catch { return false; } });
    if (incoming.length && !files.length) { res.writeHead(200); res.end('{"success":false}'); return true; }   // a rejected batch must never wipe the journal
    await saveJournal(ws, files);
    res.writeHead(200); res.end('{"success":true}');
    return true;
  }
  if (pathname === '/api/recovery/list') {
    const ws = assertTrusted(url.searchParams.get('path'), 'read recovery data for');
    res.writeHead(200); res.end(JSON.stringify({ success: true, items: await listJournal(ws) }));
    return true;
  }
  if (pathname === '/api/recovery/clear') {
    const b = await getBody();
    await clearJournal(assertTrusted(b.workspace, 'clear recovery data for'));
    res.writeHead(200); res.end('{"success":true}');
    return true;
  }

  // renderer errors end up in the same log file as backend crashes
  if (pathname === '/api/log') {
    const b = await getBody();
    logLine(b.level === 'warn' ? 'warn' : 'error', `[renderer] ${String(b.message).slice(0, 500).replace(/[\r\n]+/g, ' ')}`, b.stack ? String(b.stack).slice(0, 4000) : undefined);
    res.writeHead(200); res.end('{"success":true}');
    return true;
  }

  // Remote window over SSH (desktop app only): returns at once, progress arrives as notices, the window opens when ready
  if (pathname === '/api/remote/connect') {
    const b = await getBody();
    const target = parseRemoteTarget(b.host, b.dir);          // throws 400 on a bad host / folder / non-desktop
    void connectSsh(target).catch((e) => notice('error', `SSH ${target.host}: ${e?.message || e}`));
    res.writeHead(200);
    res.end('{"success":true,"started":true}');
    return true;
  }

  // Dev containers: up returns at once, progress arrives as notices, the UI polls /status
  if (pathname === '/api/devcontainer/status') {
    const ws = assertTrusted(url.searchParams.get('path'), 'inspect the dev container of');
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, ...(await devContainerStatus(ws)) }));
    return true;
  }
  if (pathname === '/api/devcontainer/up') {
    const b = await getBody();
    const ws = assertTrusted(b.workspace, 'start a dev container for');
    const fp = devContainerFingerprint(ws);
    if (!fp) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'No .devcontainer/devcontainer.json found' })); return true; }
    if (!dcTrusted().has(fp.hash)) {
      if (b.trust !== true) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, needsTrust: true, commands: fp.commands, error: 'This repository runs commands inside the container. Confirm to trust this dev container configuration.' }));
        return true;
      }
      dcTrust(fp.hash);
    }
    void upDevContainer(ws).catch((e) => notice('error', `Dev container: ${e?.message || e}`));
    res.writeHead(200);
    res.end('{"success":true,"started":true}');
    return true;
  }
  if (pathname === '/api/devcontainer/down') {
    const b = await getBody();
    await downDevContainer(assertTrusted(b.workspace, 'stop the dev container of'));
    res.writeHead(200);
    res.end('{"success":true}');
    return true;
  }

  if (await handleEnvAndThemeRoutes(ctx)) return true;
  if (await handleRunAndProjectRoutes(ctx)) return true;

  return false;
}
