import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { resolveOnPathAsync, detectPythonInterpreter, ensureJsDebug, ensureDlv, findDart } from '../lspBootstrap/lspBootstrap';
import { javaDebugLaunchInfo, javaDebugAttachInfo } from '../lsp/lspManager';
import { resolveSpawn } from '../platform/spawnUtil';
import { freePort, delay } from './dapClient';
import { ensureGradleWrapper } from '../android/gradleWrapper';
import { planCppBuild, type CppToolchain } from '../projects/cppBuild';
import { findAndroidTools } from '../android/sdk';
import { getSelected } from '../android/adb';
import { findFlutterProject, isAndroidWorkspace } from '../android/project';

const IS_WIN = process.platform === 'win32';

export type Plan = {
  transport:
    | { kind: 'stdio'; cmd: string; args: string[]; env?: Record<string, string> }
    | { kind: 'tcp'; cmd: string; args: (port: number) => string[]; env?: Record<string, string> }
    | { kind: 'attach-port'; port: number };
  adapterID: string; request: 'launch' | 'attach'; config: any; cwd: string;
  prelaunch?: () => Promise<void>;
  cleanup?: () => Promise<void>;       // always run when the session ends (e.g. adb forward --remove)
};

export type EmitFn = (msg: any) => void;

function runTool(cmd: string, args: string[], cwd: string, emit: EmitFn): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 300000 }, (e, so, se) => {
      if (so) emit({ type: 'output', category: 'console', text: String(so) });
      if (se) emit({ type: 'output', category: 'stderr', text: String(se) });
      e ? reject(new Error(`${path.basename(cmd)} failed${(e as any).code === 'ENOENT' ? ' - not found on PATH' : ''}`)) : resolve();
    }));
}

