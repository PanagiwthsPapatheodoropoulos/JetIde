import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { getActiveWorkspace, userSettings } from '../../core/state';
import { execInContainer } from '../../projects/devcontainer';
import { withProjectVenv } from '../../terminal/venvEnv';
import {
  type DockerRunInfo,
  type ResolvedRun,
  type RunCtx,
  runProcs,
  activeContainerRuns,
  activeDockerRuns,
  runNames,
  getActiveRunProcess,
  setActiveRunProcess,
  setRunStartTime,
  getRunSeq,
  getStopEpoch,
  broadcastRunOutput,
} from './processControl';
import { quoteArg, resolveRunConfig, resolveTask } from './configResolution';

const addBanner = (rc: RunCtx, text: string) => { rc.banner = rc.banner ? `${rc.banner}\n${text}` : text; };

/** Spawns ONE resolved command, streams its output and resolves with its exit code. */
function spawnRun(r: ResolvedRun, rc: RunCtx, moreAfter?: (code: number | null) => boolean): Promise<number | null> {
  return new Promise((resolve) => {
    const cmdLower = (r.command || '').toLowerCase();
    const isDockerCmd = cmdLower === 'docker' || cmdLower.endsWith('docker.exe') || cmdLower === 'docker-compose' || cmdLower.endsWith('docker-compose.exe');
    const rawLine = [r.command, ...r.args].join(' ');
    const isCompose = (isDockerCmd && (r.args.includes('compose') || cmdLower.includes('compose'))) ||
      /\bdocker\s+compose\b/i.test(rawLine) || /\bdocker-compose\b/i.test(rawLine);
    const isDockerRun = isDockerCmd && (r.args[0] === 'run' || r.args.includes('run'));

    let dockerInfo: DockerRunInfo | null = null;
    if (isCompose) {
      let composeFile: string | undefined;
      const fIdx = r.args.indexOf('-f');
      if (fIdx >= 0 && r.args[fIdx + 1]) composeFile = r.args[fIdx + 1];
      if (!composeFile) {
        const root = r.cwd || rc.ws || getActiveWorkspace();
        if (root) {
          for (const cand of ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']) {
            if (fs.existsSync(path.join(root, cand))) {
              composeFile = cand;
              break;
            }
          }
        }
      }
      dockerInfo = { isCompose: true, composeFile, cwd: r.cwd || rc.ws || getActiveWorkspace() || process.cwd() };
    } else if (isDockerRun) {
      let containerName: string | undefined;
      const nameIdx = r.args.findIndex((a) => a === '--name' || a.startsWith('--name='));
      if (nameIdx >= 0) {
        if (r.args[nameIdx].startsWith('--name=')) containerName = r.args[nameIdx].slice(7);
        else containerName = r.args[nameIdx + 1];
      }
      let cidFile: string | undefined;
      if (!containerName && !r.args.some((a) => a === '--cidfile' || a.startsWith('--cidfile='))) {
        cidFile = path.join(os.tmpdir(), `jetide-cid-${Date.now()}-${Math.random().toString(36).slice(2)}.cid`);
        r.temps.push(cidFile);
        const runIdx = r.args.indexOf('run');
        if (runIdx >= 0) r.args.splice(runIdx + 1, 0, '--cidfile', cidFile);
      }
      dockerInfo = { containerName, cidFile, cwd: r.cwd || rc.ws || getActiveWorkspace() || process.cwd() };
    }

    const commandLine = [r.command, ...r.args.map(quoteArg)].join(' ');
    const startedAt = Date.now();
    setRunStartTime(startedAt);
    const banner = rc.banner;
    rc.banner = undefined;
    broadcastRunOutput('start', { command: r.command, args: r.args, name: r.name, append: rc.started, cwd: r.cwd, banner });
    rc.started = true;

    const inContainer = r.cwd ? execInContainer(r.cwd, r.cwd, commandLine, { PYTHONUNBUFFERED: '1', FORCE_COLOR: '1', ...r.env }) : null;
    const env = withProjectVenv(
      { ...process.env, ...(userSettings.javaPath ? { JAVA_HOME: userSettings.javaPath } : {}), ...r.env, PYTHONUNBUFFERED: '1', FORCE_COLOR: '1' },
      r.cwd || rc.ws || undefined,
    );
    let proc: ChildProcess;
    const cleanup = () => { for (const f of r.temps) { try { fs.rmSync(f, { force: true }); } catch {} } };
    try {
      proc = inContainer
        ? spawn(inContainer.file, inContainer.args, { windowsHide: true, detached: process.platform !== 'win32', env: process.env })
        : spawn(process.platform === 'win32' ? `chcp 65001>nul & ${commandLine}` : commandLine, {
            cwd: r.cwd || undefined, shell: true, windowsHide: true, detached: process.platform !== 'win32', env,
          });
    } catch (e: any) {
      cleanup();
      if (rc.myRun === getRunSeq()) broadcastRunOutput('stderr', { data: `${e.message}\n` });
      resolve(-1);
      return;
    }
    if (inContainer) activeContainerRuns.set(proc, { containerId: inContainer.containerId, runId: inContainer.runId });
    if (dockerInfo) activeDockerRuns.set(proc, dockerInfo);
    setActiveRunProcess(proc);
    runProcs.add(proc);
    runNames.set(proc, r.name);
    proc.stdin?.on('error', () => {});      // EPIPE when the process already exited
    proc.stdout?.setEncoding('utf8');
    proc.stderr?.setEncoding('utf8');

    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      activeDockerRuns.delete(proc);
      activeContainerRuns.delete(proc);
      runProcs.delete(proc);
      runNames.delete(proc);
      cleanup();
      if (getActiveRunProcess() === proc) setActiveRunProcess([...runProcs].pop() ?? null);
      if (rc.myRun === getRunSeq()) {               // a newer run already took over the console otherwise
        const duration = ((Date.now() - startedAt) / 1000).toFixed(2);
        broadcastRunOutput('exit', { code, duration, name: r.name, remaining: runProcs.size, more: rc.epoch === getStopEpoch() && !!moreAfter?.(code) });
      }
      resolve(code);
    };
    proc.stdout?.on('data', (chunk) => { if (rc.myRun === getRunSeq()) broadcastRunOutput('stdout', { data: String(chunk) }); });
    proc.stderr?.on('data', (chunk) => { if (rc.myRun === getRunSeq()) broadcastRunOutput('stderr', { data: String(chunk) }); });
    proc.on('error', (e) => {
      if (rc.myRun === getRunSeq()) broadcastRunOutput('stderr', { data: `${e.message}\n` });
      if (!proc.pid) setTimeout(() => finish(-1), 100);       // spawn failure: make sure the pipeline never hangs
    });
    proc.on('close', (code) => finish(code));
  });
}

