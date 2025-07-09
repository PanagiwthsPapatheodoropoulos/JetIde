import * as os from 'os';
import { directQuery, closeDbPools, isConnectionFailure } from './dbDrivers';
import { exec } from './common';
import {
  BAD_LOGIN,
  CONTAINER_RE,
  SECRET_FILE_VARS,
  credsFromEnv,
  dbCache,
  dbEngineOf,
  dbNameOf,
  inspectCache,
  parseCsv,
  rowCap,
  tabular,
  type ContainerInfo,
  type DbResult,
  type DockerPs,
} from './dbState';

// ============================ Docker containers ============================
// ONE `docker inspect` gives engine, the credentials the container was REALLY created with (compose / .env / env_file already
// resolved), the published host port and the running state. Credentials never leave the server.
let dockerLocalCache: { t: number; v: boolean } | null = null;
let dockerSnapshot: { t: number; list: DockerPs[] } | null = null;
const goodLogin = new Map<string, string>();   // container -> user that worked last time

/** Published ports are only reachable on 127.0.0.1 when the Docker daemon runs on THIS machine (not ssh:// or a remote tcp:// context). */
export async function dockerIsLocal(): Promise<boolean> {
  if (dockerLocalCache && Date.now() - dockerLocalCache.t < 60_000) return dockerLocalCache.v;
  let host = (process.env.DOCKER_HOST || '').trim();
  if (!host) {
    const r = await exec('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], os.tmpdir(), 4000);
    host = r.ok ? r.out.trim() : '';
  }
  const v = !host || /^(unix|npipe|fd):/i.test(host) || /^tcp:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(host);
  dockerLocalCache = { t: Date.now(), v };
  return v;
}

/** Keeps the last good answer for a minute when the daemon is busy, so a slow `docker ps` never makes connections vanish from the UI. */
export async function listDockerContainers(): Promise<DockerPs[]> {
  const r = await exec('docker', ['ps', '-a', '--format', '{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Ports}}\t{{.Labels}}\t{{.Status}}'], os.tmpdir(), 6000);
  if (!r.ok) return dockerSnapshot && Date.now() - dockerSnapshot.t < 60_000 ? dockerSnapshot.list : [];
  const list: DockerPs[] = [];
  for (const line of r.out.split(/\r?\n/)) {
    const p = line.split('\t');
    if (p.length < 3 || !p[0].trim()) continue;
    const status = p[5]?.trim() || '';
    list.push({ id: p[0].trim(), name: (p[1]?.split(',')[0] || p[0]).trim().replace(/^\//, ''), image: p[2].trim(), ports: p[3]?.trim() || '', labels: p[4]?.trim() || '', status, running: /^Up\b/i.test(status) });
  }
  dockerSnapshot = { t: Date.now(), list };
  return list;
}

export async function inspectContainer(container: string): Promise<ContainerInfo | null> {
  const hit = inspectCache.get(container);
  if (hit && Date.now() - hit.t < 10_000) return hit.v;
  const r = await exec('docker', ['inspect', '--type', 'container', '--format', '{{json .}}', container], os.tmpdir(), 6000);
  if (!r.ok || !r.out.trim()) return null;
  let j: any;
  try { j = JSON.parse(r.out); } catch { return null; }
  const env: Record<string, string> = {};
  for (const line of (j.Config?.Env ?? []) as string[]) {
    const eq = line.indexOf('=');
    if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  if (j.State?.Running) {
    // Docker secrets: POSTGRES_PASSWORD_FILE=/run/secrets/db_password etc. The value only ever lives in server memory.
    await Promise.all(SECRET_FILE_VARS.map(async (k) => {
      const f = env[`${k}_FILE`];
      if (env[k] || !f || !/^\/[\w./-]{1,200}$/.test(f)) return;
      const r = await exec('docker', ['exec', container, 'cat', f], os.tmpdir(), 4000);
      if (r.ok) env[k] = r.out.replace(/[\r\n]+$/, '');
    }));
  }
  const image = String(j.Config?.Image ?? '');
  const engine = dbEngineOf(image, '', env);
  const ports = (j.NetworkSettings?.Ports ?? {}) as Record<string, Array<{ HostIp?: string; HostPort?: string }> | null>;
  const b = engine ? ports[engine === 'mysql' ? '3306/tcp' : '5432/tcp']?.[0] : undefined;      // e.g. 0.0.0.0:5433->5432/tcp
  const port = Number(b?.HostPort);
  const host = !b?.HostIp || b.HostIp === '0.0.0.0' || b.HostIp === '::' ? '127.0.0.1' : b.HostIp;
  const v: ContainerInfo = {
    name: String(j.Name ?? container).replace(/^\//, ''), image, running: !!j.State?.Running, engine, env,
    hostPort: b && port > 0 ? { host, port } : undefined,
  };
  if (inspectCache.size > 100) inspectCache.clear();
  inspectCache.set(container, { t: Date.now(), v });
  return v;
}

function parseDockerTarget(target: string): { container: string; db: string; user: string; pass: string } {
  const u = new URL(target.startsWith('docker://') ? target : target.replace(/^docker:/, 'docker://'));
  const container = decodeURIComponent(u.hostname || '');
  if (!CONTAINER_RE.test(container)) throw new Error('Invalid docker container target');
  return {
    container,
    db: decodeURIComponent(u.pathname.replace(/^\/+/, '').split('/')[0] || ''),
    user: u.searchParams.get('user') || '',
    pass: u.searchParams.get('pass') || '',
  };
}

/** Fallback for containers without a published port: spawns docker.exe (150-250 ms on Windows). The password travels in the environment, never in argv. */
async function dockerExecQuery(engine: 'postgres' | 'mysql', container: string, c: { user: string; pass: string; db: string }, sql: string, readOnly: boolean): Promise<DbResult> {
  if (engine === 'postgres') {
    const args = [
      'exec', '-i', ...(c.pass ? ['-e', 'PGPASSWORD'] : []), ...(readOnly ? ['-e', 'PGOPTIONS=-c default_transaction_read_only=on'] : []),
      container, 'psql', '-X', '-q', '--csv', '-v', 'ON_ERROR_STOP=1', '-U', c.user, ...(c.db ? ['-d', c.db] : []), '-c', sql,
    ];
    const r = await exec('docker', args, os.tmpdir(), 60_000, c.pass ? { PGPASSWORD: c.pass } : undefined);
    if (!r.ok) throw new Error(r.err.trim() || 'docker exec psql failed (is the container running?)');
    return tabular(parseCsv(r.out.trim() ? r.out : ''));
  }
  const un = (s: string) => s.replace(/\\(t|n|\\)/g, (_m, ch) => (ch === 't' ? '\t' : ch === 'n' ? '\n' : '\\'));
  let last = '';
  for (const client of ['mysql', 'mariadb']) {            // mariadb:11+ no longer ships a `mysql` binary
    const args = [
      'exec', '-i', ...(c.pass ? ['-e', 'MYSQL_PWD'] : []), container,
      client, '--batch', '--raw', '--default-character-set=utf8mb4', '-u', c.user, ...(c.db ? ['--database', c.db] : []),
      '-e', (readOnly ? 'SET SESSION TRANSACTION READ ONLY; ' : '') + sql,
    ];
    const r = await exec('docker', args, os.tmpdir(), 60_000, c.pass ? { MYSQL_PWD: c.pass } : undefined);
    if (r.ok) return tabular(r.out.split(/\r?\n/).filter((l, i, a) => l || i < a.length - 1).filter(Boolean).map((l) => l.split('\t').map(un)));
    last = r.err.trim();
    if (!/executable file not found|not found in \$PATH|exec: "/i.test(last)) break;
  }
  throw new Error(last || 'docker exec mysql failed (is the container running?)');
}

export async function dockerDbQuery(engine: string, target: string, sql: string, readOnly: boolean): Promise<DbResult> {
  if (engine !== 'postgres' && engine !== 'mysql') throw new Error(`Unsupported engine for Docker: ${engine}`);
  const t = parseDockerTarget(target);
  const info = await inspectContainer(t.container);
  if (!info) throw new Error(`Container "${t.container}" was not found (is Docker running?)`);
  if (!info.running) throw new Error(`Container "${t.container}" is not running. Start it from the Database panel.`);

  const env = credsFromEnv(engine, info.env);
  const user = env.user && (info.env.POSTGRES_USER || info.env.MYSQL_USER || info.env.MARIADB_USER || env.user === 'root') ? env.user : (t.user || env.user);
  const pass = env.pass || t.pass;                       // what the container was created with beats a stale value in a config file
  const db = t.db || env.db;                             // explicit choice (project config / database picker) wins

  // Container env only describes the FIRST start of a data volume: an older volume may hold other roles.
  // Try the declared login first, then the superuser over the local socket (no password needed there).
  const rootPass = info.env.MYSQL_ROOT_PASSWORD || info.env.MARIADB_ROOT_PASSWORD || '';
  const logins: Array<{ user: string; pass: string; db: string }> = [{ user, pass, db }];
  if (engine === 'postgres' && user !== 'postgres') logins.push({ user: 'postgres', pass, db });
  if (engine === 'mysql' && user !== 'root') logins.push({ user: 'root', pass: rootPass, db });
  const good = goodLogin.get(t.container);
  const gi = good ? logins.findIndex((l) => l.user === good) : -1;
  if (gi > 0) logins.unshift(...logins.splice(gi, 1));

  const local = !!info.hostPort && (await dockerIsLocal());
  let last: any;
  for (const l of logins) {
    if (local) {
      try {
        const r = await directQuery({ engine, ...info.hostPort!, user: l.user, password: l.pass || undefined, database: l.db || undefined }, sql, readOnly, rowCap());
        goodLogin.set(t.container, l.user);
        return r;
      } catch (e) {
        if (!isConnectionFailure(e)) throw e;             // a real SQL error must reach the user untouched
        last = e;
      }
    }
    try {
      const r = await dockerExecQuery(engine, t.container, l, sql, readOnly);
      goodLogin.set(t.container, l.user);
      return r;
    } catch (e: any) {
      last = e;
      if (!BAD_LOGIN.test(String(e?.message ?? ''))) throw e;
    }
  }
  throw last;
}

/** postgres://scoutly:wrong@localhost:5433 -> the running container publishing 5433 knows the real credentials. */
export async function viaPublishedContainer(engine: 'postgres' | 'mysql', url: string, sql: string, readOnly: boolean): Promise<DbResult | null> {
  let u: URL;
  try { u = new URL(url.replace(/^mariadb:/i, 'mysql:')); } catch { return null; }
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) return null;
  const port = Number(u.port) || (engine === 'postgres' ? 5432 : 3306);
  const c = (await listDockerContainers()).find((x) => x.running && dbEngineOf(x.image, x.ports) === engine && x.ports.includes(`:${port}->`));
  if (!c) return null;
  try {
    return await dockerDbQuery(engine, `docker://${c.name}/${encodeURIComponent(dbNameOf(url))}`, sql, readOnly);
  } catch (e) {
    if (isConnectionFailure(e)) return null;
    throw e;
  }
}

export async function runContainerAction(container: string, action: string): Promise<void> {
  if (!container || !CONTAINER_RE.test(container)) {
    throw new Error('Invalid container name');
  }
  if (!['start', 'stop', 'restart'].includes(action)) {
    throw new Error('Invalid container action (must be start, stop, or restart)');
  }
  const r = await exec('docker', [action, container], os.tmpdir(), 30_000);
  if (!r.ok) throw new Error(r.err.trim() || `docker ${action} failed`);
  dbCache.clear();
  inspectCache.clear();
  closeDbPools();
}
