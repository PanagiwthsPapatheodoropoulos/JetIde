const DEFAULT_TIMEOUT_MS = 120_000;

export interface PostOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number, externalSignal?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController();
  let timedOut = false;
  const onAbort = () => ctrl.abort();
  if (externalSignal) {
    if (externalSignal.aborted) ctrl.abort();
    else externalSignal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs) : null;
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e: any) {
    if (timedOut) {
      const err: any = new Error(`Request timed out after ${Math.round(timeoutMs / 1000)}s`);
      err.status = 408;
      throw err;
    }
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

/** POST JSON and throw a readable Error when the server (or the network) says no. */
export async function postJson<T = any>(url: string, body: unknown, opts?: PostOptions): Promise<T> {
  const res = await fetchWithTimeout(
    url,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    opts?.signal,
  );
  let data: any = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data || data.success === false) {
    const err: any = new Error(data?.error || data?.output || `Request failed (${res.status})`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data as T;
}

/** Streams a file as the raw request body (no base64, no 32 MB JSON cap). Same error shape as postJson. */
export async function postFile<T = any>(url: string, file: Blob, opts?: PostOptions): Promise<T> {
  const res = await fetchWithTimeout(
    url,
    { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file },
    opts?.timeoutMs ?? 10 * 60_000,
    opts?.signal,
  );
  let data: any = null;
  try { data = await res.json(); } catch {}
  if (!res.ok || !data || data.success === false) {
    const err: any = new Error(data?.error || `Request failed (${res.status})`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data as T;
}
