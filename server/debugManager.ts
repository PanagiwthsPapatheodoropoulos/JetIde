import { spawn, execFile, ChildProcess } from 'child_process';
import * as net from 'net';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { WebSocket } from 'ws';
import { killProcessTree } from './platform';
import { resolveSpawn } from './spawnUtil';
import { resolveOnPathAsync, detectPythonInterpreter, ensureJsDebug, ensureDlv, findDart } from './lspBootstrap';
import { javaDebugLaunchInfo } from './lspManager';
import { allowRead } from './trustStore';

const IS_WIN = process.platform === 'win32';
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- DAP wire protocol
class Dap {
  private seq = 1;
  private buf = Buffer.alloc(0);
  private pending = new Map<number, { res: (b: any) => void; rej: (e: Error) => void; t: NodeJS.Timeout }>();
  closed = false;
  onEvent: (e: any) => void = () => {};
  onRequest: (r: any) => void = () => {};
  onClose: () => void = () => {};

  constructor(private r: NodeJS.ReadableStream, private w: NodeJS.WritableStream) {
    r.on('data', (c: Buffer) => { this.buf = Buffer.concat([this.buf, c]); this.drain(); });
    r.on('close', () => this.shutdown());
    r.on('error', () => this.shutdown());
    w.on('error', () => {});
  }
  private shutdown() {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) { clearTimeout(p.t); p.rej(new Error('Debug adapter closed')); }
    this.pending.clear();
    this.onClose();
  }
  close() {
    this.onClose = () => {};
    this.shutdown();
    (this.r as any).destroy?.();
    (this.w as any).destroy?.();
  }
  private drain() {
    for (;;) {
      const he = this.buf.indexOf('\r\n\r\n');
      if (he < 0) return;
      const m = /Content-Length:\s*(\d+)/i.exec(this.buf.subarray(0, he).toString('ascii'));
      if (!m) { this.buf = this.buf.subarray(he + 4); continue; }
      const len = Number(m[1]);
      if (this.buf.length < he + 4 + len) return;
      const body = this.buf.subarray(he + 4, he + 4 + len).toString('utf8');
      this.buf = this.buf.subarray(he + 4 + len);
      try { this.handle(JSON.parse(body)); } catch {}
    }
  }
  private handle(msg: any) {
    if (msg.type === 'response') {
      const p = this.pending.get(msg.request_seq);
      if (!p) return;
      this.pending.delete(msg.request_seq);
      clearTimeout(p.t);
      msg.success ? p.res(msg.body ?? {}) : p.rej(new Error(msg.message || `${msg.command} failed`));
    } else if (msg.type === 'event') this.onEvent(msg);
    else if (msg.type === 'request') this.onRequest(msg);
  }
  private send(msg: any) {
    const j = JSON.stringify(msg);
    try { this.w.write(`Content-Length: ${Buffer.byteLength(j)}\r\n\r\n${j}`); } catch {}
  }
  req(command: string, args: any = {}, timeout = 30000): Promise<any> {
    if (this.closed) return Promise.reject(new Error('Debug adapter is not running'));
    const seq = this.seq++;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.pending.delete(seq); rej(new Error(`Debug adapter did not answer "${command}"`)); }, timeout);
      this.pending.set(seq, { res, rej, t });
      this.send({ seq, type: 'request', command, arguments: args });
    });
  }
  reply(rq: any, success: boolean, body: any = {}) {
    this.send({ seq: this.seq++, type: 'response', request_seq: rq.seq, success, command: rq.command, ...(success ? { body } : { message: body.message || 'failed' }) });
  }
}

// ---------------------------------------------------------------- session state
interface Sess { dap: Dap; initialized: Promise<void>; markInit: () => void; threadId?: number; caps: any; adapterID?: string }
type Plan = {
  transport:
    | { kind: 'stdio'; cmd: string; args: string[]; env?: Record<string, string> }
    | { kind: 'tcp'; cmd: string; args: (port: number) => string[]; env?: Record<string, string> }
    | { kind: 'attach-port'; port: number };
  adapterID: string; request: 'launch' | 'attach'; config: any; cwd: string;
  prelaunch?: () => Promise<void>;
};

