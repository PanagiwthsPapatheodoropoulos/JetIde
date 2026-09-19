import { useSyncExternalStore } from 'react';
import { backoff } from '../utils/backoff';
import { androidWsUrl, getAndroidState } from './androidStore';

export interface LogEntry { id: number; t: string; pid: number; tid: number; level: string; tag: string; msg: string }
export type LogStatus = 'idle' | 'connecting' | 'live' | 'ended';

const MAX = 20000;
let entries: LogEntry[] = [];
let version = 0;
let status: LogStatus = 'idle';
let dropped = 0;
let serial = '';
let pkg = '';
let ws: WebSocket | null = null;
let retry: any = null;
let attempt = 0;
const listeners = new Set<() => void>();
const bump = () => { version++; listeners.forEach((l) => l()); };

function open() {
  if (!serial) return;
  status = 'connecting'; bump();
  const s = new WebSocket(androidWsUrl({ channel: 'logcat', serial, package: pkg }));
  ws = s;
  s.onopen = () => { attempt = 0; };
  s.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data);
      if (m.type === 'ready') { status = 'live'; bump(); }
      else if (m.type === 'logs') {
        for (const x of m.entries) entries.push(x);
        if (m.dropped) dropped += m.dropped;
        if (entries.length > MAX + 5000) entries = entries.slice(-MAX);
        bump();
      } else if (m.type === 'cleared') { entries = []; bump(); }
    } catch { }
  };
  s.onclose = () => {
    if (ws !== s) return;
    ws = null; status = 'ended'; bump();
    const still = getAndroidState().devices.some((d) => d.serial === serial && d.state === 'device');   // only retry while the device is there
    if (serial && still) retry = setTimeout(open, backoff(attempt++));
  };
  s.onerror = () => s.close();
}

export const logcat = {
  /** Idempotent: keeps the stream (and the buffer) alive while the panel is closed. */
  ensure(newSerial: string | null) {
    if (!newSerial) { this.disconnect(); return; }
    if (newSerial === serial && ws) return;
    this.disconnect();
    serial = newSerial; entries = []; dropped = 0;
    open();
  },
  disconnect() {
    clearTimeout(retry); retry = null;
    const s = ws; ws = null; serial = '';
    try { s?.close(); } catch { }
    if (status !== 'idle') { status = 'idle'; bump(); }
  },
  setPackage(p: string) {
    pkg = p;
    entries = []; bump();
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ cmd: 'package', package: p }));
  },
  clear() {
    entries = []; bump();
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ cmd: 'clear' }));
  },
  entries: () => entries,
  status: () => status,
  dropped: () => dropped,
  serial: () => serial,
};

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useLogcatVersion = () => useSyncExternalStore(subscribe, () => version);