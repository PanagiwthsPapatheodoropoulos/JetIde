import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { httpsGetBuffer } from '../lspBootstrap/lspBootstrap';
import { unzip } from '../extensions/extensions';

const execFileAsync = promisify(execFile);
const HOST = 'start.spring.io';
const BASE = `https://${HOST}`;
const MAX_ZIP = 20 * 1024 * 1024;
const PKG = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;
const ARTIFACT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

interface Item { id: string; name: string }
export interface SpringMeta {
  bootVersions: Item[]; bootDefault: string; javaVersions: Item[]; javaDefault: string; languages: Item[]; languageDefault: string;
  packagings: Item[]; packagingDefault: string; types: Item[]; typeDefault: string;
  groups: Array<{ name: string; items: Array<{ id: string; name: string; description: string; versionRange?: string }> }>;
  defaults: { groupId: string; artifactId: string; version: string; name: string; description: string; packageName: string };
}

async function get(urlStr: string, max: number, headers?: Record<string, string>): Promise<{ status: number; body: Buffer }> {
  let cur = urlStr;
  for (let i = 0; i < 4; i++) {
    const u = new URL(cur);
    if (u.protocol !== 'https:' || u.hostname !== HOST) throw new Error('Unexpected redirect target');
    const r = await httpsGetBuffer(cur, max, 30_000, headers);
    if (r.status >= 300 && r.status < 400 && r.location) { cur = new URL(r.location, cur).href; continue; }
    return { status: r.status, body: r.body };
  }
  throw new Error('Too many redirects');
}

let cache: { t: number; v: SpringMeta } | null = null;
export async function springMetadata(): Promise<SpringMeta> {
  if (cache && Date.now() - cache.t < 3_600_000) return cache.v;
  const r = await get(`${BASE}/metadata/client`, 4 * 1024 * 1024, { 'Accept': 'application/vnd.initializr.v2.2+json' });
  if (r.status !== 200) throw new Error(`Spring Initializr answered HTTP ${r.status}`);
  let j: any;
  try { j = JSON.parse(r.body.toString('utf8')); } catch { throw new Error('Spring Initializr returned an unreadable answer'); }
  const normBoot = (s: string) => s.replace(/\.RELEASE$/i, '').replace(/\.BUILD-SNAPSHOT$/i, '-SNAPSHOT');
  const items = (o: any, isBoot = false): Item[] => (Array.isArray(o?.values) ? o.values : [])
    .filter((x: any) => typeof x?.id === 'string')
    .map((x: any) => ({
      id: isBoot ? normBoot(x.id) : x.id,
      name: isBoot ? normBoot(String(x.name ?? x.id)) : String(x.name ?? x.id),
    }));
  const dflt = (o: any, list: Item[], isBoot = false) => {
    const raw = typeof o?.default === 'string' ? (isBoot ? normBoot(o.default) : o.default) : '';
    return list.some((x) => x.id === raw) ? raw : list[0]?.id ?? '';
  };
  const bootVersions = items(j.bootVersion, true), javaVersions = items(j.javaVersion), languages = items(j.language), packagings = items(j.packaging);
  const types = items(j.type).filter((t) => /-project$/.test(t.id));
  const v: SpringMeta = {
    bootVersions, bootDefault: dflt(j.bootVersion, bootVersions, true),
    javaVersions, javaDefault: dflt(j.javaVersion, javaVersions),
    languages, languageDefault: dflt(j.language, languages),
    packagings, packagingDefault: dflt(j.packaging, packagings),
    types, typeDefault: dflt(j.type, types),
    groups: (Array.isArray(j.dependencies?.values) ? j.dependencies.values : []).map((g: any) => ({
      name: String(g.name ?? ''),
      items: (Array.isArray(g.values) ? g.values : []).filter((d: any) => typeof d?.id === 'string')
        .map((d: any) => ({ id: d.id, name: String(d.name ?? d.id), description: String(d.description ?? ''), versionRange: d.versionRange ? String(d.versionRange) : undefined })),
    })),
    defaults: {
      groupId: String(j.groupId?.default ?? 'com.example'), artifactId: String(j.artifactId?.default ?? 'demo'),
      version: String(j.version?.default ?? '0.0.1-SNAPSHOT'), name: String(j.name?.default ?? 'demo'),
      description: String(j.description?.default ?? ''), packageName: String(j.packageName?.default ?? 'com.example.demo'),
    },
  };
  cache = { t: Date.now(), v };
  return v;
}

