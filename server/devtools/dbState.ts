import { AsyncLocalStorage } from 'async_hooks';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface DbResult {
  columns: string[];
  rows: unknown[][];
  message?: string;
  truncated?: boolean;
}

export interface ComposeDbService {
  service: string;
  engine: 'postgres' | 'mysql';
  image: string;
  containerName?: string;
  db?: string;
  user?: string;
  pass?: string;
  port?: string;
}

export interface DbConn {
  service?: string;
  id: string;
  label: string;
  engine: string;
  target: string;
  secret?: boolean;
  isDocker?: boolean;
  container?: string;
  containerId?: string;
  running?: boolean;
}

export interface ContainerInfo {
  name: string;
  image: string;
  running: boolean;
  engine: 'postgres' | 'mysql' | null;
  env: Record<string, string>;
  hostPort?: { host: string; port: number };       // published port => pooled TCP instead of `docker exec`
}

export interface DockerPs {
  id: string;
  name: string;
  image: string;
  ports: string;
  labels: string;
  status: string;
  running: boolean;
}

export const ROW_CAP = 1000;
export const capStore = new AsyncLocalStorage<number>();
export const rowCap = (): number => capStore.getStore() ?? ROW_CAP;
export const cell = (v: unknown) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? `<blob ${v.length} bytes>` : v);
export const READ_RE = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(select|with|pragma|explain|values|show|describe)\b/i;

// Unwrap MySQL executable comments (e.g. /*!50001 ... */) so they are parsed/checked as SQL code, not ignored.
function unwrapExecutableComments(sql: string): string {
  return sql.replace(/\/\*!\d*([\s\S]*?)\*\//g, ' $1 ');
}

/** Strip SQL comments and string/identifier literals so statement splitting and keyword checks are not fooled by strings/comments. */
export function stripSqlCommentsAndLiterals(sql: string): string {
  return unwrapExecutableComments(sql)
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""');
}

export function splitSqlStatements(sql: string): string[] {
  const src = unwrapExecutableComments(sql);
  const out: string[] = [];
  let start = 0;
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') { inLineComment = true; i++; continue; }
      if (ch === '/' && next === '*') { inBlockComment = true; i++; continue; }
      if (ch === '\'') { inSingle = true; continue; }
      if (ch === '"') { inDouble = true; continue; }
      if (ch === ';') {
        const part = src.slice(start, i).trim();
        if (part) out.push(part);
        start = i + 1;
      }
    } else if (inSingle && ch === '\'') {
      if (next === '\'') i++;
      else inSingle = false;
    } else if (inDouble && ch === '"') {
      if (next === '"') i++;
      else inDouble = false;
    }
  }
  const tail = src.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

const WRITE_KW_RE = /\b(insert|update|delete|drop|alter|create|replace|truncate|attach|detach|reindex|vacuum|grant|revoke|copy|call|do|merge|upsert|exec|execute|set)\b/i;

export function isReadOnlySql(sql: string): boolean {
  const stmts = splitSqlStatements(sql);
  if (stmts.length === 0) return false;
  return stmts.every((stmt) => {
    const cleaned = stripSqlCommentsAndLiterals(stmt).trim();
    if (!/^(select|with|pragma|explain|values|show|describe)\b/i.test(cleaned)) return false;
    // Disallow PRAGMA assignments like PRAGMA journal_mode = WAL
    if (/^pragma\b/i.test(cleaned) && /=/.test(cleaned)) return false;
    // Disallow CTEs or sub-clauses with data-modifying statements (e.g. WITH d AS (DELETE ...) SELECT ...)
    if (WRITE_KW_RE.test(cleaned)) return false;
    return true;
  });
}

export const connSecrets = new Map<string, string>();   // id -> raw target URL with real credentials; NEVER persisted, NEVER returned in responses
export const connHints = new Map<string, string[]>();   // id -> database names the project's own config mentions (tried first when the default DB is empty)
export const dbCache = new Map<string, { t: number; conns: DbConn[] }>();
export const inflight = new Map<string, Promise<DbConn[]>>();
export const inspectCache = new Map<string, { t: number; v: ContainerInfo }>();

