import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type * as http from 'http';
import { killProcessTree } from '../platform/platform';
import { detectPythonInterpreter } from '../lspBootstrap/lspBootstrap';
import { resolveSpawn } from '../platform/spawnUtil';
import { IS_WIN, NO_SKIP_HIDDEN, bin, exec, findFiles, stripAnsi, wrapper } from './common';
import { selectedPython } from './pythonEnvs';

// ============================ Test runner ============================
export interface TestResult {
  id: string;
  suite: string;
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  time: number;
  message: string;
}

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

export function parseTrx(xml: string): TestResult[] {
  const out: TestResult[] = [];
  for (const m of xml.matchAll(/<UnitTestResult\b([^>]*?)(?:\/>|>([\s\S]*?)<\/UnitTestResult>)/g)) {
    const a = attrs(m[1]);
    const body = m[2] || '';
    const outcome = (a.outcome || '').toLowerCase();
    const status: TestResult['status'] = outcome === 'passed' ? 'passed' : outcome === 'failed' ? 'failed' : 'skipped';
    const [h = '0', mi = '0', s = '0'] = (a.duration || '0:0:0').split(':');
    const msg = decodeXml(/<Message>([\s\S]*?)<\/Message>/.exec(body)?.[1] ?? '');
    const stack = decodeXml(/<StackTrace>([\s\S]*?)<\/StackTrace>/.exec(body)?.[1] ?? '');
    const name = a.testName || '(unnamed)';
    out.push({ id: name, suite: name.replace(/\.[^.]+$/, '') || 'tests', name, status, time: Number(h) * 3600 + Number(mi) * 60 + parseFloat(s) || 0, message: status === 'failed' ? `${msg}\n${stack}`.trim() : '' });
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

export function discoverTests(dir: string) {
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
  if (findFiles(dir, (n) => /\.(cs|fs)proj$/i.test(n), 3, 1).length && findFiles(dir, (n) => /\.(cs|fs)proj$/i.test(n) && /test/i.test(n), 3, 1).length) fws.push({ id: 'dotnet', label: '.NET (dotnet test)' });
  if (has('phpunit.xml') || has('phpunit.xml.dist')) fws.push({ id: 'phpunit', label: 'PHPUnit' });
  return fws;
}

const TEST_FILE_RE = /^(test_.*\.py|.*_test\.py|.*\.(test|spec)\.[cm]?[jt]sx?|.*_test\.go|.*(Test|Tests|IT|Spec)\.(java|kt|scala)|Test[A-Z]\w*\.java)$/;
const TEST_DIR_RE = /(^|[\\/])(tests?|__tests__|spec|specs|src[\\/]test)([\\/]|$)/i;

/** IntelliJ-style: can this file/folder be run as tests, and with which framework + project root? */
export function resolveTestTarget(target: string): { runnable: boolean; framework?: string; root?: string } {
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

function getTestReports(dir: string, started: number): TestResult[] {
  return findFiles(dir, (n) => /^TEST-.*\.xml$/.test(n), 8, 500, NO_SKIP_HIDDEN)
    .filter((f) => { try { return fs.statSync(f).mtimeMs >= started - 2000; } catch { return false; } })
    .flatMap((f) => { try { return parseJUnit(fs.readFileSync(f, 'utf8')); } catch { return []; } });
}

function cargoSelector(filter: string, tg: ReturnType<typeof testTargetInfo>): string[] {
  if (filter.startsWith('-')) throw Object.assign(new Error('Invalid test filter'), { status: 400 });   // no flag injection into cargo
  if (filter) return [filter];
  if (!tg.rel || tg.rel === 'tests' || tg.rel === 'src') return [];
  return /^tests\//.test(tg.rel) && tg.isFile ? ['--test', tg.stem]
    : [(tg.isFile ? tg.stem : tg.rel).replace(/^src\//, '').replace(/\.rs$/, '').replace(/\//g, '::')];
}

function goSelector(filter: string, tg: ReturnType<typeof testTargetInfo>, target?: string): { goPkg: string; goRun: string[] } {
  const goPkg = !tg.rel ? './...' : tg.isFile ? (path.posix.dirname(tg.rel) === '.' ? '.' : './' + path.posix.dirname(tg.rel)) : './' + tg.rel + '/...';
  let goRun: string[] = filter ? ['-run', filter] : [];
  if (!filter && tg.isFile && target) {
    try {
      const names = [...fs.readFileSync(target, 'utf8').matchAll(/^func (Test\w+)\(/gm)].map((m) => m[1]);
      if (names.length) goRun = ['-run', `^(${names.join('|')})$`];
    } catch {}
  }
  return { goPkg, goRun };
}

export async function runTests(fw: string, dir: string, filter: string, target?: string) {
  const started = Date.now();
  const tmp = path.join(os.tmpdir(), `jetide-test-${process.pid}-${started}`);
  const T = 15 * 60_000;
  const tg = testTargetInfo(dir, target);
  const mvnSel = filter || (tg.isFile ? tg.stem : tg.sub ? `${tg.sub}/**/*` : '');
  const gradleSel = filter || (tg.isFile && tg.sub ? tg.sub.replace(/\.[^.]+$/, '').replace(/\//g, '.') : tg.sub ? `${tg.sub.replace(/\//g, '.')}.*` : '');
  const cargoSel = cargoSelector(filter, tg);
  const { goPkg, goRun } = goSelector(filter, tg, target);
  let r = { ok: false, out: '', err: '' };
  let results: TestResult[] = [];
  const reports = () => getTestReports(dir, started);

  if (fw === 'pytest') {
    const py = selectedPython(dir) || (await detectPythonInterpreter(dir)) || 'python';
    const exactId = !!filter && tg.isFile && /^\w+(?:\[[^\]]*\])?(?:::\w+(?:\[[^\]]*\])?)*$/.test(filter);
    r = await exec(py, ['-m', 'pytest', '-q', '--junitxml', `${tmp}.xml`,
      ...(exactId ? [`${tg.rel}::${filter}`] : tg.rel ? [tg.rel] : []), ...(filter && !exactId ? ['-k', filter] : [])], dir, T);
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
  } else if (fw === 'dotnet') {
    const resDir = `${tmp}-trx`;
    r = await exec(await bin('dotnet'), ['test', '--nologo', '--logger', 'trx;LogFileName=results.trx', '--results-directory', resDir, ...(filter ? ['--filter', filter] : [])], dir, T);
    for (const f of findFiles(resDir, (n) => n.endsWith('.trx'), 2, 20, NO_SKIP_HIDDEN)) { try { results.push(...parseTrx(fs.readFileSync(f, 'utf8'))); } catch {} }
    fs.rmSync(resDir, { recursive: true, force: true });
  } else if (fw === 'phpunit') {
    r = await exec(await bin(fs.existsSync(path.join(dir, 'vendor', 'bin', 'phpunit')) ? path.join(dir, 'vendor', 'bin', 'phpunit') : 'phpunit'),
      ['--log-junit', `${tmp}.xml`, ...(filter ? ['--filter', filter] : [])], dir, T);
    try { results = parseJUnit(fs.readFileSync(`${tmp}.xml`, 'utf8')); } catch {}
    fs.rmSync(`${tmp}.xml`, { force: true });
  } else throw new Error(`Unknown test framework: ${fw}`);

  let output = stripAnsi(fw === 'go' ? results.map((t) => `${t.status.toUpperCase()} ${t.id}`).join('\n') + '\n' + r.err : r.out + '\n' + r.err);
  if (!r.ok && !r.out && !r.err) output = `Could not start ${fw} (is it installed and on PATH?)`;
  return { ok: r.ok, results, output: output.slice(-300_000), duration: (Date.now() - started) / 1000 };
}

// ============================ Live test streaming (Go / Cargo) ============================
async function resolveStreamCmd(fw: string, dir: string, filter: string, target: string | undefined, tmp: string) {
  const tg = testTargetInfo(dir, target);
  if (fw === 'go') {
    const g = goSelector(filter, tg, target);
    return { cmd: await bin('go'), args: ['test', '-json', ...g.goRun, g.goPkg] };
  }
  if (fw === 'cargo') {
    return { cmd: await bin('cargo'), args: ['test', '--no-fail-fast', ...cargoSelector(filter, tg)], customEnv: { CARGO_TERM_COLOR: 'never' } };
  }
  if (fw === 'maven') {
    const mvnSel = filter || (tg.isFile ? tg.stem : tg.sub ? `${tg.sub}/**/*` : '');
    return { cmd: await bin(wrapper(dir, dir, 'mvnw', 'mvnw.cmd', 'mvn')), args: ['-B', 'test', ...(mvnSel ? [`-Dtest=${mvnSel}`, '-DfailIfNoTests=false', '-Dsurefire.failIfNoSpecifiedTests=false'] : [])] };
  }
  if (fw === 'gradle') {
    const gradleSel = filter || (tg.isFile && tg.sub ? tg.sub.replace(/\.[^.]+$/, '').replace(/\//g, '.') : tg.sub ? `${tg.sub.replace(/\//g, '.')}.*` : '');
    return { cmd: await bin(wrapper(dir, dir, 'gradlew', 'gradlew.bat', 'gradle')), args: ['test', '--continue', ...(gradleSel ? ['--tests', gradleSel] : [])] };
  }
  if (fw === 'pytest') {
    const py = selectedPython(dir) || (await detectPythonInterpreter(dir)) || 'python';
    const exactId = !!filter && tg.isFile && /^\w+(?:\[[^\]]*\])?(?:::\w+(?:\[[^\]]*\])?)*$/.test(filter);
    return {
      cmd: py,
      args: ['-m', 'pytest', '-v', '--junitxml', `${tmp}.xml`,
        ...(exactId ? [`${tg.rel}::${filter}`] : tg.rel ? [tg.rel] : []), ...(filter && !exactId ? ['-k', filter] : [])],
      cleanUp: () => { fs.rmSync(`${tmp}.xml`, { force: true }); },
    };
  }
  if (fw === 'jest' || fw === 'vitest') {
    const args = (fw === 'jest' ? ['--no-install', 'jest', '--colors=false', `--outputFile=${tmp}.json`, '--json'] : ['--no-install', 'vitest', 'run', '--reporter=json', `--outputFile=${tmp}.json`])
      .concat(tg.rel ? [tg.rel] : []);
    if (filter) args.push('-t', filter);
    return {
      cmd: await bin('npx'),
      args,
      customEnv: { CI: '1' },
      cleanUp: () => { fs.rmSync(`${tmp}.json`, { force: true }); },
    };
  }
  if (fw === 'dotnet') {
    const resDir = `${tmp}-trx`;
    return {
      cmd: await bin('dotnet'),
      args: ['test', '--nologo', '--logger', 'trx;LogFileName=results.trx', '--results-directory', resDir, ...(filter ? ['--filter', filter] : [])],
      cleanUp: () => { fs.rmSync(resDir, { recursive: true, force: true }); },
    };
  }
  if (fw === 'phpunit') {
    return {
      cmd: await bin(fs.existsSync(path.join(dir, 'vendor', 'bin', 'phpunit')) ? path.join(dir, 'vendor', 'bin', 'phpunit') : 'phpunit'),
      args: ['--log-junit', `${tmp}.xml`, ...(filter ? ['--filter', filter] : [])],
      cleanUp: () => { fs.rmSync(`${tmp}.xml`, { force: true }); },
    };
  }
  throw Object.assign(new Error(`Unknown test framework: "${fw}"`), { status: 400 });
}

function createLineSplitter(fn: (l: string) => void) {
  let tail = '';
  return {
    push(d: string) { tail += d; const parts = tail.split(/\r?\n/); tail = parts.pop() ?? ''; if (tail.length > 1_000_000) tail = ''; for (const p of parts) fn(p); },
    end() { if (tail) fn(tail); tail = ''; },
  };
}

/**
 * NDJSON stream: {type:'output'} / {type:'run'} / {type:'result'} while tests execute, then one {type:'done'}.
 * Streams real-time test progress, stdout/stderr lines, and parsed reports for Maven, Gradle, Pytest, Vitest, Jest, Go, Cargo, etc.
 */
export async function streamTests(fw: string, dir: string, filter: string, target: string | undefined, res: http.ServerResponse): Promise<void> {
  const started = Date.now();
  const tmp = path.join(os.tmpdir(), `jetide-test-${process.pid}-${started}`);
  const { cmd, args, customEnv, cleanUp } = await resolveStreamCmd(fw, dir, filter, target, tmp);

  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  const write = (ev: object) => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(ev) + '\n'); };
  let raw = '';
  const keep = (s: string) => { raw += s; if (raw.length > 800_000) raw = raw.slice(-400_000); };
  let results: TestResult[] = [];
  const goTests = new Map<string, TestResult>();
  let suite = '';

  const onGo = (line: string) => {
    let e: any;
    try { e = JSON.parse(line); } catch { keep(line + '\n'); return; }
    if (typeof e.Output === 'string') keep(e.Output);
    if (!e.Test) return;
    const id = `${e.Package}/${e.Test}`;
    let t = goTests.get(id);
    if (!t) { t = { id, suite: e.Package, name: e.Test, status: 'passed', time: 0, message: '' }; goTests.set(id, t); }
    if (e.Action === 'run') write({ type: 'run', id, suite: t.suite, name: t.name });
    else if (e.Action === 'output') { if (t.message.length < 200_000) t.message += e.Output; }
    else if (e.Action === 'pass' || e.Action === 'fail' || e.Action === 'skip') {
      t.status = e.Action === 'pass' ? 'passed' : e.Action === 'fail' ? 'failed' : 'skipped';
      t.time = e.Elapsed || 0;
      const r: TestResult = { ...t, message: t.status === 'failed' ? t.message : '' };
      goTests.delete(id);
      results.push(r);
      write({ type: 'result', result: r });
    }
  };

  const onCargo = (line: string) => {
    const clean = stripAnsi(line);
    keep(clean + '\n');
    const s = /^\s*Running (.+?)(?: \(|$)/.exec(clean) || /^\s*Doc-tests (\S+)/.exec(clean);
    if (s) { suite = s[1]; return; }
    const t = /^test (\S+) \.\.\. (ok|FAILED|ignored)/.exec(clean);
    if (!t) return;
    const r: TestResult = { id: `${suite}::${t[1]}`, suite: suite || 'tests', name: t[1], status: t[2] === 'ok' ? 'passed' : t[2] === 'FAILED' ? 'failed' : 'skipped', time: 0, message: '' };
    results.push(r);
    write({ type: 'result', result: r });
  };

  const outS = createLineSplitter((line) => {
    write({ type: 'output', text: line + '\n' });
    if (fw === 'go') onGo(line);
    else if (fw === 'cargo') onCargo(line);
    else keep(line + '\n');
  });
  const errS = createLineSplitter((l) => {
    write({ type: 'output', text: l + '\n' });
    if (fw === 'cargo') onCargo(l);
    else keep(l + '\n');
  });

  const sp = resolveSpawn(cmd, args);
  let child: ChildProcess;
  try {
    child = spawn(sp.file, sp.args, {
      cwd: dir, windowsHide: true, windowsVerbatimArguments: sp.verbatim, detached: !IS_WIN,
      env: { ...process.env, ...(customEnv || {}) },
    });
  } catch (e: any) {
    write({ type: 'done', ok: false, results: [], output: `Could not start ${fw}: ${e.message}`, duration: 0 });
    res.end();
    return;
  }

  await new Promise<void>((resolve) => {
    let finished = false;
    const timer = setTimeout(() => { keep('\ntest run timed out after 15 minutes\n'); killProcessTree(child.pid); }, 15 * 60_000);
    const finish = (code: number | null, err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      outS.end(); errS.end();
      if (err) keep(`\nCould not start ${fw}: ${err.message} (is it installed and on PATH?)\n`);

      for (const t of goTests.values()) {
        const r: TestResult = { ...t, status: 'failed', message: `${t.message}\n(test did not finish: run was interrupted or timed out)` };
        results.push(r);
        write({ type: 'result', result: r });
      }
      goTests.clear();

      if (fw === 'maven' || fw === 'gradle') results = getTestReports(dir, started);
      else if (fw === 'pytest' || fw === 'phpunit') { try { results = parseJUnit(fs.readFileSync(`${tmp}.xml`, 'utf8')); } catch {} }
      else if (fw === 'jest' || fw === 'vitest') { try { results = parseJest(fs.readFileSync(`${tmp}.json`, 'utf8'), dir); } catch {} }
      else if (fw === 'dotnet') {
        for (const f of findFiles(`${tmp}-trx`, (n) => n.endsWith('.trx'), 2, 20, NO_SKIP_HIDDEN)) {
          try { results.push(...parseTrx(fs.readFileSync(f, 'utf8'))); } catch {}
        }
      }

      if (cleanUp) { try { cleanUp(); } catch {} }

      let final = results;
      if (fw === 'cargo') {
        const msgs = new Map(parseCargo(stripAnsi(raw)).filter((p) => p.message).map((p) => [p.name, p.message] as const));
        final = results.map((r) => (msgs.has(r.name) ? { ...r, message: msgs.get(r.name)! } : r));
      }

      write({ type: 'done', ok: code === 0 && !err, results: final, output: raw.slice(-300_000), duration: (Date.now() - started) / 1000 });
      if (!res.writableEnded) res.end();
      resolve();
    };

    res.on('close', () => {
      if (!finished) {
        finished = true;
        clearTimeout(timer);
        killProcessTree(child.pid);
        if (cleanUp) { try { cleanUp(); } catch {} }
        resolve();
      }
    });

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => outS.push(d));
    child.stderr?.on('data', (d: string) => errS.push(d));
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  });
}
