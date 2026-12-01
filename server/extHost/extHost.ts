import { spawn } from 'child_process';
import type { ChildProcess } from 'child_process';
import { EventEmitter } from 'events';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as http from 'http';
import { stripJsonc } from '../extensions/themeManager';
import { seal as sealSecret, open as openSecret } from '../security/secrets';

const EXT_DIR = path.join(os.homedir(), '.jetide', 'extensions');
const DATA_DIR = path.join(os.homedir(), '.jetide', 'ext-data');
const SECRETS_DIR = path.join(os.homedir(), '.jetide', 'ext-secrets');
const TRUST_FILE = path.join(os.homedir(), '.jetide', 'ext-trust.json');
const ID_RE = /^(?![.-])(?!.*\.\.)[\w.-]{1,128}$/;
const MAX_HOSTS = 16;
const ENV_ALLOW = ['PATH', 'Path', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'LANG', 'LC_ALL'];

export const hostBus = new EventEmitter();
hostBus.setMaxListeners(200);
const lim = (s: unknown, n: number) => String(s ?? '').slice(0, n);
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const listExtIds = (): string[] => { try { return fs.readdirSync(EXT_DIR).filter((d) => ID_RE.test(d) && !d.startsWith('.')); } catch { return []; } };
const nlsOf = (dir: string): Record<string, string> => {
  try {
    const o = JSON.parse(stripJsonc(fs.readFileSync(path.join(dir, 'package.nls.json'), 'utf8')));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries<any>(o)) out[k] = typeof v === 'string' ? v : String(v?.message ?? '');
    return out;
  } catch { return {}; }
};
const tr = (n: Record<string, string>, v: unknown): string => { const s = typeof v === 'string' ? v : ''; const m = /^%(.+)%$/.exec(s); return m ? (n[m[1]] || s) : s; };
const inWorkspace = (p: string, ws: string): boolean => {
  const a = p.replace(/\\/g, '/').toLowerCase(), r = ws.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() + '/';
  return a.startsWith(r);
};

// ---------------------------------------------------------------- trust (bound to the exact package.json)
interface TrustRec { hash: string; allowSpawn: boolean; unrestricted?: boolean }
const readTrust = (): Record<string, TrustRec> => { try { return JSON.parse(fs.readFileSync(TRUST_FILE, 'utf8')); } catch { return {}; } };
const extPath = (id: string): string => {
  const root = path.resolve(EXT_DIR), d = path.resolve(root, id);
  if (!ID_RE.test(id) || path.dirname(d) !== root) throw new Error('Invalid extension id');
  return d;
};
const pkgCache = new Map<string, { sig: string; pkg: any; hash: string }>();
function pkgInfo(dir: string) {
  const f = path.join(dir, 'package.json');
  const st = fs.statSync(f);
  const sig = `${st.mtimeMs}:${st.size}`;
  const hit = pkgCache.get(f);
  if (hit && hit.sig === sig) return hit;
  const buf = fs.readFileSync(f);
  const v = { sig, pkg: JSON.parse(stripJsonc(buf.toString('utf8'))), hash: crypto.createHash('sha256').update(buf).digest('hex') };
  if (pkgCache.size > 200) pkgCache.clear();
  pkgCache.set(f, v);
  return v;
}
const pkgHash = (dir: string) => pkgInfo(dir).hash;
function writeTrust(t: Record<string, TrustRec>): void {
  fs.mkdirSync(path.dirname(TRUST_FILE), { recursive: true });
  const tmp = TRUST_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(t), { mode: 0o600 });
  fs.renameSync(tmp, TRUST_FILE);
}
function setTrust(id: string, patch: { allowSpawn?: boolean; unrestricted?: boolean }): void {
  const t = readTrust();
  const hash = pkgHash(extPath(id));
  const prev = t[id] && t[id].hash === hash ? t[id] : { hash, allowSpawn: false, unrestricted: false };   // an updated package starts from zero
  t[id] = {
    hash,
    allowSpawn: patch.allowSpawn ?? !!prev.allowSpawn,
    unrestricted: patch.unrestricted ?? !!prev.unrestricted,
  };
  writeTrust(t);
}
export function revokeTrust(id: string): void {
  extPath(id);                                                // validates the id
  const t = readTrust();
  delete t[id];
  writeTrust(t);
}
const readPkg = (dir: string): any => pkgInfo(dir).pkg;

