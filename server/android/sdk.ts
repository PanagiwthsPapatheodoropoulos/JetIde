import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveOnPathSync } from '../lspBootstrap/lspBootstrap';

const IS_WIN = process.platform === 'win32';
const CONFIG_FILE = path.join(os.homedir(), '.jetide', 'android.json');
const isDir = (p: string) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

export interface AndroidTools {
  sdkRoot: string | null;
  adb: string | null;
  emulator: string | null;
  avdmanager: string | null;
  sdkmanager: string | null;
  scrcpy: string | null;
  flutter: string | null;
}

export const looksLikeSdk = (p: string) =>
  isDir(p) && ['platform-tools', 'cmdline-tools', 'emulator', 'platforms', 'build-tools'].some((d) => isDir(path.join(p, d)));

function readOverride(): string | null {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return typeof j?.sdkPath === 'string' && j.sdkPath ? j.sdkPath : null;
  } catch { return null; }
}

const cache = new Map<string, { t: number; v: AndroidTools }>();

export function saveSdkOverride(p: string | null): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({ sdkPath: p }, null, 2));
  cache.clear();
}

function sdkFromLocalProperties(ws?: string): string | null {
  if (!ws) return null;
  try {
    const m = /^\s*sdk\.dir\s*=\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(ws, 'local.properties'), 'utf8'));
    return m ? m[1].replace(/\\(.)/g, '$1') : null;     // C\:\\Users\\x -> C:\Users\x
  } catch { return null; }
}

function sdkCandidates(ws?: string): string[] {
  const home = os.homedir();
  const list = [
    process.env.JETIDE_ANDROID_SDK, readOverride(), sdkFromLocalProperties(ws),
    process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    IS_WIN && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '',
    process.platform === 'darwin' ? path.join(home, 'Library', 'Android', 'sdk') : '',
    path.join(home, 'Android', 'Sdk'), '/usr/lib/android-sdk', '/opt/android-sdk', '/opt/android-sdk-linux',
  ];
  const adb = resolveOnPathSync('adb');                 // adb on PATH -> <sdk>/platform-tools/adb
  if (adb) {
    try {
      const real = fs.realpathSync(adb);
      if (path.basename(path.dirname(real)) === 'platform-tools') list.push(path.dirname(path.dirname(real)));
    } catch { }
  }
  return list.filter((x): x is string => !!x);
}

function firstFile(paths: Array<string | null | undefined>): string | null {
  for (const p of paths) if (p && isFile(p)) return p;
  return null;
}

function cmdlineBinDirs(root: string): string[] {
  const out: string[] = [];
  try {
    const base = path.join(root, 'cmdline-tools');
    const names = fs.readdirSync(base).sort((a, b) => (a === 'latest' ? -1 : b === 'latest' ? 1 : b.localeCompare(a, undefined, { numeric: true })));
    for (const n of names) out.push(path.join(base, n, 'bin'));
  } catch { }
  out.push(path.join(root, 'tools', 'bin'));
  return out;
}

export function findAndroidTools(ws?: string): AndroidTools {
  const key = ws || '';
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 10_000) return hit.v;
  const root = sdkCandidates(ws).find(looksLikeSdk) ?? null;
  const exe = (n: string) => (IS_WIN ? `${n}.exe` : n);
  const bat = (n: string) => (IS_WIN ? `${n}.bat` : n);
  const dirs = root ? cmdlineBinDirs(root) : [];
  const flutterRoot = process.env.FLUTTER_ROOT;
  const v: AndroidTools = {
    sdkRoot: root,
    adb: firstFile([root && path.join(root, 'platform-tools', exe('adb')), resolveOnPathSync('adb')]),
    emulator: firstFile([root && path.join(root, 'emulator', exe('emulator')), resolveOnPathSync('emulator')]),
    avdmanager: firstFile([...dirs.map((d) => path.join(d, bat('avdmanager'))), resolveOnPathSync('avdmanager')]),
    sdkmanager: firstFile([...dirs.map((d) => path.join(d, bat('sdkmanager'))), resolveOnPathSync('sdkmanager')]),
    scrcpy: resolveOnPathSync('scrcpy'),
    flutter: firstFile([flutterRoot && path.join(flutterRoot, 'bin', bat('flutter')), resolveOnPathSync('flutter')]),
  };
  if (cache.size > 20) cache.clear();
  cache.set(key, { t: Date.now(), v });
  return v;
}

export function avdHome(): string {
  if (process.env.ANDROID_AVD_HOME) return process.env.ANDROID_AVD_HOME;
  if (process.env.ANDROID_USER_HOME) return path.join(process.env.ANDROID_USER_HOME, 'avd');
  if (process.env.ANDROID_SDK_HOME) return path.join(process.env.ANDROID_SDK_HOME, '.android', 'avd');
  return path.join(os.homedir(), '.android', 'avd');
}

/** Environment for SDK command line tools (never overrides what the user already configured). */
export function sdkEnv(t: AndroidTools): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (t.sdkRoot && !env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) env.ANDROID_HOME = t.sdkRoot;
  if (process.env.JETIDE_JAVA_HOME) env.JAVA_HOME = process.env.JETIDE_JAVA_HOME;
  return env;
}

/** `sdk.dir=...` line for local.properties (escaped), or null when no SDK is installed. */
export function localPropertiesLine(): string | null {
  const root = findAndroidTools().sdkRoot;
  return root ? `sdk.dir=${root.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}` : null;
}