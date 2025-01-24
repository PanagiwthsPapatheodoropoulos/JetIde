import { RunConfig } from '../types/ide';

const key = (ws: string) => `jetide_configs_${ws}`;
const seenKey = (ws: string) => `jetide_configs_seen_${ws}`;
const selKey = (ws: string) => `jetide_run_selected_${ws}`;
const read = <T>(k: string, d: T): T => { try { const v = JSON.parse(localStorage.getItem(k) || ''); return v ?? d; } catch { return d; } };

export function readSavedConfigs(ws: string): RunConfig[] {
  const v = read<unknown>(key(ws), []);
  return Array.isArray(v) ? (v as RunConfig[]) : [];
}
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
export const hasPendingConfigSave = () => pendingTimer !== null;

/** Debounced write of .jetide/runConfigurations.json (the modal saves on every keystroke). */
function writeConfigFile(ws: string, list: RunConfig[]): void {
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    fetch('/api/run/configs/save', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace: ws, configs: list }),
    }).catch(() => {});
  }, 500);
}

export function saveConfigs(ws: string, list: RunConfig[], notify = true): void {
  try { localStorage.setItem(key(ws), JSON.stringify(list)); } catch {}
  writeConfigFile(ws, list);
  if (notify) window.dispatchEvent(new CustomEvent('jetide:run-configs-changed'));
}

/** The project file wins (it may have been edited by hand or pulled from git); never while a local save is still pending. */
export function adoptFileConfigs(ws: string, fromFile: RunConfig[]): void {
  if (pendingTimer || !fromFile.length) return;
  try { localStorage.setItem(key(ws), JSON.stringify(fromFile)); } catch {}
}
export const readSelectedName = (ws: string): string => { try { return localStorage.getItem(selKey(ws)) || ''; } catch { return ''; } };
export const saveSelectedName = (ws: string, name: string): void => { try { localStorage.setItem(selKey(ws), name); } catch {} };

/** Saved configs + modules detected later. New modules are SAVED when first merged (they used to vanish after one view). */
export function mergeConfigs(ws: string, detected: RunConfig[]): RunConfig[] {
  const saved = readSavedConfigs(ws);
  const seenRaw = read<unknown>(seenKey(ws), []);
  const seen: string[] = Array.isArray(seenRaw) ? (seenRaw as string[]) : [];
  try { localStorage.setItem(seenKey(ws), JSON.stringify([...new Set([...seen, ...detected.map((c) => c.name)])])); } catch {}
  if (!saved.length) return detected;
  const have = new Set(saved.map((c) => c.name));
  const fresh = detected.filter((c) => !have.has(c.name) && !seen.includes(c.name));
  if (!fresh.length) return saved;
  const next = [...saved, ...fresh];
  saveConfigs(ws, next, false);
  return next;
}
