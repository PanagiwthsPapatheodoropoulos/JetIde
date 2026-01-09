import { httpsGetBuffer } from '../lspBootstrap/lspBootstrap';
import { BoundedMap } from '../platform/boundedMap';

const bad = (m: string) => Object.assign(new Error(m), { status: 400 });
const GA = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const VER = /^(?:[A-Za-z0-9][A-Za-z0-9_.+\-]{0,63}|\$\{[\w.-]{1,64}\})$/;
const SCOPES = new Set(['compile', 'provided', 'runtime', 'test']);
const GRADLE_CONF: Record<string, string> = { compile: 'implementation', provided: 'compileOnly', runtime: 'runtimeOnly', test: 'testImplementation' };

export interface DepSpec { group: string; artifact: string; version?: string; scope?: string }
interface Dep { group: string; artifact: string; version: string; scope: string }

function normalize(d: DepSpec): Dep {
  const group = String(d?.group ?? '').trim(), artifact = String(d?.artifact ?? '').trim();
  const version = String(d?.version ?? '').trim(), scope = String(d?.scope || 'compile').trim();
  if (!GA.test(group) || !GA.test(artifact)) throw bad('Invalid groupId / artifactId');
  if (version && !VER.test(version)) throw bad('Invalid version');
  if (!SCOPES.has(scope)) throw bad('Invalid scope');
  return { group, artifact, version, scope };
}

const eolOf = (s: string) => (s.includes('\r\n') ? '\r\n' : '\n');
const blank = (s: string) => s.replace(/[^\r\n]/g, ' ');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const splice = (s: string, a: number, b: number, text: string) => s.slice(0, a) + text + s.slice(b);
function lineInfo(src: string, idx: number) {
  const lineStart = idx > 0 ? src.lastIndexOf('\n', idx - 1) + 1 : 0;
  const pre = src.slice(lineStart, idx);
  return { lineStart, indent: /^[ \t]*/.exec(pre)![0], onlyWs: /^[ \t]*$/.test(pre) };
}

// ------------------------------- Maven -------------------------------
const maskXml = (s: string) => s.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, blank);

function scanPom(masked: string) {
  const re = /<(\/?)([A-Za-z_][\w.:-]*)\b[^>]*?(\/?)>/g;
  const stack: Array<{ name: string; start: number; end: number }> = [];
  let deps: { start: number; openEnd: number; closeStart: number; selfClosed: boolean } | null = null;
  let projectClose = -1;
  for (let m: RegExpExecArray | null; (m = re.exec(masked)); ) {
    const [full, slash, name, selfClose] = m;
    if (!slash) {
      if (selfClose) {
        if (name === 'dependencies' && stack.length === 1 && stack[0].name === 'project' && !deps) {
          deps = { start: m.index, openEnd: m.index + full.length, closeStart: -1, selfClosed: true };
        }
      } else stack.push({ name, start: m.index, end: m.index + full.length });
      continue;
    }
    while (stack.length && stack[stack.length - 1].name !== name) stack.pop();
    const top = stack.pop();
    if (!top) continue;
    if (name === 'dependencies' && stack.length === 1 && stack[0].name === 'project' && !deps) {
      deps = { start: top.start, openEnd: top.end, closeStart: m.index, selfClosed: false };
    }
    if (name === 'project' && stack.length === 0) projectClose = m.index;
  }
  return { deps, projectClose };
}