// ---------------------------------------------------------------- hosts
interface Host {
  id: string; proc: ChildProcess; state: 'starting' | 'active' | 'dead'; ready: Promise<void>; stopping: boolean;
  calls: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>;
  seq: number; rateT: number; rateN: number; uiT: number; uiN: number; stderr: string;
  docs: boolean; ws: string;
}
const hosts = new Map<string, Host>();
const registry = new Map<string, any>();                     // provider registrations, replayed to windows that (re)connect
const crashes = new Map<string, number[]>();

function permFlags(): string[] {
  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj >= 24 || (maj === 23 && min >= 5) || (maj === 22 && min >= 13)) return ['--permission'];
  if (maj >= 20) return ['--experimental-permission'];
  return [];                                                  // too old: the trust prompt is the only protection
}
const allow = (p: string) => [p, p + path.sep + '*'];

function scrubbedEnv(id: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { JETIDE_EXT_ID: id };
  for (const k of ENV_ALLOW) if (process.env[k] !== undefined) env[k] = process.env[k];   // never tokens / API keys / JETIDE_*
  return env;
}

function callHost(h: Host, msg: Record<string, unknown>, timeout = 15_000): Promise<any> {
  return new Promise((resolve, reject) => {
    const rid = ++h.seq;
    const timer = setTimeout(() => { h.calls.delete(rid); reject(new Error('The extension did not answer in time')); }, timeout);
    h.calls.set(rid, { resolve, reject, timer });
    try { h.proc.send({ ...msg, rid }); } catch (e) { clearTimeout(timer); h.calls.delete(rid); reject(e as Error); }
  });
}

