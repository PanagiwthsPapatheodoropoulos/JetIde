import { createHash } from 'crypto';

export interface DirectTarget {
  engine: 'postgres' | 'mysql';
  host: string;
  port: number;
  user: string;
  password?: string;
  database?: string;
  ssl?: { rejectUnauthorized: boolean };
}
export interface DirectResult { columns: string[]; rows: unknown[][]; message?: string; truncated?: boolean }

const POOL_SIZE = 3;
const MAX_POOLS = 8;
const CONNECT_TIMEOUT_MS = 4_000;
const QUERY_TIMEOUT_MS = 60_000;
const IDLE_EVICT_MS = 5 * 60_000;

// Optional dependencies: loaded lazily so the IDE still starts (and falls back to docker exec / CLI) without them.
const drivers: { pg?: any; mysql?: any } = {};
async function driver(kind: 'pg' | 'mysql'): Promise<any> {
  if (drivers[kind] !== undefined) return drivers[kind];
  const name = kind === 'pg' ? 'pg' : 'mysql2/promise';
  try { const m: any = await import(name); drivers[kind] = m.default ?? m; } catch { drivers[kind] = null; }
  return drivers[kind];
}
const missing = (pkg: string) => Object.assign(new Error(`The "${pkg}" package is not installed (npm i ${pkg})`), { code: 'DRIVER_MISSING' });

const CONNECTION_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE',
  '28P01', '28000',                                   // auth over TCP: `docker exec` uses the local socket and may still work
  'ER_ACCESS_DENIED_ERROR', 'PROTOCOL_CONNECTION_LOST', 'DRIVER_MISSING',
]);
/** True when the TCP route itself is unusable (as opposed to the SQL being wrong): the caller may fall back to `docker exec`. */
export function isConnectionFailure(e: any): boolean {
  return CONNECTION_CODES.has(String(e?.code ?? '')) || /connection terminated|timeout exceeded when trying to connect|connection lost/i.test(String(e?.message ?? ''));
}

const cell = (v: unknown): unknown => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (v instanceof Uint8Array) return `<blob ${v.length} bytes>`;
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return String(v); } }
  return v;
};

// ---------------------------------------------------------------- pools
interface Entry { pool: Promise<any>; used: number }
const pools = new Map<string, Entry>();
let sweeper: NodeJS.Timeout | undefined;

const keyOf = (t: DirectTarget, ro: boolean) =>
  createHash('sha1').update(JSON.stringify([t.engine, t.host, t.port, t.user, t.password ?? '', t.database ?? '', !!t.ssl, ro])).digest('hex');   // only the hash is kept in memory

async function createPool(t: DirectTarget, readOnly: boolean): Promise<any> {
  if (t.engine === 'postgres') {
    const pg = await driver('pg');
    if (!pg) throw missing('pg');
    const pool = new pg.Pool({
      host: t.host, port: t.port, user: t.user, password: t.password, database: t.database, ssl: t.ssl,
      max: POOL_SIZE, idleTimeoutMillis: 30_000, connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      statement_timeout: QUERY_TIMEOUT_MS, query_timeout: QUERY_TIMEOUT_MS + 5_000, application_name: 'JetIDE',
    });
    pool.on('error', () => {});                       // an idle client dying (server restart) must never crash the backend
    return pool;
  }
  const my = await driver('mysql');
  if (!my) throw missing('mysql2');
  const pool = my.createPool({
    host: t.host, port: t.port, user: t.user, password: t.password, database: t.database, ssl: t.ssl,
    connectionLimit: POOL_SIZE, waitForConnections: true, connectTimeout: CONNECT_TIMEOUT_MS, enableKeepAlive: true,
    charset: 'utf8mb4', dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
    multipleStatements: !readOnly,                    // the read-only pool can never run a second statement
  });
  pool.pool?.on?.('error', () => {});
  return pool;
}

function evict(): void {
  const now = Date.now();
  for (const [k, e] of [...pools.entries()].sort((a, b) => a[1].used - b[1].used)) {
    if (pools.size <= MAX_POOLS && now - e.used <= IDLE_EVICT_MS) continue;
    pools.delete(k);
    void e.pool.then((p) => p.end()).catch(() => {});
  }
}

function poolFor(t: DirectTarget, readOnly: boolean): Promise<any> {
  const key = keyOf(t, readOnly);
  let e = pools.get(key);
  if (!e) {
    const pool = createPool(t, readOnly);
    e = { pool, used: Date.now() };
    pools.set(key, e);
    pool.catch(() => { if (pools.get(key)?.pool === pool) pools.delete(key); });   // never cache a failed creation
    evict();
  }
  e.used = Date.now();
  if (!sweeper) { sweeper = setInterval(evict, 60_000); sweeper.unref?.(); }
  return e.pool;
}

