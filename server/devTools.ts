import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as http from 'http';
import { resolveOnPathAsync, detectPythonInterpreter, httpsGetBuffer } from './lspBootstrap';
import { restartLanguageServers, warmupWorkspace, refreshServerSettings } from './lspManager';
import { setSqlConnectionProvider } from './lspExtraServers';
import { fetchText } from './themeManager';
import { SCAN_SKIP } from './ignore';
import { resolveSpawn } from './spawnUtil';
import { isExcludedDir } from './excludes';
import { mavenTagNames, htmlTagNamesFromTypes, pythonBuiltinsInfo, jsxAttributeNames } from './symbolSources';

const IS_WIN = process.platform === 'win32';
const STORE_DIR = path.join(os.homedir(), '.jetide');
const PY_STORE = path.join(STORE_DIR, 'python-interpreters.json');
const SKIP = { has: (name: string) => isExcludedDir(name) } as unknown as Set<string>;   // item 11: also honours your "Excluded folders"
const MAVEN_PHASES = ['clean', 'validate', 'compile', 'test', 'package', 'verify', 'install', 'deploy'];   // Maven's own lifecycle

export interface DevCtx { trust: (p: unknown, what: string) => string; userPython: () => string | undefined }

const send = (res: http.ServerResponse, payload: object, status = 200): boolean => { res.writeHead(status); res.end(JSON.stringify(payload)); return true; };
const wsKey = (p: string) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
const quoteForShell = (a: string) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');

function exec(cmd: string, args: string[], cwd: string, timeout = 30_000, env?: NodeJS.ProcessEnv): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    const sp = resolveSpawn(cmd, args);
    execFile(sp.file, sp.args,
      { cwd, timeout, maxBuffer: 128 * 1024 * 1024, windowsHide: true, windowsVerbatimArguments: sp.verbatim, env: { ...process.env, ...(env || {}) } },
      (e, so, se) => resolve({ ok: !e, out: String(so), err: String(se) }));
  });
}
const bin = async (cmd: string) => (/[\\/]/.test(cmd) ? cmd : (await resolveOnPathAsync(cmd)) || cmd);

function findFiles(root: string, match: (name: string) => boolean, maxDepth = 3, limit = 200, skip: Set<string> = SKIP): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (out.length >= limit) return;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.isFile() && match(e.name)) out.push(path.join(dir, e.name));
      else if (e.isDirectory() && depth < maxDepth && !skip.has(e.name) && (!e.name.startsWith('.') || skip === NO_SKIP_HIDDEN)) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(root, 0);
  return out;
}
const NO_SKIP_HIDDEN = new Set(['node_modules', '.git']);

function wrapper(dir: string, stop: string, unixName: string, winName: string, fallback: string): string {
  const name = IS_WIN ? winName : unixName;
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, name))) {
      const rel = path.relative(dir, path.join(d, name)) || name;
      return IS_WIN ? (rel.startsWith('..') ? rel : '.\\' + rel) : (rel.startsWith('.') ? rel : './' + rel);
    }
    if (d.toLowerCase() === stop.toLowerCase() || path.dirname(d) === d) break;
  }
  return fallback;
}

