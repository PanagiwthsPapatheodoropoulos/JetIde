import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readTextFile } from './fileIO';

const ROOT = path.join(os.homedir(), '.jetide', 'history');
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PER_FILE = 100;
const MAX_AGE_MS = 30 * 86_400_000;
const LABEL_AGE_MS = 180 * 86_400_000;
const MIN_GAP_MS = 20_000;                     // autosave bursts collapse into one revision
const ID_RE = /^\d{10,16}$/;
const QUOTA_BYTES = (Number(process.env.JETIDE_HISTORY_MB) || 512) * 1024 * 1024;
let sweepTimer: NodeJS.Timeout | null = null;
let lastSweep = 0;

/** Debounced + throttled: at most one sweep per 5 minutes, only after something was recorded. */
function scheduleQuotaSweep(): void {
  if (sweepTimer || Date.now() - lastSweep < 5 * 60_000) return;
  sweepTimer = setTimeout(() => { sweepTimer = null; lastSweep = Date.now(); void sweepHistory().catch(() => {}); }, 30_000);
  sweepTimer.unref?.();
}

/** Age limits for EVERY file (not just the one being saved) + a global size budget: oldest unlabeled revisions go first, the newest revision of each file is never removed. */
async function sweepHistory(): Promise<void> {
  let dirs: string[] = [];
  try { dirs = await fs.promises.readdir(ROOT); } catch { return; }
  interface Rev { dir: string; id: string; ts: number; size: number; labeled: boolean; newest: boolean }
  const revs: Rev[] = [];
  const now = Date.now();
  let total = 0;
  for (const d of dirs) {
    const dir = path.join(ROOT, d);
    let names: string[] = [];
    try { names = await fs.promises.readdir(dir); } catch { continue; }
    const set = new Set(names);
    const ids = names.map((n) => /^(\d{10,16})\.snap$/.exec(n)?.[1]).filter((x): x is string => !!x).sort();
    for (const id of ids) {
      let size = 0;
      try { size = (await fs.promises.stat(path.join(dir, `${id}.snap`))).size; } catch { continue; }
      const labeled = set.has(`${id}.label`);
      const ts = Number(id);
      revs.push({ dir, id, ts, size, labeled, newest: id === ids[ids.length - 1] });
      total += size;
    }
  }
  const drop = async (r: Rev) => {
    await fs.promises.rm(path.join(r.dir, `${r.id}.snap`), { force: true });
    await fs.promises.rm(path.join(r.dir, `${r.id}.label`), { force: true });
    total -= r.size;
    r.size = -1;
  };
  for (const r of revs) if (!r.newest && now - r.ts > (r.labeled ? LABEL_AGE_MS : MAX_AGE_MS)) await drop(r);
  if (total <= QUOTA_BYTES) return;
  const order = revs.filter((r) => r.size >= 0 && !r.newest).sort((a, b) => Number(a.labeled) - Number(b.labeled) || a.ts - b.ts);
  for (const r of order) {
    if (total <= QUOTA_BYTES * 0.8) break;
    await drop(r);
  }
}

export interface Snap { id: string; ts: number; size: number; label?: string }

const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';
const dirOf = (file: string) => {
  const p = path.resolve(file).replace(/\\/g, '/');
  return path.join(ROOT, crypto.createHash('sha1').update(CASE_INSENSITIVE_FS ? p.toLowerCase() : p).digest('hex').slice(0, 24));
};

async function entries(dir: string): Promise<Snap[]> {
  let names: string[] = [];
  try { names = await fs.promises.readdir(dir); } catch { return []; }
  const out: Snap[] = [];
  const present = new Set(names);
  for (const n of names) {
    const m = /^(\d{10,16})\.snap$/.exec(n);
    if (!m) continue;
    try {
      const st = await fs.promises.stat(path.join(dir, n));
      const label = present.has(`${m[1]}.label`)
        ? await fs.promises.readFile(path.join(dir, `${m[1]}.label`), 'utf8').catch(() => undefined)
        : undefined;
      out.push({ id: m[1], ts: Number(m[1]), size: st.size, label });
    } catch {}
  }
  return out.sort((a, b) => b.ts - a.ts);
}

