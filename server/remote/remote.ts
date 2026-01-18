import { spawn, ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { notice, logLine } from '../platform/crashLog';

const HOST_RE = /^(?!-)[A-Za-z0-9_.@:-]{1,200}$/;   // never starts with "-": no ssh option injection
const DIR_RE = /^[\w./~-]{1,200}$/;
const DEFAULT_DIR = '~/.jetide/server';

const sessions = new Map<number, ChildProcess>();
const closing = new Set<number>();
let connecting = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function parseRemoteTarget(host: unknown, dir?: unknown): { host: string; dir: string } {
  const h = String(host ?? '').trim();
  const d = String(dir ?? '').trim() || DEFAULT_DIR;
  const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
  if (!process.send) throw bad('Remote windows are only available in the desktop app');
  if (!HOST_RE.test(h)) throw bad('Invalid SSH host (use user@host or a Host from ~/.ssh/config)');
  if (!DIR_RE.test(d) || d.includes('..')) throw bad('Invalid remote folder');
  return { host: h, dir: d };
}

const quoteDir = (d: string) => (d === '~' ? '"$HOME"' : d.startsWith('~/') ? `"$HOME/${d.slice(2)}"` : `"${d}"`);
const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15'];

function exec(cmd: string, args: string[], o: { stdinFile?: string; timeoutMs?: number } = {}): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    let p: ChildProcess;
    try { p = spawn(cmd, args, { windowsHide: true, stdio: [o.stdinFile ? 'pipe' : 'ignore', 'pipe', 'pipe'] }); }
    catch (e: any) { resolve({ ok: false, out: '', err: e.message }); return; }
    let out = '', err = '';
    p.stdout!.on('data', (d) => { out = (out + d).slice(-200_000); });
    p.stderr!.on('data', (d) => { err = (err + d).slice(-200_000); });
    const t = setTimeout(() => { try { p.kill(); } catch {} }, o.timeoutMs ?? 60_000);
    p.on('error', (e) => { clearTimeout(t); resolve({ ok: false, out, err: err + e.message }); });
    p.on('close', (code) => { clearTimeout(t); resolve({ ok: code === 0, out, err }); });
    if (o.stdinFile) {
      p.stdin!.on('error', () => {});
      fs.createReadStream(o.stdinFile).on('error', () => {}).pipe(p.stdin!);
    }
  });
}
const ssh = (host: string, remote: string, o?: { stdinFile?: string; timeoutMs?: number }) => exec('ssh', [...SSH_OPTS, '--', host, remote], o);

function copyTree(from: string, to: string): void {          // plain fs calls only: they also read from inside app.asar
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    if (e.name.endsWith('.map')) continue;
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if (e.isDirectory()) copyTree(s, d); else if (e.isFile()) fs.writeFileSync(d, fs.readFileSync(s));
  }
}

function appPaths() {
  const serverDir = path.dirname(fileURLToPath(import.meta.url));
  const root = path.resolve(serverDir, '..');
  const entryName = ['index.mjs', 'index.js'].find((f) => fs.existsSync(path.join(serverDir, f)));
  const staticDir = process.env.JETIDE_STATIC_DIR || path.join(root, 'dist');
  if (!entryName || !fs.existsSync(path.join(staticDir, 'index.html')) || !fs.existsSync(path.join(root, 'package.json'))) {
    throw new Error('Remote needs a built app (npm run build) - dist/ and dist-server/ were not found');
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const stamp = `${pkg.version}-${Math.floor(fs.statSync(path.join(serverDir, entryName)).mtimeMs)}`;
  return { serverDir, root, staticDir, entryName, stamp };
}

const freeLocalPort = () => new Promise<number>((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
});

const healthy = (port: number) => new Promise<boolean>((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 1500 }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on('error', () => resolve(false));
  req.on('timeout', () => { req.destroy(); resolve(false); });
});