const clients = new Set<WebSocket>();
let sessions: Sess[] = [];
let active: Sess | null = null;
let adapterProc: ChildProcess | null = null;
let debuggee: ChildProcess | null = null;
let tcpPort = 0;
let state: 'idle' | 'starting' | 'running' | 'stopped' = 'idle';
let launching = false;
let finishing = false;
const breakpoints = new Map<string, number[]>();
const bpMetas = new Map<string, Record<number, { condition?: string; logMessage?: string; hitCondition?: string }>>();
let exceptionFilters: string[] = [];
let tempBp: { path: string; line: number } | null = null;

function emit(msg: any) {
  const s = JSON.stringify(msg);
  for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(s);
}
function setState(s: typeof state) { state = s; }
process.on('exit', () => {
  if (adapterProc?.pid) killProcessTree(adapterProc.pid);
  if (debuggee?.pid) killProcessTree(debuggee.pid);
});

// ---------------------------------------------------------------- transports
function freePort(): Promise<number> {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); });
  });
}
async function connectTcp(port: number, tries = 80): Promise<net.Socket> {
  for (let i = 0; i < tries; i++) {
    try {
      return await new Promise<net.Socket>((res, rej) => {
        const s = net.connect(port, '127.0.0.1');
        s.setNoDelay(true);
        s.once('connect', () => res(s));
        s.once('error', rej);
      });
    } catch { await delay(250); }
  }
  throw new Error(`Could not connect to the debug adapter on port ${port}`);
}
function spawnAdapter(cmd: string, args: string[], cwd: string, env?: Record<string, string>): ChildProcess {
  const sp = resolveSpawn(cmd, args);
  const p = spawn(sp.file, sp.args, {
    cwd, windowsHide: true, windowsVerbatimArguments: sp.verbatim, detached: !IS_WIN, env: { ...process.env, ...(env || {}) },
  });
  p.stderr?.on('data', (c) => emit({ type: 'output', category: 'stderr', text: String(c) }));
  p.on('error', (e) => emit({ type: 'error', message: `Failed to start the debug adapter: ${e.message}` }));
  p.on('exit', () => { if (adapterProc === p && sessions.length) void finish(); });
  adapterProc = p;
  return p;
}
async function openTransport(plan: Plan): Promise<Dap> {
  const t = plan.transport;
  if (t.kind === 'attach-port') { tcpPort = t.port; const s = await connectTcp(t.port, 20); return new Dap(s, s); }
  if (t.kind === 'stdio') {
    const p = spawnAdapter(t.cmd, t.args, plan.cwd, t.env);
    if (!p.stdout || !p.stdin) throw new Error('Debug adapter has no stdio');
    return new Dap(p.stdout, p.stdin);
  }
  const port = await freePort();
  tcpPort = port;
  const p = spawnAdapter(t.cmd, t.args(port), plan.cwd, t.env);
  p.stdout?.resume();
  const s = await connectTcp(port);
  return new Dap(s, s);
}

