import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { resolveOnPathAsync } from '../lspBootstrap/lspBootstrap';
import { resolveSpawn } from '../platform/spawnUtil';

const IS_WIN = process.platform === 'win32';
const ENV_VER = process.env.JETIDE_GRADLE_WRAPPER_VERSION || '';
const VERSION = /^\d+\.\d+(\.\d+)?$/.test(ENV_VER) ? ENV_VER : '8.9';     // validated: it ends up on a command line

export interface WrapperResult { ok: boolean; command: string; reason?: string }
const inflight = new Map<string, Promise<WrapperResult>>();

/** gradle-wrapper.jar is binary and cannot be written as text: generate it with the Gradle on PATH, once per project. */
export function ensureGradleWrapper(dir: string, log: (text: string) => void = () => {}): Promise<WrapperResult> {
  const key = path.resolve(dir);
  let p = inflight.get(key);
  if (!p) p = run(key, log).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function run(dir: string, log: (t: string) => void): Promise<WrapperResult> {
  const script = path.join(dir, IS_WIN ? 'gradlew.bat' : 'gradlew');
  const jar = path.join(dir, 'gradle', 'wrapper', 'gradle-wrapper.jar');
  if (fs.existsSync(script) && fs.existsSync(jar)) return { ok: true, command: script };
  const gradle = await resolveOnPathAsync('gradle');
  if (!gradle) return { ok: false, command: '', reason: 'gradle-wrapper.jar is missing and Gradle is not on PATH. Install Gradle, or copy gradle/wrapper/gradle-wrapper.jar from another project, then retry.' };
  log(`Generating Gradle wrapper ${VERSION}...\n`);
  const sp = resolveSpawn(gradle, ['wrapper', '--gradle-version', VERSION, '--no-daemon', '--console=plain']);
  const err = await new Promise<string | null>((res) =>
    execFile(sp.file, sp.args, { cwd: dir, windowsHide: true, windowsVerbatimArguments: sp.verbatim, timeout: 300_000, maxBuffer: 16 * 1024 * 1024 },
      (e, _so, se) => res(e ? String(se || e.message).split('\n').filter(Boolean).slice(-2).join(' ') : null)));
  if (err || !fs.existsSync(jar)) return { ok: false, command: gradle, reason: `Could not generate the Gradle wrapper: ${err || 'no jar produced'}` };
  if (!IS_WIN) { try { fs.chmodSync(script, 0o755); } catch {} }
  return { ok: true, command: script };
}
