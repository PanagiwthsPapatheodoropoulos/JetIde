import { useSyncExternalStore } from 'react';

export interface GitProgress { op: string; label: string; percent: number | null }
let state: GitProgress | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const gitProgress = {
  get: () => state,
  start(op: string) { state = { op, label: '', percent: null }; emit(); },
  update(op: string, label: string, percent: number) { if (state && state.op === op) { state = { op, label, percent }; emit(); } },
  clear() { if (state) { state = null; emit(); } },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};
export const useGitProgress = () => useSyncExternalStore(gitProgress.subscribe, gitProgress.get);

// the diagnostics socket relays server-side progress as a window event (see monacoLspBridge)
if (typeof window !== 'undefined') {
  window.addEventListener('jetide:git-progress', (e) => {
    const d = (e as CustomEvent).detail || {};
    if (d.op) gitProgress.update(String(d.op), String(d.label || ''), Number(d.percent) || 0);
  });
}