// ---------------------------------------------------------------- per-language plans
function runTool(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 300000 }, (e, so, se) => {
      if (so) emit({ type: 'output', category: 'console', text: String(so) });
      if (se) emit({ type: 'output', category: 'stderr', text: String(se) });
      e ? reject(new Error(`${path.basename(cmd)} failed${(e as any).code === 'ENOENT' ? ' - not found on PATH' : ''}`)) : resolve();
    }));
}
function ensureDebugpy(py: string): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(py, ['-c', 'import debugpy'], { timeout: 15000, windowsHide: true }, (e) => {
      if (!e) return resolve();
      emit({ type: 'output', category: 'console', text: 'Installing debugpy...\n' });
      execFile(py, ['-m', 'pip', 'install', 'debugpy'], { timeout: 240000, windowsHide: true }, (e2, _so, se) =>
        e2 ? reject(new Error(`debugpy is not installed and "pip install debugpy" failed: ${String(se).split('\n').filter(Boolean).pop()}`)) : resolve());
    }));
}
async function findLldbDap(): Promise<string | null> {
  for (const n of ['lldb-dap', 'lldb-vscode']) { const p = await resolveOnPathAsync(n); if (p) return p; }
  const dirs = [process.env.LLVM_HOME && path.join(process.env.LLVM_HOME, 'bin'), IS_WIN ? 'C:\\Program Files\\LLVM\\bin' : '', '/opt/homebrew/opt/llvm/bin', '/usr/local/opt/llvm/bin'].filter(Boolean) as string[];
  for (const d of dirs) for (const n of ['lldb-dap', 'lldb-vscode']) {
    const f = path.join(d, n + (IS_WIN ? '.exe' : ''));
    if (fs.existsSync(f)) return f;
  }
  return null;
}
const nodeCmd = () => ({ cmd: process.execPath, env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : undefined });

