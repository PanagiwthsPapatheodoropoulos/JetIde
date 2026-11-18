import { invoke } from '@tauri-apps/api/core';

type NativeEvent =
  | { type: 'request-close' }
  | { type: 'open-file'; filePath: string; name?: string };

/** true inside the Tauri desktop shell (false in a plain browser / `npm run dev`) */
export const isNative: boolean = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

const call = <T = void>(cmd: string, args?: Record<string, unknown>): Promise<T | undefined> =>
  isNative
    ? invoke<T>(cmd, args).catch((e) => { console.warn(`[native] ${cmd} failed`, e); return undefined; })
    : Promise.resolve(undefined);

/** Rust -> renderer events arrive as DOM CustomEvents (no `core:event` permission granted to the page). */
function on<K extends NativeEvent['type']>(type: K, cb: (e: Extract<NativeEvent, { type: K }>) => void): () => void {
  const h = (ev: Event) => {
    const d = (ev as CustomEvent<NativeEvent>).detail;
    if (d && d.type === type) cb(d as Extract<NativeEvent, { type: K }>);
  };
  window.addEventListener('jetide:native', h);
  return () => window.removeEventListener('jetide:native', h);
}

export const native = {
  minimize: () => { void call('window_minimize'); },
  maximize: () => { void call('window_maximize'); },
  close: () => { void call('window_close'); },
  startDrag: () => { void call('window_start_drag'); },
  newWindow: (query = '?newwin=1') => { void call('window_new', { query }); },
  setTitle: (title: string) => { void call('window_set_title', { title }); },
  openExternal: (url: string) => { void call('open_external', { url }); },
  openDirectory: async (defaultPath?: string): Promise<string | null> =>
    (await call<string | null>('dialog_open_directory', { defaultPath: defaultPath ?? null })) ?? null,
  openFile: async (defaultPath?: string): Promise<string | null> =>
    (await call<string | null>('dialog_open_file', { defaultPath: defaultPath ?? null })) ?? null,
  /** the shell asks before closing a window: flush autosaves, confirm only if something is unsaved, then confirmClose() */
  onCloseRequest: (cb: () => void) => on('request-close', () => { void call('window_close_ack'); cb(); }),
  confirmClose: () => { void call('window_confirm_close'); },
  onOpenFile: (cb: (d: { filePath: string; name?: string }) => void) => on('open-file', cb),
};