function addMaven(src: string, d: Dep): string {
  const masked = maskXml(src);
  const eol = eolOf(src);
  const unit = /^([ \t]+)<modelVersion>/m.exec(src)?.[1] ?? /^([ \t]+)<[A-Za-z]/m.exec(src)?.[1] ?? '    ';
  const { deps, projectClose } = scanPom(masked);
  if (projectClose < 0) throw bad('This is not a valid Maven pom.xml');
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const entry = (i1: string) => {
    const i2 = i1 + unit;
    const l = [`${i1}<dependency>`, `${i2}<groupId>${x(d.group)}</groupId>`, `${i2}<artifactId>${x(d.artifact)}</artifactId>`];
    if (d.version) l.push(`${i2}<version>${x(d.version)}</version>`);
    if (d.scope !== 'compile') l.push(`${i2}<scope>${d.scope}</scope>`);
    l.push(`${i1}</dependency>`);
    return l.join(eol);
  };

  if (deps && !deps.selfClosed) {
    const inner = masked.slice(deps.openEnd, deps.closeStart);
    for (const m of inner.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
      const g = /<groupId>\s*([^<\s]+)\s*<\/groupId>/.exec(m[1])?.[1];
      const a = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(m[1])?.[1];
      if (g === d.group && a === d.artifact) throw bad(`${d.group}:${d.artifact} is already declared in this pom.xml`);
    }
    const base = lineInfo(src, deps.start).indent;
    const child = /^([ \t]+)<dependency>/m.exec(src.slice(deps.openEnd, deps.closeStart))?.[1] ?? base + unit;
    if (!inner.trim()) return splice(src, deps.openEnd, deps.closeStart, `${eol}${entry(child)}${eol}${base}`);
    const cl = lineInfo(src, deps.closeStart);
    return cl.onlyWs
      ? splice(src, cl.lineStart, cl.lineStart, entry(child) + eol)
      : splice(src, deps.closeStart, deps.closeStart, `${eol}${entry(child)}${eol}${base}`);
  }
  if (deps?.selfClosed) {
    const base = lineInfo(src, deps.start).indent;
    return splice(src, deps.start, deps.openEnd, `<dependencies>${eol}${entry(base + unit)}${eol}${base}</dependencies>`);
  }
  const block = `${unit}<dependencies>${eol}${entry(unit + unit)}${eol}${unit}</dependencies>${eol}`;
  const pl = lineInfo(src, projectClose);
  return pl.onlyWs ? splice(src, pl.lineStart, pl.lineStart, block) : splice(src, projectClose, projectClose, eol + block);
}

// ------------------------------- Gradle -------------------------------
const maskGradle = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, blank);

function topLevelDependencies(masked: string): { open: number; close: number } | null {
  const depth = new Int32Array(masked.length + 1);
  let d = 0;
  for (let i = 0; i < masked.length; i++) {
    depth[i] = d;
    if (masked[i] === '{') d++;
    else if (masked[i] === '}') d--;
  }
  const re = /\bdependencies\s*\{/g;
  for (let m: RegExpExecArray | null; (m = re.exec(masked)); ) {
    if (depth[m.index] !== 0) continue;
    const open = m.index + m[0].length - 1;
    let n = 0;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === '{') n++;
      else if (masked[i] === '}' && --n === 0) return { open, close: i };
    }
  }
  return null;
}

function addGradle(src: string, d: Dep, kts: boolean): string {
  if (d.version.startsWith('$')) throw bad('Gradle needs a literal version');
  const eol = eolOf(src);
  const coord = d.version ? `${d.group}:${d.artifact}:${d.version}` : `${d.group}:${d.artifact}`;
  const conf = GRADLE_CONF[d.scope];
  const stmt = kts ? `${conf}("${coord}")` : `${conf} '${coord}'`;
  const isLombok = d.group === 'org.projectlombok' && d.artifact === 'lombok';
  const apStmt = isLombok ? (kts ? `annotationProcessor("${coord}")` : `annotationProcessor '${coord}'`) : null;
  const block = topLevelDependencies(maskGradle(src));
  if (!block) {
    const lead = !src || src.endsWith('\n') ? '' : eol;
    const body = apStmt ? `    ${stmt}${eol}    ${apStmt}` : `    ${stmt}`;
    return `${src}${lead}${eol}dependencies {${eol}${body}${eol}}${eol}`;
  }
  const inner = src.slice(block.open + 1, block.close);
  const g = esc(d.group), a = esc(d.artifact);
  const live = inner.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
  if (new RegExp(`["']${g}:${a}(?::[^"']*)?["']`).test(live) ||
      new RegExp(`group\\s*=\\s*["']${g}["']\\s*,\\s*name\\s*=\\s*["']${a}["']`).test(live)) {
    throw bad(`${d.group}:${d.artifact} is already declared in this file`);
  }
  const indent = /^([ \t]+)\S/m.exec(inner)?.[1] ?? '    ';
  const insertion = apStmt ? `${indent}${stmt}${eol}${indent}${apStmt}${eol}` : `${indent}${stmt}${eol}`;
  const cl = lineInfo(src, block.close);
  return cl.onlyWs
    ? splice(src, cl.lineStart, cl.lineStart, insertion)
    : splice(src, block.close, block.close, `${eol}${insertion}`);
}

