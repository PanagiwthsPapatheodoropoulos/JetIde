import * as fs from 'fs';
import * as path from 'path';
import { isExcludedPath } from './excludes';
import { syncToHost } from '../platform/hostSync';

export interface FsChange { path: string; type: 1 | 2 | 3 }   // LSP FileChangeType: created / changed / deleted
type Sink = (changes: FsChange[], info: { repo: boolean }) => void;

const IS_LINUX = process.platform === 'linux';
const norm = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
const ownWrites = new Map<string, number>();
const GIT_RELEVANT = /^\.git\/(HEAD|index|packed-refs|refs\/|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|REBASE_HEAD|ORIG_HEAD)/;

/** Watches per root: a fraction of the kernel's inotify limit, so we never starve the user's other tools. */
function watchBudget(): number {
  try {
    const n = Number(fs.readFileSync('/proc/sys/fs/inotify/max_user_watches', 'utf8'));
    return Math.max(300, Math.min(4000, Math.floor(n / 8)));
  } catch { return 600; }
}
const MAX_WATCHES = IS_LINUX ? watchBudget() : 600;

interface Root { root: string; ws: Map<string, fs.FSWatcher> }
const roots = new Map<string, Root>();
let sink: Sink = () => {};
let pending = new Map<string, FsChange>();
let repoTouched = false;
let timer: NodeJS.Timeout | null = null;

export const onWorkspaceChange = (cb: Sink) => { sink = cb; };

/** Call right before the IDE writes a file itself: the editor already knows about it. */
export function noteOwnWrite(p: string): void {
  if (ownWrites.size > 500) ownWrites.clear();
  ownWrites.set(norm(p), Date.now());
  syncToHost('own-write', p);                 // the native watcher owns the real subscription now
}

const MAX_BATCH = 1000;
const MAX_TOTAL = 100_000;
function flush(): void {
  timer = null;
  const all = [...pending.values()];
  const repo = repoTouched;
  pending = new Map();
  repoTouched = false;
  if (!all.length) { if (repo) sink([], { repo: true }); return; }
  const capped = all.slice(0, MAX_TOTAL);
  for (let i = 0; i < capped.length; i += MAX_BATCH) sink(capped.slice(i, i + MAX_BATCH), { repo: repo && i === 0 });   // nothing is dropped any more
  if (all.length > MAX_TOTAL) sink([], { repo: true });      // too many to list: force a full refresh
}
const schedule = () => { if (!timer) timer = setTimeout(flush, 600); };

function handle(r: Root, dir: string, ev: string, file: string | Buffer | null): void {
  if (!file) return;
  const abs = path.join(dir, String(file));
  const rel = path.relative(r.root, abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return;
  if (path.basename(abs).startsWith('.jetide-tmp-')) return;          // our own atomic-write temp files
  if (rel === '.git' || rel.startsWith('.git/')) {
    if (GIT_RELEVANT.test(rel)) { repoTouched = true; schedule(); }  // objects / logs churn is noise
    return;
  }
  if (isExcludedPath(rel, r.root)) return;
  const t = ownWrites.get(norm(abs));
  if (t && Date.now() - t < 1500) return;
  const exists = fs.existsSync(abs);
  if (IS_LINUX && ev === 'rename' && exists) {                 // a new folder must be watched too (inotify is per directory)
    try { if (fs.statSync(abs).isDirectory()) attachTree(r, abs); } catch {}
  }
  pending.set(abs, { path: abs, type: !exists ? 3 : ev === 'rename' ? 1 : 2 });
  schedule();
}

function attach(r: Root, dir: string, recursive: boolean): void {
  if (r.ws.has(dir) || r.ws.size >= MAX_WATCHES) return;
  try {
    const w = fs.watch(dir, { recursive, persistent: false }, (ev, file) => handle(r, dir, ev, file));
    w.on('error', () => { try { w.close(); } catch {} r.ws.delete(dir); });
    r.ws.set(dir, w);
  } catch {}
}
const closeRoot = (r: Root) => { for (const w of r.ws.values()) { try { w.close(); } catch {} } r.ws.clear(); };

/** Linux: watch every non-excluded folder (depth <= 8) until the budget is spent. */
function attachTree(r: Root, dir: string, depth = 0): void {
  if (r.ws.size >= MAX_WATCHES) return;
  attach(r, dir, false);
  if (depth >= 8) return;
  let ents: fs.Dirent[];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.isDirectory() && !e.name.startsWith('.') && !isExcludedPath(e.name, r.root)) attachTree(r, path.join(dir, e.name), depth + 1);
  }
}

/** Idempotent. Windows / macOS use one native recursive watch; Linux (inotify = one watch per directory) watches the root,
 *  .git, and first-level folders, plus any folder the user expands in the tree (watchDirectory). Max 4 roots (multi-window). */
export function watchRoot(rootPath: string): void {
  const root = path.resolve(rootPath);
  const k = norm(root);
  const known = roots.get(k);
  if (known) { roots.delete(k); roots.set(k, known); return; }
  while (roots.size >= 4) { const [ok, old] = roots.entries().next().value as [string, Root]; closeRoot(old); roots.delete(ok); }
  const r: Root = { root, ws: new Map() };
  roots.set(k, r);
  if (!IS_LINUX) { attach(r, root, true); return; }
  attach(r, root, false);
  attach(r, path.join(root, '.git'), false);
  attach(r, path.join(root, '.git', 'refs', 'heads'), false);
  attachTree(r, root);
}

export function watchDirectory(dir: string): void {
  if (!IS_LINUX) return;
  const abs = path.resolve(dir);
  for (const r of roots.values()) {
    const rel = path.relative(r.root, abs);
    if (!rel.startsWith('..') && !path.isAbsolute(rel) && !isExcludedPath(rel, r.root)) attach(r, abs, false);
  }
}
