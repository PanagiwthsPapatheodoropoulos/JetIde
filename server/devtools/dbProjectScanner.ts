import * as fs from 'fs';
import * as path from 'path';
import { findFiles } from './common';
import {
  connSecrets,
  credsFromEnv,
  dbEngineOf,
  dbNameOf,
  getSearchRoots,
  normalizeDbUrl,
  parseEnvText,
  redactDbUrl,
  resolveEnvValue,
  type ComposeDbService,
  type DbConn,
} from './dbState';

type AddConn = (c: DbConn, secretTarget?: string) => void;

function parsePrismaDatabase(file: string, envFiles: string[]): { engine: 'postgres' | 'mysql' | 'sqlite'; target: string; label: string } | null {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const providerMatch = text.match(/provider\s*=\s*["']([^"']+)["']/i);
    const provider = providerMatch ? providerMatch[1].toLowerCase() : '';
    let engine: 'postgres' | 'mysql' | 'sqlite' | null = null;
    if (provider.includes('postgres')) engine = 'postgres';
    else if (provider.includes('mysql') || provider.includes('mariadb')) engine = 'mysql';
    else if (provider.includes('sqlite')) engine = 'sqlite';
    if (!engine) return null;

    const urlMatch = text.match(/url\s*=\s*(?:env\(["']([^"']+)["']\)|["']([^"']+)["'])/i);
    let rawUrl = '';
    if (urlMatch) {
      if (urlMatch[1]) {
        const envVar = urlMatch[1];
        for (const ef of envFiles) {
          try {
            const et = fs.readFileSync(ef, 'utf8');
            const m = new RegExp(`^\\s*${envVar}\\s*=\\s*["']?([^"'\\r\\n]+)["']?`, 'm').exec(et);
            if (m) { rawUrl = m[1].trim(); break; }
          } catch {}
        }
      } else if (urlMatch[2]) {
        rawUrl = urlMatch[2].trim();
      }
    }
    if (!rawUrl) return null;
    if (engine === 'sqlite') {
      const sqlitePath = rawUrl.replace(/^file:/i, '').trim();
      const resolved = path.resolve(path.dirname(file), sqlitePath);
      return { engine: 'sqlite', target: resolved, label: `sqlite · ${path.basename(resolved)} (Prisma)` };
    }
    const norm = normalizeDbUrl(rawUrl);
    if (!norm) return null;
    return { engine: norm.engine, target: norm.target, label: `${norm.engine} · ${norm.target.replace(/\/\/[^@/]*@/, '//')} (Prisma)` };
  } catch { return null; }
}

