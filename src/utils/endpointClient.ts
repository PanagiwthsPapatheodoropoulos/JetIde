export interface EndpointParam {
  name: string;
  in: 'query' | 'path' | 'header' | 'body';
  type?: string;
  required?: boolean;
  defaultValue?: string;
  description?: string;
}

export interface Endpoint {
  method: string; path: string; file: string; rel: string; line: number; handler: string; framework: string;
  summary?: string; query?: string; body?: string; source?: 'static' | 'openapi' | 'both';
  params?: EndpointParam[];
}
export interface BaseTarget { url: string; source: string; listening: boolean }

/** Everything the user may override for one endpoint. Empty = use the generated value. */
export interface RequestDraft {
  method?: string;
  base?: string;                       // overrides the global base URL (monorepo: Spring on 8080, Next on 3000)
  vars?: Record<string, string>;       // path variables
  queryParams?: Record<string, string>; // query parameter values by name
  customQueryParams?: Array<{ key: string; value: string }>; // custom query parameter key/value rows
  query?: string;                      // raw query override (when user toggles to raw mode)
  headers?: string;                    // "Name: value" per line
  body?: string;
}

export interface ResolvedRequest { method: string; url: string; headers: Record<string, string>; body: string }

export interface TestResult {
  method: string; url: string; at: number;
  status: number; statusText: string; durationMs: number;
  headers: Record<string, string>; body: string; size: number; truncated: boolean; binary: boolean;
  error?: string;
}

export const NO_BODY = new Set(['GET', 'HEAD', 'OPTIONS']);
export const MAX_STORED_BODY = 200_000;
/** Stable across line shifts, so drafts and results survive edits of the source file. */
export const endpointKey = (e: Endpoint) => `${e.method} ${e.path} ${e.rel || 'openapi'}`;

// ---------------------------------------------------------------------------------------------------------------------
// Path variables: {id} {id:int} {id?} :id <int:id> [id] [...slug] [[...slug]] and wildcards
// ---------------------------------------------------------------------------------------------------------------------
const PATH_VAR = /\{\*?([A-Za-z_][\w.-]*)(?::[^}]*)?\??\}|<(?:[\w.]+:)?([A-Za-z_]\w*)>|\[\[?\.\.\.([\w-]+)\]?\]|\[([\w-]+)\]|(?<=\/):([A-Za-z_]\w*)\??/g;
const nameOf = (g: Array<string | undefined>) => g.find((x) => x) ?? '';

export function pathVars(path: string): string[] {
  const out: string[] = [];
  for (const m of path.matchAll(PATH_VAR)) { const n = nameOf(m.slice(1)); if (n && !out.includes(n)) out.push(n); }
  return out;
}

export function defaultFor(name: string): string {
  if (/uuid|guid/i.test(name)) return '00000000-0000-0000-0000-000000000001';
  if (/slug|name|key|code|token|file|handle|user|path/i.test(name)) return 'test';
  return '1';
}

export function fillPath(path: string, vars: Record<string, string> = {}): string {
  return path
    .replace(PATH_VAR, (...a: unknown[]) => {
      const n = nameOf(a.slice(1, 6) as Array<string | undefined>);
      return String(vars[n] || defaultFor(n)).split('/').map(encodeURIComponent).join('/');
    })
    .replace(/\*+/g, 'x');
}

export function buildUrl(base: string, path: string, vars: Record<string, string> | undefined, query: string): string {
  let b = (base || '').trim().replace(/\/+$/, '');
  if (b && !/^[a-z][a-z\d+.-]*:\/\//i.test(b)) b = 'http://' + b;
  const p = fillPath(path, vars);
  const q = (query || '').trim().replace(/^\?/, '');
  return b + (p.startsWith('/') ? p : '/' + p) + (q ? (p.includes('?') ? '&' : '?') + q : '');
}

// ---------------------------------------------------------------------------------------------------------------------
// Headers
// ---------------------------------------------------------------------------------------------------------------------
export function parseHeaderLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (text || '').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('//')) continue;
    const i = t.indexOf(':');
    if (i > 0) out[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return out;
}
const mergeHeaders = (...sets: Array<Record<string, string>>) => {
  const m = new Map<string, [string, string]>();
  for (const s of sets) for (const [k, v] of Object.entries(s)) m.set(k.toLowerCase(), [k, v]);   // later sets win, case-insensitively
  return Object.fromEntries(m.values());
};