// ============================ Build tools ============================
function pomInfo(raw: string) {
  const text = raw.replace(/<!--[\s\S]*?-->/g, '');
  const strip = (s: string, tag: string) => s.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, 'g'), '');
  const head = ['parent', 'dependencyManagement', 'dependencies', 'build', 'profiles', 'reporting', 'pluginManagement', 'properties', 'repositories'].reduce(strip, text);
  const artifactId = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/.exec(head)?.[1] || '';
  const packaging = /<packaging>\s*([^<\s]+)/.exec(head)?.[1] || 'jar';
  const modules = [...text.matchAll(/<module>\s*([^<\s]+)\s*<\/module>/g)].map((m) => m[1]);
  const depBlocks = strip(strip(text, 'dependencyManagement'), 'build').match(/<dependencies>[\s\S]*?<\/dependencies>/g) || [];
  const deps = (depBlocks.join('').match(/<dependency>[\s\S]*?<\/dependency>/g) || []).map((d) => {
    const g = (t: string) => new RegExp(`<${t}>\\s*([^<]*?)\\s*</${t}>`).exec(d)?.[1] || '';
    return { group: g('groupId'), artifact: g('artifactId'), version: g('version'), scope: g('scope') || 'compile' };
  });
  const plugins = [...new Set([...text.matchAll(/<plugin>[\s\S]*?<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g)].map((m) => m[1]))]
    .map((a) => ({ artifactId: a, prefix: a.replace(/^maven-(.+)-plugin$/, '$1').replace(/^(.+)-maven-plugin$/, '$1').replace(/-plugin$/, '') }));
  return { artifactId, packaging, modules, plugins, deps };
}

function mavenProjects(root: string) {
  return findFiles(root, (n) => n === 'pom.xml', 3, 40).map((file) => {
    const dir = path.dirname(file);
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
    return { dir, rel: path.relative(root, dir).replace(/\\/g, '/') || '.', ...pomInfo(text), command: wrapper(dir, root, 'mvnw', 'mvnw.cmd', 'mvn') };
  });
}

async function cargoProjects(root: string) {
  const manifests = findFiles(root, (n) => n === 'Cargo.toml', 3, 20).map((f) => path.dirname(f));
  const roots = manifests.filter((d) => !manifests.some((o) => o !== d && d.startsWith(o + path.sep)));
  const out: any[] = [];
  for (const dir of roots.slice(0, 4)) {
    const r = await exec(await bin('cargo'), ['metadata', '--no-deps', '--format-version', '1'], dir, 60_000);
    if (!r.ok) { out.push({ dir, error: r.err.split('\n').filter(Boolean)[0] || 'cargo was not found on PATH' }); continue; }
    try {
      const j = JSON.parse(r.out);
      out.push({ dir, packages: (j.packages || []).map((p: any) => ({
        name: p.name, version: p.version, manifest: p.manifest_path,
        targets: (p.targets || []).map((t: any) => ({ name: t.name, kind: t.kind?.[0] || 'lib' })),
        deps: (p.dependencies || []).map((d: any) => ({ name: d.name, req: d.req, kind: d.kind || 'normal' })),
      })) });
    } catch { out.push({ dir, error: 'Could not parse cargo metadata' }); }
  }
  return out;
}

async function goProjects(root: string) {
  const out: any[] = [];
  for (const file of findFiles(root, (n) => n === 'go.mod', 3, 8)) {
    const dir = path.dirname(file);
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
    const block = [...text.matchAll(/^require\s*\(([\s\S]*?)^\)/gm)].map((m) => m[1]).concat([...text.matchAll(/^require\s+(\S+\s+v\S+.*)$/gm)].map((m) => m[1])).join('\n');
    const requires: Array<{ path: string; version: string; indirect: boolean }> = [];
    for (const l of block.split(/\r?\n/)) { const m = /^\s*(\S+)\s+(v\S+)(\s*\/\/\s*indirect)?/.exec(l); if (m) requires.push({ path: m[1], version: m[2], indirect: !!m[3] }); }
    const r = await exec(await bin('go'), ['list', '-f', '{{.ImportPath}}\t{{.Name}}\t{{.Dir}}', './...'], dir, 30_000);
    const packages = r.ok ? r.out.split(/\r?\n/).filter(Boolean).map((l) => {
      const [importPath, name, d] = l.split('\t');
      return { importPath, name, rel: path.relative(dir, d || dir).replace(/\\/g, '/') || '.' };
    }) : [];
    out.push({
      dir, module: /^module\s+(\S+)/m.exec(text)?.[1] || path.basename(dir), goVersion: /^go\s+(\S+)/m.exec(text)?.[1] || '',
      requires, packages, error: r.ok ? undefined : (r.err.split('\n').filter(Boolean)[0] || 'go was not found on PATH'),
    });
  }
  return out;
}

