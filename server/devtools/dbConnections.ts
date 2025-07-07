import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { setSqlConnectionProvider } from '../lsp/lspExtraServers';
import { exec, type DevCtx } from './common';
import {
  LOCAL_DB_PORTS,
  composeLabel,
  connHints,
  connSecrets,
  dbCache,
  dbEngineOf,
  getSearchRoots,
  inflight,
  parseEnvText,
  type DbConn,
} from './dbState';
import { listDockerContainers } from './dbDocker';
import { parseComposeDatabaseServices, scanProject } from './dbProjectScanner';

export { parseComposeDatabaseServices };

export function detectConnectionsSync(root: string): DbConn[] {
  return scanProject(root).conns;
}

const retarget = (t: string, container: string) => t.replace(/^docker:\/\/[^/?]+/, `docker://${container}`);

/** `secret` only means "the UI must ask": false as soon as the server already holds the password. */
const exposeConns = (conns: DbConn[]): DbConn[] => conns.map((c) => (c.secret && connSecrets.has(c.id) ? { ...c, secret: false } : c));

function portOpen(port: number, ms = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    const done = (v: boolean) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

async function detectUncached(root: string): Promise<DbConn[]> {
  const { conns, hints } = root ? scanProject(root) : { conns: [] as DbConn[], hints: new Map<string, Set<string>>() };
  const baseProject = root ? path.basename(root).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const searchRoots = root ? getSearchRoots(root) : [];
  const containers = await listDockerContainers();

  const projectHosts = new Set<string>();
  const projectPorts = new Set<string>();
  for (const c of conns) {
    const m = c.target.match(/:\/\/([^@/]*@)?([a-zA-Z0-9._-]+)(?::(\d+))?/);
    if (m?.[2] && !['localhost', '127.0.0.1'].includes(m[2].toLowerCase())) projectHosts.add(m[2].toLowerCase());
    if (m?.[3]) projectPorts.add(m[3]);
    if (c.container) projectHosts.add(c.container.toLowerCase());
  }

  const known = new Set(conns.filter((c) => c.isDocker && c.container).map((c) => c.container!.toLowerCase()));

  for (const c of containers) {
    const lname = c.name.toLowerCase();
    const service = composeLabel(c.labels, 'service').toLowerCase();
    const composeWorkDir = composeLabel(c.labels, 'project.working_dir');
    const composeConfigFiles = composeLabel(c.labels, 'project.config_files');
    const composeProject = composeLabel(c.labels, 'project').toLowerCase();

    let inProject = false;
    if (root) {
      for (const sr of searchRoots) {
        const normSr = path.resolve(sr).toLowerCase();
        if (composeWorkDir) {
          const normWd = path.resolve(composeWorkDir).toLowerCase();
          if (normWd === normSr || normWd.startsWith(normSr + path.sep)) {
            inProject = true;
            break;
          }
        }
        if (composeConfigFiles) {
          const normCf = path.resolve(composeConfigFiles).toLowerCase();
          if (normCf === normSr || normCf.startsWith(normSr + path.sep)) {
            inProject = true;
            break;
          }
        }
      }
      // a service NAME alone proves nothing (every project has "postgres"): only the compose project / working dir / container name do
      if (!inProject && baseProject && composeProject === baseProject) inProject = true;
      if (!inProject && (
        (baseProject && lname.replace(/[^a-z0-9]/g, '').includes(baseProject)) ||
        projectHosts.has(lname)
      )) inProject = true;
      if (!inProject && c.ports && projectPorts.size > 0) {
        for (const port of projectPorts) {
          if (c.ports.includes(`:${port}->`)) {       // HOST port only; the internal 5432 of any postgres must not match
            inProject = true;
            break;
          }
        }
      }
    } else {
      inProject = true;
    }

    // When inside a project workspace, only show containers relevant to THIS project
    if (root && !inProject) continue;

    const composeEntry = inProject && service ? conns.find((x) => x.isDocker && x.service?.toLowerCase() === service) : undefined;
    const engine = dbEngineOf(c.image, c.ports) ?? composeEntry?.engine ?? null;
    if (!engine) continue;
    const state = c.running ? 'Running' : 'Stopped';

    const existing = conns.find((x) => x.isDocker && x.engine === engine && (
      x.container?.toLowerCase() === lname || (inProject && !!service && x.service?.toLowerCase() === service)));
    if (existing) {
      // the compose entry only knew the SERVICE name: point it at the real container, otherwise `docker exec` fails
      existing.container = c.name;
      existing.containerId = c.id;
      existing.running = c.running;
      existing.target = retarget(existing.target, c.name);
      const raw = connSecrets.get(existing.id);
      if (raw) connSecrets.set(existing.id, retarget(raw, c.name));
      existing.label = `🐳 ${engine} · ${c.name} (Docker - ${state})`;
      connHints.set(existing.id, [...(hints.get(engine) ?? [])]);
      known.add(lname);
      continue;
    }
    if (known.has(lname)) continue;
    known.add(lname);

    // no password / db in the target: both are read from `docker inspect` at query time and never leave the server
    const conn: DbConn = {
      id: `docker:${engine}:${lname}`,
      label: `🐳 ${engine} · ${c.name} (Docker - ${state})`,
      engine,
      target: `docker://${c.name}/`,
      isDocker: true,
      container: c.name,
      containerId: c.id,
      running: c.running,
    };
    connHints.set(conn.id, [...(hints.get(engine) ?? [])]);
    conns.push(conn);
  }

  // Databases simply running on this machine (no config / docker mapping in the project). Password is asked once on first use.
  try {
    const open = (await Promise.all(LOCAL_DB_PORTS.map(async (p) => ((await portOpen(p.port)) ? p : null))))
      .filter((p): p is (typeof LOCAL_DB_PORTS)[number] => !!p);
    if (open.length) {
      const dockerPorts = containers.filter((c) => c.running).map((c) => c.ports).join(' ');
      for (const p of open) {
        if (dockerPorts.includes(`:${p.port}->`)) continue;                       // already reachable via its container
        if (root) {
          // Inside a project, only add local port if project explicitly references it or hints this engine with no other connection
          const relevant = projectPorts.has(String(p.port)) || (hints.has(p.engine) && !conns.some((c) => c.engine === p.engine));
          if (!relevant) continue;
        }
        const seen = new RegExp(`(?:localhost|127\\.0\\.0\\.1):${p.port}\\b`);
        if (conns.some((c) => c.engine === p.engine && seen.test(c.target))) continue;
        const pg = p.engine === 'postgres';
        const id = `local:${p.engine}:${p.port}`;
        connHints.set(id, [...(hints.get(p.engine) ?? [])]);
        conns.push({
          id,
          label: `${p.engine} · localhost:${p.port} (running locally)`,
          engine: p.engine,
          target: `${pg ? 'postgresql' : 'mysql'}://${pg ? 'postgres' : 'root'}:***@localhost:${p.port}/${pg ? 'postgres' : ''}`,
          secret: true,
        });
      }
    }
  } catch {}

  // Config-derived localhost entries (.env says 5432, the container publishes 5433) are noise when nothing listens there.
  const runningEngines = new Set(conns.filter((c) => c.isDocker && c.running).map((c) => c.engine));
  if (runningEngines.size) {
    const keep = await Promise.all(conns.map(async (c) => {
      if (c.isDocker || c.engine === 'sqlite' || !runningEngines.has(c.engine)) return true;
      const m = /^[a-z]+:\/\/(?:[^@/]*@)?(?:localhost|127\.0\.0\.1):?(\d+)?/i.exec(c.target);
      if (!m) return true;
      return portOpen(Number(m[1]) || (c.engine === 'postgres' ? 5432 : 3306));
    }));
    for (let i = conns.length - 1; i >= 0; i--) if (!keep[i]) conns.splice(i, 1);
  }

  // Prioritize Docker containers for this project at the top, then running connections
  conns.sort((a, b) => {
    const aDocker = Boolean(a.isDocker);
    const bDocker = Boolean(b.isDocker);
    if (aDocker !== bDocker) return aDocker ? -1 : 1;
    const aRun = Boolean(a.running);
    const bRun = Boolean(b.running);
    if (aRun !== bRun) return aRun ? -1 : 1;
    return 0;
  });

  return conns;
}

export function detectConnections(root: string): Promise<DbConn[]> {
  const key = root || '__all__';
  const hit = dbCache.get(key);
  if (hit && Date.now() - hit.t < 3000) return Promise.resolve(exposeConns(hit.conns));
  let p = inflight.get(key);
  if (!p) {
    p = detectUncached(root)
      .then((conns) => { dbCache.set(key, { t: Date.now(), conns }); return conns; })
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p.then(exposeConns);
}

/** Connections for the SQL language server: detected ones + the ones added in the Database panel. */
export function sqlLspConnections(root: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const add = (name: string, engine: string, target: string) => {
    try {
      if (engine === 'sqlite') { out.push({ name, adapter: 'sqlite3', filename: target }); return; }
      const u = new URL(target.replace(/^mariadb:/i, 'mysql:'));
      out.push({
        name, adapter: engine === 'postgres' ? 'postgres' : 'mysql', host: u.hostname, port: u.port ? Number(u.port) : undefined,
        user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.replace(/^\//, '')),
      });
    } catch {}
  };
  for (const c of (dbCache.get(root)?.conns || detectConnectionsSync(root))) {
    if (c.isDocker) continue;                      // docker:// is not a host the SQL language server can dial
    add(c.label, c.engine, connSecrets.get(c.id) ?? c.target);
  }
  for (const [id, raw] of connSecrets) if (id.startsWith('manual:')) add(id, id.split(':')[1], raw);
  return out;
}
setSqlConnectionProvider(sqlLspConnections);

export async function diagnoseDb(rawPath: string | null, ctx: DevCtx) {
  let ws = ''; let trustError = '';
  try { ws = ctx.trust(rawPath, 'inspect'); } catch (e: any) { trustError = e?.message || String(e); }
  const ver = await exec('docker', ['version', '--format', '{{.Server.Version}}'], os.tmpdir(), 6000);
  const detected = await detectConnections(ws);
  const mine = new Set(detected.filter((c) => c.container).map((c) => c.container!.toLowerCase()));
  const base = ws ? path.basename(ws).toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const allContainers = await listDockerContainers();
  const related = allContainers.filter((c) => !ws || mine.has(c.name.toLowerCase())
    || (!!base && c.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(base))
    || (!!base && composeLabel(c.labels, 'project').toLowerCase() === base));
  const diagEnv: Record<string, string> = {};
  if (ws) for (const r of getSearchRoots(ws)) {
    try { for (const f of fs.readdirSync(r)) if (/^\.env(\..+)?$/i.test(f)) Object.assign(diagEnv, parseEnvText(fs.readFileSync(path.join(r, f), 'utf8'))); } catch {}
  }
  const composeFiles = ws ? getSearchRoots(ws).flatMap((r) => {
    try { return fs.readdirSync(r).filter((f) => /^(docker-)?compose(\..+)?\.ya?ml$/i.test(f)).map((f) => path.join(r, f)); } catch { return []; }
  }) : [];
  return {
    success: true,
    workspace: ws || null, trustError: trustError || undefined,
    docker: { ok: ver.ok, serverVersion: ver.out.trim(), error: ver.ok ? undefined : (ver.err.trim() || 'docker not found on the backend PATH') },
    containers: ver.ok ? related.map((c) => `${c.name} | ${c.image} | ${c.ports} | ${c.status}`) : { error: ver.err.trim() },
    unrelatedContainersHidden: ver.ok ? allContainers.length - related.length : undefined,
    composeFiles,
    composeDbServices: composeFiles.map((f) => ({
      file: f,
      services: parseComposeDatabaseServices(f, diagEnv).map((s) => ({ service: s.service, engine: s.engine, image: s.image, container: s.containerName, port: s.port, db: s.db, user: s.user, hasPassword: !!s.pass })),
    })),
    detected: detected.map((c) => ({ id: c.id, label: c.label, engine: c.engine, target: c.target, running: c.running, secret: c.secret })),
  };
}