interface Coord { groupId: string; artifactId: string; version?: string; scope?: string; bom?: string }
const coordCache = new Map<string, { t: number; v: Record<string, Coord> }>();

/** Boot version declared by the project itself (Maven parent / Gradle plugin); '' when not a Boot build. */
export function detectBootVersion(_fileName: string, text: string): string {
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const m =
    /<parent>(?:(?!<\/parent>)[\s\S])*?<artifactId>\s*spring-boot-starter-parent\s*<\/artifactId>(?:(?!<\/parent>)[\s\S])*?<version>\s*(\d[\w.\-]*)\s*<\/version>/.exec(clean) ||
    /org\.springframework\.boot["']\s*\)?\s*version\s*\(?\s*["'](\d[\w.\-]*)["']/.exec(clean) ||
    /spring-boot-gradle-plugin:(\d[\w.\-]*)/.exec(clean);
  return m ? m[1].replace(/\.RELEASE$/i, '') : '';
}

const toBuildScope = (s?: string): string =>
  s === 'runtime' || s === 'providedRuntime' ? 'runtime'
  : s === 'compileOnly' || s === 'annotationProcessor' || s === 'provided' ? 'provided'
  : s === 'test' || s === 'testCompile' ? 'test' : 'compile';

async function coordsFor(version: string): Promise<Record<string, Coord> | null> {
  const cleanVersion = version.replace(/\.RELEASE$/i, '').replace(/\.BUILD-SNAPSHOT$/i, '-SNAPSHOT');
  const hit = coordCache.get(cleanVersion);
  if (hit && Date.now() - hit.t < 3_600_000) return hit.v;
  const r = await get(`${BASE}/dependencies?bootVersion=${encodeURIComponent(cleanVersion)}`, 2 * 1024 * 1024, { 'Accept': 'application/vnd.initializr.v2.2+json' });
  if (r.status !== 200) return null;
  try {
    const v = JSON.parse(r.body.toString('utf8'))?.dependencies;
    if (!v || typeof v !== 'object') return null;
    if (coordCache.size > 20) coordCache.clear();
    coordCache.set(cleanVersion, { t: Date.now(), v });
    return v;
  } catch { return null; }
}

/** Starter catalogue (grouped by category) with real coordinates for the project's own Boot version. */
export async function springStarters(projectBootVersion?: string) {
  const meta = await springMetadata();
  const candidates = [projectBootVersion, meta.bootDefault].filter((v): v is string => !!v && /^[\w.\-]{1,40}$/.test(v));
  for (const used of candidates) {
    const coords = await coordsFor(used);
    if (!coords) continue;
    const out: Record<string, { group: string; artifact: string; version: string; scope: string; bom?: string }> = {};
    for (const [id, c] of Object.entries(coords)) {
      if (typeof c?.groupId === 'string' && typeof c?.artifactId === 'string') {
        out[id] = { group: c.groupId, artifact: c.artifactId, version: c.version ? String(c.version) : '', scope: toBuildScope(c.scope), bom: c.bom ? String(c.bom) : undefined };
      }
    }
    const groups = meta.groups
      .map((g) => ({ name: g.name, items: g.items.filter((i) => out[i.id]).map(({ id, name, description }) => ({ id, name, description })) }))
      .filter((g) => g.items.length);
    return { bootVersion: used, detected: used === projectBootVersion, groups, coords: out };
  }
  throw new Error('Spring Initializr is not reachable');
}

function findMainClass(root: string): string | undefined {
  const walk = (dir: string, depth: number): string | undefined => {
    if (depth > 10) return undefined;
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return undefined; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { const r = walk(full, depth + 1); if (r) return r; }
      else if (/Application\.(java|kt|groovy)$/.test(e.name)) return full;
    }
    return undefined;
  };
  return walk(path.join(root, 'src', 'main'), 0);
}

