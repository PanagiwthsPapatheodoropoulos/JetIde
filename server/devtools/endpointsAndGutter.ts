import * as fs from 'fs';
import * as path from 'path';
import { listFilesAsync } from '../languageEngine/languageDefinitionEngine';
import { type Endpoint, type EndpointParam } from './endpointScanners';
import { wsKey } from './common';

// ---- Spring MVC endpoints (static scan, cached 5 s) ----
const SPRING_MAP = /@(Get|Post|Put|Delete|Patch|Request)Mapping\b/;
const springCache = new Map<string, { t: number; v: any[] }>();

export function clearSpringCache() {
  springCache.clear();
}

function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let cur = '', paren = 0, angle = 0, brace = 0, quote = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) { if (c === '"' && s[i - 1] !== '\\') quote = false; cur += c; }
    else if (c === '"') { quote = true; cur += c; }
    else if (c === '(') { paren++; cur += c; }
    else if (c === ')') { paren = Math.max(0, paren - 1); cur += c; }
    else if (c === '<') { angle++; cur += c; }
    else if (c === '>') { angle = Math.max(0, angle - 1); cur += c; }
    else if (c === '{') { brace++; cur += c; }
    else if (c === '}') { brace = Math.max(0, brace - 1); cur += c; }
    else if (c === ',' && paren === 0 && angle === 0 && brace === 0) { parts.push(cur.trim()); cur = ''; }
    else { cur += c; }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function parseJavaMethodParams(paramStr: string): EndpointParam[] {
  const items = splitTopLevel(paramStr);
  const params: EndpointParam[] = [];
  for (const raw of items) {
    const p = raw.replace(/\s+/g, ' ').trim();
    if (!p) continue;
    // Skip security/framework objects that the user doesn't pass in HTTP requests
    if (/@AuthenticationPrincipal\b|HttpServletRequest\b|HttpServletResponse\b|HttpSession\b|BindingResult\b|Model\b|Principal\b|UriComponentsBuilder\b/.test(p)) continue;

    const isPath = /@PathVariable\b/.test(p);
    const isQuery = /@RequestParam\b/.test(p);
    const isHeader = /@RequestHeader\b/.test(p);
    const isBody = /@RequestBody\b/.test(p);

    const annotName = /@(?:RequestParam|PathVariable|RequestHeader)\s*\(\s*(?:(?:value|name)\s*=\s*)?["']([^"']+)["']/.exec(p)?.[1];
    const defVal = /defaultValue\s*=\s*["']([^"']+)["']/.exec(p)?.[1];
    const reqMatch = /required\s*=\s*(true|false)/.exec(p);
    const required = reqMatch ? reqMatch[1] === 'true' : (isPath ? true : defVal !== undefined ? false : (isQuery ? true : false));

    let name = annotName;
    let typeName = '';
    let defaultValue = defVal;

    if (p.includes(':')) {
      // Kotlin syntax: name: Type = default
      const [beforeColon, afterColon] = p.split(':', 2);
      const colonClean = beforeColon.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/@\w+(?:\([^)]*\))?/g, ' ').replace(/\s+/g, ' ').trim();
      const ktVar = colonClean.split(' ').pop() || '';
      if (!name) name = ktVar;
      const afterParts = afterColon.split('=');
      typeName = (afterParts[0] || '').trim();
      if (!defaultValue && afterParts.length > 1) {
        defaultValue = afterParts[1].trim().replace(/^["']|["']$/g, '');
      }
    } else {
      // Standard Java syntax: Type name
      const cleaned = p.replace(/"(?:\\.|[^"\\])*"/g, '""').replace(/@\w+(?:\([^)]*\))?/g, ' ').replace(/\s+/g, ' ').trim();
      const tokens = cleaned.split(' ').filter(Boolean);
      const varName = tokens[tokens.length - 1] || '';
      typeName = tokens[tokens.length - 2] || '';
      if (!name) name = varName;
    }

    if (!name) continue;

    if (isPath) {
      params.push({ name, in: 'path', type: typeName || undefined, required: true, defaultValue });
    } else if (isBody) {
      params.push({ name: name || 'body', in: 'body', type: typeName || undefined, required: true });
    } else if (isHeader) {
      params.push({ name, in: 'header', type: typeName || undefined, required, defaultValue });
    } else if (isQuery || (!isPath && !isBody && !isHeader)) {
      if (typeName === 'Pageable' || name === 'pageable') {
        params.push({ name: 'page', in: 'query', type: 'int', required: false, defaultValue: '0' });
        params.push({ name: 'size', in: 'query', type: 'int', required: false, defaultValue: '20' });
        params.push({ name: 'sort', in: 'query', type: 'string', required: false });
      } else {
        params.push({ name, in: 'query', type: typeName || undefined, required, defaultValue });
      }
    }
  }
  return params;
}

