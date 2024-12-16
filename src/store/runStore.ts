import { useSyncExternalStore } from 'react';
import { ActiveRunState } from '../types/ide';

let state: ActiveRunState = { isRunning: false, config: null, output: [], exitCode: null, duration: null };
const listeners = new Set<() => void>();

export const runStore = {
  get: () => state,
  set(updater: (prev: ActiveRunState) => ActiveRunState) {
    state = updater(state);
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};

export const useRunState = () => useSyncExternalStore(runStore.subscribe, runStore.get);
// Narrow selectors: these only re-render when the selected value changes, not on every output chunk.
export const useIsRunning = () => useSyncExternalStore(runStore.subscribe, () => state.isRunning);
export const useRunConfig = () => useSyncExternalStore(runStore.subscribe, () => state.config);
