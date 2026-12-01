import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveOnPathAsync } from '../lspBootstrap/lspBootstrap';
import { directQuery, isConnectionFailure, type DirectTarget } from './dbDrivers';
import { exec, type DevCtx } from './common';
import {
  capStore,
  cell,
  isReadOnlySql,
  parseCsv,
  rowCap,
  splitSqlStatements,
  stripSqlCommentsAndLiterals,
  tabular,
  withDatabase,
  type DbResult,
} from './dbState';
import { dockerDbQuery, viaPublishedContainer } from './dbDocker';

// ============================ Query execution & schema introspection ============================
async function sqliteQuery(file: string, sql: string, readOnly: boolean): Promise<DbResult> {
  if (readOnly && !isReadOnlySql(sql)) throw new Error('Read-only mode: only SELECT / PRAGMA / EXPLAIN statements are allowed (untick "read-only" to modify data).');
  if (/^\s*\./m.test(sql)) throw new Error('SQLite dot-commands (.shell, .system, ...) are not allowed');
  let mod: any = null;
  try { const name = 'node:sqlite'; mod = await import(name); } catch {}
  if (mod?.DatabaseSync) {
    const db = new mod.DatabaseSync(file, readOnly ? { readOnly: true } : {});
    try {
      if (!isReadOnlySql(sql)) {
        db.exec(sql);                                 // full scripts, not just the first statement
        const ch = db.prepare('SELECT changes() AS c').get() as any;
        return { columns: [], rows: [], message: `OK, ${ch?.c ?? 0} row(s) affected` };
      }
      const stmt = db.prepare(sql);
      if (isReadOnlySql(sql)) {
        const all: any[] = stmt.all();
        const columns = all[0] ? Object.keys(all[0]) : (typeof stmt.columns === 'function' ? stmt.columns().map((c: any) => c.name) : []);
        return { columns, rows: all.slice(0, rowCap()).map((r) => columns.map((c: string) => cell(r[c]))), truncated: all.length > rowCap() };
      }
      const info = stmt.run();
      return { columns: [], rows: [], message: `OK, ${info.changes} row(s) affected` };
    } finally { try { db.close(); } catch {} }
  }
  const cli = await resolveOnPathAsync('sqlite3');
  if (!cli) throw new Error('No SQLite driver: use Node 22.5+ (node:sqlite) or install the sqlite3 CLI.');
  const r = await exec(cli, [...(readOnly ? ['-readonly'] : []), '-json', file, sql], path.dirname(file), 60_000);
  if (!r.ok) throw new Error(r.err.trim() || 'sqlite3 failed');
  const arr: any[] = r.out.trim() ? JSON.parse(r.out) : [];
  const columns = arr[0] ? Object.keys(arr[0]) : [];
  return { columns, rows: arr.slice(0, rowCap()).map((x) => columns.map((c) => x[c])), truncated: arr.length > rowCap(), message: arr.length ? undefined : 'OK (no rows returned)' };
}

async function pgQuery(url: string, sql: string, readOnly: boolean): Promise<DbResult> {
  const psql = await resolveOnPathAsync('psql');
  if (!psql) throw new Error('psql was not found on PATH');
  const u = new URL(url);
  const pw = decodeURIComponent(u.password);
  u.password = '';                                   // never put the password on the command line
  const env: NodeJS.ProcessEnv = {};
  if (pw) env.PGPASSWORD = pw;
  if (readOnly) env.PGOPTIONS = '-c default_transaction_read_only=on';
  const r = await exec(psql, ['-X', '-q', '--csv', '-v', 'ON_ERROR_STOP=1', '-c', sql, '--dbname', u.toString()], os.tmpdir(), 60_000, env);
  if (!r.ok) throw new Error(r.err.trim() || 'psql failed');
  return tabular(parseCsv(r.out.trim() ? r.out : ''));
}

