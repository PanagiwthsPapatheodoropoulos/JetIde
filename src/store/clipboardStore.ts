import { useSyncExternalStore } from 'react';

export interface FileClip { paths: string[]; mode: 'copy' | 'cut' }
let clip: FileClip | null = null;
const ls = new Set<() => void>();
export const fileClipboard = {
  get: () => clip,
  set(c: FileClip | null) { clip = c; ls.forEach((l) => l()); },
  subscribe(l: () => void) { ls.add(l); return () => { ls.delete(l); }; },
};
export const useFileClipboard = () => useSyncExternalStore(fileClipboard.subscribe, fileClipboard.get);