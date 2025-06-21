import * as fs from 'fs';
import * as path from 'path';
import { findFiles } from '../devtools/common';

export interface AndroidApp {
  dir: string; rel: string; gradlePath: string; namespace: string; applicationId: string; debugSuffix: string; launcher: string;
}
const read = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const SKIP = new Set(['node_modules', 'build', 'dist', 'ios', 'android', '.git', '.dart_tool']);

const appCache = new Map<string, { t: number; v: AndroidApp[] }>();

function launcherOf(manifest: string, ns: string): string {
  const xml = manifest.replace(/<!--[\s\S]*?-->/g, '');
  for (const m of xml.matchAll(/<activity(?:-alias)?\b([^>]*)>([\s\S]*?)<\/activity(?:-alias)?>/g)) {
    if (!/android\.intent\.action\.MAIN/.test(m[2]) || !/android\.intent\.category\.LAUNCHER/.test(m[2])) continue;
    const name = /android:name\s*=\s*"([^"]+)"/.exec(m[1])?.[1];
    if (!name) continue;
    const fq = name.startsWith('.') ? ns + name : name.includes('.') ? name : `${ns}.${name}`;
    if (/^[\w.]+$/.test(fq)) return fq;
  }
  return '';
}

/** Gradle modules that apply the Android *application* plugin (found dynamically, never assumed to be ":app"). */
export function androidApps(root: string): AndroidApp[] {
  const hit = appCache.get(root);
  if (hit && Date.now() - hit.t < 5000) return hit.v;
  const apps: AndroidApp[] = [];
  for (const file of findFiles(root, (n) => n === 'build.gradle' || n === 'build.gradle.kts', 3, 40)) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"'])\/\/.*$/gm, '$1');
    if (!/com\.android\.application|libs\.plugins\.android\.application/.test(code)) continue;
    const dir = path.dirname(file);
    const manifest = read(path.join(dir, 'src', 'main', 'AndroidManifest.xml'));
    const namespace = /\bnamespace\s*=?\s*["']([\w.]+)["']/.exec(code)?.[1] ?? /<manifest[^>]*\bpackage\s*=\s*"([\w.]+)"/.exec(manifest)?.[1] ?? '';
    const rel = path.relative(root, dir).replace(/\\/g, '/') || '.';
    apps.push({
      dir, rel, gradlePath: rel === '.' ? '' : ':' + rel.split('/').join(':'), namespace,
      applicationId: /\bapplicationId\s*=?\s*["']([\w.]+)["']/.exec(code)?.[1] ?? namespace,
      debugSuffix: /\bdebug\s*\{[^}]*?applicationIdSuffix\s*=?\s*["']([\w.]+)["']/.exec(code)?.[1] ?? '',
      launcher: launcherOf(manifest, namespace),
    });
  }
  if (appCache.size > 20) appCache.clear();
  appCache.set(root, { t: Date.now(), v: apps });
  return apps;
}

const isFlutterPubspec = (t: string) => /^\s*flutter:\s*$/m.test(t) && /sdk:\s*flutter/.test(t);

function candidateDirs(root: string): string[] {
  const dirs = [root];
  try {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name)) dirs.push(path.join(root, e.name));
  } catch { }
  return dirs;
}

export function flutterProjects(root: string): Array<{ dir: string; name: string }> {
  const out: Array<{ dir: string; name: string }> = [];
  for (const d of candidateDirs(root)) {
    const t = read(path.join(d, 'pubspec.yaml'));
    if (t && isFlutterPubspec(t)) out.push({ dir: d, name: /^name:\s*(\S+)/m.exec(t)?.[1] ?? path.basename(d) });
  }
  return out;
}

export function reactNativeProjects(root: string): Array<{ dir: string; name: string }> {
  const out: Array<{ dir: string; name: string }> = [];
  for (const d of candidateDirs(root)) {
    try {
      const pkg = JSON.parse(read(path.join(d, 'package.json')) || '{}');
      if ((pkg.dependencies?.['react-native'] || pkg.devDependencies?.['react-native']) && fs.existsSync(path.join(d, 'android'))) out.push({ dir: d, name: pkg.name || path.basename(d) });
    } catch { }
  }
  return out;
}

export const mobileKinds = (root: string) => ({ android: androidApps(root), flutter: flutterProjects(root), reactNative: reactNativeProjects(root) });
export const isAndroidWorkspace = (root: string) => androidApps(root).length > 0;

/** Nearest Flutter project above a file (a pubspec.yaml that depends on the Flutter SDK). */
export function findFlutterProject(file: string): string | null {
  let d = path.dirname(file);
  for (let i = 0; i < 10; i++) {
    const t = read(path.join(d, 'pubspec.yaml'));
    if (t) return isFlutterPubspec(t) ? d : null;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

/** Run configurations for every mobile app found in the workspace. */
export function detectMobileConfigs(root: string): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = [];
  for (const a of androidApps(root)) {
    out.push({ name: `Android App: ${a.rel === '.' ? path.basename(root) : a.rel}`, type: 'android', androidMode: 'native', androidModule: a.rel, androidVariant: 'Debug', command: 'gradle', args: [], cwd: root });
  }
  for (const f of flutterProjects(root)) out.push({ name: `Flutter: ${f.name}`, type: 'android', androidMode: 'flutter', androidVariant: 'Debug', command: 'flutter', args: [], cwd: f.dir });
  for (const r of reactNativeProjects(root)) out.push({ name: `React Native Android: ${r.name}`, type: 'android', androidMode: 'reactnative', androidVariant: 'Debug', command: 'npx', args: [], cwd: r.dir });
  return out;
}