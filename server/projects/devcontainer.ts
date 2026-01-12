import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { stripJsonc } from '../extensions/themeManager';
import { notice, logLine } from '../platform/crashLog';

interface Running { id: string; ws: string; folder: string; name: string }
const containers = new Map<string, Running>();
const building = new Set<string>();

const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const tag = (ws: string) => crypto.createHash('sha1').update(norm(ws)).digest('hex').slice(0, 12);
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function docker(args: string[], timeout = 120_000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) =>
    execFile('docker', args, { timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (e, so, se) => resolve({ ok: !e, out: String(so).trim(), err: String(se).trim() || (e ? e.message : '') })));
}

export function findDevContainerConfig(ws: string): string | null {
  for (const f of [path.join(ws, '.devcontainer', 'devcontainer.json'), path.join(ws, '.devcontainer.json')]) {
    if (fs.existsSync(f)) return f;
  }
  try {
    for (const d of fs.readdirSync(path.join(ws, '.devcontainer'), { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const f = path.join(ws, '.devcontainer', d.name, 'devcontainer.json');
      if (fs.existsSync(f)) return f;
    }
  } catch {}
  return null;
}

function readConfig(cfgPath: string): any {
  return JSON.parse(stripJsonc(fs.readFileSync(cfgPath, 'utf8')));
}
const folderOf = (cfg: any, ws: string) => {
  const base = path.basename(ws);
  return String(cfg.workspaceFolder || `/workspaces/${base}`).replace(/\$\{localWorkspaceFolderBasename\}/g, base);
};

async function runLifecycle(id: string, folder: string, cmd: unknown, label: string): Promise<void> {
  const asLine = (v: unknown): string => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => shq(String(x))).join(' ') : '');
  const lines = typeof cmd === 'string' || Array.isArray(cmd) ? [asLine(cmd)]
    : cmd && typeof cmd === 'object' ? Object.values(cmd as Record<string, unknown>).map(asLine) : [];
  for (const line of lines.filter(Boolean)) {
    notice('info', `Dev container: ${label}…`);
    const r = await docker(['exec', '-w', folder, id, 'sh', '-lc', line], 15 * 60_000);
    if (!r.ok) throw new Error(`${label} failed: ${r.err.split('\n').pop()}`);
  }
}

