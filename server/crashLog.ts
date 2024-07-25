import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const DIR = path.join(os.homedir(), '.jetide', 'logs');
export const LOG_FILE = path.join(DIR, 'backend.log');
const MAX_BYTES = 1024 * 1024;
let writes = 0;

export function logLine(level: string, msg: string, err?: unknown): void {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    if (++writes % 20 === 0) {
      try { if (fs.statSync(LOG_FILE).size > MAX_BYTES) fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch {}
    }
    const detail = err ? `\n${(err as any)?.stack || String(err)}` : '';
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [${level}] ${msg}${detail}\n`);
  } catch {}
}

type Notice = { level: 'info' | 'warn' | 'error'; message: string };
const listeners = new Set<(n: Notice) => void>();
const lastSent = new Map<string, number>();
export const onNotice = (cb: (n: Notice) => void): (() => void) => { listeners.add(cb); return () => listeners.delete(cb); };

/** Shown as a toast in every open window. The same message is sent at most once per 30 s. */
export function notice(level: Notice['level'], message: string): void {
  const k = level + message;
  const now = Date.now();
  if ((lastSent.get(k) ?? 0) + 30_000 > now) return;
  lastSent.set(k, now);
  for (const l of listeners) { try { l({ level, message }); } catch {} }
}

export function logCrash(kind: string, err: unknown): void {
  logLine('error', kind, err);
  const first = String((err as any)?.message ?? err).split('\n')[0].slice(0, 160);
  notice('error', `Backend problem (${kind}): ${first}. Details: ${LOG_FILE}`);
}
