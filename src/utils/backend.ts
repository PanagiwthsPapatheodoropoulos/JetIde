import { takeCurrentOp } from '../store/gitOpStore';

let backendUp = false;
let nativeFetch: typeof fetch | null = null;
let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
const rawFetch = (...a: Parameters<typeof fetch>) => (nativeFetch ?? window.fetch.bind(window))(...a);

let sessionToken: string | null = null;
let tokenInflight: Promise<string | null> | null = null;
const WIN_ID = (() => {
  try {
    let v = sessionStorage.getItem('jetide_win');
    if (!v) { v = Math.random().toString(36).slice(2, 10); sessionStorage.setItem('jetide_win', v); }
    return v;
  } catch { return 'w0'; }
})();
export const windowId = () => WIN_ID;

async function fetchToken(): Promise<string | null> {
  try { const d = await (await rawFetch('/api/session', { cache: 'no-store' })).json(); return typeof d.token === 'string' ? d.token : null; } catch { return null; }
}
/** One refresh at a time; every request that hits a 401 shares it. */
export function refreshToken(): Promise<string | null> {
  return (tokenInflight ??= fetchToken().then((t) => (sessionToken = t)).finally(() => { tokenInflight = null; }));
}
const ensureToken = () => (sessionToken ? Promise.resolve(sessionToken) : refreshToken());
const NO_TOKEN = ['/api/health', '/api/session', '/api/ext/file', '/api/git/askpass'];

/** Injected into index.html by the Vite plugin (dev) or exposed by the Electron preload (`electronAPI.token`). */
export const authToken = (): string => sessionToken || (document.querySelector('meta[name="jetide-token"]') as HTMLMetaElement | null)?.content || (window as any).electronAPI?.token || '';

/** Resolves true as soon as the backend answers; re-checked after a reported failure. */
export async function waitForBackend(maxMs = 30000): Promise<boolean> {
  if (backendUp) return true;
  const start = Date.now();
  let delay = 150;
  while (Date.now() - start < maxMs) {
    try {
      const r = await rawFetch('/api/health', { cache: 'no-store' });
      if (r.ok) { backendUp = true; return true; }
    } catch {}
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 1.6, 2000);
  }
  reportBackendFailure();   // keep probing in the background; fires jetide:backend-up when it finally answers
  return false;
}

/** Called whenever an /api request fails at the network level (dev server / backend restarted or crashed). */
export function reportBackendFailure(): void {
  backendUp = false;
  if (recoveryTimer) return;
  let delay = 1000;
  const probe = async () => {
    try {
      const r = await rawFetch('/api/health', { cache: 'no-store' });
      if (r.ok) {
        backendUp = true;
        recoveryTimer = null;
        sessionToken = null;                 // a restarted backend has a NEW token: sockets must not reconnect with the old one
        await refreshToken();
        // IDEContext re-warms language servers / git / tree, the editor re-pushes its open buffers
        window.dispatchEvent(new CustomEvent('jetide:backend-up'));
        return;
      }
    } catch {}
    delay = Math.min(delay * 1.5, 5000);
    recoveryTimer = setTimeout(probe, delay);
  };
  recoveryTimer = setTimeout(probe, delay);
}

/** Wraps fetch + WebSocket once: session token (refreshed on 401), window id, git operation id, and offline detection. */
export function installBackendWatchdog(): void {
  if (nativeFetch) return;
  nativeFetch = window.fetch.bind(window);

  const NativeWS = window.WebSocket;
  const tagWs = (url: string): string => {
    if (!url.includes('/ws/')) return url;
    const u = new URL(url, window.location.href);
    const tok = authToken();     // session token, else the <meta> token: a socket opened before the first /api/session answer used to carry NO token
    if (tok) u.searchParams.set('token', tok);
    u.searchParams.set('win', WIN_ID);
    return u.toString();
  };
  window.WebSocket = class extends NativeWS {
    constructor(url: string | URL, protocols?: string | string[]) { super(tagWs(String(url)), protocols); }
  } as typeof WebSocket;

  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    let sameOriginApi = false;
    try { const u = new URL(url, window.location.href); sameOriginApi = u.origin === window.location.origin && u.pathname.startsWith('/api/'); } catch {}
    if (!sameOriginApi) return nativeFetch!(input, init);
    const op = takeCurrentOp();                         // read synchronously: gitRun() sets it just before calling fetch()
    const needsToken = !NO_TOKEN.some((p) => url.includes(p));
    const tagged = (tok: string | null): RequestInit => {
      const h = new Headers(init?.headers);
      if (needsToken && tok) h.set('X-JetIDE-Token', tok);
      h.set('X-JetIDE-Window', WIN_ID);
      if (op) h.set('X-JetIDE-Op', op);
      return { ...init, headers: h };
    };
    const p = (async () => {
      let tok = needsToken ? await ensureToken() : null;
      let res = await nativeFetch!(input, tagged(tok));
      if (res.status === 401 && needsToken) {            // backend restarted: new token, retry once
        sessionToken = null;
        tok = await refreshToken();
        if (tok) res = await nativeFetch!(input, tagged(tok));
      }
      return res;
    })();
    if (!url.includes('/api/health')) {
      p.then(
        (res) => { if (res.status === 502 || res.status === 503 || res.status === 504) reportBackendFailure(); },
        (e) => { if (e?.name !== 'AbortError') reportBackendFailure(); }
      );
    }
    return p;
  };
}