async function buildPlan(file: string, ws: string): Promise<Plan> {
  const ext = path.extname(file).toLowerCase();
  const dir = path.dirname(file);
  const cwd = ws && fs.existsSync(ws) ? ws : dir;

  if (ext === '.py') {
    const py = (await detectPythonInterpreter(cwd)) || 'python';
    await ensureDebugpy(py);
    return {
      transport: { kind: 'stdio', cmd: py, args: ['-m', 'debugpy.adapter'] }, adapterID: 'python', request: 'launch', cwd,
      config: { type: 'python', request: 'launch', name: 'JetIDE', program: file, cwd, console: 'integratedTerminal', justMyCode: true, python: py },
    };
  }

  if (['.js', '.mjs', '.cjs', '.ts'].includes(ext)) {
    const entry = await ensureJsDebug();
    if (!entry) throw new Error('Could not download the JavaScript debug adapter (js-debug). Check your connection.');
    const runtimeArgs: string[] = [];
    if (ext === '.ts') {
      if (fs.existsSync(path.join(cwd, 'node_modules', 'tsx'))) runtimeArgs.push('--import', 'tsx');
      else if (fs.existsSync(path.join(cwd, 'node_modules', 'ts-node'))) runtimeArgs.push('--require', 'ts-node/register');
      else throw new Error('Debugging TypeScript needs "tsx" or "ts-node" in the project (npm i -D tsx).');
    }
    const n = nodeCmd();
    return {
      transport: { kind: 'tcp', cmd: n.cmd, env: n.env, args: (port) => [entry, String(port), '127.0.0.1'] },
      adapterID: 'pwa-node', request: 'launch', cwd,
      config: { type: 'pwa-node', request: 'launch', name: 'JetIDE', program: file, cwd, runtimeArgs, console: 'integratedTerminal', skipFiles: ['<node_internals>/**'], sourceMaps: true },
    };
  }

  if (ext === '.go') {
    const dlv = await ensureDlv();
    if (!dlv) throw new Error('Delve (dlv) was not found and could not be installed (needs the Go toolchain).');
    return {
      transport: { kind: 'tcp', cmd: dlv, args: (port) => ['dap', `--listen=127.0.0.1:${port}`] },
      adapterID: 'go', request: 'launch', cwd: dir,
      config: { type: 'go', request: 'launch', name: 'JetIDE', mode: 'debug', program: dir, cwd: dir },
    };
  }

  if (ext === '.java') {
    const info = await javaDebugLaunchInfo(ws, file);
    return {
      transport: { kind: 'attach-port', port: info.port }, adapterID: 'java', request: 'launch', cwd,
      config: {
        type: 'java', request: 'launch', name: 'JetIDE', mainClass: info.mainClass, projectName: info.projectName,
        classPaths: info.classPaths, modulePaths: info.modulePaths, cwd, console: 'integratedTerminal',
        stopOnEntry: false, shortenCommandLine: 'none', vmArgs: '', args: '',
      },
    };
  }

  if (['.c', '.cpp', '.cc', '.cxx'].includes(ext) || ext === '.rs') {
    const adapter = await findLldbDap();
    if (!adapter) throw new Error('lldb-dap was not found. Install LLVM (it ships lldb-dap) and put it on PATH.');
    let program = '';
    let prelaunch: () => Promise<void>;
    if (ext === '.rs') {
      let root = dir;
      while (!fs.existsSync(path.join(root, 'Cargo.toml')) && path.dirname(root) !== root) root = path.dirname(root);
      if (!fs.existsSync(path.join(root, 'Cargo.toml'))) throw new Error('No Cargo.toml found for this Rust file.');
      const name = (fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8').match(/^\s*name\s*=\s*"([^"]+)"/m) || [])[1];
      if (!name) throw new Error('Could not read the package name from Cargo.toml.');
      program = path.join(root, 'target', 'debug', name + (IS_WIN ? '.exe' : ''));
      prelaunch = () => runTool('cargo', ['build'], root);
    } else {
      const outDir = path.join(os.tmpdir(), 'jetide-debug');
      fs.mkdirSync(outDir, { recursive: true });
      program = path.join(outDir, path.basename(file, ext) + (IS_WIN ? '.exe' : ''));
      prelaunch = () => runTool(ext === '.c' ? 'gcc' : 'g++', ['-g', '-O0', file, '-o', program], dir);
    }
    return {
      transport: { kind: 'stdio', cmd: adapter, args: [] }, adapterID: 'lldb', request: 'launch', cwd, prelaunch,
      config: { request: 'launch', name: 'JetIDE', program, args: [], cwd, stopOnEntry: false },
    };
  }

  if (ext === '.dart') {
    const dart = await findDart();
    if (!dart) throw new Error('Dart SDK not found. Install Dart or Flutter and add it to PATH.');
    return {
      transport: { kind: 'stdio', cmd: dart, args: ['debug_adapter'] }, adapterID: 'dart', request: 'launch', cwd,
      config: { request: 'launch', name: 'JetIDE', program: file, cwd },
    };
  }

  throw new Error(`Debugging is not supported for ${ext || 'this file type'} yet.`);
}

// ---------------------------------------------------------------- session lifecycle
function newSession(dap: Dap): Sess {
  let markInit!: () => void;
  const initialized = new Promise<void>((r) => (markInit = r));
  const s: Sess = { dap, initialized, markInit, caps: {} };
  dap.onEvent = (ev) => onEvent(s, ev);
  dap.onRequest = (rq) => onReverse(s, rq);
  dap.onClose = () => {
    sessions = sessions.filter((x) => x !== s);
    if (active === s) active = sessions[sessions.length - 1] ?? null;
    if (!sessions.length) void finish();
  };
  return s;
}

async function sendFileBreakpoints(s: Sess, file: string) {
  const lines = [...(breakpoints.get(file) ?? [])];
  if (tempBp && tempBp.path === file && !lines.includes(tempBp.line)) lines.push(tempBp.line);
  const metas = bpMetas.get(file) ?? {};
  const bps = lines.map((line) => {
    const m = metas[line] || {};
    return {
      line,
      condition: m.condition || undefined,
      logMessage: m.logMessage || undefined,
      hitCondition: m.hitCondition || undefined,
    };
  });
  await s.dap.req('setBreakpoints', { source: { path: file }, breakpoints: bps, lines }, 15000).catch(() => {});
}

async function applyExceptionFilters(s: Sess, filters: string[]) {
  exceptionFilters = filters;
  await s.dap.req('setExceptionBreakpoints', { filters }, 10000).catch(() => {});
}

async function clearTempBp() {
  if (!tempBp) return;
  const old = tempBp;
  tempBp = null;
  for (const x of sessions) await sendFileBreakpoints(x, old.path);
}

async function configure(s: Sess, adapterID: string, request: string, config: any) {
  s.adapterID = adapterID;
  s.caps = await s.dap.req('initialize', {
    clientID: 'jetide', clientName: 'JetIDE', adapterID, linesStartAt1: true, columnsStartAt1: true,
    pathFormat: 'path', supportsVariableType: true, supportsRunInTerminalRequest: true, supportsStartDebuggingRequest: true,
  }, 60000);
  const launched = s.dap.req(request, config, 120000);
  launched.catch(() => {});
  await Promise.race([
    s.initialized,
    launched,
    new Promise((_, rej) => setTimeout(() => rej(new Error('Debug adapter never reported ready (no "initialized" event).')), 45000)),
  ]);
  for (const file of breakpoints.keys()) await sendFileBreakpoints(s, file);
  const avail: Array<{ filter: string; label: string; default?: boolean }> = (s.caps?.exceptionBreakpointFilters || []).map((f: any) => ({
    filter: f.filter, label: f.label, default: !!f.default,
  }));
  emit({ type: 'exceptionFilters', available: avail, current: exceptionFilters });
  const filtersToUse = exceptionFilters.length ? exceptionFilters : avail.filter((f) => f.default).map((f) => f.filter);
  await applyExceptionFilters(s, filtersToUse);
  if (s.caps?.supportsConfigurationDoneRequest) await s.dap.req('configurationDone', {}, 30000).catch(() => {});
  await launched;
}

/** Loads the thread list + the stack of one thread and sends both to the UI (used by every stop and by "switch thread"). */
async function publishStop(s: Sess, threadId: number | undefined, body: any = {}) {
  const th: any = await s.dap.req('threads', {}).catch(() => ({}));
  const threads = (th.threads || []).map((t: any) => ({ id: t.id, name: String(t.name ?? `Thread ${t.id}`) }));
  if (threadId == null) threadId = body?.threadId ?? threads[0]?.id;
  s.threadId = threadId;
  const st = await s.dap.req('stackTrace', { threadId, startFrame: 0, levels: 50 });
  const frames = (st.stackFrames || []).map((f: any) => ({ id: f.id, name: f.name, path: f.source?.path, line: f.line, column: f.column }));
  for (const f of frames) if (f.path) allowRead(f.path);
  const scopes = frames[0] ? await loadScopes(s, frames[0].id) : [];
  emit({ type: 'stopped', reason: body?.reason || 'breakpoint', description: body?.text || body?.description || '', threadId, threads, frames, scopes });
}

async function onStopped(s: Sess, body: any) {
  try {
    void clearTempBp();
    active = s;
    setState('stopped');
    await publishStop(s, body?.threadId, body);
  } catch (e: any) { emit({ type: 'error', message: e.message }); }
}
async function loadScopes(s: Sess, frameId: number) {
  const r = await s.dap.req('scopes', { frameId });
  return (r.scopes || []).map((x: any) => ({ name: x.name, ref: x.variablesReference }));
}

function onEvent(s: Sess, ev: any) {
  switch (ev.event) {
    case 'initialized': s.markInit(); break;
    case 'output':
      if (ev.body?.category !== 'telemetry') emit({ type: 'output', category: ev.body?.category || 'console', text: ev.body?.output ?? '' });
      break;
    case 'stopped': void onStopped(s, ev.body); break;
    case 'continued': setState('running'); emit({ type: 'status', state: 'running' }); break;
    case 'exited': emit({ type: 'output', category: 'console', text: `\nProcess exited with code ${ev.body?.exitCode}\n` }); break;
    case 'terminated': if (s === sessions[0] || sessions.length === 1) void finish(); break;
  }
}

/** js-debug starts the real debuggee as a *child* session on the same adapter. */
function onReverse(s: Sess, rq: any) {
  if (rq.command === 'startDebugging' && tcpPort) {
    s.dap.reply(rq, true, {});
    void (async () => {
      try {
        const sock = await connectTcp(tcpPort, 20);
        const child = newSession(new Dap(sock, sock));
        sessions.push(child);
        active = child;
        const cfg = rq.arguments?.configuration || {};
        await configure(child, cfg.type || 'pwa-node', rq.arguments?.request || 'launch', cfg);
      } catch (e: any) { emit({ type: 'error', message: e.message }); }
    })();
  } else if (rq.command === 'runInTerminal') {
    runDebuggee(s, rq);
  } else s.dap.reply(rq, false, { message: 'unsupported' });
}

/** DAP runInTerminal: we start the program, so its stdin/stdout are wired to the Debug panel. */
function runDebuggee(s: Sess, rq: any) {
  const a = rq.arguments || {};
  const argv: string[] = Array.isArray(a.args) ? a.args.map(String) : [];
  if (!argv.length) { s.dap.reply(rq, false, { message: 'runInTerminal without a command' }); return; }
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [k, v] of Object.entries(a.env || {})) { if (v === null) delete env[k]; else env[k] = String(v); }
  try {
    const p = spawn(argv[0], argv.slice(1), { cwd: a.cwd || process.cwd(), env, windowsHide: true, detached: !IS_WIN });
    debuggee = p;
    p.stdout?.setEncoding('utf8');
    p.stderr?.setEncoding('utf8');
    p.stdout?.on('data', (c) => emit({ type: 'output', category: 'stdout', text: String(c) }));
    p.stderr?.on('data', (c) => emit({ type: 'output', category: 'stderr', text: String(c) }));
    p.stdin?.on('error', () => {});
    p.on('error', (e) => emit({ type: 'error', message: `Could not start the program: ${e.message}` }));
    p.on('exit', () => { if (debuggee === p) debuggee = null; });
    s.dap.reply(rq, true, { processId: p.pid, shellProcessId: p.pid });
  } catch (e: any) { s.dap.reply(rq, false, { message: e.message }); }
}

