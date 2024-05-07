import { useSyncExternalStore } from 'react';
import type { IDEContextType } from '../context/IDEContext';

let value: IDEContextType | null = null;
const listeners = new Set<() => void>();

export const ideStore = {
  get: () => value as IDEContextType,
  /** render-phase assignment (idempotent) so children never see null; notify happens in a layout effect */
  assign(v: IDEContextType) { value = v; },
  notify() { listeners.forEach((l) => l()); },
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
};

/** The selector MUST return a primitive / stable reference. Re-renders only when that value changes. */
export function useIDESelect<T>(sel: (s: IDEContextType) => T): T {
  return useSyncExternalStore(ideStore.subscribe, () => sel(ideStore.get()));
}

/** Always-current action forwarders: calling them never needs a re-render. */
export const ideActions = new Proxy({} as IDEContextType, {
  get: (_t, key: string) => (...args: any[]) => (ideStore.get() as any)[key](...args),
});