async function mysqlQuery(target: string, sql: string, readOnly: boolean): Promise<DbResult> {
  if (/^\s*(?:\\!|system\s)/im.test(sql)) throw new Error('MySQL client commands are not allowed');
  const cli = (await resolveOnPathAsync('mysql')) || (await resolveOnPathAsync('mariadb'));
  if (!cli) throw new Error('mysql / mariadb client was not found on PATH');
  const u = new URL(target.replace(/^mariadb:/i, 'mysql:'));
  if (!/^[\w.-]+$/.test(u.hostname) || u.hostname.startsWith('-')) throw new Error('Invalid host');
  const db = decodeURIComponent(u.pathname.replace(/^\//, ''));
  const args = ['--batch', '--raw', '--default-character-set=utf8mb4', '-h', u.hostname, '-P', u.port || '3306', '-u', decodeURIComponent(u.username || 'root'), ...(db ? ['--database', db] : []), '-e', (readOnly ? 'SET SESSION TRANSACTION READ ONLY; ' : '') + sql];
  const r = await exec(cli, args, os.tmpdir(), 60_000, u.password ? { MYSQL_PWD: decodeURIComponent(u.password) } : undefined);
  if (!r.ok) throw new Error(r.err.trim() || 'mysql failed');
  const un = (s: string) => s.replace(/\\(t|n|\\)/g, (_m, c) => (c === 't' ? '\t' : c === 'n' ? '\n' : '\\'));
  return tabular(r.out.split(/\r?\n/).filter((l, i, a) => l || i < a.length - 1).filter(Boolean).map((l) => l.split('\t').map(un)));
}

function toDirectTarget(engine: 'postgres' | 'mysql', url: string): DirectTarget {
  const u = new URL(url.replace(/^mariadb:/i, 'mysql:'));
  const mode = (u.searchParams.get('sslmode') || u.searchParams.get('ssl-mode') || '').toLowerCase();
  return {
    engine,
    host: u.hostname.replace(/^\[|\]$/g, '') || '127.0.0.1',
    port: Number(u.port) || (engine === 'postgres' ? 5432 : 3306),
    user: decodeURIComponent(u.username) || (engine === 'postgres' ? 'postgres' : 'root'),
    password: u.password ? decodeURIComponent(u.password) : undefined,
    database: decodeURIComponent(u.pathname.replace(/^\//, '')) || undefined,
    ssl: /^(require|required|verify-ca|verify-full|verify_identity)$/.test(mode) ? { rejectUnauthorized: /verify/.test(mode) } : undefined,
  };
}

/** Pooled driver connection; psql / mysql CLI only when the npm driver is not installed. */
async function tcpQuery(engine: 'postgres' | 'mysql', url: string, sql: string, readOnly: boolean, cli: () => Promise<DbResult>): Promise<DbResult> {
  try {
    return await directQuery(toDirectTarget(engine, url), sql, readOnly, rowCap());
  } catch (e: any) {
    if (e?.code === 'DRIVER_MISSING') return cli();
    if (isConnectionFailure(e)) {
      const viaDocker = await viaPublishedContainer(engine, url, sql, readOnly);
      if (viaDocker) return viaDocker;
    }
    throw e;
  }
}

export async function runDb(engine: string, target: string, sql: string, readOnly: boolean, ctx: DevCtx): Promise<DbResult> {
  if (typeof sql !== 'string' || !sql.trim()) throw new Error('Empty query');
  if (engine !== 'sqlite') {
    if (/^\s*(\\|system\b|source\b)/im.test(sql)) throw new Error('Client shell / meta commands are not allowed');
    if (readOnly && !isReadOnlySql(sql)) {
      throw new Error('Read-only mode: only SELECT / EXPLAIN / SHOW statements are allowed (untick "read-only" to modify data).');
    }
  }
  if (target.startsWith('docker:') || target.startsWith('docker://')) {
    return dockerDbQuery(engine, target, sql, readOnly);
  }
  if (engine === 'sqlite') {
    const f = ctx.trust(target, 'open database');
    if (!fs.existsSync(f)) throw new Error('Database file not found');
    return sqliteQuery(f, sql, readOnly);
  }
  if (engine === 'postgres') {
    if (!/^postgres(ql)?:\/\//i.test(target)) throw new Error('Invalid PostgreSQL URL');
    return tcpQuery('postgres', target, sql, readOnly, () => pgQuery(target, sql, readOnly));
  }
  if (engine === 'mysql') {
    if (!/^(mysql|mariadb):\/\//i.test(target)) throw new Error('Invalid MySQL URL');
    return tcpQuery('mysql', target, sql, readOnly, () => mysqlQuery(target, sql, readOnly));
  }
  throw new Error('Unsupported engine');
}

/** Applies INSERT / UPDATE / DELETE statements all-or-nothing. */
export async function runDbTransaction(engine: string, target: string, statements: string[], ctx: DevCtx): Promise<DbResult> {
  if (!Array.isArray(statements) || !statements.length) throw new Error('Nothing to apply');
  if (statements.length > 500) throw new Error('Too many staged changes for one transaction (max 500)');
  if (statements.some((s) => {
    if (typeof s !== 'string') return true;
    const parts = splitSqlStatements(s);
    if (parts.length !== 1) return true;
    return !/^\s*(update|insert\s+into|delete\s+from)\b/i.test(stripSqlCommentsAndLiterals(parts[0]));
  })) {
    throw new Error('Only single UPDATE / INSERT / DELETE statements can be submitted');
  }
  const body = statements.map((s) => s.trim().replace(/;\s*$/, '')).join('\n;\n');
  // postgres: several statements in ONE simple query are atomic by themselves (no explicit BEGIN => no half-open transaction in the pool).
  // mysql / sqlite: explicit transaction; a failed mysql batch destroys its pooled connection (see dbDrivers.runMysql).
  const script = engine === 'postgres' ? `${body}\n;` : engine === 'mysql' ? `START TRANSACTION;\n${body}\n;\nCOMMIT;` : `BEGIN;\n${body}\n;\nCOMMIT;`;
  return runDb(engine, target, script, false, ctx);
}

const PG_RELS = "c.relkind IN ('r','p','v','m','f') AND NOT c.relispartition AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp%'";
const SCHEMA_SQL: Record<string, string> = {
  sqlite: "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
  // pg_class (not information_schema): also sees materialized views / foreign tables and ignores privileges quirks
  postgres: `SELECT n.nspname||'.'||c.relname AS name, CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'BASE TABLE' END AS type FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE ${PG_RELS} ORDER BY 1`,
  mysql: 'SELECT table_name AS name, table_type AS type FROM information_schema.tables WHERE table_schema = DATABASE() ORDER BY 1',
};
/** one row per column: [table, column, type]. Used by the SQL editor's IntelliSense. */
const COLUMNS_SQL: Record<string, string> = {
  sqlite: "SELECT m.name AS tbl, p.name AS col, p.type AS type FROM sqlite_master m JOIN pragma_table_info(m.name) p WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid",
  postgres: `SELECT n.nspname||'.'||c.relname AS tbl, a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE a.attnum > 0 AND NOT a.attisdropped AND ${PG_RELS} ORDER BY n.nspname, c.relname, a.attnum`,
  mysql: 'SELECT table_name AS tbl, column_name AS col, column_type AS type FROM information_schema.columns WHERE table_schema = DATABASE() ORDER BY table_name, ordinal_position',
};
const DATABASES_SQL: Record<string, string> = {
  postgres: "SELECT datname FROM pg_database WHERE NOT datistemplate AND datallowconn AND has_database_privilege(datname, 'CONNECT') ORDER BY datname",
  mysql: "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','mysql','performance_schema','sys') ORDER BY 1",
};
const CURRENT_DB_SQL: Record<string, string> = { postgres: 'SELECT current_database()', mysql: 'SELECT DATABASE()' };

/**
 * Tables + columns of a connection. When the connection did not name a database and the default one is EMPTY (the classic
 * "postgres" db next to the real app db), the other databases on the server are probed - project hints first - and the first
 * one that has tables wins. The chosen name is returned so the UI can show / pin it.
 */
export async function introspect(engine: string, base: string, requested: string, hints: string[], ctx: DevCtx) {
  const tablesOf = async (target: string) => {
    const [r, cols] = await Promise.all([
      runDb(engine, target, SCHEMA_SQL[engine] || '', true, ctx),
      capStore.run(100_000, () => runDb(engine, target, COLUMNS_SQL[engine] || '', true, ctx)).catch(() => null),
    ]);
    const byTable = new Map<string, Array<{ name: string; type: string }>>();
    for (const x of cols?.rows ?? []) {
      const k = String(x[0]);
      (byTable.get(k) ?? byTable.set(k, []).get(k)!).push({ name: String(x[1]), type: String(x[2] ?? '') });
    }
    return r.rows.map((x) => ({ name: String(x[0]), type: String(x[1]), columns: byTable.get(String(x[0])) ?? [] }));
  };
  if (engine === 'sqlite') return { tables: await tablesOf(base), database: '', databases: [] as string[] };

  const first = withDatabase(base, engine, requested);
  const [tables, databases, current] = await Promise.all([
    tablesOf(first),
    runDb(engine, first, DATABASES_SQL[engine], true, ctx).then((r) => r.rows.map((x) => String(x[0]))).catch(() => [] as string[]),
    runDb(engine, first, CURRENT_DB_SQL[engine], true, ctx).then((r) => String(r.rows[0]?.[0] ?? '')).catch(() => ''),
  ]);
  if (tables.length || requested) return { tables, database: current || requested, databases };

  const order = [...hints, ...databases].filter((d, i, a) => d && d !== current && databases.includes(d) && a.indexOf(d) === i).slice(0, 8);
  for (const db of order) {
    try {
      const t = await tablesOf(withDatabase(base, engine, db));
      if (t.length) return { tables: t, database: db, databases };
    } catch {}
  }
  return { tables, database: current, databases };
}

// ============================ DB keys (primary + foreign keys of one table) ============================
const sqlStr = (s: string) => `'${s.replace(/'/g, "''")}'`;
export function keySql(engine: string, table: string): { pk: string; fk: string } {
  if (engine === 'sqlite') {
    return {
      pk: `SELECT name FROM pragma_table_info(${sqlStr(table)}) WHERE pk > 0 ORDER BY pk`,
      fk: `SELECT "from", "table", "to" FROM pragma_foreign_key_list(${sqlStr(table)})`,
    };
  }
  if (engine === 'postgres') {
    const [schema, rel] = table.includes('.') ? table.split('.') : ['public', table];
    const where = `n.nspname = ${sqlStr(schema)} AND c.relname = ${sqlStr(rel)}`;
    return {
      pk: `SELECT a.attname FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = ANY(i.indkey) WHERE i.indisprimary AND ${where}`,
      fk: `SELECT a.attname, rn.nspname || '.' || rc.relname, ra.attname FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_class rc ON rc.oid = con.confrelid JOIN pg_namespace rn ON rn.oid = rc.relnamespace JOIN LATERAL unnest(con.conkey, con.confkey) AS k(ck, fk) ON true JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.ck JOIN pg_attribute ra ON ra.attrelid = rc.oid AND ra.attnum = k.fk WHERE con.contype = 'f' AND ${where}`,
    };
  }
  const t = sqlStr(table);
  return {
    pk: `SELECT column_name FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND table_name = ${t} AND constraint_name = 'PRIMARY' ORDER BY ordinal_position`,
    fk: `SELECT column_name, referenced_table_name, referenced_column_name FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND table_name = ${t} AND referenced_table_name IS NOT NULL`,
  };
}