function ensureDebugpy(py: string, emit: EmitFn): Promise<void> {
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

/** GDB speaks DAP natively from version 14 (`gdb --interpreter=dap`). Older GDBs have no DAP at all. */
async function findGdbDap(): Promise<string | null> {
  const gdb = await resolveOnPathAsync('gdb');
  if (!gdb) return null;
  const out = await new Promise<string>((res) =>
    execFile(gdb, ['--version'], { timeout: 8000, windowsHide: true }, (e, so) => res(e ? '' : String(so))));
  const m = /\s(\d+)\.\d+[\w.+~-]*\s*$/.exec(out.split(/\r?\n/)[0] || '');   // "GNU gdb (GDB) 14.2" / "... (Ubuntu 12.1-0ubuntu1~22.04) 12.1"
  return m && Number(m[1]) >= 14 ? gdb : null;
}

const nodeCmd = () => ({ cmd: process.execPath, env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : undefined });

function cargoMetadata(cwd: string): Promise<any | null> {
  return new Promise((resolve) =>
    execFile('cargo', ['metadata', '--no-deps', '--format-version', '1'],
      { cwd, windowsHide: true, timeout: 20000, maxBuffer: 32 * 1024 * 1024 },
      (e, so) => { if (e) return resolve(null); try { resolve(JSON.parse(String(so))); } catch { resolve(null); } }));
}

export interface AndroidHints { androidPackage?: string; androidActivity?: string }

// Everything below ends up in `adb shell ...`, which the device shell re-parses: every value is whitelisted first.
const PKG_RE = /^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/;
const COMPONENT_RE = /^[\w.]+\/[\w.]+$/;
const SERIAL_RE = /^[\w.:\-]+$/;

function adbRun(adb: string, serial: string, args: string[], timeout = 20000): Promise<string> {
  return new Promise((res, rej) =>
    execFile(adb, ['-s', serial, ...args], { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (e, so, se) => (e ? rej(new Error(String(se || e.message).trim().split('\n').pop() || 'adb failed')) : res(String(so)))));
}

function runGradle(cmd: string, args: string[], cwd: string, emit: EmitFn): Promise<void> {
  const sp = resolveSpawn(cmd, args);          // .bat wrappers need the shell-aware spawn on Windows
  return new Promise((resolve, reject) =>
    execFile(sp.file, sp.args, { cwd, windowsHide: true, windowsVerbatimArguments: sp.verbatim, maxBuffer: 32 * 1024 * 1024, timeout: 900_000 }, (e, so, se) => {
      if (so) emit({ type: 'output', category: 'console', text: String(so) });
      if (se) emit({ type: 'output', category: 'stderr', text: String(se) });
      e ? reject(new Error('Gradle installDebug failed - see the output above.')) : resolve();
    }));
}

/** applicationId (+ debug applicationIdSuffix) of the first application module. */
function detectApplicationId(ws: string): string | null {
  const dirs = [path.join(ws, 'app'), ws];
  try {
    for (const e of fs.readdirSync(ws, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.') && !['node_modules', 'build', 'app'].includes(e.name)) dirs.push(path.join(ws, e.name));
    }
  } catch {}
  for (const d of dirs) for (const f of ['build.gradle.kts', 'build.gradle']) {
    let t = '';
    try { t = fs.readFileSync(path.join(d, f), 'utf8'); } catch { continue; }
    if (!/com\.android\.application|android\.application/.test(t)) continue;
    const id = /applicationId\s*=?\s*["']([^"']+)["']/.exec(t)?.[1] ?? /namespace\s*=?\s*["']([^"']+)["']/.exec(t)?.[1];
    if (!id) continue;
    const suffix = /\bdebug\s*\{[^}]*?applicationIdSuffix\s*=?\s*["']([^"']+)["']/.exec(t)?.[1] ?? '';
    return id + suffix;
  }
  return null;
}

/** Android (JVM) debugging: build + install, start the app waiting for a debugger, `adb forward` its JDWP port, attach java-debug. */
async function buildAndroidAttachPlan(file: string, ws: string, cwd: string, hints: AndroidHints, emit: EmitFn): Promise<Plan> {
  const serial = getSelected();
  if (!serial) throw new Error('Select a device or emulator in the toolbar before debugging.');
  if (!SERIAL_RE.test(serial)) throw new Error('Unsupported device id.');
  const adb: string | null = (findAndroidTools(ws) as any)?.adb || (await resolveOnPathAsync('adb'));
  if (!adb) throw new Error('adb was not found. Install Android platform-tools or set the SDK path.');
  const pkg = hints.androidPackage || detectApplicationId(ws);
  if (!pkg || !PKG_RE.test(pkg)) throw new Error('Could not determine the applicationId. Set "Package" in the Run/Debug configuration.');
  let component = '';
  if (hints.androidActivity) {
    component = hints.androidActivity.includes('/') ? hints.androidActivity : `${pkg}/${hints.androidActivity}`;
    if (!COMPONENT_RE.test(component)) throw new Error('Invalid launch activity (use a fully qualified class name).');
  }
  const { port: dapPort } = await javaDebugAttachInfo(ws, file);     // fail fast if the Java server is not usable
  const jdwpPort = await freePort();
  let forwarded = false;
  const say = (text: string) => emit({ type: 'output', category: 'console', text });
  const pidOf = async (): Promise<number> => Number((await adbRun(adb, serial, ['shell', 'pidof', '-s', pkg]).catch(() => '')).trim()) || 0;

  return {
    transport: { kind: 'attach-port', port: dapPort }, adapterID: 'java', request: 'attach', cwd,
    config: { type: 'java', request: 'attach', name: 'JetIDE Android', hostName: '127.0.0.1', port: jdwpPort, timeout: 30000 },
    prelaunch: async () => {
      const wrap = await ensureGradleWrapper(ws, say);
      const gradle = wrap.ok ? wrap.command : await resolveOnPathAsync('gradle');
      if (!gradle) throw new Error(wrap.reason || 'Gradle was not found.');
      say('Building and installing the debug APK...\n');
      await runGradle(gradle, ['installDebug', '--console=plain'], ws, emit);
      let pid = await pidOf();
      if (pid) say(`${pkg} is already running (pid ${pid}); attaching without restart.\n`);
      else {
        if (!component) {
          const out = await adbRun(adb, serial, ['shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', pkg]);
          component = out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop() || '';
          if (!COMPONENT_RE.test(component)) throw new Error(`No launcher activity found for ${pkg}. Set "Launch activity" in the configuration.`);
        }
        await adbRun(adb, serial, ['shell', 'am', 'start', '-D', '-n', component], 30000);   // -D: wait for the debugger
        for (let i = 0; i < 40 && !pid; i++) { await delay(500); pid = await pidOf(); }
      }
      if (!pid) throw new Error('The app did not start. Is it a debuggable build?');
      await adbRun(adb, serial, ['forward', `tcp:${jdwpPort}`, `jdwp:${pid}`]);
      forwarded = true;
    },
    cleanup: async () => { if (forwarded) { forwarded = false; await adbRun(adb, serial, ['forward', '--remove', `tcp:${jdwpPort}`], 5000).catch(() => {}); } },
  };
}

export async function buildDebugPlan(file: string, ws: string, cppToolchain: CppToolchain, emit: EmitFn, hints: AndroidHints = {}): Promise<Plan> {
  const ext = path.extname(file).toLowerCase();
  const dir = path.dirname(file);
  const cwd = ws && fs.existsSync(ws) ? ws : dir;

  if (ext === '.py') {
    const py = (await detectPythonInterpreter(cwd)) || 'python';
    await ensureDebugpy(py, emit);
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
    if (ws && isAndroidWorkspace(ws)) return buildAndroidAttachPlan(file, ws, cwd, hints, emit);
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
    const [lldb, gdb] = await Promise.all([findLldbDap(), findGdbDap()]);
    // MinGW / gcc binaries carry DWARF that gdb reads best; everything else goes to lldb
    const gcc = ext !== '.rs' && !!(await resolveOnPathAsync(ext === '.c' ? 'gcc' : 'g++'));
    const useGdb = !!gdb && (gcc || !lldb);
    const adapter = useGdb ? gdb : lldb;
    if (!adapter) throw new Error('No debug adapter found. Install LLVM (lldb-dap) or GDB 14+ (gdb --interpreter=dap) and put it on PATH. Older GDB versions have no DAP support.');
    let program = '';
    let prelaunch: () => Promise<void>;
    if (ext === '.rs') {
      let root = dir;
      while (!fs.existsSync(path.join(root, 'Cargo.toml')) && path.dirname(root) !== root) root = path.dirname(root);
      if (!fs.existsSync(path.join(root, 'Cargo.toml'))) throw new Error('No Cargo.toml found for this Rust file.');
      const toml = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
      const pkgSection = /^\[package\][^\n]*\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(toml)?.[1] ?? '';
      const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(pkgSection)?.[1];
      if (!name) throw new Error('Could not read the package name from Cargo.toml.');
      let wsRoot = root;
      for (let cur = path.dirname(root); !/^\[workspace\]/m.test(toml) && cur && path.dirname(cur) !== cur; cur = path.dirname(cur)) {
        if (fs.existsSync(path.join(cur, 'Cargo.toml'))) {
          try {
            const t = fs.readFileSync(path.join(cur, 'Cargo.toml'), 'utf8');
            if (/^\[workspace\]/m.test(t)) { wsRoot = cur; break; }
          } catch {}
        }
      }
      const meta = await cargoMetadata(root);
      const manifest = path.resolve(root, 'Cargo.toml');
      const pkg = meta?.packages?.find((p: any) => path.resolve(p.manifest_path) === manifest);
      const bins: any[] = (pkg?.targets ?? []).filter((t: any) => Array.isArray(t.kind) && t.kind.includes('bin'));
      const bin = bins.find((t) => path.resolve(t.src_path) === path.resolve(file)) ?? bins.find((t) => t.name === name) ?? bins[0];
      const targetDir = meta?.target_directory ? String(meta.target_directory) : path.join(wsRoot, 'target');
      program = path.join(targetDir, 'debug', (bin?.name ?? name) + (IS_WIN ? '.exe' : ''));
      prelaunch = () => runTool('cargo', bin ? ['build', '--bin', bin.name] : ['build'], root, emit);
    } else {
      const plan = planCppBuild(file, ws, true, cppToolchain);          // same logic as Run: CMake target or file + its local sources
      if ('error' in plan) throw new Error(plan.error);
      program = plan.exe;
      prelaunch = async () => {
        for (const s of plan.steps) await runTool(s.cmd, s.args, s.cwd, emit);
        if (!fs.existsSync(plan.exe)) throw new Error(`The build finished but ${plan.exe} was not produced (does the CMake project set its own output directory?)`);
      };
    }
    return {
      transport: { kind: 'stdio', cmd: adapter, args: useGdb ? ['--interpreter=dap'] : [] },
      adapterID: useGdb ? 'gdb' : 'lldb', request: 'launch', cwd, prelaunch,
      config: { request: 'launch', name: 'JetIDE', program, args: [], cwd, stopOnEntry: false },
    };
  }

  if (ext === '.dart') {
    const fproj = findFlutterProject(file);
    if (fproj) {                                              // Flutter app: the debug adapter runs the app on the selected device
      const flutter = findAndroidTools(ws).flutter;
      if (!flutter) throw new Error('Flutter SDK not found. Install Flutter and add it to PATH (or set FLUTTER_ROOT).');
      const serial = getSelected();
      if (!serial) throw new Error('Select a device or emulator in the toolbar before debugging a Flutter app.');
      let isEntry = false;
      try { isEntry = /void\s+main\s*\(/.test(fs.readFileSync(file, 'utf8')); } catch { }
      const program = isEntry ? file : path.join(fproj, 'lib', 'main.dart');
      return {
        transport: { kind: 'stdio', cmd: flutter, args: ['debug_adapter'] }, adapterID: 'dart', request: 'launch', cwd: fproj,
        config: { request: 'launch', name: 'JetIDE', program, cwd: fproj, deviceId: serial },
      };
    }
    const dart = await findDart();
    if (!dart) throw new Error('Dart SDK not found. Install Dart or Flutter and add it to PATH.');
    return {
      transport: { kind: 'stdio', cmd: dart, args: ['debug_adapter'] }, adapterID: 'dart', request: 'launch', cwd,
      config: { request: 'launch', name: 'JetIDE', program: file, cwd },
    };
  }

  throw new Error(`Debugging is not supported for ${ext || 'this file type'} yet.`);
}
