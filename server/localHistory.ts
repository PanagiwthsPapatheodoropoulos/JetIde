import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { readTextFile } from './fileIO';
import { BoundedMap } from './boundedMap';

const ROOT = path.join(os.homedir(), '.jetide', 'history');
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_PER_FILE = 100;
const MAX_AGE_MS = 30 * 86_400_000;
const LABEL_AGE_MS = 180 * 86_400_000;
const MIN_GAP_MS = 20_000;                     // autosave bursts collapse into one revision
const ID_RE = /^\d{10,16}$/;

export interface Snap { id: string; ts: number; size: number; label?: string }

const dirOf = (file: string) =>
  path.join(ROOT, crypto.createHash('sha1').update(path.resolve(file).replace(/\\/g, '/').toLowerCase()).digest('hex').slice(0, 24));

async function entries(dir: string): Promise<Snap[]> {
  let names: string[] = [];
  try { names = await fs.promises.readdir(dir); } catch { return []; }
  const out: Snap[] = [];
  for (const n of names) {
    const m = /^(\d{10,16})\.snap$/.exec(n);
    if (!m) continue;
    try {
      const st = await fs.promises.stat(path.join(dir, n));
      const label = await fs.promises.readFile(path.join(dir, `${m[1]}.label`), 'utf8').catch(() => undefined);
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

const lastAt = new BoundedMap<string, number>(2000);

export async function recordSnapshot(file: string, data: Buffer | string, label?: string): Promise<string | null> {
  if (!label && Date.now() - (lastAt.get(file) ?? 0) < MIN_GAP_MS) return null;
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
  if (buf.length > MAX_FILE_BYTES) return null;
  lastAt.set(file, Date.now());
  const dir = dirOf(file);
  await fs.promises.mkdir(dir, { recursive: true });
  await fs.promises.writeFile(path.join(dir, 'meta.json'), JSON.stringify({ path: path.resolve(file) })).catch(() => {});
  const list = await entries(dir);
  const latest = list[0];
  if (latest) {
    const prev = await fs.promises.readFile(path.join(dir, `${latest.id}.snap`)).catch(() => null);
    if (prev && prev.equals(buf)) {
      if (label && !latest.label) await fs.promises.writeFile(path.join(dir, `${latest.id}.label`), label);
      return latest.id;
    }
    if (!label && Date.now() - latest.ts < MIN_GAP_MS) return null;
  }
  let id = String(Date.now());
  if (latest && Number(latest.id) >= Number(id)) id = String(Number(latest.id) + 1);
  await fs.promises.writeFile(path.join(dir, `${id}.snap`), buf);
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

export async function readSnapshot(file: string, id: string): Promise<Buffer | null> {
  if (!ID_RE.test(id)) return null;
  return fs.promises.readFile(path.join(dirOf(file), `${id}.snap`)).catch(() => null);
}