export async function createSpringProject(a: { parentDir: string; projectName: string; options: unknown; initGit: boolean; gitBin?: string }):
  Promise<{ success: boolean; projectPath: string; entryFile?: string; error?: string; warning?: string }> {
  const fail = (error: string, projectPath = '') => ({ success: false, projectPath, error });
  const name = String(a.projectName ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(name)) return fail('Invalid project name (letters, digits, "_", "-" and "." only)');
  const parent = path.resolve(a.parentDir);
  const target = path.resolve(parent, name);
  if (path.dirname(target) !== parent) return fail('Invalid project name');
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) return fail(`"${target}" already exists and is not empty`, target);

  try {
    const meta = await springMetadata();
    const o: Record<string, any> = a.options && typeof a.options === 'object' ? (a.options as any) : {};
    const pick = (v: unknown, list: Item[], def: string, label: string, isBoot = false): string => {
      let s = v === undefined || v === '' ? def : String(v);
      if (isBoot) s = s.replace(/\.RELEASE$/i, '').replace(/\.BUILD-SNAPSHOT$/i, '-SNAPSHOT');
      if (!list.some((x) => x.id === s)) throw new Error(`Unsupported ${label}: ${s}`);
      return s;
    };
    const slug = name.toLowerCase().replace(/[^a-z0-9_.-]/g, '-').replace(/^[^a-z0-9]+/, '') || 'app';
    const ident = (s: string) => { const t = s.toLowerCase().replace(/[^a-z0-9_]/g, ''); return !t ? 'app' : /^\d/.test(t) ? `_${t}` : t; };
    const groupId = String(o.groupId || meta.defaults.groupId).trim();
    const artifactId = String(o.artifactId || slug).trim();
    const packageName = String(o.packageName || `${groupId}.${ident(artifactId)}`).trim();
    const version = String(o.version || meta.defaults.version).trim();
    const projectLabel = String(o.name || artifactId).trim();
    const description = String(o.description ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 300);
    if (!PKG.test(groupId)) throw new Error('Invalid group (use a Java package such as com.example)');
    if (!ARTIFACT.test(artifactId)) throw new Error('Invalid artifact id');
    if (!PKG.test(packageName)) throw new Error('Invalid package name');
    if (!/^[\w.+\-]{1,50}$/.test(version)) throw new Error('Invalid version');
    if (!/^[\w .\-]{1,100}$/.test(projectLabel)) throw new Error('Invalid application name');

    const known = new Set(meta.groups.flatMap((g) => g.items.map((i) => i.id)));
    const deps = [...new Set((Array.isArray(o.dependencies) ? o.dependencies : []).map(String))].slice(0, 100);
    const unknown = deps.find((d) => !known.has(d));
    if (unknown) throw new Error(`Unknown dependency: ${unknown}`);

    const rawBoot = pick(o.bootVersion, meta.bootVersions, meta.bootDefault, 'Spring Boot version', true);
    const bootVersion = rawBoot.replace(/\.RELEASE$/i, '').replace(/\.BUILD-SNAPSHOT$/i, '-SNAPSHOT');
    const q = new URLSearchParams({
      type: pick(o.type, meta.types, meta.typeDefault, 'build type'),
      language: pick(o.language, meta.languages, meta.languageDefault, 'language'),
      bootVersion,
      javaVersion: pick(o.javaVersion, meta.javaVersions, meta.javaDefault, 'Java version'),
      packaging: pick(o.packaging, meta.packagings, meta.packagingDefault, 'packaging'),
      groupId, artifactId, name: projectLabel, description, packageName, version,
    });
    if (deps.length) q.set('dependencies', deps.join(','));

    const r = await get(`${BASE}/starter.zip?${q}`, MAX_ZIP, { 'Accept': 'application/vnd.initializr.v2.2+json' });
    if (r.status !== 200 || r.body[0] !== 0x50 || r.body[1] !== 0x4b) {
      let msg = `Spring Initializr answered HTTP ${r.status}`;
      try { const j = JSON.parse(r.body.toString('utf8')); if (j?.message) msg = String(j.message); } catch {}
      throw new Error(msg);
    }

    const stage = `${target}.jetide-${process.pid}-${Date.now().toString(36)}`;
    try {
      unzip(r.body, stage, '');
      if (fs.existsSync(target)) fs.rmdirSync(target);              // an existing EMPTY folder
      fs.renameSync(stage, target);
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }

    if (process.platform !== 'win32') {
      for (const f of ['mvnw', 'gradlew']) { try { fs.chmodSync(path.join(target, f), 0o755); } catch {} }
    }
    let warning: string | undefined;
    if (a.initGit) {
      try { await execFileAsync(a.gitBin || 'git', ['init', target], { timeout: 20_000, windowsHide: true }); }
      catch (e: any) { warning = `git init failed: ${e?.message || e}`; }
    }
    const entry = findMainClass(target) ?? ['pom.xml', 'build.gradle.kts', 'build.gradle'].map((f) => path.join(target, f)).find((f) => fs.existsSync(f));
    return { success: true, projectPath: target, entryFile: entry, warning };
  } catch (e: any) {
    return fail(e?.message || 'Could not create the Spring project');
  }
}