// ---------------------------------------------------------------------------------------------------------------------
// Resolve + send
// ---------------------------------------------------------------------------------------------------------------------
export function buildQueryFromDraft(draft: RequestDraft | undefined, ep: Endpoint): string {
  // If the user entered raw query string in raw mode, use it
  if (draft?.query !== undefined) {
    return draft.query.trim().replace(/^\?/, '');
  }

  const parts: string[] = [];
  const knownQuery = ep.params?.filter((p) => p.in === 'query') ?? [];

  // Add structured query params from known parameters
  for (const p of knownQuery) {
    const val = draft?.queryParams?.[p.name];
    if (val !== undefined && val !== '') {
      parts.push(`${encodeURIComponent(p.name)}=${encodeURIComponent(val)}`);
    }
  }

  // Also include any queryParams in draft that weren't in knownQuery
  if (draft?.queryParams) {
    for (const [k, v] of Object.entries(draft.queryParams)) {
      if (v !== '' && !knownQuery.some((p) => p.name === k)) {
        parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
      }
    }
  }

  // Include custom key-value rows
  if (draft?.customQueryParams) {
    for (const row of draft.customQueryParams) {
      if (row.key.trim()) {
        parts.push(`${encodeURIComponent(row.key.trim())}=${encodeURIComponent(row.value)}`);
      }
    }
  }

  if (parts.length > 0) return parts.join('&');

  // If no draft values at all, fall back to ep.query (if OpenAPI had required query params)
  return ep.query ? ep.query.trim().replace(/^\?/, '') : '';
}

export function resolveRequest(ep: Endpoint, d: RequestDraft | undefined, base: string, globalHeaders: string): ResolvedRequest {
  const draft = d ?? {};
  const method = (draft.method || (/^(ANY|USE|ALL)$/.test(ep.method) ? 'GET' : ep.method)).toUpperCase();
  const query = buildQueryFromDraft(draft, ep);
  return {
    method,
    url: buildUrl(draft.base || base, ep.path, draft.vars, query),
    body: NO_BODY.has(method) ? '' : (draft.body ?? ep.body ?? ''),
    headers: mergeHeaders(parseHeaderLines(globalHeaders), parseHeaderLines(draft.headers ?? '')),
  };
}

/** The custom header makes the request non-"simple", so another website cannot fire it at the local backend. */
const API_HEADERS = { 'Content-Type': 'application/json', 'X-JetIDE-Request': '1' };

export async function getJson<T = any>(url: string): Promise<T | null> {
  try { return (await (await fetch(url, { headers: { 'X-JetIDE-Request': '1' } })).json()) as T; } catch { return null; }
}

/** Resolves with a result for every failure; only rejects with an AbortError so callers can ignore cancelled sends. */
export async function sendRequest(req: ResolvedRequest, signal?: AbortSignal): Promise<TestResult> {
  const base = { method: req.method, url: req.url, at: Date.now() };
  const fail = (error: string): TestResult => ({ ...base, status: 0, statusText: '', durationMs: 0, headers: {}, body: '', size: 0, truncated: false, binary: false, error });
  try {
    const r = await fetch('/api/dev/http-test', { method: 'POST', headers: API_HEADERS, body: JSON.stringify(req), signal });
    let d: any = null;
    try { d = await r.json(); } catch { /* not JSON */ }
    if (!d) return fail(`IDE backend answered HTTP ${r.status}`);
    if (!d.success) return fail(d.error || `Request failed (${r.status})`);
    const body = String(d.body ?? '');
    return {
      ...base, url: d.url || req.url, status: d.status, statusText: d.statusText ?? '', durationMs: d.durationMs ?? 0,
      headers: d.headers ?? {}, body: body.length > MAX_STORED_BODY ? body.slice(0, MAX_STORED_BODY) : body,
      size: d.size ?? body.length, truncated: !!d.truncated || body.length > MAX_STORED_BODY, binary: !!d.binary,
    };
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    return fail(e?.message || 'Request failed');
  }
}

export function toCurl(r: ResolvedRequest): string {
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const parts = ['curl', '-i', '-X', r.method, q(r.url)];
  for (const [k, v] of Object.entries(r.headers)) parts.push('-H', q(`${k}: ${v}`));
  if (r.body) parts.push('--data-raw', q(r.body));
  return parts.join(' ');
}

export function prettyBody(body: string, contentType = ''): string {
  const t = body.trim();
  if (/json/i.test(contentType) || /^[[{]/.test(t)) { try { return JSON.stringify(JSON.parse(t), null, 2); } catch { /* not JSON */ } }
  return body;
}

export const fmtMs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)}s` : `${Math.round(ms)}ms`);
export const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

// ---------------------------------------------------------------------------------------------------------------------
// Persistence (per workspace, this browser only; saved headers may contain tokens - keep them to dev credentials)
// ---------------------------------------------------------------------------------------------------------------------
export function loadJson<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : fallback; } catch { return fallback; }
}
export function saveJson(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota / private mode */ }
}