async function installServer(host: string, dir: string, app: ReturnType<typeof appPaths>, say: (m: string) => void): Promise<void> {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'jetide-remote-'));
  const archive = `${stage}.tgz`;
  try {
    say('packing the server…');
    copyTree(app.staticDir, path.join(stage, 'dist'));
    copyTree(app.serverDir, path.join(stage, 'dist-server'));
    fs.writeFileSync(path.join(stage, 'package.json'), fs.readFileSync(path.join(app.root, 'package.json')));
    const tar = await exec('tar', ['-czf', archive, '-C', stage, '.'], { timeoutMs: 120_000 });
    if (!tar.ok) throw new Error(`tar failed: ${tar.err.trim().split('\n').pop()}`);
    say('uploading…');
    const d = quoteDir(dir);
    const up = await ssh(host, `rm -rf ${d}/dist ${d}/dist-server && mkdir -p ${d} && tar -xzf - -C ${d}`, { stdinFile: archive, timeoutMs: 600_000 });
    if (!up.ok) throw new Error(`upload failed: ${up.err.trim().split('\n').pop()}`);
    say('installing dependencies (the first time can take a few minutes)…');
    const npm = await ssh(host, `cd ${d} && npm install --omit=dev --no-audit --no-fund --loglevel=error`, { timeoutMs: 15 * 60_000 });
    if (!npm.ok) throw new Error(`npm install failed: ${npm.err.trim().split('\n').pop()}`);
    await ssh(host, `printf %s ${sh(app.stamp)} > ${d}/.jetide-stamp`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });
  }
}

export async function connectSsh(t: { host: string; dir: string }): Promise<void> {
  if (connecting) throw new Error('Another remote connection is still being set up');
  connecting = true;
  const { host, dir } = t;
  const say = (m: string) => notice('info', `SSH ${host}: ${m}`);
  try {
    const app = appPaths();
    say('connecting…');
    const node = await ssh(host, 'node -v');
    if (!node.ok) throw new Error(`cannot reach the host or Node.js is missing (${node.err.trim().split('\n').pop() || 'no output'})`);
    if ((parseInt(/v(\d+)/.exec(node.out)?.[1] ?? '0', 10)) < 20) throw new Error(`Node.js 20+ is required on the host (found ${node.out.trim()})`);

    const have = await ssh(host, `cat ${quoteDir(dir)}/.jetide-stamp 2>/dev/null; true`);
    if (have.out.trim() !== app.stamp) await installServer(host, dir, app, say);

    const port = await freeLocalPort();            // same number locally and remotely: the remote API allow-list needs it
    const token = crypto.randomBytes(32).toString('hex');
    const script = `cd ${quoteDir(dir)} && read -r JETIDE_TOKEN && export JETIDE_TOKEN JETIDE_PORT=${port} JETIDE_ALLOWED_PORTS=${port} JETIDE_SERVE_UI=1 JETIDE_STRICT_TOKEN=1 JETIDE_EXIT_ON_STDIN_CLOSE=1 JETIDE_STATIC_DIR="$PWD/dist" && exec node dist-server/${app.entryName}`;
    say('starting the remote backend…');
    const p = spawn('ssh', [...SSH_OPTS, '-o', 'ExitOnForwardFailure=yes', '-L', `127.0.0.1:${port}:127.0.0.1:${port}`, '--', host, `sh -c ${sh(script)}`],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let log = '';
    let exited: number | null | undefined;
    const keep = (d: Buffer) => { log = (log + d).slice(-4000); };
    p.stdout!.on('data', keep); p.stderr!.on('data', keep);
    p.stdin!.on('error', () => {});
    p.stdin!.write(token + '\n');                   // the token never appears in a command line (ps) on either machine
    p.on('exit', (c) => { exited = c; });

    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline && exited === undefined && !(await healthy(port))) await sleep(400);
    if (exited !== undefined || !(await healthy(port))) {
      try { p.kill(); } catch {}
      throw new Error(`the remote backend did not start: ${log.trim().split('\n').slice(-3).join(' | ') || 'no output'}`);
    }
    sessions.set(port, p);
    p.on('exit', () => {
      sessions.delete(port);
      if (closing.delete(port)) return;
      notice('error', `SSH connection to ${host} closed`);
      logLine('warn', `[remote] ${host} closed: ${log.trim()}`);
    });
    process.send?.({ type: 'open-remote', url: `http://127.0.0.1:${port}`, token, label: host, port });
    say('connected');
  } finally {
    connecting = false;
  }
}

export function closeRemote(port: number): void {
  const p = sessions.get(port);
  if (!p) return;
  closing.add(port);
  sessions.delete(port);
  try { p.kill(); } catch {}
}

process.on('exit', () => { for (const p of sessions.values()) { try { p.kill(); } catch {} } });