// ============================ Python interpreters ============================
const readPyStore = (): Record<string, string> => { try { return JSON.parse(fs.readFileSync(PY_STORE, 'utf8')); } catch { return {}; } };
export function selectedPython(ws: string): string | undefined {
  if (!ws) return undefined;
  const v = readPyStore()[wsKey(ws)];
  return v && fs.existsSync(v) ? v : undefined;
}

async function probePython(p: string, cwd: string): Promise<{ version: string; venv: boolean } | null> {
  const r = await exec(p, ['-c', "import sys;print('.'.join(map(str,sys.version_info[:3])));print(int(sys.prefix!=getattr(sys,'base_prefix',sys.prefix)))"], cwd, 8000);
  if (!r.ok) return null;
  const [version, venv] = r.out.trim().split(/\r?\n/);
  return { version, venv: venv === '1' };
}

async function listPythons(ws: string) {
  const cands = new Map<string, { path: string; kind: string }>();
  const key = (p: string) => (IS_WIN ? path.resolve(p).toLowerCase() : path.resolve(p));
  const add = (p: string | null | undefined, kind: string) => {
    if (!p || !fs.existsSync(p) || (IS_WIN && /[\\/]WindowsApps[\\/]/i.test(p)) || cands.has(key(p))) return;
    cands.set(key(p), { path: p, kind });
  };
  const exe = (d: string) => (IS_WIN ? path.join(d, 'Scripts', 'python.exe') : path.join(d, 'bin', 'python'));
  const rootExe = (d: string) => (IS_WIN ? path.join(d, 'python.exe') : path.join(d, 'bin', 'python'));
  const home = os.homedir();

  const venvParents = [ws, ...(() => { try { return fs.readdirSync(ws, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP.has(e.name) && e.name !== '.git').map((e) => path.join(ws, e.name)); } catch { return []; } })()];
  for (const d of venvParents) if (fs.existsSync(path.join(d, 'pyvenv.cfg'))) add(exe(d), 'workspace venv');
  for (const root of [path.join(home, '.virtualenvs'), path.join(home, '.local', 'share', 'virtualenvs'), path.join(home, '.cache', 'pypoetry', 'virtualenvs'), path.join(home, 'AppData', 'Local', 'pypoetry', 'Cache', 'virtualenvs')]) {
    try { for (const e of fs.readdirSync(root)) if (fs.existsSync(path.join(root, e, 'pyvenv.cfg'))) add(exe(path.join(root, e)), 'virtualenv'); } catch {}
  }
  add(await detectPythonInterpreter(ws), 'detected');
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    let names: string[] = []; try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) if (/^python(\d+(\.\d+)*)?(\.exe)?$/i.test(n)) add(path.join(d, n), 'system');
  }
  if (IS_WIN) {
    const py = await resolveOnPathAsync('py');
    if (py) for (const m of (await exec(py, ['-0p'], ws, 8000)).out.matchAll(/([A-Za-z]:\\[^\r\n]*?python\.exe)/g)) add(m[1], 'py launcher');
    const la = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python');
    if (la) try { for (const e of fs.readdirSync(la)) add(path.join(la, e, 'python.exe'), 'installed'); } catch {}
  }
  for (const root of [path.join(home, '.pyenv', 'versions'), path.join(home, '.pyenv', 'pyenv-win', 'versions')]) {
    try { for (const e of fs.readdirSync(root)) add(IS_WIN ? path.join(root, e, 'python.exe') : path.join(root, e, 'bin', 'python'), 'pyenv'); } catch {}
  }
  const conda = await resolveOnPathAsync('conda');
  if (conda) try { for (const e of JSON.parse((await exec(conda, ['env', 'list', '--json'], ws, 15_000)).out).envs || []) add(rootExe(e), 'conda'); } catch {}

  const selected = selectedPython(ws) || null;
  if (selected) add(selected, 'selected');
  const list = [...cands.values()].slice(0, 40);
  const probed: Array<{ path: string; kind: string; version: string; venv: boolean } | null> = new Array(list.length).fill(null);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {      // 4 probes at a time, not 40 processes at once
    while (next < list.length) {
      const i = next++;
      const p = await probePython(list[i].path, ws);
      probed[i] = p ? { path: list[i].path, kind: list[i].kind, ...p } : null;
    }
  }));
  const rank = (i: { path: string; kind: string }) => (i.path === selected ? 0 : i.kind === 'workspace venv' ? 1 : 2);
  const verNum = (v: string) => v.split('.').reduce((a, n) => a * 1000 + (parseInt(n, 10) || 0), 0);
  const interpreters = probed.filter(Boolean).sort((a: any, b: any) => rank(a) - rank(b) || verNum(b.version) - verNum(a.version));
  return { interpreters, selected };
}