function onMessage(h: Host, m: any): void {
  const now = Date.now();
  if (now - h.rateT > 1000) { h.rateT = now; h.rateN = 0; }
  if (++h.rateN > 5000) { console.error(`[ext-host] ${h.id} flooded the backend: killed`); h.proc.kill(); return; }
  if (m?.t === 'log' && h.rateN > 300) return; // drop log spam when flooded
  if (!m || typeof m.t !== 'string') return;
  switch (m.t) {
    case 'result': {
      const c = h.calls.get(m.rid);
      if (!c) return;
      h.calls.delete(m.rid); clearTimeout(c.timer);
      if (m.ok) c.resolve(m.value);
      else c.reject(Object.assign(new Error(lim(m.error, 600)), { code: m.code ? lim(m.code, 40) : undefined }));
      return;
    }
    case 'log': hostBus.emit('event', { type: 'log', ext: h.id, level: lim(m.level, 8), text: lim(m.text, 4000) }); return;
    case 'ui': {
      if (now - h.uiT > 1000) { h.uiT = now; h.uiN = 0; }
      if (++h.uiN > 5) return;                                // no notification spam
      hostBus.emit('event', { type: 'message', ext: h.id, level: lim(m.level, 8), text: lim(m.text, 1000) });
      return;
    }
    case 'sub-docs':
      if (!h.docs) { h.docs = true; hostBus.emit('event', { type: 'docs-wanted', ext: h.id }); }
      return;
    case 'secret': {
      const rid = m.rid;
      const op = String(m.op || '');
      const key = typeof m.key === 'string' ? m.key.slice(0, 512) : '';
      const reply = (ok: boolean, value?: unknown, error?: string) => {
        try { if (h.proc.connected) h.proc.send({ t: 'secret-res', rid, ok, value, error }); } catch {}
      };
      if (!ID_RE.test(h.id) || !key) { reply(false, undefined, 'Invalid secret request'); return; }
      const f = path.join(SECRETS_DIR, `${h.id}.json`);
      const readAll = (): Record<string, string> => {
        try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { return {}; }
      };
      const writeAll = (o: Record<string, string>) => {
        fs.mkdirSync(SECRETS_DIR, { recursive: true, mode: 0o700 });
        const tmp = `${f}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmp, JSON.stringify(o), { mode: 0o600 });
        fs.renameSync(tmp, f);
      };
      try {
        if (op === 'get') {
          const raw = readAll()[key];
          reply(true, typeof raw === 'string' ? openSecret(raw) : undefined);
        } else if (op === 'store') {
          const o = readAll();
          o[key] = sealSecret(String(m.value ?? ''));
          writeAll(o);
          reply(true, true);
        } else if (op === 'delete') {
          const o = readAll();
          delete o[key];
          writeAll(o);
          reply(true, true);
        } else {
          reply(false, undefined, 'Unsupported secret op');
        }
      } catch (e: any) {
        reply(false, undefined, e?.message || 'Secret operation failed');
      }
      return;
    }
    case 'diagnostics': {
      for (const e of arr(m.batch).slice(0, 200)) {
        if (typeof e?.uri !== 'string') continue;
        hostBus.emit('event', {
          type: 'diagnostics', ext: h.id, collection: lim(e.collection, 60), uri: lim(e.uri, 2000),
          items: arr(e.items).slice(0, 500).map((d: any) => ({
            sl: d?.sl | 0, sc: d?.sc | 0, el: d?.el | 0, ec: d?.ec | 0, message: lim(d?.message, 2000), severity: d?.severity | 0,
            source: d?.source ? lim(d.source, 80) : undefined, code: d?.code !== undefined && d?.code !== null ? lim(d.code, 80) : undefined,
          })),
        });
      }
      return;
    }
    case 'webview-html': {
      if (typeof m.viewId !== 'string' || typeof m.html !== 'string' || m.html.length > 2_000_000) return;
      hostBus.emit('event', { type: 'webview-html', ext: h.id, viewId: m.viewId.slice(0, 100), html: m.html });
      return;
    }
    case 'webview-post': {
      if (typeof m.viewId !== 'string') return;
      let s = ''; try { s = JSON.stringify(m.message ?? null); } catch { return; }
      if (s.length > 1_000_000) return;
      hostBus.emit('event', { type: 'webview-post', ext: h.id, viewId: m.viewId.slice(0, 100), message: m.message ?? null });
      return;
    }
    case 'register': {
      if (!['completion', 'hover', 'definition', 'webview'].includes(m.kind) || typeof m.id !== 'string' || m.id.length > 100) return;
      const ev = {
        type: 'register', ext: h.id, kind: m.kind, providerId: m.id,
        languages: arr(m.languages).filter((x) => typeof x === 'string').slice(0, 20).map((x: string) => x.slice(0, 40)),
        triggerCharacters: arr(m.triggerCharacters).filter((x) => typeof x === 'string' && x.length === 1).slice(0, 20),
      };
      registry.set(`${h.id}:${m.id}`, ev);
      hostBus.emit('event', ev);
      return;
    }
    case 'unregister': {
      if (registry.delete(`${h.id}:${m.id}`)) hostBus.emit('event', { type: 'unregister', ext: h.id, providerId: String(m.id).slice(0, 100) });
      return;
    }
  }
}

function onExit(h: Host, code: number | null): void {
  h.state = 'dead';
  for (const c of h.calls.values()) { clearTimeout(c.timer); c.reject(new Error('The extension host exited')); }
  h.calls.clear();
  if (hosts.get(h.id) === h) hosts.delete(h.id);
  for (const k of [...registry.keys()]) if (k.startsWith(h.id + ':')) registry.delete(k);
  hostBus.emit('event', { type: 'host-exit', ext: h.id, crashed: !h.stopping && code !== 0 });
  if (!h.stopping && code !== 0) {
    console.warn(`[ext-host] ${h.id} stopped unexpectedly (code ${code})`);
    const l = (crashes.get(h.id) ?? []).filter((t) => Date.now() - t < 60_000); l.push(Date.now()); crashes.set(h.id, l);
    hostBus.emit('event', { type: 'log', ext: h.id, level: 'error', text: `exited with code ${code}. ${lim(h.stderr, 500)}` });
  }
}

export async function startHost(id: string, workspace: string, settings: Record<string, unknown>): Promise<Host> {
  const running = hosts.get(id);
  if (running && running.state !== 'dead') { await running.ready; return running; }
  const dir = extPath(id);
  const pkg = readPkg(dir);
  if (typeof pkg.main !== 'string') throw new Error('This extension has no Node entry point ("main")');
  const trust = readTrust()[id];
  if (!trust || trust.hash !== pkgHash(dir)) throw Object.assign(new Error(`${id} has not been approved`), { code: 'UNTRUSTED' });
  if (hosts.size >= MAX_HOSTS) throw new Error('Too many running extensions');
  if ((crashes.get(id) ?? []).filter((t) => Date.now() - t < 60_000).length >= 3) throw new Error(`${id} keeps crashing: not restarted`);

  const hostFile = path.join(path.dirname(path.resolve(process.argv[1] || '')), 'extHost.cjs');
  if (!fs.existsSync(hostFile)) throw new Error('extHost.cjs is missing next to the server bundle (see build step)');
  const data = path.join(DATA_DIR, id);
  fs.mkdirSync(data, { recursive: true });

  // "unrestricted" = the user explicitly accepted that this extension may touch any file their account can.
  // The trust prompt stays the real boundary; the permission model was only ever a seat belt.
  const flags = trust.unrestricted ? [] : permFlags();
  if (flags.length) {
    for (const p of [dir, data, workspace]) flags.push(...allow(p).map((x) => `--allow-fs-read=${x}`));
    flags.push(`--allow-fs-read=${hostFile}`);
    for (const p of [data, workspace]) flags.push(...allow(p).map((x) => `--allow-fs-write=${x}`));
    if (trust.allowSpawn) flags.push('--allow-child-process');
  }
  const heapMb = Number(process.env.JETIDE_EXT_HEAP_MB) || 512;
  const proc = spawn(process.execPath, [`--max-old-space-size=${heapMb}`, ...flags, hostFile], {
    cwd: dir, env: scrubbedEnv(id), stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
  });
  const h: Host = { id, proc, state: 'starting', ready: Promise.resolve(), stopping: false, calls: new Map(), seq: 0, rateT: 0, rateN: 0, uiT: 0, uiN: 0, stderr: '', docs: false, ws: workspace };
  hosts.set(id, h);
  proc.stderr?.on('data', (b: Buffer) => { if (h.stderr.length < 2000) h.stderr += b.toString('utf8'); });
  proc.on('message', (m) => onMessage(h, m));
  proc.on('exit', (code) => onExit(h, code));
  proc.on('error', () => { try { proc.kill(); } catch {} });
  h.ready = callHost(h, {
    t: 'activate', id, extPath: dir, main: pkg.main, workspace, storage: data,
    settings: JSON.parse(JSON.stringify(settings)),
    pkg: { name: pkg.name, version: pkg.version, publisher: pkg.publisher, displayName: pkg.displayName },
  }, 30_000).then(() => { h.state = 'active'; }, (e) => { try { proc.kill(); } catch {} throw e; });
  await h.ready;
  return h;
}

export async function stopHost(id: string): Promise<void> {
  const h = hosts.get(id);
  if (!h || h.state === 'dead') return;
  h.stopping = true;
  const done = new Promise<void>((r) => h.proc.once('exit', () => r()));
  try { h.proc.send({ t: 'shutdown' }); } catch {}
  const kill = setTimeout(() => { try { h.proc.kill('SIGKILL'); } catch {} }, 3000);
  await Promise.race([done, new Promise<void>((r) => setTimeout(r, 4000))]);
  clearTimeout(kill);
}
export const stopAllHosts = () => Promise.all([...hosts.keys()].map(stopHost));   // call from the backend's 'shutdown' handler

// ---------------------------------------------------------------- activation events
function activationEvents(pkg: any): string[] {
  const ev = arr(pkg.activationEvents).map(String);
  const c = pkg.contributes ?? {};                           // VS Code >= 1.74 derives these implicitly
  for (const x of arr(c.commands)) if (x?.command) ev.push(`onCommand:${x.command}`);
  for (const x of arr(c.languages)) if (x?.id) ev.push(`onLanguage:${x.id}`);
  for (const list of Object.values<any>(c.views ?? {})) for (const v of arr(list)) if (v?.id) ev.push(`onView:${v.id}`);
  return ev;
}

export async function activateByEvent(event: string, workspace: string, settings: Record<string, unknown>) {
  const started: string[] = [], failed: Array<{ id: string; error: string; code?: string }> = [];
  const needsTrust: Array<{ id: string; displayName: string; version: string; publisher: string }> = [];
  let ids: string[] = [];
  try { ids = fs.readdirSync(EXT_DIR).filter((d) => ID_RE.test(d) && !d.startsWith('.')); } catch {}
  const startup = event === '*';
  await Promise.all(ids.map(async (id) => {
    try {
      const dir = extPath(id), pkg = readPkg(dir);
      if (typeof pkg.main !== 'string') return;
      const ev = activationEvents(pkg);
      if (!(startup ? ev.includes('*') || ev.includes('onStartupFinished') : ev.includes(event))) return;
      if (hosts.get(id)?.state === 'active') return;
      const t = readTrust()[id];
      if (!t || t.hash !== pkgHash(dir)) { needsTrust.push({ id, displayName: String(pkg.displayName || pkg.name || id).slice(0, 80), version: String(pkg.version || ''), publisher: String(pkg.publisher || '') }); return; }
      await startHost(id, workspace, settings);
      started.push(id);
    } catch (e: any) { failed.push({ id, error: lim(e?.message, 600), code: e?.code ? lim(e.code, 40) : undefined }); }
  }));
  return { started, needsTrust, failed };
}

// ---------------------------------------------------------------- HTTP
export async function handleHostRequest(
  pathname: string, getBody: () => Promise<any>, res: http.ServerResponse,
  ctx?: { trust: (p: unknown, what: string) => string }
): Promise<boolean> {
  const json = (o: object, status = 200): boolean => { res.writeHead(status); res.end(JSON.stringify(o)); return true; };
  try {
    const route = pathname.slice('/api/ext/host/'.length);
    if (route === 'events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
      const on = (ev: object) => { try { res.write(`data: ${JSON.stringify(ev)}\n\n`); } catch {} };
      hostBus.on('event', on);
      for (const ev of registry.values()) on(ev);            // a reloaded window gets the live registrations back
      const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20_000);
      res.on('close', () => { hostBus.off('event', on); clearInterval(ping); });
      return true;
    }
    if (route === 'status') {
      const t = readTrust();
      return json({ success: true, hosts: [...hosts.values()].map((h) => ({ id: h.id, state: h.state, allowSpawn: !!t[h.id]?.allowSpawn })) });
    }
    const b = await getBody();
    if (route === 'activate') {
      if (!ctx) throw new Error('Server wiring: pass ctx to handleExtRequest');
      const ws = ctx.trust(b.workspace, 'run extensions in');              // grants fs permissions: must be a user-approved folder
      const settings = b.settings && typeof b.settings === 'object' ? b.settings : {};
      if (JSON.stringify(settings).length > 100_000) throw new Error('settings too large');
      return json({ success: true, ...(await activateByEvent(lim(b.event, 120), ws, settings)) });
    }
    if (route === 'trust') {
      const id = String(b.id);
      if (b.revoke) revokeTrust(id);
      else setTrust(id, {
        ...(typeof b.allowSpawn === 'boolean' ? { allowSpawn: b.allowSpawn } : {}),
        ...(typeof b.unrestricted === 'boolean' ? { unrestricted: b.unrestricted } : {}),
      });
      await stopHost(id);                                       // flags (--allow-child-process) are fixed at spawn time
      return json({ success: true });
    }
    if (route === 'info') {
      const id = String(b.id), dir = extPath(id);
      let hasMain = false, trusted = false;
      try { hasMain = typeof readPkg(dir).main === 'string'; } catch {}
      const t = readTrust()[id];
      try { trusted = !!t && t.hash === pkgHash(dir); } catch {}
      return json({ success: true, hasMain, trusted, allowSpawn: !!t?.allowSpawn && trusted, unrestricted: !!t?.unrestricted && trusted, running: hosts.get(id)?.state === 'active' });
    }
    if (route === 'commands') {
      const out: Array<{ ext: string; command: string; title: string; category?: string }> = [];
      for (const id of listExtIds()) {
        try {
          const dir = extPath(id), pkg = readPkg(dir);
          if (typeof pkg.main !== 'string') continue;
          const n = nlsOf(dir);
          for (const c of arr(pkg.contributes?.commands).slice(0, 200)) {
            if (typeof c?.command !== 'string' || !c.title) continue;
            out.push({ ext: id, command: lim(c.command, 200), title: lim(tr(n, c.title), 120), category: c.category ? lim(tr(n, c.category), 60) : undefined });
          }
        } catch {}
      }
      return json({ success: true, commands: out.slice(0, 1000) });
    }
    if (route === 'doc') {                                      // editor text goes ONLY to hosts that asked, for files inside THEIR workspace
      if (!['open', 'change', 'save', 'close'].includes(b.event)) return json({ success: false, error: 'Bad event' }, 400);
      const uri = lim(b.uri, 2000), text = b.event === 'close' ? '' : String(b.text ?? '');
      if (text.length > 1_000_000) return json({ success: true, sent: 0 });
      const msg = { t: 'doc', event: b.event, uri, languageId: lim(b.languageId, 40), text, version: b.version | 0 };
      let sent = 0;
      for (const h of hosts.values()) if (h.state === 'active' && h.docs && inWorkspace(uri, h.ws)) { try { h.proc.send(msg); sent++; } catch {} }
      return json({ success: true, sent });
    }
    if (route === 'stop') { await stopHost(String(b.id)); return json({ success: true }); }
    const h = hosts.get(String(b.ext));
    if (!h || h.state !== 'active') return json({ success: false, error: 'Extension is not running' }, 409);
    if (route === 'provide') {
      const text = String(b.text ?? '');
      if (text.length > 1_000_000) return json({ success: false, error: 'Document too large' }, 413);
      if (!Number.isInteger(b.line) || !Number.isInteger(b.character) || !['completion', 'hover', 'definition'].includes(b.kind)) return json({ success: false, error: 'Bad request' }, 400);
      const value = await callHost(h, { t: 'provide', providerId: lim(b.providerId, 64), uri: lim(b.uri, 2000), languageId: lim(b.languageId, 40), text, line: b.line, character: b.character, triggerCharacter: b.triggerCharacter ? lim(b.triggerCharacter, 1) : undefined }, 8000);
      return json({ success: true, value });
    }
    if (route === 'webview-open') return json({ success: true, value: await callHost(h, { t: 'webview-open', viewId: lim(b.viewId, 100) }, 20_000) });
    if (route === 'webview-close') return json({ success: true, value: await callHost(h, { t: 'webview-close', viewId: lim(b.viewId, 100) }, 5000) });
    if (route === 'webview-message') {
      let s = ''; try { s = JSON.stringify(b.message ?? null); } catch { return json({ success: false, error: 'Bad message' }, 400); }
      if (s.length > 1_000_000) return json({ success: false, error: 'Message too large' }, 413);
      h.proc.send({ t: 'webview-msg', viewId: lim(b.viewId, 100), message: b.message ?? null });   // fire and forget
      return json({ success: true });
    }
    if (route === 'command') {
      const value = await callHost(h, { t: 'command', command: lim(b.command, 200), args: arr(b.args).slice(0, 10) }, 30_000);
      return json({ success: true, value });
    }
    return json({ success: false, error: 'Unknown route' }, 404);
  } catch (e: any) {
    if (res.headersSent) { try { res.end(); } catch {} return true; }
    return json({ success: false, error: e?.message ?? String(e), code: e?.code }, e?.code === 'UNTRUSTED' ? 403 : 500);
  }
}