export function closeDbPools(): void {
  for (const [k, e] of pools) { pools.delete(k); void e.pool.then((p) => p.end()).catch(() => {}); }
}

// ---------------------------------------------------------------- postgres
const RAW_TYPES = { getTypeParser: () => (v: string) => v };     // text like psql shows it (no timezone-shifted Dates)

function shapePg(res: any, cap: number): DirectResult {
  const sets: any[] = Array.isArray(res) ? res : [res];
  const withCols = [...sets].reverse().find((r) => r?.fields?.length);
  if (withCols) {
    const rows: unknown[][] = withCols.rows;
    return { columns: withCols.fields.map((f: any) => f.name), rows: rows.slice(0, cap).map((r) => r.map(cell)), truncated: rows.length > cap };
  }
  return { columns: [], rows: [], message: `OK, ${sets.reduce((n, r) => n + (r?.rowCount ?? 0), 0)} row(s) affected` };
}

const CURSORABLE = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(?:select|with|values|table)\b/i;

async function runPg(pool: any, sql: string, readOnly: boolean, cap: number): Promise<DirectResult> {
  const client = await pool.connect();
  let discard = false;
  try { if (readOnly) await client.query('BEGIN READ ONLY'); } catch (e) { client.release(true); throw e; }
  try {
    if (readOnly && CURSORABLE.test(sql)) {
      // runDb() already guarantees a single statement in read-only mode; the cursor streams only cap+1 rows to this process
      await client.query(`DECLARE jetide_c NO SCROLL CURSOR FOR ${sql.replace(/;\s*$/, '')}`);
      return shapePg(await client.query({ text: `FETCH ${cap + 1} FROM jetide_c`, rowMode: 'array', types: RAW_TYPES }), cap);
    }
    return shapePg(await client.query({ text: sql, rowMode: 'array', types: RAW_TYPES }), cap);
  } finally {
    if (readOnly) await client.query('ROLLBACK').catch(() => { discard = true; });
    client.release(discard);
  }
}

// ---------------------------------------------------------------- mysql / mariadb
function shapeMysql(rows: any, fields: any, cap: number): DirectResult {
  const multi = Array.isArray(fields) && Array.isArray(rows) && fields.some((f: any) => f === undefined || Array.isArray(f));
  const sets: Array<{ rows: any; fields: any }> = multi ? rows.map((r: any, i: number) => ({ rows: r, fields: fields[i] })) : [{ rows, fields }];
  const withCols = [...sets].reverse().find((s) => Array.isArray(s.fields) && s.fields.length);
  if (withCols) {
    const data: unknown[][] = withCols.rows;
    return { columns: withCols.fields.map((f: any) => f.name), rows: data.slice(0, cap).map((r) => r.map(cell)), truncated: data.length > cap };
  }
  return { columns: [], rows: [], message: `OK, ${sets.reduce((n, s) => n + (Number(s.rows?.affectedRows) || 0), 0)} row(s) affected` };
}

async function runMysql(pool: any, sql: string, readOnly: boolean, cap: number): Promise<DirectResult> {
  const conn = await pool.getConnection();
  let discard = false;
  try { if (readOnly) await conn.query('START TRANSACTION READ ONLY'); } catch (e) { conn.destroy(); throw e; }
  try {
    const [rows, fields] = await conn.query({ sql, rowsAsArray: true, timeout: QUERY_TIMEOUT_MS });
    return shapeMysql(rows, fields, cap);
  } catch (e) {
    if (!readOnly) discard = true;        // a failed script may leave a transaction open: closing the socket makes the server roll it back
    throw e;
  } finally {
    if (readOnly) await conn.query('ROLLBACK').catch(() => { discard = true; });
    if (discard) conn.destroy(); else conn.release();
  }
}

// ---------------------------------------------------------------- public API
export async function directQuery(t: DirectTarget, sql: string, readOnly: boolean, cap: number): Promise<DirectResult> {
  try {
    const pool = await poolFor(t, readOnly);
    return t.engine === 'postgres' ? await runPg(pool, sql, readOnly, cap) : await runMysql(pool, sql, readOnly, cap);
  } catch (e: any) {
    if (!e?.message && Array.isArray(e?.errors)) e.message = e.errors.map((x: any) => x?.message).filter(Boolean).join('; ');   // Node's AggregateError (IPv4 + IPv6 both refused)
    throw e;
  }
}
