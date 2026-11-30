import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const DIR = path.join(os.homedir(), '.jetide', 'logs');
export const LOG_FILE = path.join(DIR, 'backend.log');
const MAX_BYTES = 1024 * 1024;
let queue: string[] = [];
let flushTimer: NodeJS.Timeout | null = null;
let flushing = false;
let logSize = -1;

function initLogSize(): void {
  if (logSize >= 0) return;
  try { logSize = fs.statSync(LOG_FILE).size; } catch { logSize = 0; }
}

function rotateIfNeeded(addedBytes: number): void {
  initLogSize();
  if (logSize + addedBytes > MAX_BYTES) {
    try { fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch {}
    logSize = 0;
  }
  logSize += addedBytes;
}
function flushSync(): void {
  if (!queue.length) return;
  const data = queue.join('');
  queue = [];
  try { fs.mkdirSync(DIR, { recursive: true }); rotateIfNeeded(Buffer.byteLength(data)); fs.appendFileSync(LOG_FILE, data); } catch {}
}
async function flush(): Promise<void> {
  flushTimer = null;
  if (flushing || !queue.length) return;
  flushing = true;
  const data = queue.join('');
  queue = [];
  try {
    await fs.promises.mkdir(DIR, { recursive: true });
    rotateIfNeeded(Buffer.byteLength(data));
    await fs.promises.appendFile(LOG_FILE, data);
  } catch {} finally {
    flushing = false;
    if (queue.length && !flushTimer) flushTimer = setTimeout(() => { void flush(); }, 250);
  }
}
process.on('exit', flushSync);                       // never lose the last lines of a crash

/** Buffered: a burst of renderer errors costs one async append instead of one blocking write each. */
export function logLine(level: string, msg: string, err?: unknown): void {
  const detail = err ? `\n${(err as any)?.stack || String(err)}` : '';
  queue.push(`${new Date().toISOString()} [${level}] ${msg}${detail}\n`);
  if (queue.length > 5000) queue.splice(0, queue.length - 5000);         // flood protection
  if (!flushTimer) flushTimer = setTimeout(() => { void flush(); }, 250);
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