export const CONTAINER_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
export const SECRET_FILE_VARS = [
  'POSTGRES_PASSWORD', 'POSTGRES_USER', 'POSTGRES_DB',
  'MYSQL_ROOT_PASSWORD', 'MYSQL_PASSWORD', 'MYSQL_USER', 'MYSQL_DATABASE',
  'MARIADB_ROOT_PASSWORD', 'MARIADB_PASSWORD', 'MARIADB_USER', 'MARIADB_DATABASE',
];                       // also blocks "--flag" injection into `docker exec`
const NOT_A_DATABASE = /exporter|proxy|pgadmin|phpmyadmin|adminer|bouncer|operator|migrate|backup/i;
export const BAD_LOGIN = /role "[^"]*" does not exist|password authentication failed|Access denied|authentication failed/i;

export const LOCAL_DB_PORTS: Array<{ port: number; engine: 'postgres' | 'mysql' }> = [
  { port: 5432, engine: 'postgres' }, { port: 5433, engine: 'postgres' }, { port: 5434, engine: 'postgres' },
  { port: 3306, engine: 'mysql' }, { port: 3307, engine: 'mysql' },
];

/** First path segment of a connection URL = database name ("" if none). */
export function dbNameOf(target: string): string {
  try { return decodeURIComponent(new URL(target.replace(/^mariadb:/i, 'mysql:')).pathname.replace(/^\/+/, '').split('/')[0] || ''); } catch { return ''; }
}

export function redactDbUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    if (u.searchParams.has('pass')) u.searchParams.set('pass', '***');
    return u.toString();
  } catch { return url; }
}

export function resolveDbTarget(id: string | undefined, target: string | undefined): string {
  if (id && connSecrets.has(id)) return connSecrets.get(id)!;
  if (typeof target === 'string' && target.includes('***')) {
    const err: any = new Error('Database password is required to connect');
    err.status = 409;
    err.needSecret = true;
    throw err;
  }
  return target || '';
}

/** Same connection, another database / schema. Works for postgres://, mysql:// and docker:// targets. */
export function withDatabase(target: string, engine: string, database: unknown): string {
  if (engine === 'sqlite' || typeof database !== 'string' || !database.trim()) return target;
  try {
    const u = new URL(target.startsWith('docker:') && !target.startsWith('docker://') ? target.replace(/^docker:/, 'docker://') : target);
    u.pathname = '/' + encodeURIComponent(database.trim());
    return u.toString();
  } catch { return target; }
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur.replace(/\r$/, '')); rows.push(row); row = []; cur = ''; }
    else cur += c;
  }
  if (cur || row.length) { row.push(cur.replace(/\r$/, '')); rows.push(row); }
  return rows;
}

export function tabular(rows: string[][]): DbResult {
  if (!rows.length) return { columns: [], rows: [], message: 'OK (no rows returned)' };
  const [columns, ...rest] = rows;
  return { columns, rows: rest.slice(0, rowCap()), truncated: rest.length > rowCap() };
}

export function dbEngineOf(image: string, ports = '', env: Record<string, string> = {}): 'postgres' | 'mysql' | null {
  if (NOT_A_DATABASE.test(image)) return null;
  if (/postgres|postgis|timescale|pgvector|citus/i.test(image)) return 'postgres';
  if (/mysql|mariadb|percona/i.test(image)) return 'mysql';
  if (env.POSTGRES_PASSWORD || env.POSTGRES_USER || env.POSTGRES_DB || env.POSTGRES_HOST_AUTH_METHOD) return 'postgres';
  if (env.MYSQL_ROOT_PASSWORD || env.MYSQL_DATABASE || env.MARIADB_ROOT_PASSWORD || env.MARIADB_DATABASE || env.MYSQL_ALLOW_EMPTY_PASSWORD) return 'mysql';
  if (/->5432\/tcp/.test(ports)) return 'postgres';
  if (/->3306\/tcp/.test(ports)) return 'mysql';
  return null;
}