const baselined = new Set<string>();
/** The very first save of a file has no previous revision: capture what is on disk before it is overwritten. */
export async function ensureBaseline(file: string): Promise<void> {
  const k = path.resolve(file);
  if (baselined.has(k)) return;
  baselined.add(k);
  if (baselined.size > 5000) baselined.clear();
  const dir = dirOf(file);
  if ((await entries(dir)).length) return;
  await snapshotExisting(file, 'Initial state');
}

const queues = new Map<string, Promise<unknown>>();
/** Saves of one file run one after the other: the read-modify-write on the history folder is not atomic. */
function serial<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const k = path.resolve(file);
  const run = (queues.get(k) ?? Promise.resolve()).then(fn, fn);
  queues.set(k, run);
  const done = () => { if (queues.get(k) === run) queues.delete(k); };
  run.then(done, done);
  return run;
}

async function writeAtomic(target: string, data: Buffer): Promise<void> {
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, data, { mode: 0o600 });
  await fs.promises.rename(tmp, target);
}

export const recordSnapshot = (file: string, data: Buffer | string, label?: string): Promise<string | null> =>
  serial(file, () => recordSnapshotNow(file, data, label));

async function recordSnapshotNow(file: string, data: Buffer | string, label?: string): Promise<string | null> {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  if (buf.length > MAX_FILE_BYTES) return null;
  const dir = dirOf(file);
  await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.promises.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ path: path.resolve(file) }), { flag: 'wx' }).catch(() => {});
  const list = await entries(dir);
  const latest = list[0];
  if (latest) {
    const latestFile = path.join(dir, `${latest.id}.snap`);
    const prev = await fs.promises.readFile(latestFile).catch(() => null);
    if (prev && prev.equals(buf)) {
      if (label && !latest.label) await fs.promises.writeFile(path.join(dir, `${latest.id}.label`), label);
      return latest.id;
    }
    // autosave burst: fold into the newest UNLABELED revision so the LAST save always wins (labeled revisions are never overwritten)
    if (!label && !latest.label && Date.now() - latest.ts < MIN_GAP_MS) {
      await writeAtomic(latestFile, buf);
      return latest.id;
    }
  }
  let id = String(Date.now());
  if (latest && Number(latest.id) >= Number(id)) id = String(Number(latest.id) + 1);
  await writeAtomic(path.join(dir, `${id}.snap`), buf);
  if (label) await fs.promises.writeFile(path.join(dir, `${id}.label`), label);
  const all = [{ id, ts: Number(id), size: buf.length, label }, ...list];
  const now = Date.now();
  await Promise.all(all.map(async (e, i) => {
    const old = now - e.ts > (e.label ? LABEL_AGE_MS : MAX_AGE_MS);
    if (i >= MAX_PER_FILE || old) {
      await fs.promises.rm(path.join(dir, `${e.id}.snap`), { force: true });
      await fs.promises.rm(path.join(dir, `${e.id}.label`), { force: true });
    }
  }));
  scheduleQuotaSweep();
  return id;
}

/** Revision of the file as it is on disk right now (before a rollback / restore / replace). */
export async function snapshotExisting(file: string, label: string): Promise<void> {
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return;
    const tf = await readTextFile(file);
    if (!tf) return;
    await recordSnapshot(file, Buffer.from(tf.text, 'utf8'), label);
  } catch {}
}

export const listSnapshots = (file: string): Promise<Snap[]> => entries(dirOf(file));

export async function labelSnapshot(file: string, id: string, label?: string): Promise<boolean> {
  if (!ID_RE.test(id)) return false;
  return serial(file, async () => {
    const dir = dirOf(file);
    const snapFile = path.join(dir, `${id}.snap`);
    if (!fs.existsSync(snapFile)) return false;
    const labelFile = path.join(dir, `${id}.label`);
    if (label) {
      await fs.promises.writeFile(labelFile, label, 'utf8');
    } else {
      await fs.promises.rm(labelFile, { force: true });
    }
    return true;
  });
}

export async function readSnapshot(file: string, id: string): Promise<Buffer | null> {
  if (!ID_RE.test(id)) return null;
  return fs.promises.readFile(path.join(dirOf(file), `${id}.snap`)).catch(() => null);
}
