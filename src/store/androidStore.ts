import { useSyncExternalStore } from 'react';
import { backoff, whenVisible } from '../utils/backoff';

export interface AndroidDevice {
  serial: string; state: string; name: string; model: string; manufacturer: string; release: string; sdk: string; abi: string;
  emulator: boolean; avd?: string; booted: boolean; transport: 'usb' | 'wifi' | 'emulator';
}
export interface AndroidAvd { name: string; display: string; device: string; api: string; tag: string; abi: string; playStore: boolean }
export interface AndroidEnv { sdkRoot: string | null; adb: boolean; emulator: boolean; avdmanager: boolean; sdkmanager: boolean; scrcpy: boolean; flutter: boolean }
interface AndroidState { env: AndroidEnv | null; avds: AndroidAvd[]; devices: AndroidDevice[]; selected: string | null; booting: string | null; mobileProject: boolean; loaded: boolean }

const SEL_KEY = 'jetide_android_selected';
const readSel = (): string | null => { try { return localStorage.getItem(SEL_KEY); } catch { return null; } };
const listeners = new Set<() => void>();
let state: AndroidState = { env: null, avds: [], devices: [], selected: null, booting: null, mobileProject: false, loaded: false };
const set = (p: Partial<AndroidState>) => { state = { ...state, ...p }; listeners.forEach((l) => l()); };

export async function androidCall<T = any>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const d = await res.json();
  if (!d?.success) throw new Error(d?.error || 'Request failed');
  return d;
}
export function androidWsUrl(params: Record<string, string>): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws/android?${new URLSearchParams(params)}`;
}

function persist(serial: string | null) {
  if (serial) { try { localStorage.setItem(SEL_KEY, serial); } catch { } }
  void androidCall('/api/android/select', { serial: serial ?? '' }).catch(() => { });    // the backend debug plan needs it too
}

function reconcile(devices: AndroidDevice[]) {
  let { selected, booting } = state;
  const online = devices.filter((d) => d.state === 'device');
  if (selected && !devices.some((d) => d.serial === selected)) selected = null;
  if (booting) {
    const d = online.find((x) => x.avd === booting && x.booted);
    if (d) { selected = d.serial; booting = null; }
  }
  if (!selected && online.length) {
    const pref = readSel();
    selected = (online.find((d) => d.serial === pref) ?? online.find((d) => d.booted) ?? online[0]).serial;
  }
  const changed = selected !== state.selected;
  set({ devices, selected, booting });
  if (changed) persist(selected);
}

let curWs: string | null = null;
let started = false;
let socket: WebSocket | null = null;
let attempt = 0;

async function loadEnv() {
  try {
    const d = await androidCall(`/api/android/env${curWs ? `?path=${encodeURIComponent(curWs)}` : ''}`);
    const p = d.project || {};
    const mobileProject = !!(p.android?.length || p.flutter?.length || p.reactNative?.length);
    set({ env: d.env, mobileProject, loaded: true });
    if (mobileProject && !started) {
      started = true;
      void connect();
      void refreshAvds();
      window.addEventListener('focus', () => { if (state.mobileProject) void refreshAvds(); });
    }
  } catch { set({ loaded: true }); }
}
async function refreshAvds() {
  try { set({ avds: (await androidCall('/api/android/avds')).avds }); } catch { }
}
async function connect() {
  await whenVisible();
  const ws = new WebSocket(androidWsUrl({ channel: 'devices' }));
  socket = ws;
  ws.onopen = () => { attempt = 0; };
  ws.onmessage = (e) => { try { const m = JSON.parse(e.data); if (m.type === 'devices' && Array.isArray(m.devices)) reconcile(m.devices); } catch { } };
  ws.onclose = () => { if (socket === ws) socket = null; setTimeout(connect, backoff(attempt++)); };
  ws.onerror = () => ws.close();
}

export const androidClient = {
  start(workspace: string) {
    if (curWs !== workspace) { curWs = workspace; void loadEnv(); }
  },
  reloadEnv: () => loadEnv(),
  refreshAvds,
  select(serial: string | null) { set({ selected: serial }); persist(serial); },
  /** Starts an AVD; the device is selected automatically once it has finished booting. */
  async startAvd(name: string, o: { coldBoot?: boolean; wipeData?: boolean } = {}) {
    await androidCall('/api/android/avd/start', { name, ...o });
    set({ booting: name });
    setTimeout(() => { if (state.booting === name) set({ booting: null }); }, 180_000);
  },
  selectedOnline(): string | null {
    const d = state.devices.find((x) => x.serial === state.selected && x.state === 'device');
    return d ? d.serial : null;
  },
};

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useAndroid = () => useSyncExternalStore(subscribe, () => state);
export const useAndroidRelevant = () => useSyncExternalStore(subscribe, () => state.loaded && state.mobileProject);
export const getAndroidState = () => state;