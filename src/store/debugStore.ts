import { useSyncExternalStore } from 'react';

export interface DebugFrame { id: number; name: string; path?: string; line: number; column: number }
export interface DebugVar { name: string; value: string; type?: string; ref: number }
export interface DebugScope { name: string; ref: number }
export interface BpMeta { condition?: string; logMessage?: string; hitCondition?: string }
export type DebugStatus = 'idle' | 'starting' | 'running' | 'stopped';
export interface DebugState {
  status: DebugStatus;
  reason: string;
  frames: DebugFrame[];
  activeFrame: number;
  scopes: DebugScope[];
  vars: Record<number, DebugVar[]>;
  output: Array<{ category: string; text: string }>;
  breakpoints: Record<string, number[]>;
  bpMeta: Record<string, Record<number, BpMeta>>;
  watches: string[];
  repl: Array<{ expr: string; result?: string; error?: string }>;
  exceptionAvailable: Array<{ filter: string; label: string }>;
  exceptionFilters: string[];
  threads: Array<{ id: number; name: string }>;
  activeThread: number | null;
}

let state: DebugState = {
  status: 'idle',
  reason: '',
  frames: [],
  activeFrame: 0,
  scopes: [],
  vars: {},
  output: [],
  breakpoints: {},
  bpMeta: {},
  watches: [],
  repl: [],
  exceptionAvailable: [],
  exceptionFilters: [],
  threads: [],
  activeThread: null,
};
const listeners = new Set<() => void>();

export const debugStore = {
  get: () => state,
  set(updater: (p: DebugState) => DebugState) { state = updater(state); listeners.forEach((l) => l()); },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};

export const useDebug = () => useSyncExternalStore(debugStore.subscribe, debugStore.get);
export const useDebugStatus = () => useSyncExternalStore(debugStore.subscribe, () => state.status);
export const useBreakpoints = () => useSyncExternalStore(debugStore.subscribe, () => state.breakpoints);
export const useBpMeta = () => useSyncExternalStore(debugStore.subscribe, () => state.bpMeta);
export const useWatches = () => useSyncExternalStore(debugStore.subscribe, () => state.watches);
export const useCurrentFrame = () =>
  useSyncExternalStore(debugStore.subscribe, () =>
    state.status === 'stopped' ? state.frames.find((f) => f.id === state.activeFrame) ?? null : null);