async function finish() {
  if (finishing) return;
  finishing = true;
  try {
    for (const s of [...sessions]) {
      await Promise.race([s.dap.req('disconnect', { terminateDebuggee: true }, 3000).catch(() => {}), delay(3000)]);
      s.dap.close();
    }
    sessions = [];
    active = null;
    if (adapterProc?.pid) killProcessTree(adapterProc.pid);
    adapterProc = null;
    if (debuggee?.pid) killProcessTree(debuggee.pid);
    debuggee = null;
    tcpPort = 0;
    setState('idle');
    emit({ type: 'status', state: 'terminated' });
  } finally { finishing = false; }
}

async function start(msg: any) {
  if (sessions.length || launching) { emit({ type: 'error', message: 'A debug session is already running.' }); return; }
  launching = true;
  setState('starting');
  emit({ type: 'status', state: 'starting' });
  try {
    breakpoints.clear();
    bpMetas.clear();
    for (const [p, lines] of Object.entries(msg.breakpoints || {})) breakpoints.set(p, lines as number[]);
    for (const [p, meta] of Object.entries(msg.bpMeta || {})) bpMetas.set(p, meta as any);
    const plan = await buildPlan(String(msg.filePath || ''), String(msg.workspacePath || ''));
    if (plan.prelaunch) await plan.prelaunch();
    const dap = await openTransport(plan);
    const s = newSession(dap);
    sessions.push(s);
    active = s;
    await configure(s, plan.adapterID, plan.request, plan.config);
    if (state === 'starting') { setState('running'); emit({ type: 'status', state: 'running' }); }
  } catch (e: any) {
    emit({ type: 'error', message: e?.message || String(e) });
    await finish();
  } finally { launching = false; }
}