/** What the official images actually do: postgres defaults DB name = user name; mysql/mariadb use the app user when one is defined, root otherwise. */
export function credsFromEnv(engine: 'postgres' | 'mysql', env: Record<string, string>): { db: string; user: string; pass: string } {
  if (engine === 'postgres') {
    const user = env.POSTGRES_USER || 'postgres';
    return { user, pass: env.POSTGRES_PASSWORD || '', db: env.POSTGRES_DB || user };
  }
  const db = env.MYSQL_DATABASE || env.MARIADB_DATABASE || '';
  const user = env.MYSQL_USER || env.MARIADB_USER || '';
  const userPass = env.MYSQL_PASSWORD || env.MARIADB_PASSWORD || '';
  if (user && userPass && db) return { user, pass: userPass, db };
  return { user: 'root', pass: env.MYSQL_ROOT_PASSWORD || env.MARIADB_ROOT_PASSWORD || '', db };
}

export function normalizeDbUrl(raw: string, user?: string, pass?: string): { engine: 'postgres' | 'mysql'; target: string } | null {
  let u = raw.trim().replace(/^["']|["']$/g, '').replace(/^jdbc:/i, '');
  const m = /^(postgres(?:ql)?|mysql|mariadb):\/\/(.+)$/i.exec(u);
  if (!m) return null;
  const engine = /^postgres/i.test(m[1]) ? 'postgres' : 'mysql';
  if (user && !/@/.test(m[2].split('/')[0])) u = `${m[1].toLowerCase()}://${encodeURIComponent(user)}${pass ? ':' + encodeURIComponent(pass) : ''}@${m[2]}`;
  const [base, qs = ''] = u.split('?');
  const keep = qs.split('&').filter((p) => p && !/^(user|username|password)=/i.test(p));   // keep sslmode etc, drop secrets
  return { engine, target: base + (engine === 'postgres' && keep.length ? '?' + keep.join('&') : '') };
}

/** ${VAR}, ${VAR:-d}, ${VAR:d} (Spring), ${VAR:?msg} (compose), nested ${A:${B:x}}. */
const VAR_RE = /\$\{([A-Za-z_][\w.]*)(?:(:-|:\?|\?|:|-)((?:(?!\$\{)[^}])*))?\}/g;
export function expandVars(v: string, env: Record<string, string>): string {
  let s = v;
  for (let i = 0; i < 4 && s.includes('${'); i++) {
    const next = s.replace(VAR_RE, (_m, name: string, op: string | undefined, arg: string | undefined) => {
      const val = env[name];
      if (val !== undefined && val !== '') return val;
      return op === ':?' || op === '?' ? '' : (arg ?? '');
    });
    if (next === s) break;
    s = next;
  }
  return s;
}

export function resolveEnvValue(v: string, env: Record<string, string>): string {
  if (!v || typeof v !== 'string') return '';
  return expandVars(v, env).trim();
}

export function parseEnvText(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  for (let round = 0; round < 3; round++) {
    for (const [k, v] of Object.entries(env)) env[k] = expandVars(v, env);
  }
  return env;
}

export function getSearchRoots(root: string): string[] {
  if (!root) return [];
  const resolvedRoot = path.resolve(root);
  const roots = [resolvedRoot];
  const home = os.homedir();
  const desktop = path.join(home, 'Desktop');
  const stopDirs = new Set([
    path.resolve(home).toLowerCase(),
    path.resolve(desktop).toLowerCase(),
    path.resolve(path.parse(resolvedRoot).root).toLowerCase(),
  ]);

  if (stopDirs.has(resolvedRoot.toLowerCase())) return roots;
  if (fs.existsSync(path.join(resolvedRoot, '.git'))) return roots;

  let cur = resolvedRoot;
  for (let i = 0; i < 4; i++) {
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    const normParent = parent.toLowerCase();
    if (stopDirs.has(normParent)) break;
    const hasGit = fs.existsSync(path.join(parent, '.git'));
    const hasCompose = fs.existsSync(path.join(parent, 'docker-compose.yml')) || fs.existsSync(path.join(parent, 'compose.yaml'));
    if (hasGit || hasCompose) {
      roots.push(parent);
      if (hasGit) break;
    }
    cur = parent;
  }
  return roots;
}

export const composeLabel = (labels: string, key: string) =>
  new RegExp(`com\\.docker\\.compose\\.${key}=([^,]+)`).exec(labels)?.[1]?.trim() ?? '';