function findMethodParams(text: string, annotIdx: number): string {
  let i = annotIdx;
  let inQuote = false;
  while (i < text.length && /\s|@|[A-Za-z]/.test(text[i])) i++;
  if (text[i] === '(') {
    let paren = 0;
    while (i < text.length) {
      if (inQuote) { if (text[i] === '"' && text[i - 1] !== '\\') inQuote = false; }
      else if (text[i] === '"') inQuote = true;
      else if (text[i] === '(') paren++;
      else if (text[i] === ')') { paren--; if (paren === 0) { i++; break; } }
      i++;
    }
  }
  while (i < text.length && text[i] !== '{' && text[i] !== ';') {
    if (inQuote) { if (text[i] === '"' && text[i - 1] !== '\\') inQuote = false; }
    else if (text[i] === '"') inQuote = true;
    else if (text[i] === '@') {
      i++;
      while (i < text.length && /[A-Za-z0-9_.]/.test(text[i])) i++;
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text[i] === '(') {
        let p = 1; i++;
        while (i < text.length) {
          if (inQuote) { if (text[i] === '"' && text[i - 1] !== '\\') inQuote = false; }
          else if (text[i] === '"') inQuote = true;
          else if (text[i] === '(') p++;
          else if (text[i] === ')') { p--; if (p === 0) break; }
          i++;
        }
      }
    } else if (text[i] === '(') {
      const start = i + 1;
      let p = 1;
      i++;
      while (i < text.length && p > 0) {
        if (inQuote) { if (text[i] === '"' && text[i - 1] !== '\\') inQuote = false; }
        else if (text[i] === '"') inQuote = true;
        else if (text[i] === '(') p++;
        else if (text[i] === ')') { p--; if (p === 0) return text.slice(start, i); }
        i++;
      }
    }
    i++;
  }
  return '';
}