export async function upDevContainer(ws: string): Promise<void> {
  const k = norm(ws);
  if (building.has(k)) throw new Error('This dev container is already being prepared');
  const cfgPath = findDevContainerConfig(ws);
  if (!cfgPath) throw Object.assign(new Error('No .devcontainer/devcontainer.json found'), { status: 400 });
  building.add(k);
  try {
    if (!(await docker(['version', '--format', '{{.Server.Version}}'], 15_000)).ok) throw new Error('Docker is not installed or not running');
    const cfg = readConfig(cfgPath);
    if (cfg.dockerComposeFile) throw new Error('docker compose based dev containers are not supported yet (use "image" or "build.dockerfile")');
    if (cfg.features && Object.keys(cfg.features).length) notice('warn', 'Dev container features are not installed by JetIDE (ignored).');

    const absWs = path.resolve(ws);
    if (absWs.includes(',')) throw new Error('Workspace paths containing a comma cannot be mounted');
    const folder = folderOf(cfg, absWs);
    // lands in "--mount ...,target=<folder>": a comma/quote would let a repo inject mount keys such as ",source=/"
    if (!/^\/[^,"'\r\n\0]*$/.test(folder)) throw new Error('Invalid workspaceFolder in devcontainer.json (absolute path, no commas or quotes)');
    const name = String(cfg.name || path.basename(absWs));
    const label = `jetide.devcontainer=${tag(ws)}`;

    let id = (await docker(['ps', '-aq', '--filter', `label=${label}`])).out.split(/\s+/)[0] || '';
    let created = false;
    if (id) {
      const st = await docker(['start', id]);
      if (!st.ok) throw new Error(`Could not start the existing container: ${st.err}`);
    } else {
      let image = typeof cfg.image === 'string' ? cfg.image : '';
      const b = cfg.build || (cfg.dockerFile ? { dockerfile: cfg.dockerFile, context: cfg.context } : null);
      if (!image && b?.dockerfile) {
        const dir = path.dirname(cfgPath);
        const dockerfile = path.resolve(dir, String(b.dockerfile));
        const context = path.resolve(dir, String(b.context || '.'));
        const inWs = (p: string) => { const rel = path.relative(absWs, p); return !rel.startsWith('..') && !path.isAbsolute(rel); };
        if (!inWs(dockerfile) || !inWs(context)) throw new Error('build.dockerfile and build.context must be inside the workspace');
        image = `jetide-dc-${tag(ws)}`;
        const args = ['build', '-f', dockerfile, '-t', image];
        for (const [bk, bv] of Object.entries(b.args || {})) if (/^\w+$/.test(bk)) args.push('--build-arg', `${bk}=${bv}`);
        if (typeof b.target === 'string' && /^[\w.-]+$/.test(b.target)) args.push('--target', b.target);
        args.push(context);
        notice('info', 'Dev container: building image (first time can take several minutes)…');
        const r = await docker(args, 30 * 60_000);
        if (!r.ok) throw new Error(`docker build failed: ${r.err.split('\n').slice(-3).join(' | ')}`);
      }
      if (!image) throw new Error('devcontainer.json needs "image" or "build.dockerfile"');
      if (!/^[\w][\w.\-/:@]*$/.test(image)) throw new Error(`Invalid image name: ${image}`);

      const args = ['run', '-d', '--init', '--label', label,
        '--mount', `type=bind,source=${absWs},target=${folder}`, '-w', folder];
      for (const p of Array.isArray(cfg.forwardPorts) ? cfg.forwardPorts : []) {
        const m = /^(?:(\d{1,5}):)?(\d{1,5})$/.exec(String(p).replace(/^localhost:/, ''));
        if (m) args.push('-p', `127.0.0.1:${m[1] || m[2]}:${m[2]}`);
      }
      for (const [ek, ev] of Object.entries(cfg.containerEnv || {})) if (/^[A-Za-z_]\w*$/.test(ek)) args.push('-e', `${ek}=${ev}`);
      if (typeof cfg.containerUser === 'string' && /^[\w.-]+$/.test(cfg.containerUser)) args.push('--user', cfg.containerUser);
      // cfg.runArgs / cfg.mounts are deliberately ignored: a repository must not be able to widen the container's access to the host
      args.push(image, 'sleep', 'infinity');
      notice('info', 'Dev container: starting…');
      const run = await docker(args, 5 * 60_000);
      if (!run.ok) throw new Error(`docker run failed: ${run.err.split('\n').pop()}`);
      id = run.out.split('\n').pop() || '';
      created = true;
    }
    containers.set(k, { id, ws: absWs, folder, name });
    if (created) {
      await runLifecycle(id, folder, cfg.onCreateCommand, 'onCreateCommand');
      await runLifecycle(id, folder, cfg.postCreateCommand, 'postCreateCommand');
    }
    await runLifecycle(id, folder, cfg.postStartCommand, 'postStartCommand');
    notice('info', `Dev container ready: ${name}. Open a new terminal to work inside it.`);
  } catch (e) {
    logLine('error', 'dev container', e);
    throw e;
  } finally {
    building.delete(k);
  }
}

export async function downDevContainer(ws: string): Promise<void> {
  const k = norm(ws);
  const r = containers.get(k);
  const id = r?.id || (await docker(['ps', '-aq', '--filter', `label=jetide.devcontainer=${tag(ws)}`])).out.split(/\s+/)[0];
  containers.delete(k);
  if (id) await docker(['rm', '-f', id], 60_000);
}

export async function devContainerStatus(ws: string): Promise<{ available: boolean; running: boolean; building: boolean; name?: string; folder?: string }> {
  const cfgPath = findDevContainerConfig(ws);
  if (!cfgPath) return { available: false, running: false, building: false };
  const k = norm(ws);
  let r = containers.get(k);
  if (!r && !building.has(k)) {                       // re-attach to a container that outlived a backend restart
    const id = (await docker(['ps', '-q', '--filter', `label=jetide.devcontainer=${tag(ws)}`], 5000)).out.split(/\s+/)[0];
    if (id) {
      try {
        const cfg = readConfig(cfgPath);
        r = { id, ws: path.resolve(ws), folder: folderOf(cfg, path.resolve(ws)), name: String(cfg.name || path.basename(ws)) };
        containers.set(k, r);
      } catch {}
    }
  }
  return { available: true, running: !!r, building: building.has(k), name: r?.name, folder: r?.folder };
}

export function containerFor(p: string): Running | null {
  if (!p) return null;
  const n = norm(p);
  for (const r of containers.values()) {
    const w = norm(r.ws);
    if (n === w || n.startsWith(w + '/')) return r;
  }
  return null;
}

export function toContainerPath(r: Running, p: string): string {
  const rel = path.relative(r.ws, p).replace(/\\/g, '/');
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `${r.folder}/${rel}` : r.folder;
}

/** `docker exec` invocation that runs an sh command line in the container serving `p` (host paths in the command are translated). */
export function execInContainer(p: string, cwd: string, commandLine: string, env: Record<string, string> = {}): { file: string; args: string[]; containerId: string; runId: string } | null {
  const r = containerFor(p);
  if (!r) return null;
  const variants = [r.ws, r.ws.replace(/\\/g, '/')];
  let cmd = commandLine;
  for (const v of variants) cmd = cmd.split(v).join(r.folder);
  cmd = cmd.replace(new RegExp(escapeRe(r.folder) + '([^\\s"\']*)', 'g'), (_m, rest: string) => r.folder + rest.replace(/\\/g, '/'));
  const runId = crypto.randomUUID().slice(0, 8);
  const wrappedCmd = `echo $$ > /tmp/jetide_run_${runId}.pid 2>/dev/null; exec sh -c ${shq(cmd)}`;
  const args = ['exec', '-i', '-w', toContainerPath(r, cwd)];
  for (const [k, v] of Object.entries(env)) if (/^[A-Za-z_]\w*$/.test(k)) args.push('-e', `${k}=${v}`);
  args.push(r.id, 'sh', '-lc', wrappedCmd);
  return { file: 'docker', args, containerId: r.id, runId };
}

export function killContainerRun(containerId: string, runId: string): void {
  if (!containerId || !/^[\w-]{1,16}$/.test(runId) || !/^[\w-]{1,80}$/.test(containerId)) return;
  const killCmd = `if [ -f /tmp/jetide_run_${runId}.pid ]; then PID=$(cat /tmp/jetide_run_${runId}.pid); kill -TERM -$PID 2>/dev/null || kill -TERM $PID 2>/dev/null; sleep 0.2; kill -9 -$PID 2>/dev/null || kill -9 $PID 2>/dev/null; rm -f /tmp/jetide_run_${runId}.pid; fi`;
  execFile('docker', ['exec', containerId, 'sh', '-c', killCmd], { timeout: 5000, windowsHide: true }, () => {});
}

/** Interactive shell inside the container for a PTY terminal opened in `cwd`. */
export function devContainerShell(cwd: string): { file: string; args: string[] } | null {
  const r = containerFor(cwd);
  if (!r) return null;
  return {
    file: 'docker',
    args: ['exec', '-it', '-w', toContainerPath(r, cwd), r.id, 'sh', '-lc', 'command -v bash >/dev/null 2>&1 && exec bash -l || exec sh -l'],
  };
}
