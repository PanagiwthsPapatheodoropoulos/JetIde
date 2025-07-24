import * as http from 'http';
import * as https from 'https';
import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { listFilesAsync } from '../languageEngine/languageDefinitionEngine';
import type { Endpoint, EndpointParam } from './endpointScanners';

// ---------------------------------------------------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------------------------------------------------
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const NO_BODY = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Headers Node must compute itself, or that would let a request smuggle / hop. */
const BLOCKED_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'keep-alive', 'proxy-authorization', 'proxy-connection']);
const MAX_REQ_BODY = 5 * 1024 * 1024;
const MAX_RES_BODY = 1024 * 1024;
const MAX_ACTIVE = 16;
const TEXTUAL = /^(text\/|application\/(json|[\w.+-]*\+json|xml|[\w.+-]*\+xml|javascript|x-www-form-urlencoded|graphql|yaml|x-ndjson)|image\/svg)/i;

export class HttpTestError extends Error {
  status: number; code?: string;
  constructor(message: string, status = 400, code?: string) { super(message); this.status = status; this.code = code; }
}

// ---------------------------------------------------------------------------------------------------------------------
// Target validation: loopback only, and we dial the literal loopback addresses ourselves (no DNS => no rebinding)
// ---------------------------------------------------------------------------------------------------------------------
const isLoopbackName = (h: string) => /^localhost$/i.test(h) || /^127(\.\d{1,3}){3}$/.test(h) || h === '[::1]' || h === '::1';

export function parseTarget(raw: string): URL {
  if (raw.length > 8192) throw new HttpTestError('URL is too long');
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpTestError('Invalid URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpTestError('Only http:// and https:// URLs are allowed');
  if (u.username || u.password) throw new HttpTestError('Credentials in the URL are not supported: use an Authorization header');
  const addrs = loopbackAddresses(u.hostname);
  if (!isLoopbackName(u.hostname) || addrs.some((a) => net.isIP(a) === 0)) {
    throw new HttpTestError('Only localhost / loopback URLs can be tested from the IDE', 403);
  }
  return u;
}

function loopbackAddresses(hostname: string): string[] {
  if (/^localhost$/i.test(hostname)) return ['127.0.0.1', '::1'];     // IPv4 first; many dev servers only bind one of the two
  return [hostname.replace(/^\[|\]$/g, '')];
}

function sanitizeHeaders(raw: unknown): { headers: Record<string, string>; ignored: string[] } {
  const headers: Record<string, string> = {};
  const ignored: string[] = [];
  if (!raw || typeof raw !== 'object') return { headers, ignored };
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    const name = k.trim();
    const val = String(v);
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) throw new HttpTestError(`Invalid header name "${name.slice(0, 40)}"`);
    if (BLOCKED_HEADERS.has(name.toLowerCase())) { ignored.push(name); continue; }
    if (/[\r\n\0]/.test(val) || val.length > 8192) throw new HttpTestError(`Invalid value for header "${name}"`);
    if (++n > 64) throw new HttpTestError('Too many headers (max 64)');
    headers[name] = val;
  }
  return { headers, ignored };
}

