import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { atomicWrite, readTextFile } from './fileIO';

const ROOT = path.join(os.homedir(), '.jetide', 'recovery');
const MAX_FILES = 50;
const MAX_BYTES = 5 * 1024 * 1024;
const h = (s: string) => crypto.createHash('sha1').update(s.replace(/\\/g, '/').toLowerCase()).digest('hex').slice(0, 24);
const dirFor = (ws: string) => path.join(ROOT, h(path.resolve(ws)));
const nl = (s: string) => s.replace(/\r\n/g, '\n');

/** Mirrors the dirty editor buffers. Entries for files that are no longer dirty are removed. */
export async function saveJournal(ws: string, files: Array<{ path: string; content: string }>): Promise<void> {
  const dir = dirFor(ws);
  const keep = new Set<string>();
  if (files.length) await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
  for (const f of files.slice(0, MAX_FILES)) {
    if (f.content.length > MAX_BYTES) continue;
    const name = `${h(f.path)}.json`;
    keep.add(name);
    await atomicWrite(path.join(dir, name), Buffer.from(JSON.stringify({ path: f.path, content: f.content, ts: Date.now() })), 0o600);
  }
  let names: string[] = [];
  try { names = await fs.promises.readdir(dir); } catch {}
  await Promise.all(names.filter((n) => n.endsWith('.json') && !keep.has(n)).map((n) => fs.promises.rm(path.join(dir, n), { force: true })));
}

/** Only buffers that really differ from what is on disk now (already-saved ones clean themselves up). */
export async function listJournal(ws: string): Promise<Array<{ path: string; name: string; content: string; ts: number }>> {
  const dir = dirFor(ws);
  let names: string[] = [];
  try { names = await fs.promises.readdir(dir); } catch { return []; }
  const out: Array<{ path: string; name: string; content: string; ts: number }> = [];
  for (const n of names.filter((x) => x.endsWith('.json'))) {
    const file = path.join(dir, n);
    try {
      const e = JSON.parse(await fs.promises.readFile(file, 'utf8'));
      if (typeof e?.path !== 'string' || typeof e?.content !== 'string') { await fs.promises.rm(file, { force: true }); continue; }
      const disk = await readTextFile(e.path);
      if (!disk) continue;                                            // file gone or binary: nothing to restore into
      if (nl(disk.text) === nl(e.content)) { await fs.promises.rm(file, { force: true }); continue; }
      out.push({ path: e.path, name: path.basename(e.path), content: e.content, ts: Number(e.ts) || 0 });
    } catch {}
  }
  return out;
}

export async function clearJournal(ws: string): Promise<void> {
  await fs.promises.rm(dirFor(ws), { recursive: true, force: true });
}