export function addDependencyToBuildFile(fileName: string, text: string, dep: DepSpec): string {
  const d = normalize(dep);
  const n = fileName.toLowerCase();
  if (n === 'pom.xml') return addMaven(text, d);
  if (n === 'build.gradle' || n === 'build.gradle.kts') return addGradle(text, d, n.endsWith('.kts'));
  throw bad('Dependencies can only be added to pom.xml, build.gradle or build.gradle.kts');
}

// ------------------------------- Maven Central -------------------------------
const cache = new BoundedMap<string, { t: number; v: any }>(200);
async function central(url: string, key: string): Promise<any> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 60_000) return hit.v;
  let r: Awaited<ReturnType<typeof httpsGetBuffer>>;
  try { r = await httpsGetBuffer(url, 2 * 1024 * 1024, 12_000); }
  catch (e: any) { throw Object.assign(new Error(`Maven Central is unreachable: ${String(e?.message || e).split('\n')[0]}`), { status: 502 }); }
  if (r.status !== 200) throw Object.assign(new Error(`Maven Central answered HTTP ${r.status}`), { status: 502 });
  let v: any;
  try { v = JSON.parse(r.body.toString('utf8')); }
  catch { throw Object.assign(new Error('Maven Central returned an invalid response'), { status: 502 }); }
  cache.set(key, { t: Date.now(), v });
  return v;
}

export async function searchMavenCentral(raw: string) {
  const q = String(raw ?? '').trim().slice(0, 100);
  if (q.length < 2) return [];
  const ga = /^([\w.-]+):([\w.-]*)$/.exec(q);
  const solr = ga
    ? (ga[2] ? `g:"${ga[1]}" AND a:"${ga[2]}"` : `g:"${ga[1]}"`)
    : q.replace(/[^\w.\- ]/g, ' ').split(/\s+/).filter((t) => t && !/^(AND|OR|NOT|TO)$/i.test(t)).join(' AND ');   // bare Solr operators = HTTP 400
  if (!solr) return [];
  const j = await central(`https://search.maven.org/solrsearch/select?q=${encodeURIComponent(solr)}&rows=25&wt=json`, `s|${solr}`);
  return (j?.response?.docs ?? [])
    .filter((x: any) => GA.test(String(x.g)) && GA.test(String(x.a)))
    .map((x: any) => ({ group: String(x.g), artifact: String(x.a), version: String(x.latestVersion ?? x.v ?? ''), packaging: String(x.p ?? '') }));
}

export async function mavenVersions(group: string, artifact: string): Promise<string[]> {
  if (!GA.test(group) || !GA.test(artifact)) throw bad('Invalid groupId / artifactId');
  const solr = `g:"${group}" AND a:"${artifact}"`;
  const j = await central(`https://search.maven.org/solrsearch/select?q=${encodeURIComponent(solr)}&core=gav&rows=60&wt=json`, `v|${solr}`);
  return (j?.response?.docs ?? []).map((x: any) => String(x.v)).filter((v: string) => VER.test(v));
}