const inferContentType = (body: string) => {
  const t = body.trimStart();
  if (/^[[{]/.test(t)) return 'application/json';
  if (/^[\w%.+-]+=[^\s]*(&[\w%.+-]+=[^\s]*)*$/.test(t.trim())) return 'application/x-www-form-urlencoded';
  return 'text/plain; charset=utf-8';
};

// ---------------------------------------------------------------------------------------------------------------------
// One raw request. Node's http(s) module: never follows redirects, streams the body so it can be capped,
// and may talk to self-signed dev certificates (loopback only - guaranteed by parseTarget).
// ---------------------------------------------------------------------------------------------------------------------
interface RawResult { status: number; statusText: string; headers: Record<string, string>; body: Buffer; truncated: boolean; totalBytes: number; durationMs: number; remote: string }

function requestOnce(u: URL, address: string, method: string, headers: Record<string, string>, body: Buffer | null, timeoutMs: number, maxBytes: number): Promise<RawResult> {
  return new Promise((resolve, reject) => {
    const secure = u.protocol === 'https:';
    const started = process.hrtime.bigint();
    const chunks: Buffer[] = [];
    let kept = 0, total = 0, truncated = false, settled = false;
    let status = 0, statusText = '';
    const resHeaders: Record<string, string> = {};
    let timer: NodeJS.Timeout | undefined;

    const done = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (err) { reject(err); return; }
      resolve({ status, statusText, headers: resHeaders, body: Buffer.concat(chunks), truncated, totalBytes: total, durationMs: Number(process.hrtime.bigint() - started) / 1e6, remote: address });
    };

    const req = (secure ? https : http).request({
      host: address,
      port: u.port ? Number(u.port) : secure ? 443 : 80,
      path: u.pathname + u.search,
      method,
      headers: { ...headers, Host: u.host },
      agent: false,
      ...(secure ? { rejectUnauthorized: false } : {}),
    }, (res) => {
      status = res.statusCode ?? 0;
      statusText = res.statusMessage ?? '';
      for (const [k, v] of Object.entries(res.headers)) resHeaders[k] = Array.isArray(v) ? v.join('\n') : String(v ?? '');
      res.on('data', (c: Buffer) => {
        total += c.length;
        if (kept < maxBytes) {
          const take = c.length > maxBytes - kept ? c.subarray(0, maxBytes - kept) : c;
          chunks.push(take);
          kept += take.length;
        }
        if (total > maxBytes) { truncated = true; done(); req.destroy(); }
      });
      res.on('end', () => done());
      res.on('error', (e) => done(e));
    });
    timer = setTimeout(() => { done(new HttpTestError(`Request timed out after ${Math.round(timeoutMs / 1000)}s`, 504, 'ETIMEDOUT')); req.destroy(); }, timeoutMs);
    req.on('error', (e) => done(e));
    if (body) req.write(body);
    req.end();
  });
}

const RETRY_CODES = new Set(['ECONNREFUSED', 'EADDRNOTAVAIL', 'EHOSTUNREACH', 'ENETUNREACH', 'EAFNOSUPPORT']);

/** `localhost` => try 127.0.0.1 then ::1. Only connection-level failures are retried, so a request is never sent twice. */
async function send(u: URL, method: string, headers: Record<string, string>, body: Buffer | null, timeoutMs: number, maxBytes: number): Promise<RawResult> {
  let first: unknown;
  for (const a of loopbackAddresses(u.hostname)) {
    try { return await requestOnce(u, a, method, headers, body, timeoutMs, maxBytes); }
    catch (e) { first ??= e; if (!RETRY_CODES.has((e as { code?: string })?.code ?? '')) throw e; }   // report the IPv4 failure, not a missing-IPv6 one
  }
  throw first;
}

function explain(e: unknown, u: URL): HttpTestError {
  if (e instanceof HttpTestError) return e;
  const err = e as { code?: string; message?: string };
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  if (err.code === 'ECONNREFUSED') return new HttpTestError(`Connection refused on port ${port}. Is the app running?`, 502, err.code);
  if (err.code === 'ECONNRESET') return new HttpTestError('Connection reset by the server', 502, err.code);
  if (err.code === 'EPROTO' || /wrong version number|packet length too long/i.test(err.message ?? '')) {
    return new HttpTestError(`TLS handshake failed on port ${port}. Try ${u.protocol === 'https:' ? 'http' : 'https'}:// instead.`, 502, err.code);
  }
  if (err.code === 'HPE_INVALID_CONSTANT' || /parse error/i.test(err.message ?? '')) {
    return new HttpTestError(`Port ${port} did not answer with HTTP (is it a database or another protocol?)`, 502, err.code);
  }
  return new HttpTestError(err.message || 'Request failed', 502, err.code);
}

// ---------------------------------------------------------------------------------------------------------------------
// Public: run one request
// ---------------------------------------------------------------------------------------------------------------------
let active = 0;

export async function runHttpTest(b: any) {
  if (active >= MAX_ACTIVE) throw new HttpTestError('Too many requests in flight, try again in a moment', 429);
  active++;
  let u: URL | null = null;
  try {
    const method = String(b?.method || 'GET').toUpperCase();
    if (!METHODS.has(method)) throw new HttpTestError(`Unsupported method "${method.slice(0, 20)}"`);
    u = parseTarget(String(b?.url ?? ''));
    const { headers, ignored } = sanitizeHeaders(b?.headers);
    const have = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
    const setDefault = (k: string, v: string) => { if (!have.has(k.toLowerCase())) { headers[k] = v; have.add(k.toLowerCase()); } };

    const raw = typeof b?.body === 'string' ? b.body : b?.body == null ? '' : JSON.stringify(b.body);
    let body: Buffer | null = null;
    if (!NO_BODY.has(method) && raw.length) {
      body = Buffer.from(raw, 'utf8');
      if (body.length > MAX_REQ_BODY) throw new HttpTestError('Request body is larger than 5 MB');
      setDefault('Content-Type', inferContentType(raw));
      headers['Content-Length'] = String(body.length);
    } else if (['POST', 'PUT', 'PATCH'].includes(method)) headers['Content-Length'] = '0';
    setDefault('Accept', '*/*');
    setDefault('User-Agent', 'JetIDE-HTTP/1.0');
    setDefault('Accept-Encoding', 'identity');                 // keep responses readable (no gzip/br)

    const timeoutMs = Math.min(Math.max(Number(b?.timeoutMs) || 15_000, 1000), 60_000);
    const r = await send(u, method, headers, body, timeoutMs, MAX_RES_BODY);

    const contentType = r.headers['content-type'] ?? '';
    const textual = TEXTUAL.test(contentType) || (!contentType && !r.body.includes(0));
    return {
      success: true as const,
      url: u.toString(), remote: r.remote,
      status: r.status, statusText: r.statusText, durationMs: Math.round(r.durationMs),
      headers: r.headers, contentType,
      size: r.totalBytes, truncated: r.truncated,
      binary: !textual && r.body.length > 0,
      body: textual ? r.body.toString('utf8') : '',
      ignoredHeaders: ignored,
    };
  } catch (e) {
    throw u ? explain(e, u) : e;
  } finally {
    active--;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Which port is the app on? Config files first, then whatever is actually listening.
// ---------------------------------------------------------------------------------------------------------------------
export interface BaseTarget { url: string; source: string; listening: boolean }

const COMMON_PORTS = [8080, 3000, 5000, 5001, 5173, 8000, 4000, 4200, 4321, 8081, 8888, 9000, 7071];
const CONFIG_FILE = /^(application[\w.-]*\.(properties|ya?ml)|\.env(\..+)?|launchSettings\.json|package\.json|vite\.config\.[cm]?[jt]s)$/i;
const CONFIG_SKIP = /(^|\/)(node_modules|\.git|dist|build|target|bin|obj|vendor|venv|\.venv)\//i;

function tryConnect(host: string, port: number, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const finish = (v: boolean) => { s.destroy(); resolve(v); };
    s.setTimeout(ms, () => finish(false));
    s.once('connect', () => finish(true));
    s.once('error', () => finish(false));
  });
}
const portOpen = async (port: number, ms = 300) => (await tryConnect('127.0.0.1', port, ms)) || (await tryConnect('::1', port, ms));
const portOf = (url: string) => { const u = new URL(url); return Number(u.port) || (u.protocol === 'https:' ? 443 : 80); };

async function configuredTargets(root: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();                                   // url -> source file
  const add = (url: string, source: string) => { if (!out.has(url)) out.set(url, source); };
  const local = (port: string | number, scheme = 'http') => `${scheme}://localhost:${port}`;
  const files = (await listFilesAsync(root))
    .filter((f) => CONFIG_FILE.test(path.basename(f)) && !CONFIG_SKIP.test(path.relative(root, f).replace(/\\/g, '/')))
    .slice(0, 80);
  for (const f of files) {
    let text = '';
    try { if ((await fs.promises.stat(f)).size > 300_000) continue; text = await fs.promises.readFile(f, 'utf8'); } catch { continue; }
    const base = path.basename(f);
    const name = base.toLowerCase();
    let m: RegExpExecArray | null;
    if (name.startsWith('application')) {
      m = /^\s*server\.port\s*[=:]\s*(?:\$\{[\w.]+:)?(\d+)/m.exec(text) ?? /^server:[ \t]*\r?\n(?:[ \t]+[^\r\n]*\r?\n)*?[ \t]+port:\s*(?:\$\{[\w.]+:)?(\d+)/m.exec(text);
      if (m) add(local(m[1]), base);
    } else if (name.startsWith('.env')) {
      m = /^\s*(?:PORT|SERVER_PORT|APP_PORT|HTTP_PORT)\s*=\s*["']?(\d+)/m.exec(text);
      if (m) add(local(m[1]), base);
    } else if (name === 'launchsettings.json') {
      for (const x of text.matchAll(/"applicationUrl"\s*:\s*"([^"]+)"/g)) {
        for (const part of x[1].split(';')) {
          try { const p = new URL(part.trim().replace(/[*+]/, 'localhost')); add(local(p.port || (p.protocol === 'https:' ? 443 : 80), p.protocol.replace(':', '')), base); } catch { /* bad url */ }
        }
      }
    } else if (name === 'package.json') {
      let pkg: any;
      try { pkg = JSON.parse(text); } catch { continue; }
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const scripts = Object.values(pkg.scripts ?? {}).join('\n');
      const sm = /(?:--port|-p)[ =](\d{2,5})\b/.exec(scripts);
      const dflt = deps.next || deps['@nestjs/core'] || deps.nuxt || deps['react-scripts'] ? 3000
        : deps['@sveltejs/kit'] || deps.vite ? 5173 : deps.astro ? 4321 : deps['@angular/cli'] ? 4200 : 0;
      if (sm) add(local(sm[1]), base); else if (dflt) add(local(dflt), `${base} (framework default)`);
    } else if (name.startsWith('vite.config')) {
      m = /\bport\s*:\s*(\d+)/.exec(text);
      if (m) add(local(m[1]), base);
    }
  }
  return out;
}

export async function detectBaseUrls(root: string): Promise<BaseTarget[]> {
  const cfg = [...(await configuredTargets(root))].map(([url, source]) => ({ url, source, port: portOf(url) }));
  const ports = new Set<number>([...COMMON_PORTS, ...cfg.map((c) => c.port)]);
  const open = new Map<number, boolean>(await Promise.all([...ports].map(async (p) => [p, await portOpen(p)] as const)));
  const out: BaseTarget[] = [];
  const seen = new Set<string>();
  for (const c of cfg) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    out.push({ url: c.url, source: c.source, listening: open.get(c.port) ?? false });
  }
  for (const p of COMMON_PORTS) if (open.get(p) && !cfg.some((c) => c.port === p)) out.push({ url: `http://localhost:${p}`, source: 'listening', listening: true });
  return out.sort((a, b) => Number(b.listening) - Number(a.listening));
}

// ---------------------------------------------------------------------------------------------------------------------
// Runtime discovery: OpenAPI / Swagger served by the running app (Springdoc, FastAPI, NestJS, Swashbuckle, ...)
// ---------------------------------------------------------------------------------------------------------------------
const OAS_PATHS = ['/openapi.json', '/v3/api-docs', '/swagger/v1/swagger.json', '/api-json', '/docs-json', '/swagger.json', '/api-docs.json', '/api/openapi.json', '/docs/openapi.json'];

const resolveRef = (doc: any, ref: string): any => {
  if (!ref.startsWith('#/')) return null;
  return ref.slice(2).split('/').reduce((o: any, k) => (o == null ? o : o[k.replace(/~1/g, '/').replace(/~0/g, '~')]), doc) ?? null;
};

function sample(s: any, doc: any, depth = 0): unknown {
  if (!s || typeof s !== 'object' || depth > 6) return null;
  if (s.$ref) return sample(resolveRef(doc, s.$ref), doc, depth + 1);
  if (s.example !== undefined) return s.example;
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (Array.isArray(s.allOf)) return Object.assign({}, ...s.allOf.map((x: any) => sample(x, doc, depth + 1)).filter((o: unknown) => o && typeof o === 'object'));
  const alt = s.oneOf ?? s.anyOf;
  if (Array.isArray(alt) && alt.length) return sample(alt[0], doc, depth + 1);
  const type = Array.isArray(s.type) ? s.type.find((t: string) => t !== 'null') : s.type;
  if (type === 'object' || s.properties) {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries<any>(s.properties ?? {}).slice(0, 50)) if (!(v as any)?.readOnly) o[k] = sample(v, doc, depth + 1);
    return o;
  }
  if (type === 'array') return [sample(s.items, doc, depth + 1)];
  if (type === 'integer' || type === 'number') return typeof s.minimum === 'number' ? s.minimum : 1;
  if (type === 'boolean') return false;
  if (type === 'string') {
    switch (s.format) {
      case 'date-time': return new Date().toISOString();
      case 'date': return new Date().toISOString().slice(0, 10);
      case 'uuid': return '00000000-0000-0000-0000-000000000001';
      case 'email': return 'user@example.com';
      case 'uri': case 'url': return 'http://localhost';
      default: return 'string';
    }
  }
  return null;
}

function openApiEndpoints(doc: any): Endpoint[] {
  let prefix = '';
  if (doc.openapi) { try { prefix = new URL(String(doc.servers?.[0]?.url ?? ''), 'http://x').pathname.replace(/\/$/, ''); } catch { prefix = ''; } }
  else prefix = String(doc.basePath ?? '').replace(/\/$/, '');
  const deref = (o: any) => (o?.$ref ? resolveRef(doc, o.$ref) : o);
  const out: Endpoint[] = [];
  for (const [p, rawItem] of Object.entries<any>(doc.paths ?? {}).slice(0, 5000)) {
    const item = deref(rawItem) ?? {};
    for (const m of ['get', 'post', 'put', 'patch', 'delete', 'head', 'options']) {
      const op = item[m];
      if (!op || typeof op !== 'object') continue;
      const rawParams = [...(item.parameters ?? []), ...(op.parameters ?? [])].map(deref).filter(Boolean);
      const query = rawParams
        .filter((x: any) => x.in === 'query' && x.required)
        .map((x: any) => `${encodeURIComponent(x.name)}=${encodeURIComponent(String(sample(x.schema ?? x, doc) ?? ''))}`).join('&');
      const params: EndpointParam[] = rawParams.map((x: any) => {
        const schema = x.schema ? deref(x.schema) : x;
        let typeStr = schema?.type ? String(schema.type) : undefined;
        if (schema?.format) typeStr = `${typeStr || 'string'} (${schema.format})`;
        const defVal = schema?.default !== undefined ? String(schema.default) : (x.default !== undefined ? String(x.default) : undefined);
        return {
          name: String(x.name ?? ''),
          in: (x.in ?? 'query') as 'query' | 'path' | 'header' | 'body',
          type: typeStr,
          required: Boolean(x.required),
          defaultValue: defVal,
          description: x.description ? String(x.description) : undefined,
        };
      });
      let bodyObj: unknown;
      const rb = deref(op.requestBody);
      const media = rb?.content?.['application/json'] ?? Object.entries<any>(rb?.content ?? {}).find(([k]) => /json/i.test(k))?.[1];
      if (media) {
        bodyObj = media.example ?? (Object.values<any>(media.examples ?? {})[0] as any)?.value ?? sample(media.schema, doc);
        const schema = media?.schema ? deref(media.schema) : undefined;
        const typeName = schema?.title ?? schema?.type ?? 'object';
        params.push({
          name: 'body',
          in: 'body',
          type: String(typeName),
          required: Boolean(rb.required),
          description: rb.description ? String(rb.description) : undefined,
        });
      } else {
        const bp = rawParams.find((x: any) => x.in === 'body');
        if (bp) bodyObj = sample(bp.schema, doc);
      }
      out.push({
        method: m.toUpperCase(), path: ('/' + prefix + '/' + p).replace(/\/+/g, '/'), file: '', rel: '', line: 0,
        handler: String(op.operationId ?? ''), framework: 'OpenAPI', summary: op.summary ? String(op.summary) : undefined,
        query: query || undefined, body: bodyObj == null ? undefined : JSON.stringify(bodyObj, null, 2), source: 'openapi',
        params: params.length > 0 ? params : undefined,
      });
    }
  }
  return out;
}

export async function discoverOpenApi(baseUrl: string): Promise<{ spec: string; endpoints: Endpoint[] } | null> {
  let origin: string;
  try { origin = parseTarget(baseUrl).origin; } catch { return null; }
  const found = await Promise.all(OAS_PATHS.map(async (p) => {
    try {
      const r = await send(new URL(p, origin), 'GET', { Accept: 'application/json', 'User-Agent': 'JetIDE-HTTP/1.0', 'Accept-Encoding': 'identity' }, null, 2500, 8 * 1024 * 1024);
      if (r.status !== 200 || r.truncated) return null;
      const j = JSON.parse(r.body.toString('utf8'));
      return j && typeof j.paths === 'object' && (j.openapi || j.swagger) ? { spec: p, doc: j } : null;
    } catch { return null; }
  }));
  const hit = found.find(Boolean);
  return hit ? { spec: hit.spec, endpoints: openApiEndpoints(hit.doc) } : null;
}
