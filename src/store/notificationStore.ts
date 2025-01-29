import { useSyncExternalStore } from 'react';

export interface NotificationEntry { id: number; msg: string; time: number }
interface State { toast: string | null; history: NotificationEntry[] }

let state: State = { toast: null, history: [] };
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const set = (p: Partial<State>) => { state = { ...state, ...p }; emit(); };
const arm = (ms: number) => {
  if (timer) clearTimeout(timer);
  timer = ms > 0 ? setTimeout(() => { timer = null; set({ toast: null }); }, ms) : null;
};
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const notificationStore = {
  get: () => state,
  subscribe,
  /** Toast + history entry. Errors (✗ prefix) stay longer. */
  notify: (msg: string, ms: number = msg.startsWith('✗') ? 8000 : 5000): void => {
    set({ toast: msg, history: [{ id: Date.now() + Math.random(), msg, time: Date.now() }, ...state.history].slice(0, 50) });
    arm(ms);
  },
  /** Toast only (progress text such as "Pulling..."). ms = 0 keeps it until replaced / cleared. */
  show: (msg: string | null, ms = 0): void => { set({ toast: msg }); arm(msg ? ms : 0); },
  clearHistory: (): void => set({ history: [] }),
};

export const useNotificationState = () => useSyncExternalStore(subscribe, () => state);
export const useToast = () => useSyncExternalStore(subscribe, () => state.toast);
