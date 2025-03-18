import { authToken, waitForBackend } from './backend';

/** Everything the app stores as `jetide_*` is persisted to ~/.jetide/settings.json by the backend (shared by Electron + browser).
 *  Every key carries the time of its last write, so windows merge per key: the newest write wins. */
const EPHEMERAL = new Set(['jetide_pending_ws']);
const syncable = (k: string) => k.startsWith('jetide_') && !EPHEMERAL.has(k);
const TIMES_KEY = 'jb_sync_times';            // deliberately NOT jetide_*: local bookkeeping, never synced

let pendingSet: Record<string, string> = {};
let pendingRemove = new Set<string>();
let times: Record<string, number> = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let suppress = false;
let patched = false;

const loadTimes = () => { try { const v = JSON.parse(localStorage.getItem(TIMES_KEY) || '{}'); times = v && typeof v === 'object' ? v : {}; } catch { times = {}; } };
const saveTimes = () => { try { localStorage.setItem(TIMES_KEY, JSON.stringify(times)); } catch {} };
const stampsFor = (keys: Iterable<string>) => { const o: Record<string, number> = {}; for (const k of keys) o[k] = times[k] ?? Date.now(); return o; };

const schedule = () => { if (!timer) timer = setTimeout(() => { void push(); }, 800); };

async function push(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  const set = pendingSet;
  const remove = [...pendingRemove];
  if (!Object.keys(set).length && !remove.length) return;
  pendingSet = {};
  pendingRemove = new Set();
  saveTimes();
  try {
    const r = await fetch('/api/store', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ set, remove, times: stampsFor([...Object.keys(set), ...remove]) }),
    });
    if (!r.ok) throw new Error(String(r.status));
  } catch {
    for (const [k, v] of Object.entries(set)) if (!(k in pendingSet) && !pendingRemove.has(k)) pendingSet[k] = v;
    for (const k of remove) if (!(k in pendingSet)) pendingRemove.add(k);
    timer = setTimeout(() => { timer = null; void push(); }, 10_000);       // backend down: retry later
  }
}

function beacon(): void {
  const set = pendingSet;
  const remove = [...pendingRemove];
  if (!Object.keys(set).length && !remove.length) return;
  saveTimes();
  const tok = authToken();
  try {
    const body = JSON.stringify({ set, remove, times: stampsFor([...Object.keys(set), ...remove]) });
    const ok = navigator.sendBeacon(`/api/store${tok ? `?token=${encodeURIComponent(tok)}` : ''}`, new Blob([body], { type: 'application/json' }));
    if (ok) { pendingSet = {}; pendingRemove = new Set(); }
  } catch {}
}

function patch(): void {
  if (patched) return;
  patched = true;
  const proto = Storage.prototype;
  const setItem = proto.setItem;
  const removeItem = proto.removeItem;
  proto.setItem = function (this: Storage, k: string, v: string) {
    setItem.call(this, k, v);
    if (!suppress && this === localStorage && syncable(k)) { times[k] = Date.now(); pendingSet[k] = String(v); pendingRemove.delete(k); schedule(); }
  };
  proto.removeItem = function (this: Storage, k: string) {
    removeItem.call(this, k);
    if (!suppress && this === localStorage && syncable(k)) { times[k] = Date.now(); delete pendingSet[k]; pendingRemove.add(k); schedule(); }
  };
  window.addEventListener('pagehide', beacon);
  document.addEventListener('visibilitychange', () => { if (document.hidden) void push(); });
}

/** Per key, the newest write wins. Ties and legacy un-stamped data: the backend copy wins. Never blocks longer than `timeoutMs`. */
export async function hydrateStore(timeoutMs = 2500): Promise<void> {
  patch();
  loadTimes();
  if (!(await waitForBackend(timeoutMs))) return;
  try {
    const d = await (await fetch('/api/store')).json();
    const remote: Record<string, string> = d && typeof d.values === 'object' && d.values ? d.values : {};
    const rStamp: Record<string, number> = d && typeof d.stamps === 'object' && d.stamps ? d.stamps : {};
    const stampOf = (k: string) => Number(rStamp[k]) || 0;
    const localKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i)!; if (syncable(k)) localKeys.push(k); }
    suppress = true;
    try {
      for (const [k, v] of Object.entries(remote)) {
        if (!syncable(k) || typeof v !== 'string') continue;
        const mine = localStorage.getItem(k);
        if (mine === v) { times[k] = Math.max(times[k] ?? 0, stampOf(k)); continue; }
        if (mine === null || stampOf(k) >= (times[k] ?? 0)) { localStorage.setItem(k, v); times[k] = stampOf(k); }
        else pendingSet[k] = mine;                                  // this window wrote it later: push it up
      }
      for (const k of localKeys) {
        if (k in remote) continue;
        if (stampOf(k) > (times[k] ?? 0)) { localStorage.removeItem(k); delete times[k]; }   // deleted elsewhere after our last write
        else { times[k] ??= Date.now(); pendingSet[k] = localStorage.getItem(k) ?? ''; }     // only this browser has it
      }
    } finally { suppress = false; }
    saveTimes();
    if (Object.keys(pendingSet).length) schedule();
  } catch {}
}
