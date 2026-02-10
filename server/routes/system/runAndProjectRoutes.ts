import { ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { RouteContext } from '../routeContext';
import {
  defaultDesktopDir,
  userSettings,
  insidePath,
  workspaceOf,
} from '../../core/state';
import {
  assertSafeNewDir,
  grantRoot,
  assertTrusted,
  assertReadable,
} from '../../core/security';
import { exists, isDirAsync } from '../../core/fsHelpers';
import {
  getActiveRunProcess,
  setActiveRunProcess,
  runProcs,
  activeContainerRuns,
  activeDockerRuns,
  runNames,
  getRunSeq,
  incRunSeq,
  getStopEpoch,
  incStopEpoch,
  stopDockerRun,
  broadcastRunOutput,
  runPipeline,
  detectRunnerConfig,
  RUN_CONFIG_FILE,
  readRunConfigFile,
  detectAllWorkspaceConfigs,
  type RunCtx,
} from '../../services/runService';
import { killProcessTree, resolveDesktopDir } from '../../platform/platform';
import { PROJECT_TEMPLATES, createProjectFromTemplate } from '../../projects/projectTemplates';
import { readTextFile, atomicWrite } from '../../fs/fileIO';
import { killContainerRun } from '../../projects/devcontainer';
import { addDependencyToBuildFile, searchMavenCentral, mavenVersions } from '../../projects/depEditor';
import { createSpringProject, springMetadata, springStarters, detectBootVersion } from '../../projects/springInitializr';
import { readProjectSettings, writeProjectSettings } from '../../projects/projectSettings';

export async function handleRunAndProjectRoutes({ req, res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  if (pathname === '/api/run/configs') {
    const targetPath = url.searchParams.get('path') || defaultDesktopDir;
    const configs = detectAllWorkspaceConfigs(targetPath);
    let saved: Array<Record<string, any>> = [];
    try { saved = readRunConfigFile(assertTrusted(targetPath, 'read run configurations of')); } catch {}
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, configs, saved }));
    return true;
  }

  if (pathname === '/api/run/configs/save') {
    const b = await getBody();
    const ws = assertTrusted(b.workspace, 'save run configurations for');
    const list = (Array.isArray(b.configs) ? b.configs : []).slice(0, 100)
      .filter((c: any) => c && typeof c === 'object' && typeof c.name === 'string' && c.name.trim())
      .map((c: any) => {
        const { cwd, shared: _shared, ...rest } = c;
        // paths inside the project are stored relative, so the file can be shared between machines
        const rel = typeof cwd === 'string' && cwd && insidePath(ws, cwd) ? (path.relative(ws, cwd).replace(/\\/g, '/') || '.') : cwd;
        return { ...rest, cwd: rel };
      });
    if (!list.length && !fs.existsSync(RUN_CONFIG_FILE(ws))) {      // nothing shared and no file yet: do not create an empty one
      res.writeHead(200);
      res.end('{"success":true}');
      return true;
    }
    fs.mkdirSync(path.dirname(RUN_CONFIG_FILE(ws)), { recursive: true });
    await atomicWrite(RUN_CONFIG_FILE(ws), Buffer.from(JSON.stringify({ version: 1, configurations: list }, null, 2) + '\n'));
    res.writeHead(200);
    res.end('{"success":true}');
    return true;
  }

  // Universal Runner Endpoints
  if (pathname === '/api/run/execute') {
    const body = await getBody();
    const { filePath, cwd, config } = body;
    const library: any[] = Array.isArray(body.library) ? body.library.slice(0, 300) : [];
    const ws: string = typeof body.workspace === 'string' && body.workspace ? body.workspace : (cwd || '');
    let append = body.append === true;

    const hasCfg = !!(config && (config.command || config.type || config.compound));
    if (!hasCfg && (typeof filePath !== 'string' || !filePath)) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'No file or run configuration given' }));
      return true;
    }
    const cfg: any = hasCfg ? config : detectRunnerConfig(filePath, cwd);

    const killRun = async (p: ChildProcess) => {
      const dRun = activeDockerRuns.get(p);
      if (dRun) {
        activeDockerRuns.delete(p);
        try { await stopDockerRun(dRun); } catch {}
      }
      const cRun = activeContainerRuns.get(p);
      if (cRun) { killContainerRun(cRun.containerId, cRun.runId); activeContainerRuns.delete(p); }
      await new Promise<void>((r) => killProcessTree(p.pid, () => r()));
    };

    // Single instance only
    const same = [...runProcs].filter((p) => runNames.get(p) === cfg.name);
    if (same.length && cfg.singleInstance === 'abort') {
      broadcastRunOutput('banner', { text: `'${cfg.name}' is already running (Single instance only). Stop it first, or switch the option to "restart".\n` });
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, error: 'already running' }));
      return true;
    }
    if (same.length && cfg.singleInstance === 'restart') await Promise.all(same.map(killRun));

    if (!append && !cfg.allowParallel) {
      incRunSeq();                               // BEFORE killing: the old processes' exit events are now ignored (fixes a console-wipe race)
      incStopEpoch();                            // pipelines of the replaced run stop launching further steps
      const old = [...runProcs];
      runProcs.clear();
      runNames.clear();
      setActiveRunProcess(null);
      await Promise.all(old.map(killRun));
    } else if (!append && runProcs.size > 0) {
      append = true;                          // "Allow parallel run": keep the console and the other processes
    }

    const epochAtLaunch = getStopEpoch();
    const rc: RunCtx = { ws, library, myRun: getRunSeq(), epoch: epochAtLaunch, started: append };
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, config: cfg }));

    // before-launch tasks, compound members and the process itself run in the background; progress arrives over /ws/runner
    void runPipeline(cfg, rc, 0, [])
      .catch((e) => { if (rc.epoch === getStopEpoch()) broadcastRunOutput('banner', { text: `✗ ${e?.message || e}\n` }); })
      .finally(() => { if (rc.epoch === getStopEpoch()) broadcastRunOutput('state', { running: runProcs.size > 0 }); });
    return true;
  }

  if (pathname === '/api/run/stdin') {
    const { data } = await getBody();
    const activeRun = getActiveRunProcess();
    const alive = !!activeRun?.stdin && typeof data === 'string';
    if (alive) activeRun!.stdin!.write(data);
    res.writeHead(200);
    res.end(JSON.stringify({ success: alive }));
    return true;
  }

  if (pathname === '/api/run/stop') {
    incStopEpoch();                                         // a pipeline that is between two steps must not start the next one
    const procs = [...runProcs];
    const dockerStops: Promise<void>[] = [];
    for (const p of procs) {
      const dRun = activeDockerRuns.get(p);
      if (dRun) {
        activeDockerRuns.delete(p);
        dockerStops.push(stopDockerRun(dRun));
      }
      const cRun = activeContainerRuns.get(p);
      if (cRun) {
        killContainerRun(cRun.containerId, cRun.runId);
        activeContainerRuns.delete(p);
      }
      killProcessTree(p.pid);
    }
    if (dockerStops.length) {
      await Promise.race([
        Promise.allSettled(dockerStops),
        new Promise((r) => setTimeout(r, 4000)),
      ]);
    }
    if (!runProcs.size) broadcastRunOutput('state', { running: false });   // nothing will report an exit
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/project/templates') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, templates: PROJECT_TEMPLATES }));
    return true;
  }

  const projectParent = (p: unknown): string => {
    const parent = path.resolve(typeof p === 'string' && p ? p : resolveDesktopDir());
    if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) throw Object.assign(new Error('Parent folder does not exist'), { status: 400 });
    assertSafeNewDir(parent);
    return parent;
  };

  if (pathname === '/api/project/create') {
    const body = await getBody();
    const result = await createProjectFromTemplate({
      templateId: body.templateId,
      projectName: body.projectName,
      parentDir: projectParent(body.parentDir),
      initGit: body.initGit !== false,
      options: body.options,
    });
    if (result.success) grantRoot(result.projectPath);
    res.writeHead(200);
    res.end(JSON.stringify(result));
    return true;
  }

  if (pathname === '/api/project/spring/metadata') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, metadata: await springMetadata() }));
    return true;
  }

  if (pathname === '/api/project/spring/starters') {
    const f = url.searchParams.get('file');
    let boot = '';
    if (f) {
      const abs = assertReadable(f);
      boot = detectBootVersion(path.basename(abs), (await readTextFile(abs))?.text ?? '');
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, ...(await springStarters(boot)) }));
    return true;
  }

  if (pathname === '/api/project/spring/create') {
    const body = await getBody();
    const result = await createSpringProject({
      parentDir: projectParent(body.parentDir),
      projectName: body.projectName,
      options: body.options,
      initGit: body.initGit !== false,
      gitBin: userSettings.gitPath,
    });
    if (result.success) grantRoot(result.projectPath);
    res.writeHead(200);
    res.end(JSON.stringify(result));
    return true;
  }

  // ---- Add Dependency (Maven Central search + pom.xml / build.gradle[.kts] edit) ----
  if (pathname === '/api/deps/search') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, results: await searchMavenCentral(url.searchParams.get('q') || '') }));
    return true;
  }
  if (pathname === '/api/deps/versions') {
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, versions: await mavenVersions(url.searchParams.get('g') || '', url.searchParams.get('a') || '') }));
    return true;
  }
  // nearest pom.xml / build.gradle(.kts) above a file, so "Add Dependency" works from any source file
  if (pathname === '/api/deps/find-build-file') {
    const from = assertReadable(url.searchParams.get('path') || '');
    const root = workspaceOf(from);
    let dir = (await isDirAsync(from)) ? from : path.dirname(from);
    let found = '';
    while (insidePath(root, dir)) {
      for (const n of ['pom.xml', 'build.gradle.kts', 'build.gradle']) {
        const f = path.join(dir, n);
        if (await exists(f)) { found = f; break; }
      }
      if (found) break;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, file: found || null }));
    return true;
  }
  if (pathname === '/api/deps/add-edit') {
    // returns the new text for the EDITOR BUFFER (undoable, no clash with unsaved edits); the file is saved by autosave
    const b = await getBody();
    const file = assertReadable(String(b.file || ''));
    const text = typeof b.code === 'string' ? b.code : ((await readTextFile(file))?.text ?? '');
    const content = addDependencyToBuildFile(path.basename(file), text, { group: b.group, artifact: b.artifact, version: b.version, scope: b.scope });
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, content }));
    return true;
  }

  // ---- per-project settings (.jetide/settings.json, .vscode/settings.json read-only mapping) ----
  if (pathname === '/api/project/settings') {
    if (req.method === 'POST') {
      const b = await getBody();
      const ws = assertTrusted(b.workspace, 'save settings for');
      const settings = await writeProjectSettings(ws, b.settings);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, settings }));
    } else {
      const ws = assertTrusted(url.searchParams.get('path'), 'read settings of');
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, settings: readProjectSettings(ws) }));
    }
    return true;
  }

  return false;
}