export function parseComposeDatabaseServices(composePath: string, env: Record<string, string> = {}): ComposeDbService[] {
  try {
    const text = fs.readFileSync(composePath, 'utf8');
    const lines = text.split(/\r?\n/);
    const services: ComposeDbService[] = [];
    let inServices = false;
    let currentService = '';
    let serviceIndent = 0;
    let svcLevel = -1;
    let currentImage = '';
    let currentContainerName = '';
    const currentEnv: Record<string, string> = {};
    let currentPort = '';
    let inEnv = false;
    let inPorts = false;
    let envIndent = 0;
    let portsIndent = 0;

    const flush = () => {
      if (!currentService) return;
      // Image only: an app service ("backend") that merely RECEIVES POSTGRES_* env vars is not a database.
      const engine = currentImage ? dbEngineOf(currentImage, '', {}) : null;

      if (engine) {
        services.push({
          service: currentService,
          engine,
          image: currentImage,
          containerName: currentContainerName || undefined,
          ...credsFromEnv(engine, currentEnv),
          port: currentPort,                 // only a really published port; no invented localhost:5432
        });
      }
      currentService = '';
      currentImage = '';
      currentContainerName = '';
      for (const k of Object.keys(currentEnv)) delete currentEnv[k];
      currentPort = '';
      inEnv = false;
      inPorts = false;
    };

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const indent = rawLine.search(/\S/);

      if (indent === 0) {
        if (trimmed.startsWith('services:')) {
          flush();
          inServices = true;
          svcLevel = -1;
        } else {
          flush();
          inServices = false;
        }
        continue;
      }

      if (!inServices) continue;

      if (svcLevel < 0) svcLevel = indent;                        // first key under "services:" defines the level (2, 4, tabs...)
      if (indent === svcLevel && /^[a-zA-Z0-9._-]+:\s*(#.*)?$/.test(trimmed)) {
        flush();
        currentService = trimmed.replace(/\s*#.*$/, '').slice(0, -1);
        serviceIndent = indent;
        continue;
      }

      if (!currentService || indent <= serviceIndent) continue;

      if (trimmed.startsWith('image:')) {
        currentImage = resolveEnvValue(trimmed.slice(6).trim().replace(/^["']|["']$/g, ''), env);
        inEnv = false; inPorts = false;
        continue;
      }
      if (trimmed.startsWith('container_name:')) {
        currentContainerName = resolveEnvValue(trimmed.slice(15).trim().replace(/^["']|["']$/g, ''), env);
        inEnv = false; inPorts = false;
        continue;
      }
      if (trimmed.startsWith('environment:')) {
        inEnv = true; inPorts = false; envIndent = indent;
        continue;
      }
      if (trimmed.startsWith('ports:')) {
        inPorts = true; inEnv = false; portsIndent = indent;
        continue;
      }

      if (inEnv && indent > envIndent) {
        const listMatch = trimmed.match(/^-\s*([A-Za-z_]\w*)=(.*)$/);
        if (listMatch) { currentEnv[listMatch[1]] = resolveEnvValue(listMatch[2].trim().replace(/^["']|["']$/g, ''), env); continue; }
        const mapMatch = trimmed.match(/^([A-Za-z_]\w*)\s*:\s*(.*)$/);
        if (mapMatch) { currentEnv[mapMatch[1]] = resolveEnvValue(mapMatch[2].trim().replace(/^["']|["']$/g, ''), env); continue; }
      }

      if (inPorts && indent > portsIndent) {
        // "5433:5432", "127.0.0.1:5433:5432", "${DB_PORT:-5433}:5432/tcp"
        const portMatch = trimmed.match(/^-\s*["']?([^"']+?)["']?\s*$/);
        if (portMatch) {
          const parts = resolveEnvValue(portMatch[1], env).split('/')[0].split(':');
          const published = parts.length >= 3 ? parts[1] : parts.length === 2 ? parts[0] : '';
          const inner = parts[parts.length - 1];
          if (/^\d+$/.test(published) && (inner === '5432' || inner === '3306')) currentPort = published;
        }
      }
    }
    flush();
    return services;
  } catch { return []; }
}

function scanAppConfigFiles(root: string, mergedEnv: Record<string, string>, addConn: AddConn): void {
  for (const f of findFiles(root, (n) => /^application.*\.(properties|ya?ml)$/i.test(n) || /^\.env(\..+)?$/i.test(n), 4, 30)) {
    let t = ''; try { t = fs.readFileSync(f, 'utf8'); } catch { continue; }
    t = resolveEnvValue(t, mergedEnv);
    const user = /(?:datasource\.username\s*[=:]|^\s*username\s*:)\s*["']?([^\s"']+)/mi.exec(t)?.[1];
    const pass = /(?:datasource\.password\s*[=:]|^\s*password\s*:)\s*["']?([^\s"']+)/mi.exec(t)?.[1];
    const urlRe = /(?:DATABASE_URL|SPRING_DATASOURCE_URL|DB_URL|spring\.datasource\.url|^\s*url)\s*[=:]\s*["']?(\S+?)["']?\s*$/gmi;
    for (const m of t.matchAll(urlRe)) {
      const n = normalizeDbUrl(m[1], user, pass);
      if (!n) continue;
      const id = `${n.engine}:${f}`;
      const hasSecret = /(:\/\/[^@/]*):/.test(n.target) || Boolean(pass);
      addConn({
        id,
        label: `${n.engine} · ${n.target.replace(/\/\/[^@/]*@/, '//')} (${path.basename(f)})`,
        engine: n.engine,
        target: redactDbUrl(n.target),
        secret: hasSecret,
      }, hasSecret ? n.target : undefined);

      const hostMatch = n.target.match(/:\/\/([^@/]*@)?([a-zA-Z0-9._-]+)(?::(\d+))?(\/.*)?$/);
      if (hostMatch && !['localhost', '127.0.0.1'].includes(hostMatch[2].toLowerCase()) && !hostMatch[2].includes('.')) {
        const localPort = hostMatch[3] || (n.engine === 'postgres' ? '5432' : '3306');
        const localTarget = n.target.replace(/:\/\/([^@/]*@)?[a-zA-Z0-9._-]+(?::\d+)?\//, `://$1localhost:${localPort}/`);
        addConn({
          id: `local:${n.engine}:${f}`,
          label: `${n.engine} · localhost:${localPort}${hostMatch[4] || ''} (local)`,
          engine: n.engine,
          target: redactDbUrl(localTarget),
          secret: hasSecret,
        }, hasSecret ? localTarget : undefined);
      }
      break;
    }
  }
}

function scanEnvVarConnections(mergedEnv: Record<string, string>, addConn: AddConn): void {
  const envGet = (keys: string[]) => {
    for (const k of keys) if (mergedEnv[k]) return mergedEnv[k];
    return '';
  };
  const pgUser = envGet(['POSTGRES_USER', 'DB_USERNAME', 'DB_USER', 'SPRING_DATASOURCE_USERNAME', 'PGUSER']);
  const pgPass = envGet(['POSTGRES_PASSWORD', 'DB_PASSWORD', 'SPRING_DATASOURCE_PASSWORD', 'PGPASSWORD']);
  const pgDb = envGet(['POSTGRES_DB', 'DB_NAME', 'DB_DATABASE', 'PGDATABASE']);
  const pgPort = envGet(['POSTGRES_PORT', 'DB_PORT', 'PGPORT']) || '5432';
  const pgHost = envGet(['DB_HOST', 'POSTGRES_HOST', 'PGHOST']) || 'localhost';

  if (pgDb || pgUser) {
    const cred = pgUser ? `${encodeURIComponent(pgUser)}${pgPass ? ':' + encodeURIComponent(pgPass) : ''}@` : '';
    const hostPort = `${pgPort ? (pgHost.includes(':') ? pgHost : `${pgHost}:${pgPort}`) : pgHost}`;
    const rawTarget = `postgresql://${cred}${hostPort}/${pgDb || 'postgres'}`;
    const hasSecret = Boolean(pgPass);
    addConn({
      id: `postgres:env`,
      label: `postgres · ${hostPort}/${pgDb || 'postgres'} (.env)`,
      engine: 'postgres',
      target: redactDbUrl(rawTarget),
      secret: hasSecret,
    }, hasSecret ? rawTarget : undefined);

    if (pgHost !== 'localhost' && pgHost !== '127.0.0.1') {
      const localTarget = `postgresql://${cred}localhost:${pgPort}/${pgDb || 'postgres'}`;
      addConn({
        id: `postgres:env:local`,
        label: `postgres · localhost:${pgPort}/${pgDb || 'postgres'} (local)`,
        engine: 'postgres',
        target: redactDbUrl(localTarget),
        secret: hasSecret,
      }, hasSecret ? localTarget : undefined);
    }
  }

  const hasExplicitMysql = Boolean(envGet(['MYSQL_DATABASE', 'MYSQL_USER', 'MYSQL_PASSWORD', 'MYSQL_HOST']) || envGet(['DB_CONNECTION']) === 'mysql' || envGet(['DB_PORT']) === '3306');
  if (hasExplicitMysql) {
    const myUser = envGet(['MYSQL_USER', 'DB_USERNAME', 'DB_USER']);
    const myPass = envGet(['MYSQL_PASSWORD', 'MYSQL_ROOT_PASSWORD', 'DB_PASSWORD']);
    const myDb = envGet(['MYSQL_DATABASE', 'DB_NAME', 'DB_DATABASE']);
    const myPort = envGet(['MYSQL_PORT', 'DB_PORT']) || '3306';
    const myHost = envGet(['MYSQL_HOST', 'DB_HOST']) || 'localhost';

    if (myDb || (myUser && myUser !== 'root')) {
      const cred = myUser ? `${encodeURIComponent(myUser)}${myPass ? ':' + encodeURIComponent(myPass) : ''}@` : '';
      const rawTarget = `mysql://${cred}${myHost}:${myPort}/${myDb || ''}`;
      const hasSecret = Boolean(myPass);
      addConn({
        id: `mysql:env`,
        label: `mysql · ${myHost}:${myPort}/${myDb || ''} (.env)`,
        engine: 'mysql',
        target: redactDbUrl(rawTarget),
        secret: hasSecret,
      }, hasSecret ? rawTarget : undefined);

      if (myHost !== 'localhost' && myHost !== '127.0.0.1') {
        const localTarget = `mysql://${cred}localhost:${myPort}/${myDb || ''}`;
        addConn({
          id: `mysql:env:local`,
          label: `mysql · localhost:${myPort}/${myDb || ''} (local)`,
          engine: 'mysql',
          target: redactDbUrl(localTarget),
          secret: hasSecret,
        }, hasSecret ? localTarget : undefined);
      }
    }
  }
}

function scanComposeConnections(searchRoots: string[], mergedEnv: Record<string, string>, addConn: AddConn): void {
  const composeFiles: string[] = [];
  for (const r of searchRoots) {
    try {
      for (const f of fs.readdirSync(r)) {
        if (/^(docker-)?compose(\..+)?\.ya?ml$/i.test(f)) {
          composeFiles.push(path.join(r, f));
        }
      }
    } catch {}
  }

  for (const f of composeFiles) {
    for (const svc of parseComposeDatabaseServices(f, mergedEnv)) {
      const name = svc.containerName || svc.service;
      const id = `compose:${svc.engine}:${name}`;
      // the container name is a best guess here: detectConnections() rewrites it from the real `docker ps` entry
      const target = `docker://${name}/${encodeURIComponent(svc.db || '')}?user=${encodeURIComponent(svc.user || '')}${svc.pass ? `&pass=${encodeURIComponent(svc.pass)}` : ''}`;
      if (svc.pass) connSecrets.set(id, target);
      addConn({
        id,
        label: `🐳 ${svc.engine} · ${name} (compose: ${path.basename(f)})`,
        engine: svc.engine,
        target: redactDbUrl(target),
        secret: false,
        isDocker: true,
        container: name,
        service: svc.service,
      });

      if (svc.port) {
        const cred = svc.user ? `${encodeURIComponent(svc.user)}${svc.pass ? ':' + encodeURIComponent(svc.pass) : ''}@` : '';
        const localTarget = `${svc.engine === 'postgres' ? 'postgresql' : 'mysql'}://${cred}localhost:${svc.port}/${svc.db || ''}`;
        const hasSecret = Boolean(svc.pass);
        addConn({
          id: `compose:local:${svc.engine}:${svc.port}`,
          label: `${svc.engine} · localhost:${svc.port}/${svc.db || ''} (${path.basename(f)})`,
          engine: svc.engine,
          target: redactDbUrl(localTarget),
          secret: hasSecret,
        }, hasSecret ? localTarget : undefined);
      }
    }
  }
}

/** Everything the PROJECT says about its databases: sqlite files, .env, Spring, Prisma, docker-compose. */
export function scanProject(root: string): { conns: DbConn[]; hints: Map<string, Set<string>> } {
  const conns: DbConn[] = [];
  const hints = new Map<string, Set<string>>();            // engine -> database names mentioned by the project
  const seenTargets = new Set<string>();

  const addConn: AddConn = (c, secretTarget) => {
    const key = `${c.engine}:${c.target.toLowerCase()}`;
    if (seenTargets.has(key)) return;
    seenTargets.add(key);
    if (secretTarget) connSecrets.set(c.id, secretTarget);
    if (c.engine !== 'sqlite') {
      const name = dbNameOf(secretTarget ?? c.target);
      if (name) (hints.get(c.engine) ?? hints.set(c.engine, new Set()).get(c.engine)!).add(name);
    }
    conns.push(c);
  };

  const searchRoots = getSearchRoots(root);

  // 1. SQLite database files
  for (const f of findFiles(root, (n) => /\.(db|sqlite3?|db3)$/i.test(n), 4, 30)) {
    addConn({ id: `sqlite:${f}`, label: path.relative(root, f).replace(/\\/g, '/'), engine: 'sqlite', target: f });
  }

  // 2. Discover and merge all .env files across searchRoots
  const envFiles: string[] = [];
  const mergedEnv: Record<string, string> = {};
  for (const r of searchRoots) {
    try {
      for (const f of fs.readdirSync(r)) {
        if (/^\.env(\..+)?$/i.test(f)) {
          const full = path.join(r, f);
          envFiles.push(full);
          try {
            const parsed = parseEnvText(fs.readFileSync(full, 'utf8'));
            Object.assign(mergedEnv, parsed);
          } catch {}
        }
      }
    } catch {}
  }

  // 3. Scan Spring / standard app configs in workspace
  scanAppConfigFiles(root, mergedEnv, addConn);

  // 4. Component-based env vars from mergedEnv
  scanEnvVarConnections(mergedEnv, addConn);

  // 5. Prisma databases
  for (const f of findFiles(root, (n) => n === 'schema.prisma', 4, 5)) {
    const p = parsePrismaDatabase(f, envFiles);
    if (p) {
      addConn({ id: `prisma:${f}`, label: p.label, engine: p.engine, target: redactDbUrl(p.target) });
    }
  }

  // 6. Docker Compose files
  scanComposeConnections(searchRoots, mergedEnv, addConn);

  return { conns, hints };
}