async function command(m: any) {
  const s = active;
  switch (m.cmd) {
    case 'start': return start(m);
    case 'stop': return finish();
    case 'breakpoints':
      breakpoints.set(String(m.path), Array.isArray(m.lines) ? m.lines : []);
      if (m.meta) bpMetas.set(String(m.path), m.meta);
      for (const x of sessions) await sendFileBreakpoints(x, String(m.path));
      return;
    case 'exceptionFilters':
      exceptionFilters = Array.isArray(m.filters) ? m.filters : [];
      for (const x of sessions) await applyExceptionFilters(x, exceptionFilters);
      return;
    case 'runToCursor': {
      if (!s || s.threadId == null) return;
      tempBp = { path: String(m.path), line: Number(m.line) };
      for (const x of sessions) await sendFileBreakpoints(x, String(m.path));
      setState('running'); emit({ type: 'status', state: 'running' });
      await s.dap.req('continue', { threadId: s.threadId });
      return;
    }
    case 'continue': case 'next': case 'stepIn': case 'stepOut': case 'pause': {
      if (!s || (m.cmd !== 'pause' && s.threadId == null)) return;
      if (m.cmd !== 'pause') { setState('running'); emit({ type: 'status', state: 'running' }); }
      await s.dap.req(m.cmd, { threadId: s.threadId });
      return;
    }
    case 'variables': {
      if (!s) return;
      const r = await s.dap.req('variables', { variablesReference: m.ref });
      emit({ type: 'variables', ref: m.ref, vars: (r.variables || []).map((v: any) => ({ name: v.name, value: v.value, type: v.type, ref: v.variablesReference || 0 })) });
      return;
    }
    case 'stdin':
      if (debuggee?.stdin && typeof m.data === 'string') debuggee.stdin.write(m.data);
      return;
    case 'frame': {
      if (!s) return;
      emit({ type: 'scopes', frameId: m.frameId, scopes: await loadScopes(s, m.frameId) });
      return;
    }
    case 'thread': {
      if (!s) return;
      try { await publishStop(s, Number(m.threadId)); } catch (e: any) { emit({ type: 'error', message: `Thread is running: ${e.message}` }); }
      return;
    }
    case 'setVariable': {
      if (!s) return;
      try {
        const r = await s.dap.req('setVariable', { variablesReference: m.ref, name: m.name, value: m.value });
        emit({ type: 'variableSet', ref: m.ref, name: m.name, value: r.value, varRef: r.variablesReference || 0 });
      } catch (e: any) { emit({ type: 'error', message: e.message }); }
      return;
    }
    case 'redefine': {                 // Java hot code replace (java-debug's custom request); other adapters are skipped
      for (const x of sessions) {
        if (x.adapterID !== 'java') continue;
        try {
          await x.dap.req('redefineClasses', {}, 30000);
          emit({ type: 'output', category: 'console', text: 'Hot code replace: changed classes reloaded\n' });
        } catch (e: any) { emit({ type: 'output', category: 'console', text: `Hot code replace skipped: ${e.message}\n` }); }
      }
      return;
    }
    case 'evaluate': {
      if (!s) return;
      try {
        const r = await s.dap.req('evaluate', { expression: m.expr, frameId: m.frameId, context: m.context === 'hover' || m.context === 'watch' ? m.context : 'repl' });
        emit({ type: 'evaluate', reqId: m.reqId, result: r.result, ref: r.variablesReference || 0 });
      } catch (e: any) { emit({ type: 'evaluate', reqId: m.reqId, error: e.message }); }
    }
  }
}

export function attachDebugClient(ws: WebSocket) {
  clients.add(ws);
  ws.on('error', () => {});
  ws.on('close', () => clients.delete(ws));
  ws.send(JSON.stringify({ type: 'status', state: state === 'idle' ? 'terminated' : state }));
  ws.on('message', (raw) => {
    let m: any;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    void command(m).catch((e) => emit({ type: 'error', message: e?.message || String(e) }));
  });
}