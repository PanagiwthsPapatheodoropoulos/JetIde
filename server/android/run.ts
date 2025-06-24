import { findAndroidTools } from './sdk';
import { PKG_RE, SERIAL_RE } from './adb';
import { androidApps } from './project';

export interface AndroidRunCtx {
  cwd: string; ws: string; gradle: string; prog: string[];
  env: Record<string, string>;
  quoteCmd: (c: string) => string;
}

/** Builds the command line of an "Android" run configuration for the selected device. Everything interpolated is validated. */
export function resolveAndroidRun(cfg: any, c: AndroidRunCtx): { command: string; args: string[] } {
  const serial = String(cfg.deviceSerial || '').trim();
  if (!SERIAL_RE.test(serial)) throw new Error('No Android device selected. Pick a device or start an emulator in the toolbar.');
  const tools = findAndroidTools(c.ws || c.cwd);
  c.env.ANDROID_SERIAL = serial;                                              // Gradle's install tasks honor it
  if (tools.sdkRoot && !process.env.ANDROID_HOME && !process.env.ANDROID_SDK_ROOT && !c.env.ANDROID_HOME) c.env.ANDROID_HOME = tools.sdkRoot;
  const variantRaw = String(cfg.androidVariant || 'Debug').trim();
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(variantRaw)) throw new Error('Invalid build variant');
  const variant = variantRaw[0].toUpperCase() + variantRaw.slice(1);
  const mode = cfg.androidMode === 'flutter' || cfg.androidMode === 'reactnative' ? cfg.androidMode : 'native';

  if (mode === 'flutter') {
    const flags = /^profile$/i.test(variant) ? ['--profile'] : /^release$/i.test(variant) ? ['--release'] : [];
    return { command: c.quoteCmd(tools.flutter || 'flutter'), args: ['run', '-d', serial, ...flags, ...c.prog] };
  }

  if (mode === 'reactnative') {
    const rn = ['npx', 'react-native', 'run-android', '--deviceId', serial, ...(/^debug$/i.test(variant) ? [] : ['--mode', variantRaw.toLowerCase()]), ...c.prog];
    if (tools.adb) return { command: c.quoteCmd(tools.adb), args: ['-s', serial, 'reverse', 'tcp:8081', 'tcp:8081', '&&', ...rn] };   // Metro reaches physical devices
    return { command: rn[0], args: rn.slice(1) };
  }

  const wanted = String(cfg.androidModule || '').trim();
  if (!/^[A-Za-z0-9_.:\/-]*$/.test(wanted)) throw new Error('Invalid module name');
  const apps = androidApps(c.cwd);
  const norm = wanted.replace(/^:/, '').replace(/:/g, '/');
  const app = (wanted && apps.find((a) => a.rel === norm || a.gradlePath === wanted)) || apps[0];
  const modulePath = app ? app.gradlePath : wanted ? `:${norm.split('/').join(':')}` : ':app';
  const args = [`${modulePath}:install${variant}`, ...c.prog];

  const pkg = String(cfg.androidPackage || (app ? app.applicationId + (/debug$/i.test(variant) ? app.debugSuffix : '') : '')).trim();
  const cls = String(cfg.androidActivity || app?.launcher || '').trim();
  if (pkg && tools.adb) {
    if (!PKG_RE.test(pkg)) throw new Error(`Invalid application id: ${pkg}`);
    const start = cls
      ? (/^[\w.]+$/.test(cls) ? ['am', 'start', '-n', `${pkg}/${cls}`] : null)
      : ['monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1'];
    if (!start) throw new Error(`Invalid activity name: ${cls}`);
    args.push('&&', tools.adb, '-s', serial, 'shell', ...start);
  }
  return { command: c.gradle, args };
}