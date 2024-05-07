import { useEffect, useState, useSyncExternalStore } from 'react';

const contents = new Map<string, string>();
let modified: ReadonlySet<string> = new Set();
let version = 0;
const listeners = new Set<() => void>();
const emit = () => { version++; listeners.forEach((l) => l()); };
const setModified = (id: string, on: boolean) => {
  if (modified.has(id) === on) return;
  const next = new Set(modified);
  if (on) next.add(id); else next.delete(id);
  modified = next;
};

export const tabStore = {
  subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; },
  getContent: (id: string) => contents.get(id) ?? '',
  isModified: (id: string) => modified.has(id),
  setContent(id: string, content: string, dirty: boolean) {
    if (contents.get(id) === content && modified.has(id) === dirty) return;
    contents.set(id, content);
    setModified(id, dirty);
    emit();
  },
  markSavedIf(id: string, content: string) {
    if (contents.get(id) === content && modified.has(id)) { setModified(id, false); emit(); }
  },
  rename(oldId: string, newId: string) {
    if (oldId === newId || !contents.has(oldId)) return;
    contents.set(newId, contents.get(oldId)!);
    contents.delete(oldId);
    if (modified.has(oldId)) { const n = new Set(modified); n.delete(oldId); n.add(newId); modified = n; }
    emit();
  },
  remove(ids: string[]) {
    let changed = false;
    let next: Set<string> | null = null;
    for (const id of ids) {
      if (contents.delete(id)) changed = true;
      if (modified.has(id)) { next ??= new Set(modified); next.delete(id); changed = true; }
    }
    if (next) modified = next;
    if (changed) emit();
  },
  clear() { contents.clear(); modified = new Set(); emit(); },
};

/** Re-renders ONLY when this tab's text changes. Pass undefined to subscribe to nothing. */
export const useTabContent = (id?: string | null): string =>
  useSyncExternalStore(tabStore.subscribe, () => (id ? contents.get(id) ?? '' : ''));

export const useModifiedIds = (): ReadonlySet<string> =>
  useSyncExternalStore(tabStore.subscribe, () => modified);

/** Same, but settles `ms` after the last keystroke (status bar, problems, outline...). */
export function useDebouncedTabContent(id?: string | null, ms = 300): string {
  const [v, setV] = useState(() => (id ? tabStore.getContent(id) : ''));
  useEffect(() => {
    const read = () => (id ? tabStore.getContent(id) : '');
    setV(read());
    let t: any;
    const off = tabStore.subscribe(() => { clearTimeout(t); t = setTimeout(() => setV(read()), ms); });
    return () => { off(); clearTimeout(t); };
  }, [id, ms]);
  return v;
}

export function useContentVersion(ms = 300): number {
  const [v, setV] = useState(version);
  useEffect(() => {
    let t: any;
    const off = tabStore.subscribe(() => { clearTimeout(t); t = setTimeout(() => setV(version), ms); });
    return () => { off(); clearTimeout(t); };
  }, [ms]);
  return v;
}

// ---- cursor: also moved out of React context (it re-rendered every consumer on every arrow key) ----
let cursor = { line: 1, col: 1 };
const cursorListeners = new Set<() => void>();
export const cursorStore = {
  get: () => cursor,
  set(p: { line: number; col: number }) {
    if (p.line === cursor.line && p.col === cursor.col) return;
    cursor = { line: p.line, col: p.col };
    cursorListeners.forEach((l) => l());
  },
  subscribe(l: () => void) { cursorListeners.add(l); return () => { cursorListeners.delete(l); }; },
};
export const useCursorPosition = () => useSyncExternalStore(cursorStore.subscribe, cursorStore.get);