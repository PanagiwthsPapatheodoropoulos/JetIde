import * as fs from 'fs';
import * as path from 'path';
import { listFilesAsync } from '../languageEngine/languageDefinitionEngine';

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
  summary?: string;          // OpenAPI summary
  query?: string;            // suggested query string (required OpenAPI params)
  body?: string;             // suggested request body (generated from the OpenAPI schema)
  source?: 'static' | 'openapi' | 'both';
  params?: EndpointParam[];  // detected parameters (query, path, header, body)
}

interface Hit { method: string; path: string; index: number; handler?: string; params?: EndpointParam[] }
interface Scanner {
  framework: string;
  ext: RegExp;                                   // tested against the workspace-relative path (forward slashes)
  only?: RegExp;                                 // optional extra path filter (file-system routers)
  quick: RegExp;                                 // cheap content pre-filter: the real scan only runs when this matches
  scan: (text: string, rel: string) => Hit[];
}

const GLOBAL_SKIP = /(^|\/)(node_modules|\.git|dist|build|out|target|bin|obj|vendor|venv|\.venv|site-packages|__pycache__|\.next|\.nuxt|\.svelte-kit|\.output|coverage|third_party|cmake-build[^/]*)\//i;
const MAX_FILE = 400_000;

const up = (s: string) => s.toUpperCase();
const join = (...parts: string[]) => ('/' + parts.join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
const each = (re: RegExp, text: string): RegExpMatchArray[] => [...text.matchAll(re)];
const after = (text: string, from: number, re: RegExp, span = 500) => re.exec(text.slice(from, from + span))?.[1] ?? '';

/** `v1 := r.Group("/v1")` / `users = app.MapGroup("/users")` => var -> accumulated prefix. m[1]=var, m[2]=receiver ('' if none), m[3]=path */
const groups = (text: string, re: RegExp) => {
  const g = new Map<string, string>();
  for (const m of each(re, text)) g.set(m[1], join(g.get(m[2]) ?? '', m[3]));
  return g;
};

const REMIX_SEG = (name: string) =>
  '/' + name.split('.').filter((s) => s && !s.startsWith('_'))
    .map((s) => (s.startsWith('$') ? `:${s.slice(1) || 'splat'}` : s.replace(/_$/, ''))).join('/');

const SCANNERS: Scanner[] = [
  { // ---- C# / ASP.NET Core: controllers + minimal APIs (MapGroup aware) ----
    framework: 'ASP.NET', ext: /\.cs$/i, quick: /\[Http(?:Get|Post|Put|Delete|Patch)|\.Map(?:Get|Post|Put|Delete|Patch)\s*\(/,
    scan(text) {
      const out: Hit[] = [];
      const classes = each(/\bclass\s+(\w+?)(?:Controller)?\b/g, text).map((m) => {
        const win = text.slice(Math.max(0, m.index! - 500), m.index!);
        const attrs = win.slice(Math.max(win.lastIndexOf('}'), win.lastIndexOf(';')) + 1);   // only this class's attributes
        return { i: m.index!, name: m[1], route: [...attrs.matchAll(/\[Route\(\s*"([^"]*)"/g)].pop()?.[1] ?? '' };
      });
      for (const m of each(/\[Http(Get|Post|Put|Delete|Patch)(?:\(\s*"([^"]*)"\s*[,)])?/g, text)) {
        const cls = [...classes].reverse().find((c) => c.i < m.index!);
        const handler = after(text, m.index!, /(?:public|protected|internal)[^(;{]*?\b(\w+)\s*\(/);
        const sub = m[2] ?? '';
        const base = (cls?.route ?? '').replace(/\[controller\]/gi, (cls?.name ?? '').toLowerCase()).replace(/\[action\]/gi, handler);
        out.push({ method: up(m[1]), path: /^~?\//.test(sub) ? join(sub.replace(/^~/, '')) : join(base, sub), index: m.index!, handler });
      }
      const g = groups(text, /(\w+)\s*=\s*(\w+)\.MapGroup\(\s*"([^"]*)"/g);
      for (const m of each(/\b(\w+)\.Map(Get|Post|Put|Delete|Patch)\s*\(\s*"([^"]*)"/g, text))
        out.push({ method: up(m[2]), path: join(g.get(m[1]) ?? '', m[3]), index: m.index! });
      return out;
    },
  },
  { // ---- Go: gin / echo / fiber / chi / gorilla + net/http (Go 1.22 "GET /path"); groups tracked ----
    framework: 'Go', ext: /(?<!_test)\.go$/i, quick: /\.(?:Get|Post|Put|Delete|Patch|GET|POST|PUT|DELETE|PATCH|Handle|HandleFunc)\(/,
    scan(text) {
      const out: Hit[] = [];
      const g = groups(text, /(\w+)\s*:?=\s*(\w+)\.(?:Group|Route|PathPrefix|Subrouter)\(\s*"([^"]*)"/g);
      for (const m of each(/\b(\w+)\.(GET|POST|PUT|DELETE|PATCH|Get|Post|Put|Delete|Patch)\(\s*"(\/[^"]*|)"/g, text))
        out.push({ method: up(m[2]), path: join(g.get(m[1]) ?? '', m[3]), index: m.index!, handler: after(text, m.index! + m[0].length, /^\s*,\s*([\w.]+)\s*[,)]/, 80) });
      for (const m of each(/\.Handle(?:Func)?\(\s*"(?:(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)\s+)?(\/[^"]*)"/g, text))
        out.push({ method: m[1] ?? 'ANY', path: join(m[2]), index: m.index! });
      return out;
    },
  },
  { // ---- Rust: actix / rocket attributes + axum .route() ----
    framework: 'Rust', ext: /\.rs$/i, quick: /#\[(?:[\w:]+::)?(?:get|post|put|delete|patch)\(|\.route\(/,
    scan(text) {
      const out: Hit[] = [];
      for (const m of each(/#\[(?:[\w:]+::)?(get|post|put|delete|patch)\(\s*"([^"]*)"/g, text))
        out.push({ method: up(m[1]), path: join(m[2]), index: m.index!, handler: after(text, m.index!, /\bfn\s+(\w+)/) });
      for (const m of each(/\.route\(\s*"([^"]*)"\s*,\s*((?:(?:\w+::)*(?:get|post|put|delete|patch)\s*\([^)]*\)\s*\.?\s*)+)/g, text))
        for (const v of each(/\b(get|post|put|delete|patch)\s*\(\s*([\w:]+)?/g, m[2]))
          out.push({ method: up(v[1]), path: join(m[1]), index: m.index!, handler: v[2] });
      return out;
    },
  },
  { // ---- C++: Crow / cpp-httplib / Drogon ----
    framework: 'C++', ext: /\.(cpp|cc|cxx|hpp|hh|h)$/i, quick: /CROW_ROUTE|ADD_METHOD_TO|\.(?:Get|Post|Put|Delete|Patch)\(\s*"\//,
    scan(text) {
      const out: Hit[] = [];
      for (const m of each(/CROW_ROUTE\(\s*\w+\s*,\s*"([^"]*)"\s*\)(?:\s*\.methods\(([^)]*)\))?/g, text)) {
        const ms = each(/"(\w+)"_method|HTTPMethod::(\w+)/g, m[2] ?? '').map((x) => up(x[1] ?? x[2]));
        for (const method of ms.length ? ms : ['GET']) out.push({ method, path: join(m[1]), index: m.index! });
      }
      for (const m of each(/\b\w+\.(Get|Post|Put|Delete|Patch)\(\s*"(\/[^"]*)"/g, text)) out.push({ method: up(m[1]), path: join(m[2]), index: m.index! });
      for (const m of each(/ADD_METHOD_TO\(\s*[\w:]+\s*,\s*"([^"]*)"\s*,\s*(Get|Post|Put|Delete|Patch)/g, text)) out.push({ method: up(m[2]), path: join(m[1]), index: m.index! });
      return out;
    },
  },
  { // ---- Python: FastAPI / Flask (APIRouter / Blueprint prefixes tracked) ----
    framework: 'Python', ext: /\.py$/i, quick: /@\w+\.(?:get|post|put|delete|patch|route)\(/,
    scan(text) {
      const out: Hit[] = [];
      const pre = new Map<string, string>();
      for (const m of each(/(\w+)\s*=\s*(?:\w+\.)?(?:APIRouter|Blueprint)\s*\([^)]*?(?:prefix|url_prefix)\s*=\s*["']([^"']*)["']/g, text)) pre.set(m[1], m[2]);
      for (const m of each(/@(\w+)\.(get|post|put|delete|patch)\(\s*["']([^"']*)["']/g, text))
        out.push({ method: up(m[2]), path: join(pre.get(m[1]) ?? '', m[3]), index: m.index!, handler: after(text, m.index!, /\bdef\s+(\w+)/) });
      for (const m of each(/@(\w+)\.route\(\s*["']([^"']*)["'](?:[^)]*?methods\s*=\s*[[(]([^\])]*)[\])])?/g, text)) {
        const handler = after(text, m.index!, /\bdef\s+(\w+)/);
        const ms = each(/["'](\w+)["']/g, m[3] ?? '"GET"').map((x) => up(x[1]));
        for (const method of ms.length ? ms : ['GET']) out.push({ method, path: join(pre.get(m[1]) ?? '', m[2]), index: m.index!, handler });
      }
      return out;
    },
  },
  { // ---- Django urls.py (include() mounts are skipped: they are prefixes, not endpoints) ----
    framework: 'Django', ext: /urls\.py$/i, quick: /\b(?:re_)?path\(/,
    scan(text) {
      const out: Hit[] = [];
      for (const m of each(/\b(?:re_)?path\(\s*r?["']([^"']*)["']\s*,\s*([\w.]+)/g, text))
        if (m[2] !== 'include') out.push({ method: 'ANY', path: '/' + m[1].replace(/^\/+/, ''), index: m.index!, handler: m[2] });   // keep the trailing slash (APPEND_SLASH)
      return out;
    },
  },
  { // ---- PHP / Laravel ----
    framework: 'Laravel', ext: /\.php$/i, quick: /Route::/,
    scan(text) {
      return each(/Route::(get|post|put|delete|patch|any)\(\s*['"]([^'"]*)['"]/g, text)
        .map((m) => ({ method: m[1] === 'any' ? 'ANY' : up(m[1]), path: join(m[2]), index: m.index! }));
    },
  },
  { // ---- Ruby on Rails routes.rb (explicit verbs + `resources`) ----
    framework: 'Rails', ext: /(^|\/)routes\.rb$/i, quick: /^\s*(?:get|post|put|patch|delete|resources)\b/m,
    scan(text) {
      const out: Hit[] = [];
      for (const m of each(/^\s*(get|post|put|patch|delete)\s+['"]([^'"]+)['"]/gm, text)) out.push({ method: up(m[1]), path: join(m[2]), index: m.index! });
      for (const m of each(/^\s*resources\s+:(\w+)/gm, text)) {
        const r = '/' + m[1];
        for (const [method, p] of [['GET', r], ['POST', r], ['GET', `${r}/:id`], ['PUT', `${r}/:id`], ['DELETE', `${r}/:id`]] as const)
          out.push({ method, path: p, index: m.index! });
      }
      return out;
    },
  },
  { // ---- Kotlin / Ktor ----
    framework: 'Ktor', ext: /\.kt$/i, quick: /\brouting\s*\{|\bRoute\./,
    scan(text) {
      return each(/\b(get|post|put|delete|patch)\(\s*"(\/[^"]*)"\s*\)\s*\{/g, text).map((m) => ({ method: up(m[1]), path: join(m[2]), index: m.index! }));
    },
  },
  { // ---- Java / Kotlin JAX-RS (Quarkus, Jersey, Micronaut-JAX-RS, Helidon) ----
    framework: 'JAX-RS', ext: /\.(java|kt)$/i, quick: /@(?:GET|POST|PUT|DELETE|PATCH)\b/,
    scan(text) {
      const out: Hit[] = [];
      if (!/\b(?:javax|jakarta)\.ws\.rs\b/.test(text)) return [];   // Retrofit's @GET("...") is a client, not an endpoint
      const base = /@Path\(\s*"([^"]*)"\s*\)(?=[\s\S]{0,300}?\b(?:class|interface)\b)/.exec(text)?.[1] ?? '';
      const blank = (x: string) => x.replace(/"(?:\\.|[^"\\])*"/g, (q) => ' '.repeat(q.length));   // braces inside "/{id}" must not count
      for (const m of each(/@(GET|POST|PUT|DELETE|PATCH)\b/g, text)) {
        const head = text.slice(Math.max(0, m.index! - 200), m.index!);
        const bh = blank(head);
        const start = Math.max(bh.lastIndexOf('}'), bh.lastIndexOf(';'), bh.lastIndexOf('{')) + 1;   // this method's own annotations only
        const tail = text.slice(m.index!, m.index! + 400);
        const end = blank(tail).search(/[{;]/);                                                    // end of the signature
        const w = head.slice(start) + (end < 0 ? tail : tail.slice(0, end));
        const sub = /@Path\(\s*"([^"]*)"/.exec(w)?.[1] ?? '';
        const handler = /\b(\w+)\s*\(/.exec(w.replace(/@\w+(?:\([^)]*\))?/g, ' '))?.[1] ?? '';
        out.push({ method: m[1], path: join(base, sub), index: m.index!, handler });
      }
      return out;
    },
  },
  { // ---- Spring MVC / WebFlux (Java, Kotlin) ----
    framework: 'Spring', ext: /\.(java|kt)$/i, quick: /@(?:Get|Post|Put|Delete|Patch|Request)Mapping\b/,
    scan(raw) {
      const out: Hit[] = [];
      const text = raw.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (c) => c.replace(/[^\n]/g, ' '));   // same length: indices stay valid
      const ci = /\b(?:class|interface)\s+\w+/.exec(text)?.index ?? 0;
      const pathOf = (args: string) => {
        const explicit = /(?:value|path)\s*=\s*\{?\s*"([^"]*)"/.exec(args);
        if (explicit) return explicit[1];
        const anon = /^\s*\{?\s*"([^"]*)"/.exec(args);
        if (anon) return anon[1];
        return '';
      };
      let base = '';
      for (const m of each(/@RequestMapping\b(?:\(([^)]*)\))?/g, text.slice(0, ci))) base = pathOf(m[1] ?? '');
      for (const m of each(/@(Get|Post|Put|Delete|Patch|Request)Mapping\b(?:\(([^)]*)\))?/g, text)) {
        if (m.index! < ci) continue;                                   // class-level mapping = prefix
        const args = m[2] ?? '';
        const method = m[1] === 'Request' ? (/RequestMethod\.(\w+)/.exec(args)?.[1] ?? 'ANY') : m[1];
        const sig = text.slice(m.index! + m[0].length, m.index! + m[0].length + 400).replace(/@\w+(?:\([^)]*\))?/g, ' ');
        out.push({ method: up(method), path: join(base, pathOf(args)), index: m.index!, handler: /\b(\w+)\s*\(/.exec(sig)?.[1] ?? '' });
      }
      return out;
    },
  },
  { // ---- Node: Express / Fastify / router objects (same-file prefixes) + NestJS controllers ----
    framework: 'Node', ext: /\.[cm]?[jt]s$/i, only: /^(?!.*(?:\.d\.ts|\.min\.[cm]?js|\.(?:test|spec)\.[cm]?[jt]s)$)/,
    quick: /(?:app|App|router|Router|server|fastify|api)\.(?:get|post|put|delete|patch|all)\(\s*['"`]\/|@Controller\(/,
    scan(text) {
      const out: Hit[] = [];
      const pre = new Map<string, string>();                           // app.use('/api', usersRouter) => usersRouter -> /api
      for (const m of each(/\.use\(\s*['"`](\/[^'"`]*)['"`]\s*,\s*(\w+)\s*\)/g, text)) pre.set(m[2], m[1]);
      for (const m of each(/\b(\w*(?:app|App|router|Router|server|fastify|api))\.(get|post|put|delete|patch|all)\(\s*(['"`])(\/[^'"`]*)\3/g, text))
        out.push({ method: m[2] === 'all' ? 'ANY' : up(m[2]), path: join(pre.get(m[1]) ?? '', m[4]), index: m.index!,
          handler: after(text, m.index! + m[0].length, /^\s*,\s*(?:async\s+)?([\w.]+)\s*[,)]/, 120) });
      const ctrls = each(/@Controller\(\s*(?:['"`]([^'"`]*)['"`])?/g, text);
      if (ctrls.length) for (const m of each(/@(Get|Post|Put|Delete|Patch|All)\(\s*(?:['"`]([^'"`]*)['"`])?\s*\)/g, text)) {
        const c = [...ctrls].reverse().find((x) => x.index! < m.index!);
        if (!c) continue;
        const sig = text.slice(m.index! + m[0].length, m.index! + m[0].length + 300).replace(/@\w+(?:\([^)]*\))?/g, ' ');
        out.push({ method: m[1] === 'All' ? 'ANY' : up(m[1]), path: join(c[1] ?? '', m[2] ?? ''), index: m.index!, handler: /\b(\w+)\s*\(/.exec(sig)?.[1] ?? '' });
      }
      return out;
    },
  },
  { // ---- Astro API routes: src/pages/**/*.ts exporting GET/POST/... ----
    framework: 'Astro', ext: /\.[jt]s$/i, only: /(^|\/)src\/pages\/.+\.[jt]s$/, quick: /export\s+(?:const|async\s+function|function)\s+(?:GET|POST|PUT|DELETE|PATCH|ALL)\b/,
    scan(text, rel) {
      const p = join(rel.replace(/^.*?src\/pages\//, '').replace(/\.[jt]s$/, '').replace(/(^|\/)index$/, ''));
      return each(/export\s+(?:const|async\s+function|function)\s+(GET|POST|PUT|DELETE|PATCH|ALL)\b/g, text)
        .map((m) => ({ method: m[1] === 'ALL' ? 'ANY' : m[1], path: p, index: m.index!, handler: m[1] }));
    },
  },
  { // ---- Remix / React Router v7 resource routes: app/routes/*.ts with loader (GET) / action (POST) ----
    framework: 'Remix', ext: /\.[jt]sx?$/i, only: /(^|\/)app\/routes\/.+\.[jt]sx?$/, quick: /export\s+(?:async\s+)?(?:function|const)\s+(?:loader|action)\b/,
    scan(text, rel) {
      const name = rel.replace(/^.*?app\/routes\//, '').replace(/\.[jt]sx?$/, '').replace(/\/route$/, '').replace(/\//g, '.');
      const p = REMIX_SEG(name);
      return each(/export\s+(?:async\s+)?(?:function|const)\s+(loader|action)\b/g, text)
        .map((m) => ({ method: m[1] === 'loader' ? 'GET' : 'POST', path: p, index: m.index!, handler: m[1] }));
    },
  },
];

// ---------------------------------------------------------------------------------------------------------------------
// Workspace scan: async IO, bounded concurrency, per-file mtime cache, in-flight de-duplication
// ---------------------------------------------------------------------------------------------------------------------
interface CacheEntry { mtimeMs: number; size: number; hits: Array<Omit<Endpoint, 'file' | 'rel'>> }
const fileCache = new Map<string, CacheEntry>();
const lastRun = new Map<string, { t: number; v: Endpoint[] }>();
const inflight = new Map<string, Promise<Endpoint[]>>();

const lineIndex = (t: string) => { const s = [0]; for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) s.push(i + 1); return s; };
const lineAt = (s: number[], o: number) => { let lo = 0, hi = s.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (s[m] <= o) lo = m; else hi = m - 1; } return lo + 1; };

async function scanUncached(root: string): Promise<Endpoint[]> {
  const files = (await listFilesAsync(root)).slice(0, 40_000);
  const out: Endpoint[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < files.length) {
      const file = files[next++];
      const rel = path.relative(root, file).replace(/\\/g, '/');
      if (GLOBAL_SKIP.test(rel)) continue;
      const sc = SCANNERS.filter((s) => s.ext.test(rel) && (!s.only || s.only.test(rel)));
      if (!sc.length) continue;
      try {
        const st = await fs.promises.stat(file);
        if (st.size > MAX_FILE) continue;
        const key = `${root}|${file}`;
        let e = fileCache.get(key);
        if (!e || e.mtimeMs !== st.mtimeMs || e.size !== st.size) {
          const text = await fs.promises.readFile(file, 'utf8');
          const hits: CacheEntry['hits'] = [];
          const li = lineIndex(text);
          for (const s of sc) {
            if (!s.quick.test(text)) continue;
            for (const h of s.scan(text, rel)) hits.push({ method: h.method, path: h.path, line: lineAt(li, h.index), handler: h.handler ?? '', framework: s.framework, params: h.params });
          }
          e = { mtimeMs: st.mtimeMs, size: st.size, hits };
          fileCache.set(key, e);
        }
        for (const h of e.hits) out.push({ ...h, file, rel });
      } catch { /* unreadable / vanished file */ }
    }
  }));
  if (fileCache.size > 60_000) fileCache.clear();
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

const cloneAll = (v: Endpoint[]): Endpoint[] => v.map((e) => ({ ...e, params: e.params?.map((p) => ({ ...p })) }));

export function scanEndpoints(root: string): Promise<Endpoint[]> {
  const hit = lastRun.get(root);
  if (hit && Date.now() - hit.t < 5000) return Promise.resolve(cloneAll(hit.v));
  let p = inflight.get(root);
  if (!p) {
    p = scanUncached(root)
      .then((v) => {
        lastRun.set(root, { t: Date.now(), v });
        if (lastRun.size > 8) lastRun.delete(lastRun.keys().next().value as string);
        return v;
      })
      .finally(() => inflight.delete(root));
    inflight.set(root, p);
  }
  return p.then(cloneAll);
}

// ---------------------------------------------------------------------------------------------------------------------
// Merge static (source code) endpoints with runtime (OpenAPI) endpoints
// ---------------------------------------------------------------------------------------------------------------------
/** `/users/{id}`, `/users/:id`, `/users/<int:id>`, `/users/[id]`, `/files/*` all become `/users/{}` so they compare equal. */
export const normPath = (p: string): string => {
  const s = p.split('?')[0].replace(/\{[^}]*\}|<[^>]*>|\[\[?\.\.\.[^\]]*\]?\]|\[[^\]]*\]|(?<=\/):[A-Za-z_]\w*\??|\*+/g, '{}');
  return s.replace(/\/+/g, '/').replace(/(.)\/$/, '$1') || '/';
};

const REAL_METHOD = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;

export function mergeEndpoints(staticList: Endpoint[], openapi: Endpoint[]): Endpoint[] {
  const seen = new Set<string>();
  const base: Endpoint[] = [];
  for (const e of staticList) {
    if (e.method === 'USE') continue;                                   // Express mounts are prefixes, not endpoints
    const k = `${e.file}:${e.line}:${e.method}:${e.path}`;
    if (seen.has(k)) continue;
    seen.add(k);
    base.push({ ...e, source: 'static' });
  }
  const oas = new Map<string, Endpoint>(openapi.map((e) => [`${e.method} ${normPath(e.path)}`, e]));
  const keys = [...oas.keys()];
  const used = new Set<string>();
  for (const e of base) {
    if (!REAL_METHOD.test(e.method)) continue;
    const np = normPath(e.path);
    let key = `${e.method} ${np}`;
    if (!oas.has(key)) {
      // static scan only saw the router-relative path ("/users/{}") while the spec has the mounted one ("/api/v1/users/{}")
      const c = np === '/' ? [] : keys.filter((k) => !used.has(k) && k.startsWith(e.method + ' ') && k.endsWith(np));
      if (c.length !== 1) continue;
      key = c[0];
    }
    const o = oas.get(key)!;
    used.add(key);
    const params = (o.params && o.params.length > 0) ? o.params : e.params;
    Object.assign(e, { path: o.path, summary: o.summary, query: o.query, body: o.body, source: 'both' as const, params });
  }
  for (const [k, o] of oas) if (!used.has(k)) base.push({ ...o, source: 'openapi' });
  return base.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}
