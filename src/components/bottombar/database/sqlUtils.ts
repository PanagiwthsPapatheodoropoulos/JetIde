export type Engine = 'sqlite' | 'postgres' | 'mysql';

export interface Conn {
  id: string;
  label: string;
  engine: Engine;
  target: string;
  secret?: boolean;
  isDocker?: boolean;
  container?: string;
  containerId?: string;
  running?: boolean;
  service?: string;
}

export interface Col { name: string; type: string }

export interface TableInfo { name: string; type: string; columns: Col[] }

export interface Result {
  columns: string[];
  rows: unknown[][];
  message?: string;
  ms?: number;
  truncated?: boolean;
}

export interface SchemaResponse { tables: TableInfo[]; database?: string; databases?: string[] }

export interface StagedChange {
  key: string;
  table: string;
  sql: string;
  kind: 'update' | 'delete';
  col?: string;
  value?: string;
}

export interface TableKeys {
  pk: string[];
  fks: Array<{ col: string; refTable: string; refCol: string }>;
}

export const PAGE_SIZE = 100;
export const MODEL_PATH = 'inmemory://jetide/database-console.sql';
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Quotes an identifier only when the engine needs it (Postgres folds unquoted names to lowercase, MySQL uses backticks, SQLite uses double quotes). */
export const quoteIdent = (e: Engine, name: string): string => {
  const q = (p: string) => {
    if (e === 'postgres') return /^[a-z_][a-z0-9_]*$/.test(p) ? p : `"${p.replace(/"/g, '""')}"`;
    if (e === 'mysql') return /^[A-Za-z0-9_]+$/.test(p) ? `\`${p}\`` : `\`${p.replace(/`/g, '``')}\``;
    return /^[A-Za-z_]\w*$/.test(p) ? p : `"${p.replace(/"/g, '""')}"`;
  };
  return e === 'sqlite' ? q(name) : name.split('.').map(q).join('.');
};

export const sqlLit = (e: Engine, v: string) => `'${(e === 'mysql' ? v.replace(/\\/g, '\\\\') : v).replace(/'/g, "''")}'`;

export const redact = (url: string) => url.replace(/(:\/\/[^@/]*):[^@/]*@/, '$1:***@');

export const buildTableSql = (engine: Engine, table: string, col: string | null, dir: 'ASC' | 'DESC', page: number, where?: string) =>
  `SELECT * FROM ${quoteIdent(engine, table)}${where ? ` WHERE ${where}` : ''}${col ? ` ORDER BY ${quoteIdent(engine, col)} ${dir}` : ''} LIMIT ${PAGE_SIZE} OFFSET ${page * PAGE_SIZE}`;

export const hashResult = (r: Result) => `${r.columns.join('\u0001')}\u0002${r.message ?? ''}\u0002${r.truncated ? 1 : 0}\u0002${JSON.stringify(r.rows)}`;

export const normalizeManual = (engine: Engine, raw: string) =>
  engine === 'sqlite' || raw.includes('://') ? raw : `${engine === 'postgres' ? 'postgresql' : 'mysql'}://${raw}`;

/** Keeps the previous object for every connection that did not really change, so a poll never changes `cur` identity. */
export function reconcile(prev: Conn[], next: Conn[]): Conn[] {
  const byId = new Map(prev.map((c) => [c.id, c]));
  let changed = prev.length !== next.length;
  const merged = next.map((n, i) => {
    const old = byId.get(n.id);
    const keep = old && JSON.stringify(old) === JSON.stringify(n) ? old : n;
    if (keep !== prev[i]) changed = true;
    return keep;
  });
  return changed ? merged : prev;
}
