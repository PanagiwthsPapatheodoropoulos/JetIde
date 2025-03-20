/** POST JSON and throw a readable Error when the server (or the network) says no. */
export async function postJson<T = any>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
export async function postFile<T = any>(url: string, file: Blob): Promise<T> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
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