export async function springEndpoints(root: string): Promise<Endpoint[]> {
  const hit = springCache.get(root);
  if (hit && Date.now() - hit.t < 5000) return hit.v;
  const out: Endpoint[] = [];
  const joinUrl = (a: string, b: string) => ('/' + [a, b].join('/')).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  const pathOf = (args: string) => {
    const m = /(?:value|path)\s*=\s*\{?\s*"([^"]*)"/.exec(args) || /\(\s*\{?\s*"([^"]*)"/.exec(args);
    return m ? m[1] : '';
  };
  const files = (await listFilesAsync(root)).filter((f) => /\.(java|kt)$/.test(f)).slice(0, 20000);
  for (const file of files) {
    let text = '';
    try { if (fs.statSync(file).size > 400_000) continue; text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    if (!/@(RestController|Controller)\b/.test(text)) continue;
    const lines = text.split(/\r?\n/);
    let base = '';
    let lastIdx = 0;
    for (let i = 0; i < lines.length; i++) {
      const m = SPRING_MAP.exec(lines[i]);
      if (!m) continue;
      const args = lines.slice(i, i + 3).join(' ');
      let decl = '';
      for (let j = i + 1; j < Math.min(lines.length, i + 10); j++) {
        if (!lines[j].trim() || /^\s*@/.test(lines[j])) continue;
        decl = lines[j]; break;
      }
      if (/\b(?:class|interface)\s+\w+/.test(decl)) { base = pathOf(args); continue; }       // class-level mapping
      const method = m[1] === 'Request' ? (/RequestMethod\.(\w+)/.exec(args)?.[1] ?? 'ANY') : m[1].toUpperCase();
      const annotIdx = text.indexOf(lines[i], lastIdx);
      if (annotIdx >= 0) lastIdx = annotIdx;
      const rawParams = annotIdx >= 0 ? findMethodParams(text, annotIdx) : '';
      const params = parseJavaMethodParams(rawParams);
      out.push({
        method, path: joinUrl(base, pathOf(args)), file, rel: path.relative(root, file).replace(/\\/g, '/'),
        line: i + 1, handler: /(\w+)\s*\(/.exec(decl)?.[1] ?? '', framework: 'Spring',
        params: params.length > 0 ? params : undefined,
      });
    }
  }
  out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  springCache.set(root, { t: Date.now(), v: out });
  return out;
}

// ---- JavaScript/TypeScript framework endpoint scanner ----
interface JsEndpoint { method: string; path: string; file: string; rel: string; line: number; handler: string; framework: string }
const jsEndpointCache = new Map<string, { t: number; v: JsEndpoint[] }>();
const JS_HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'all', 'use'];
const EXPRESS_RE = new RegExp(`\\b(?:app|router|fastify|server|koa|hapi|r)\\.(${JS_HTTP_METHODS.join('|')})\\s*\\(\\s*(['"\`])(/[^'"\`\\r\\n]*)\\2`, 'g');
const NEST_RE = /@(Get|Post|Put|Delete|Patch|Options|Head|All)\s*\(\s*(['"`])([^'"`]*)\2/g;
const NEST_CTRL_RE = /@Controller\s*\(\s*(['"`])([^'"`]*)\1/g;
const HTTP_FW = /(?:require\(|from\s+)['"](?:express|fastify|koa|@koa\/router|koa-router|@hapi\/hapi|hono|restify|polka|itty-router)['"]/;
const nestHandler = (text: string, from: number) =>
  /^\s*(?:(?:public|private|protected|async)\s+)*(\w+)\s*\(/m.exec(text.slice(from, from + 600).replace(/@\w+(?:\([^)]*\))?/g, ' '))?.[1] ?? '';

export async function jsEndpoints(root: string): Promise<JsEndpoint[]> {
  const hit = jsEndpointCache.get(root);
  if (hit && Date.now() - hit.t < 5000) return hit.v;
  const out: JsEndpoint[] = [];
  const all = await listFilesAsync(root);
  const files = all.filter((f) => /\.(js|ts|mjs|cjs)$/.test(f) && !/[\\/](node_modules|\.next|dist|build)[\\/]/.test(f)).slice(0, 10000);
  for (const file of files) {
    try {
      if (fs.statSync(file).size > 400_000) continue;
      const rel = path.relative(root, file).replace(/\\/g, '/');
      // Next.js pages/api/**
      const nextPages = /(?:^|\/|\\)(?:src[\\/])?pages[\\/]api[\\/](.+)\.[jt]sx?$/.exec(rel);
      if (nextPages) {
        const p = '/api/' + nextPages[1].replace(/\\/g, '/').replace(/\/index$/, '');
        out.push({ method: 'ANY', path: p, file, rel, line: 1, handler: '', framework: 'Next.js' });
        continue;
      }
      // Next.js app router: app/api/**/route.ts
      const nextApp = /(?:^|\/|\\)(?:src[\\/])?app[\\/](api[\\/].+?)[\\/]route\.[jt]sx?$/.exec(rel);
      if (nextApp) {
        const p = '/' + nextApp[1].replace(/\\/g, '/');
        const text = fs.readFileSync(file, 'utf8');
        for (const m of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']) {
          if (new RegExp(`export\\s+(?:async\\s+)?function\\s+${m}\\b`).test(text))
            out.push({ method: m, path: p, file, rel, line: 1, handler: m, framework: 'Next.js App' });
        }
        continue;
      }
      // SvelteKit server routes: src/routes/**/+server.[jt]s
      const svelteKit = /(?:^|\/|\\)src[\\/]routes[\\/](.*?)\+server\.[jt]s$/.exec(rel);
      if (svelteKit) {
        const routePath = ('/' + svelteKit[1].replace(/\\/g, '/')).replace(/\/+$/, '') || '/';
        const text = fs.readFileSync(file, 'utf8');
        for (const m of ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']) {
          if (new RegExp(`export\\s+(?:const|(?:async\\s+)?function)\\s+${m}\\b`).test(text)) {
            out.push({ method: m, path: routePath, file, rel, line: 1, handler: m, framework: 'SvelteKit' });
          }
        }
        continue;
      }
      // Nuxt server/api or server/routes
      const nuxt = /(?:^|\/|\\)server[\\/](?:api|routes)[\\/](.+?)\.[jt]sx?$/.exec(rel);
      if (nuxt) {
        const seg = nuxt[1].replace(/\\/g, '/');
        const methodHint = /\.(get|post|put|delete|patch)$/i.exec(seg);
        const p = '/' + (methodHint ? seg.slice(0, seg.lastIndexOf('.')) : seg).replace(/\/index$/, '');
        out.push({ method: methodHint ? methodHint[1].toUpperCase() : 'ANY', path: p, file, rel, line: 1, handler: '', framework: 'Nuxt' });
        continue;
      }
      const text = fs.readFileSync(file, 'utf8');
      // NestJS decorators
      NEST_CTRL_RE.lastIndex = 0;
      let nestBase = '';
      let mc: RegExpExecArray | null;
      while ((mc = NEST_CTRL_RE.exec(text))) nestBase = '/' + mc[2];
      NEST_RE.lastIndex = 0;
      let mn: RegExpExecArray | null;
      while ((mn = NEST_RE.exec(text))) {
        const lineNum = text.slice(0, mn.index).split('\n').length;
        const p = ('/' + [nestBase.replace(/^\//, ''), mn[3]].join('/')).replace(/\/+/g, '/') || '/';
        out.push({ method: mn[1].toUpperCase(), path: p, file, rel, line: lineNum, handler: nestHandler(text, mn.index + mn[0].length), framework: 'NestJS' });
      }
      // Express / Fastify / Koa / Hapi
      if (HTTP_FW.test(text)) {
        EXPRESS_RE.lastIndex = 0;
        let me: RegExpExecArray | null;
        while ((me = EXPRESS_RE.exec(text))) {
          const lineNum = text.slice(0, me.index).split('\n').length;
          const method = me[1] === 'use' ? 'USE' : me[1].toUpperCase();
          out.push({ method, path: me[3], file, rel, line: lineNum, handler: '', framework: 'Express' });
        }
      }
    } catch { /* skip unreadable files */ }
  }
  out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  jsEndpointCache.set(root, { t: Date.now(), v: out });
  return out;
}

// ---- Java type hierarchy for gutter icons (static scan, per-file mtime cache) ----
interface JType { name: string; kind: string; file: string; line: number; supers: string[]; methods: Array<{ name: string; arity: number; line: number }> }
const JAVA_KW = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return', 'new', 'else', 'do', 'try', 'throw', 'assert']);
const maskSrc = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (m) => m.replace(/[^\n]/g, ' '));

function parseJavaTypes(text: string, file: string): JType[] {
  const src = maskSrc(text);
  const starts = [0];
  for (let i = src.indexOf('\n'); i !== -1; i = src.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineOf = (off: number) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
  const strip = (s: string, re: RegExp) => { for (let p = ''; p !== s; ) { p = s; s = s.replace(re, ''); } return s; };
  const out: JType[] = [];
  const re = /(?<![.\w$@])(class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const kind = m[1], typeName = m[2];
    const open = src.indexOf('{', m.index);
    if (open < 0) continue;
    let header = src.slice(m.index + m[0].length, open);
    if (header.includes(';')) continue;
    header = strip(strip(header, /<[^<>]*>/g), /\([^()]*\)/g);
    const names = (rx: RegExp) => (rx.exec(header)?.[1] ?? '').split(',').map((s) => s.trim().split('.').pop() ?? '').filter((s) => /^[A-Za-z_$][\w$]*$/.test(s));
    const supers = [
      ...names(/\bextends\s+([\w.$,\s]+?)(?=\bimplements\b|\bpermits\b|$)/),
      ...names(/\bimplements\s+([\w.$,\s]+?)(?=\bpermits\b|$)/),
    ];
    const methods: JType['methods'] = [];
    const analyze = (a: number, b: number) => {
      let chunk = src.slice(a, b);
      if (!chunk.includes('(') || /\b(class|interface|enum|record)\b/.test(chunk)) return;
      chunk = chunk.replace(/@[\w.]+\s*(\([^()]*\))?/g, (x) => ' '.repeat(x.length));   // same length: offsets stay valid
      const pi = chunk.indexOf('(');
      if (pi < 0) return;
      const head = chunk.slice(0, pi);
      if (head.includes('=')) return;                                                     // field initialiser
      const nm = /([A-Za-z_$][\w$]*)\s*$/.exec(head);
      if (!nm) return;
      const name = nm[1];
      const before = head.slice(0, nm.index);
      if (name === typeName || JAVA_KW.has(name) || !/[\w>\]]\s+$/.test(before)) return;  // constructor / call / enum constant
      if (/\b(?:private|static)\b/.test(before)) return;                                  // cannot be overridden
      let d = 0, j = pi;
      for (; j < chunk.length; j++) { if (chunk[j] === '(') d++; else if (chunk[j] === ')' && --d === 0) break; }
      const params = strip(chunk.slice(pi + 1, j), /<[^<>]*>/g);
      methods.push({ name, arity: params.trim() ? params.split(',').length : 0, line: lineOf(a + nm.index) });
    };
    let depth = 1, chunkStart = open + 1;
    for (let i = open + 1; i < src.length && depth > 0; i++) {
      const c = src[i];
      if (c === '{') { if (depth === 1) analyze(chunkStart, i); depth++; }
      else if (c === '}') { depth--; if (depth === 1) chunkStart = i + 1; }
      else if (c === ';' && depth === 1) { analyze(chunkStart, i); chunkStart = i + 1; }
    }
    out.push({ name: typeName, kind, file, line: lineOf(m.index), supers, methods });
  }
  return out;
}

const javaFileCache = new Map<string, { mtimeMs: number; size: number; types: JType[] }>();
let javaIdx: { root: string; t: number; types: JType[] } | null = null;
async function javaTypeIndex(root: string): Promise<JType[]> {
  if (javaIdx && javaIdx.root === root && Date.now() - javaIdx.t < 5000) return javaIdx.types;
  const files = (await listFilesAsync(root)).filter((f) => /\.java$/i.test(f)).slice(0, 20000);
  const types: JType[] = [];
  for (const f of files) {
    let st: fs.Stats;
    try { st = await fs.promises.stat(f); } catch { javaFileCache.delete(f); continue; }
    if (st.size > 400_000) continue;
    let e = javaFileCache.get(f);
    if (!e || e.mtimeMs !== st.mtimeMs || e.size !== st.size) {
      let text = '';
      try { text = await fs.promises.readFile(f, 'utf8'); } catch { continue; }
      e = { mtimeMs: st.mtimeMs, size: st.size, types: parseJavaTypes(text, f) };
      javaFileCache.set(f, e);
    }
    types.push(...e.types);
  }
  if (javaFileCache.size > 30000) javaFileCache.clear();
  javaIdx = { root, t: Date.now(), types };
  return types;
}

function javaHierarchyMarks(types: JType[], mine: JType[]) {
  const byName = new Map<string, JType[]>();
  const subs = new Map<string, JType[]>();
  for (const t of types) {
    (byName.get(t.name) ?? byName.set(t.name, []).get(t.name)!).push(t);
    for (const s of t.supers) (subs.get(s) ?? subs.set(s, []).get(s)!).push(t);
  }
  const walk = (start: JType, next: (t: JType) => JType[]): JType[] => {
    const seen = new Set<JType>([start]);
    const out: JType[] = [];
    const q = [start];
    while (q.length && out.length < 200) {
      for (const n of next(q.shift()!)) if (!seen.has(n)) { seen.add(n); out.push(n); q.push(n); }
    }
    return out;
  };
  const ups = (t: JType) => walk(t, (x) => x.supers.flatMap((s) => byName.get(s) ?? []));
  const downs = (t: JType) => walk(t, (x) => subs.get(x.name) ?? []);
  const target = (t: { name: string; file: string; line: number }) => ({ name: t.name, file: t.file, line: t.line });
  const marks: Array<{ line: number; dir: 'up' | 'down'; label: string; targets: Array<{ name: string; file: string; line: number }> }> = [];
  for (const t of mine) {
    const up = ups(t), down = downs(t);
    if (up.length) marks.push({ line: t.line, dir: 'up', label: t.kind !== 'interface' && up.some((u) => u.kind === 'interface') ? 'Implements' : 'Extends', targets: up.slice(0, 50).map(target) });
    if (down.length) marks.push({ line: t.line, dir: 'down', label: t.kind === 'interface' ? 'Implemented by' : 'Subclassed by', targets: down.slice(0, 50).map(target) });
    for (const m of t.methods) {
      const find = (x: JType) => x.methods.find((y) => y.name === m.name && y.arity === m.arity);
      const mu = up.filter((u) => find(u)).map((u) => ({ name: `${u.name}.${m.name}`, file: u.file, line: find(u)!.line }));
      const md = down.filter((u) => find(u)).map((u) => ({ name: `${u.name}.${m.name}`, file: u.file, line: find(u)!.line }));
      if (mu.length) marks.push({ line: m.line, dir: 'up', label: t.kind !== 'interface' && up.some((u) => u.kind === 'interface' && find(u)) ? 'Implements method' : 'Overrides method', targets: mu.slice(0, 50) });
      if (md.length) marks.push({ line: m.line, dir: 'down', label: t.kind === 'interface' ? 'Implemented in' : 'Overridden in', targets: md.slice(0, 50) });
    }
  }
  return marks;
}

export async function gutterInfo(root: string, file: string, code?: string) {
  const here = wsKey(file);
  const endpoints = (await springEndpoints(root))
    .filter((e) => wsKey(e.file) === here)
    .map((e) => ({ line: e.line, method: e.method, path: e.path, handler: e.handler }));
  if (!/\.java$/i.test(file)) return { hierarchy: [], endpoints };
  const all = await javaTypeIndex(root);
  const mine = code !== undefined ? parseJavaTypes(code, file) : all.filter((t) => wsKey(t.file) === here);   // unsaved buffer wins for line numbers
  const types = all.filter((t) => wsKey(t.file) !== here).concat(mine);
  return { hierarchy: javaHierarchyMarks(types, mine), endpoints };
}