/** Before-launch tasks (ordered, stop-on-error) -> compound members OR the configuration itself. Resolves with the exit code. */
export async function runPipeline(
  cfg: any, rc: RunCtx, depth: number, stack: string[], moreAfter?: (code: number | null) => boolean,
): Promise<number | null> {
  const stale = () => rc.epoch !== getStopEpoch();
  const note = (text: string) => broadcastRunOutput('banner', { text });
  const name = String(cfg?.name || 'configuration');
  if (depth > 8 || stack.includes(name)) { note(`✗ Configuration cycle detected at '${name}'\n`); return -1; }
  const chain = [...stack, name];

  const tasks: any[] = (Array.isArray(cfg.beforeLaunch) ? cfg.beforeLaunch : []).filter((t: any) => t && t.enabled !== false);
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    const stop = t.stopOnError !== false;
    const cont = (c: number | null) => c === 0 || !stop;       // the primary process follows: keep the console "running"
    const label = t.kind === 'config' ? `Run '${t.configName}'` : t.kind === 'maven' ? `mvn ${t.goals || ''}` : t.kind === 'shell' ? 'Shell script' : 'Build project';
    addBanner(rc, `▶ Before launch (${i + 1}/${tasks.length}): ${label}`);
    let code: number | null;
    try {
      if (t.kind === 'config') {
        const sub = rc.library.find((c) => c?.name === t.configName);
        if (!sub) throw new Error(`Configuration '${t.configName}' not found`);
        code = await runPipeline(sub, rc, depth + 1, chain, cont);
      } else {
        const r = resolveTask(t, cfg, rc.ws);
        if (!r) { addBanner(rc, '  nothing to build here, skipped'); code = 0; }
        else code = await spawnRun(r, rc, cont);
      }
    } catch (e: any) {
      rc.banner = undefined;
      note(`✗ ${e?.message || e}\n`);
      code = -1;
    }
    if (stale()) return null;
    if (code !== 0 && stop) {
      rc.banner = undefined;
      note(`✗ Before launch task ${i + 1} failed (exit code ${code ?? 'killed'}). '${name}' was not started.\n`);
      return code ?? -1;
    }
  }

  if (Array.isArray(cfg.compound)) {
    const members = cfg.compound.map((n: string) => rc.library.find((c) => c?.name === n)).filter((c: any) => c && c.name !== name);
    if (!members.length) { note(`✗ '${name}' has no configurations selected\n`); return -1; }
    if (cfg.compoundMode === 'sequential') {
      let code: number | null = 0;
      for (let i = 0; i < members.length; i++) {
        const last = i === members.length - 1;
        code = await runPipeline(members[i], rc, depth + 1, chain, last ? moreAfter : (c) => c === 0);
        if (stale()) return null;
        if (code !== 0 && !last) { note(`✗ Sequential compound '${name}' stopped: '${members[i].name}' exited with code ${code ?? 'killed'}\n`); return code ?? -1; }
      }
      return code;
    }
    const codes = await Promise.all(members.map((m: any) => runPipeline(m, rc, depth + 1, chain)));
    const bad = codes.find((c) => c !== 0);
    return bad === undefined ? 0 : (bad ?? -1);
  }

  let r: ResolvedRun;
  try { r = resolveRunConfig(cfg, rc.ws); } catch (e: any) { rc.banner = undefined; note(`✗ ${e?.message || e}\n`); return -1; }
  if (tasks.length) addBanner(rc, `▶ Starting '${name}'`);
  return spawnRun(r, rc, moreAfter);
}
