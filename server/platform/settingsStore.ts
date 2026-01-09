import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { atomicWrite } from '../fs/fileIO';

export const SETTINGS_FILE = path.join(os.homedir(), '.jetide', 'settings.json');
const KEY_RE = /^jetide_[^\u0000-\u001f]{1,600}$/;      // workspace paths contain ( ) , + # ' ~ ... and can be long
const MAX_VALUE = 1_000_000;
const MAX_KEYS = 4000;

let values: Record<string, string> | null = null;
let stamps: Record<string, number> = {};   // last write time per key; a removed key keeps its stamp as a tombstone
let chain: Promise<void> = Promise.resolve();

function load(): Record<string, string> {
  if (values) return values;
  try {
    const j = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    values = j && typeof j.values === 'object' && j.values ? j.values : {};
    stamps = j && typeof j.stamps === 'object' && j.stamps ? j.stamps : {};
  } catch { values = {}; stamps = {}; }
  return values!;
}

function prune(): void {
  const keys = Object.keys(stamps);
  if (keys.length <= MAX_KEYS * 2) return;
  const v = load();
  const dead = keys.filter((k) => !(k in v)).sort((a, b) => stamps[a] - stamps[b]);   // oldest tombstones first
  for (const k of dead.slice(0, keys.length - MAX_KEYS * 2)) delete stamps[k];
}

function persist(): Promise<void> {
  const snapshot = JSON.stringify({ version: 2, values: load(), stamps }, null, 1);
  chain = chain.catch(() => {}).then(async () => {
    await fs.promises.mkdir(path.dirname(SETTINGS_FILE), { recursive: true, mode: 0o700 });
    await atomicWrite(SETTINGS_FILE, Buffer.from(snapshot), 0o600);
  });
  return chain;
}

export const getStoreValues = (): Record<string, string> => ({ ...load() });
export const getStoreStamps = (): Record<string, number> => { load(); return { ...stamps }; };

export async function applyStoreChanges(set: unknown, remove: unknown, times?: unknown): Promise<void> {
  const v = load();
  const t = times && typeof times === 'object' ? (times as Record<string, unknown>) : {};
  const now = Date.now();
  // a client clock far in the future must not win forever
  const stampOf = (k: string) => { const n = Number(t[k]); return Number.isFinite(n) && n > 0 && n <= now + 60_000 ? n : now; };
  let changed = 0;
  for (const [k, val] of Object.entries(set && typeof set === 'object' ? (set as Record<string, unknown>) : {})) {
    if (!KEY_RE.test(k) || typeof val !== 'string' || val.length > MAX_VALUE) continue;
    const ts = stampOf(k);
    if (ts < (stamps[k] ?? 0)) continue;                       // a newer write from another window already landed
    if (!(k in v) && Object.keys(v).length >= MAX_KEYS) continue;
    v[k] = val; stamps[k] = ts; changed++;
  }
  for (const k of Array.isArray(remove) ? remove : []) {
    if (typeof k !== 'string' || !KEY_RE.test(k)) continue;
    const ts = stampOf(k);
    if (ts < (stamps[k] ?? 0)) continue;
    if (k in v) delete v[k];
    stamps[k] = ts; changed++;
  }
  if (changed) { prune(); await persist(); }
}