// ============================ Test runner ============================
interface TestResult { id: string; suite: string; name: string; status: 'passed' | 'failed' | 'skipped'; time: number; message: string }
const decodeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
const attrs = (s: string): Record<string, string> => Object.fromEntries([...s.matchAll(/([\w:.-]+)="([^"]*)"/g)].map((m) => [m[1], decodeXml(m[2])]));

function parseJUnit(xml: string): TestResult[] {
  const out: TestResult[] = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const a = attrs(m[1]); const body = m[2] || '';
    let status: TestResult['status'] = 'passed'; let message = '';
    if (/<skipped\b/.test(body)) status = 'skipped';
    else {
      const f = /<(failure|error)\b([^>]*?)\/?>([\s\S]*?)(?:<\/\1>|$)/.exec(body);
      if (f) { status = 'failed'; message = [attrs(f[2]).message, decodeXml(f[3].replace(/<!\[CDATA\[|\]\]>/g, '')).trim()].filter(Boolean).join('\n'); }
    }
    const suite = a.classname || '';
    out.push({ id: `${suite}#${a.name}`, suite: suite || 'tests', name: a.name || '(unnamed)', status, time: parseFloat(a.time || '0') || 0, message });
  }
  return out;
}
function parseJest(text: string, dir: string): TestResult[] {
  const j = JSON.parse(text); const out: TestResult[] = [];
  for (const tr of j.testResults || []) {
    const suite = path.relative(dir, tr.name).replace(/\\/g, '/');
    for (const a of tr.assertionResults || []) {
      out.push({ id: `${suite}::${a.fullName}`, suite, name: a.fullName || a.title, status: a.status === 'passed' ? 'passed' : a.status === 'failed' ? 'failed' : 'skipped', time: (a.duration || 0) / 1000, message: (a.failureMessages || []).join('\n') });
    }
    if (!(tr.assertionResults || []).length && tr.status === 'failed') out.push({ id: suite, suite, name: '(suite failed to run)', status: 'failed', time: 0, message: tr.message || '' });
  }
  return out;
}
function parseCargo(out: string): TestResult[] {
  const res: TestResult[] = []; let suite = '';
  const fails = new Map<string, string>();
  for (const m of out.matchAll(/^---- (\S+) stdout ----\r?\n([\s\S]*?)(?=^---- |^failures:)/gm)) fails.set(m[1], m[2].trim());
  for (const line of out.split(/\r?\n/)) {
    const s = /^\s*Running (.+?)(?: \(|$)/.exec(line) || /^\s*Doc-tests (\S+)/.exec(line);
    if (s) suite = s[1];
    const t = /^test (\S+) \.\.\. (ok|FAILED|ignored)/.exec(line);
    if (t) res.push({ id: `${suite}::${t[1]}`, suite: suite || 'tests', name: t[1], status: t[2] === 'ok' ? 'passed' : t[2] === 'FAILED' ? 'failed' : 'skipped', time: 0, message: t[2] === 'FAILED' ? fails.get(t[1]) || '' : '' });
  }
  return res;
}
function parseGo(out: string): TestResult[] {
  const tests = new Map<string, TestResult>();
  for (const line of out.split(/\r?\n/)) {
    let e: any; try { e = JSON.parse(line); } catch { continue; }
    if (!e.Test) continue;
    const id = `${e.Package}/${e.Test}`;
    const t = tests.get(id) ?? { id, suite: e.Package, name: e.Test, status: 'passed' as TestResult['status'], time: 0, message: '' };
    if (e.Action === 'output') t.message += e.Output;
    else if (e.Action === 'pass') { t.status = 'passed'; t.time = e.Elapsed || 0; }
    else if (e.Action === 'fail') { t.status = 'failed'; t.time = e.Elapsed || 0; }
    else if (e.Action === 'skip') t.status = 'skipped';
    tests.set(id, t);
  }
  return [...tests.values()].map((t) => (t.status === 'failed' ? t : { ...t, message: '' }));
}

const testDiscoverCache = new Map<string, { t: number; v: Array<{ id: string; label: string }> }>();
function discoverTests(dir: string) {
  const hit = testDiscoverCache.get(dir);
  if (hit && Date.now() - hit.t < 30_000) return hit.v;       // the uncached walk is synchronous and blocks the backend
  const v = discoverTestsUncached(dir);
  if (testDiscoverCache.size > 50) testDiscoverCache.clear();
  testDiscoverCache.set(dir, { t: Date.now(), v });
  return v;
}
function discoverTestsUncached(dir: string) {
  const fws: Array<{ id: string; label: string }> = [];
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  let pkg: any = null; try { pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch {}
  const deps = { ...(pkg?.dependencies || {}), ...(pkg?.devDependencies || {}) };
  if (deps.vitest) fws.push({ id: 'vitest', label: 'Vitest' }); else if (deps.jest) fws.push({ id: 'jest', label: 'Jest' });
  if (has('pom.xml')) fws.push({ id: 'maven', label: 'Maven (surefire)' });
  if (has('build.gradle') || has('build.gradle.kts')) fws.push({ id: 'gradle', label: 'Gradle' });
  if (has('Cargo.toml')) fws.push({ id: 'cargo', label: 'Cargo' });
  if (has('go.mod') || findFiles(dir, (n) => n.endsWith('_test.go'), 3, 1).length) fws.push({ id: 'go', label: 'Go test' });
  if (has('pytest.ini') || has('conftest.py') || has('tox.ini') || findFiles(dir, (n) => /^(test_.*|.*_test)\.py$/.test(n), 3, 1).length) fws.push({ id: 'pytest', label: 'pytest' });
  return fws;
}

const TEST_FILE_RE = /^(test_.*\.py|.*_test\.py|.*\.(test|spec)\.[cm]?[jt]sx?|.*_test\.go|.*(Test|Tests|IT|Spec)\.(java|kt|scala)|Test[A-Z]\w*\.java)$/;
const TEST_DIR_RE = /(^|[\\/])(tests?|__tests__|spec|specs|src[\\/]test)([\\/]|$)/i;

/** IntelliJ-style: can this file/folder be run as tests, and with which framework + project root? */
function resolveTestTarget(target: string): { runnable: boolean; framework?: string; root?: string } {
  let isFile = false;
  try { isFile = fs.statSync(target).isFile(); } catch { return { runnable: false }; }
  const markers = ['pom.xml', 'build.gradle', 'build.gradle.kts', 'Cargo.toml', 'go.mod', 'package.json', 'pytest.ini', 'pyproject.toml', 'conftest.py', 'tox.ini'];
  let root = '';
  for (let d = isFile ? path.dirname(target) : target; ; d = path.dirname(d)) {
    if (markers.some((m) => fs.existsSync(path.join(d, m)))) { root = d; break; }
    if (path.dirname(d) === d) break;
  }
  if (!root) return { runnable: false };
  const fws = discoverTests(root).map((f) => f.id);
  if (!fws.length) return { runnable: false };
  const ext = path.extname(target).toLowerCase();
  const prefer: Record<string, string[]> = {
    '.py': ['pytest'], '.go': ['go'], '.rs': ['cargo'], '.java': ['maven', 'gradle'], '.kt': ['gradle', 'maven'],
    '.js': ['vitest', 'jest'], '.jsx': ['vitest', 'jest'], '.ts': ['vitest', 'jest'], '.tsx': ['vitest', 'jest'], '.mjs': ['vitest', 'jest'],
  };
  const fw = (isFile ? prefer[ext] || [] : []).find((f) => fws.includes(f)) || fws[0];
  const rel = path.relative(root, target).replace(/\\/g, '/');
  let ok: boolean;
  if (isFile) ok = TEST_FILE_RE.test(path.basename(target)) || TEST_DIR_RE.test(rel) || (fw === 'cargo' && ext === '.rs');
  else ok = rel === '' ? (['cargo', 'go'].includes(fw) || findFiles(target, (n) => TEST_FILE_RE.test(n), 6, 1, NO_SKIP_HIDDEN).length > 0 || fs.existsSync(path.join(target, 'src', 'test')))
    : TEST_DIR_RE.test(rel) || findFiles(target, (n) => TEST_FILE_RE.test(n), 5, 1).length > 0;
  return ok ? { runnable: true, framework: fw, root } : { runnable: false };
}

function testTargetInfo(root: string, target?: string) {
  const out = { rel: '', isFile: false, sub: '', stem: '' };
  if (!target) return out;
  out.rel = path.relative(root, target).replace(/\\/g, '/');
  try { out.isFile = fs.statSync(target).isFile(); } catch {}
  out.sub = /(?:^|\/)src\/test\/(?:java|kotlin|scala)\/(.*)$/.exec(out.rel)?.[1] ?? '';
  out.stem = path.basename(target).replace(/\.[^.]+$/, '');
  return out;
}

async function runTests(fw: string, dir: string, filter: string, target?: string) {
  const started = Date.now();
  const tmp = path.join(os.tmpdir(), `jetide-test-${process.pid}-${started}`);
  const T = 15 * 60_000;
  const tg = testTargetInfo(dir, target);
  const mvnSel = filter || (tg.isFile ? tg.stem : tg.sub ? `${tg.sub}/**/*` : '');
  const gradleSel = filter || (tg.isFile && tg.sub ? tg.sub.replace(/\.[^.]+$/, '').replace(/\//g, '.') : tg.sub ? `${tg.sub.replace(/\//g, '.')}.*` : '');
  let cargoSel: string[] = [];
  if (filter) cargoSel = [filter];
  else if (tg.rel && tg.rel !== 'tests' && tg.rel !== 'src') {
    cargoSel = /^tests\//.test(tg.rel) && tg.isFile ? ['--test', tg.stem]
      : [(tg.isFile ? tg.stem : tg.rel).replace(/^src\//, '').replace(/\.rs$/, '').replace(/\//g, '::')];
  }
  const goPkg = !tg.rel ? './...' : tg.isFile ? (path.posix.dirname(tg.rel) === '.' ? '.' : './' + path.posix.dirname(tg.rel)) : './' + tg.rel + '/...';
  let goRun: string[] = filter ? ['-run', filter] : [];
  if (!filter && tg.isFile && target) {
    try {
      const names = [...fs.readFileSync(target, 'utf8').matchAll(/^func (Test\w+)\(/gm)].map((m) => m[1]);
      if (names.length) goRun = ['-run', `^(${names.join('|')})$`];
    } catch {}
  }
  let r = { ok: false, out: '', err: '' };
  let results: TestResult[] = [];
  const reports = () => findFiles(dir, (n) => /^TEST-.*\.xml$/.test(n), 8, 500, NO_SKIP_HIDDEN)
    .filter((f) => { try { return fs.statSync(f).mtimeMs >= started - 2000; } catch { return false; } })
    .flatMap((f) => { try { return parseJUnit(fs.readFileSync(f, 'utf8')); } catch { return []; } });

  if (fw === 'pytest') {
    const py = selectedPython(dir) || (await detectPythonInterpreter(dir)) || 'python';
    r = await exec(py, ['-m', 'pytest', '-q', '--junitxml', `${tmp}.xml`, ...(tg.rel ? [tg.rel] : []), ...(filter ? ['-k', filter] : [])], dir, T);
    try { results = parseJUnit(fs.readFileSync(`${tmp}.xml`, 'utf8')); } catch {}
    fs.rmSync(`${tmp}.xml`, { force: true });
  } else if (fw === 'jest' || fw === 'vitest') {
    const args = (fw === 'jest' ? ['--no-install', 'jest', '--json', `--outputFile=${tmp}.json`] : ['--no-install', 'vitest', 'run', '--reporter=json', `--outputFile=${tmp}.json`])
      .concat(tg.rel ? [tg.rel] : []);
    if (filter) args.push('-t', filter);
    r = await exec(await bin('npx'), args, dir, T, { CI: '1' });
    try { results = parseJest(fs.readFileSync(`${tmp}.json`, 'utf8'), dir); } catch {}
    fs.rmSync(`${tmp}.json`, { force: true });
  } else if (fw === 'maven') {
    r = await exec(await bin(wrapper(dir, dir, 'mvnw', 'mvnw.cmd', 'mvn')), ['-B', 'test', ...(mvnSel ? [`-Dtest=${mvnSel}`, '-DfailIfNoTests=false', '-Dsurefire.failIfNoSpecifiedTests=false'] : [])], dir, T);
    results = reports();
  } else if (fw === 'gradle') {
    r = await exec(await bin(wrapper(dir, dir, 'gradlew', 'gradlew.bat', 'gradle')), ['test', '--continue', ...(gradleSel ? ['--tests', gradleSel] : [])], dir, T);
    results = reports();
  } else if (fw === 'cargo') {
    r = await exec(await bin('cargo'), ['test', '--no-fail-fast', ...cargoSel], dir, T);
    results = parseCargo(stripAnsi(r.out + '\n' + r.err));
  } else if (fw === 'go') {
    r = await exec(await bin('go'), ['test', '-json', ...goRun, goPkg], dir, T);
    results = parseGo(r.out);
  } else throw new Error(`Unknown test framework: ${fw}`);

  let output = stripAnsi(fw === 'go' ? results.map((t) => `${t.status.toUpperCase()} ${t.id}`).join('\n') + '\n' + r.err : r.out + '\n' + r.err);
  if (!r.ok && !r.out && !r.err) output = `Could not start ${fw} (is it installed and on PATH?)`;
  return { ok: r.ok, results, output: output.slice(-300_000), duration: (Date.now() - started) / 1000 };
}

// ============================ Database console ============================
interface DbResult { columns: string[]; rows: unknown[][]; message?: string; truncated?: boolean }
const ROW_CAP = 1000;
const cell = (v: unknown) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? `<blob ${v.length} bytes>` : v);
const READ_RE = /^\s*(?:--[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*(select|with|pragma|explain|values|show|describe)\b/i;

const connSecrets = new Map<string, string>();   // id -> raw target URL with real credentials; NEVER persisted, NEVER returned in responses

function redactDbUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.password) u.password = '***';
    return u.toString();
  } catch { return url; }
}

function resolveDbTarget(id: string | undefined, target: string | undefined): string {
  if (id && connSecrets.has(id)) return connSecrets.get(id)!;
  if (typeof target === 'string' && target.includes('***')) {
    const err: any = new Error('Database password is required to connect');
    err.status = 409;
    err.needSecret = true;
    throw err;
