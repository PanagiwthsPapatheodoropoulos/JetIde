import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { userSettings } from '../../core/state';
import { shq } from '../../security/shellQuote';
import { resolveOnPathSync, storedPythonFor, findProjectVenvPython } from '../../lspBootstrap/lspBootstrap';
import { stripJsonc } from '../../extensions/themeManager';
import { isExcludedDir } from '../../fs/excludes';
import type { ResolvedRun } from './processControl';
import { resolveAndroidRun } from '../../android/run';
import { detectMobileConfigs } from '../../android/project';

export const splitArgs = (s: unknown): string[] => String(s ?? '').match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
export const quoteArg = (a: string) => (a === '&&' || a === '||' || a === '|' ? a : shq(a));
const quoteCmd = (c: string) => (c === '&&' || c === '||' || c === '|' ? c : shq(c));
const expandRun = (s: string, ws: string, env: Record<string, string> = {}): string =>
  s.replace(/\$\{workspaceFolder\}/g, ws).replace(/\$\{workspaceFolderBasename\}/g, path.basename(ws))
    .replace(/\$\{(?:env:)?([A-Za-z_]\w*)\}/g, (m, n: string) => env[n] ?? process.env[n] ?? m);

export function runTmpDir(name: string): string {
  const d = path.join(os.homedir(), '.jetide', 'tmp', 'run', name);
  fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
}

export function pythonCommand(dir?: string): string {
  const q = (p: string) => (/\s/.test(p) ? `"${p}"` : p);
  const stored = dir ? storedPythonFor(dir) : null;            // 1. interpreter picked in the status bar
  if (stored) return q(stored);
  if (userSettings.pythonPath) return q(userSettings.pythonPath);   // 2. Settings
  if (dir) {
    const venv = findProjectVenvPython(dir);
    if (venv) return q(venv);
  }
  if (process.platform === 'win32') return 'python';
  return resolveOnPathSync('python3') ? 'python3' : 'python';
}

export function mvnWrapper(dir: string, parentDir?: string): string {
  const win = process.platform === 'win32';
  const name = win ? 'mvnw.cmd' : 'mvnw';
  if (fs.existsSync(path.join(dir, name))) return win ? `.\\${name}` : `./${name}`;
  if (parentDir && fs.existsSync(path.join(parentDir, name))) return path.relative(dir, path.join(parentDir, name));
  return 'mvn';
}

export function mavenRunArgs(dir: string): { args: string[]; label: string } {
  let pom = '';
  try { pom = fs.readFileSync(path.join(dir, 'pom.xml'), 'utf-8'); } catch {}
  if (/spring-boot/.test(pom)) return { args: ['spring-boot:run'], label: 'Spring Boot' };
  if (/quarkus/.test(pom)) return { args: ['quarkus:dev'], label: 'Quarkus' };
  if (/exec-maven-plugin/.test(pom)) return { args: ['exec:java'], label: 'Maven exec' };
  return { args: ['compile'], label: 'Maven' };
}

export function gradleWrapper(dir: string, parentDir?: string): string {
  const win = process.platform === 'win32';
  const name = win ? 'gradlew.bat' : 'gradlew';
  if (fs.existsSync(path.join(dir, name))) return win ? `.\\${name}` : `./${name}`;
  if (parentDir && fs.existsSync(path.join(parentDir, name))) return path.relative(dir, path.join(parentDir, name));
  return 'gradle';
}

export function gradleRunArgs(dir: string): { args: string[]; label: string } {
  let text = '';
  for (const f of ['build.gradle.kts', 'build.gradle']) { try { text = fs.readFileSync(path.join(dir, f), 'utf-8'); break; } catch {} }
  if (/spring-boot|org\.springframework\.boot/.test(text)) return { args: ['bootRun'], label: 'Spring Boot (Gradle)' };
  if (/quarkus/.test(text)) return { args: ['quarkusDev'], label: 'Quarkus (Gradle)' };
  if (/\bapplication\b/.test(text)) return { args: ['run'], label: 'Gradle application' };
  return { args: ['build'], label: 'Gradle' };
}

export function packageManagerFor(dir: string): { cmd: string; run: (s: string) => string[] } {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  const cmd = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : (has('bun.lockb') || has('bun.lock')) ? 'bun' : 'npm';
  return { cmd, run: (s) => (cmd === 'npm' || cmd === 'bun' ? ['run', s] : [s]) };
}

/** legacy "A=1; B=2" first, then the structured table; later entries may reference earlier ones. */
function buildRunEnv(cfg: any, ws: string): Record<string, string> {
  const env: Record<string, string> = {};
  const put = (k: string, v: unknown) => { if (/^[A-Za-z_]\w*$/.test(k)) env[k] = expandRun(String(v ?? ''), ws, env); };
  for (const pair of String(cfg.envVars || '').split(';')) {
    const i = pair.indexOf('=');
    if (i > 0) put(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
  if (cfg.env && typeof cfg.env === 'object') for (const [k, v] of Object.entries(cfg.env)) put(k, v);
  return env;
}

export function resolveRunConfig(cfg: any, ws: string): ResolvedRun {
  const env = buildRunEnv(cfg, ws);
  const ex = (s: unknown) => expandRun(String(s ?? ''), ws, env);
  const cwd = cfg.cwd ? path.resolve(ws || process.cwd(), ex(cfg.cwd)) : (ws || '');
  const prog = splitArgs(ex(cfg.programArgs));
  const temps: string[] = [];
  const win = process.platform === 'win32';
  let command = String(cfg.command || '');
  let args: string[] = (Array.isArray(cfg.args) ? cfg.args : []).map((a: unknown) => ex(a));

  if (cfg.type === 'maven') {
    command = mvnWrapper(cwd || ws, ws || undefined);
    args = splitArgs(ex(cfg.goals));
    if (!args.length) args = ['validate'];
    const profiles = String(cfg.profiles || '').split(/[\s,]+/).filter(Boolean);
    if (profiles.length) args.push(`-P${profiles.join(',')}`);
    if (cfg.settingsFile) args.push('-s', path.resolve(cwd || ws, ex(cfg.settingsFile)));
    if (/^[\w.]+$/.test(String(cfg.threads || ''))) args.push('-T', String(cfg.threads));
    if (cfg.offline) args.push('-o');
    if (cfg.skipTests) args.push('-DskipTests');
    if (cfg.updateSnapshots) args.push('-U');
    args.push(...prog);
    if (cfg.mavenOpts) env.MAVEN_OPTS = ex(cfg.mavenOpts);
  } else if (cfg.type === 'shell') {
    const interp = String(cfg.interpreter || (win ? 'powershell.exe' : 'bash')).trim();
    const base = path.basename(interp).toLowerCase().replace(/\.exe$/, '');
    const isPs = base === 'powershell' || base === 'pwsh';
    const isCmd = base === 'cmd';
    let file: string;
    if (cfg.shellMode === 'file') {
      if (!String(cfg.scriptFile || '').trim()) throw new Error('No script file selected');
      file = path.resolve(cwd || ws, ex(cfg.scriptFile));
      if (!fs.existsSync(file)) throw new Error(`Script not found: ${file}`);
    } else {
      const text = String(cfg.scriptText || '');
      if (!text.trim()) throw new Error('The inline script is empty');
      const ext = isPs ? '.ps1' : isCmd ? '.bat' : '.sh';
      file = path.join(runTmpDir('scripts'), `jetide-${Date.now()}-${Math.random().toString(36).slice(2, 7)}${ext}`);
      const body = ext === '.bat' ? text.replace(/\r?\n/g, '\r\n') : text.replace(/\r\n/g, '\n');
      fs.writeFileSync(file, (isPs ? '\uFEFF' : '') + body, 'utf8');   // BOM: Windows PowerShell 5 would misread UTF-8 otherwise
      temps.push(file);
    }
    if (win && !isPs && !isCmd) file = file.replace(/\\/g, '/');        // bash / sh / zsh on Windows
    const opts = splitArgs(ex(cfg.interpreterOptions));
    command = quoteCmd(interp);
    if (isPs) args = [...(opts.length ? opts : (win && base === 'powershell' ? ['-NoProfile', '-ExecutionPolicy', 'Bypass'] : ['-NoProfile'])), '-File', file, ...prog];
    else if (isCmd) args = [...opts, '/c', file, ...prog];
    else args = [...opts, file, ...prog];
  } else if (cfg.type === 'java') {
    const home = cfg.jrePath ? ex(cfg.jrePath) : '';
    command = quoteCmd(home ? path.join(home, 'bin', 'java') : 'java');
    if (home && !env.JAVA_HOME) env.JAVA_HOME = home;
    args = [...splitArgs(ex(cfg.vmOptions)), ...args];
    if (cfg.classpath) args.push('-cp', ex(cfg.classpath));
    const isJar = cfg.javaMode === 'jar' || (cfg.jarPath && !cfg.mainClass) || args.includes('-jar');
    if (isJar) {
      const jar = cfg.jarPath ? ex(cfg.jarPath) : (args.indexOf('-jar') >= 0 ? args[args.indexOf('-jar') + 1] : '');
      if (!jar) throw new Error('No JAR file selected');
      if (!args.includes('-jar')) args.push('-jar', jar);
    } else {
      const mc = cfg.mainClass || args.find((a) => !a.startsWith('-'));
      if (!mc) throw new Error('No main class specified');
      if (!args.includes(String(mc))) args.push(String(mc));
    }
    args.push(...prog);
  } else if (cfg.type === 'gradle') {
    command = gradleWrapper(cwd || ws, ws || undefined);
    args = splitArgs(ex(cfg.gradleTasks || 'build'));
    if (cfg.gradleOffline) args.push('--offline');
    if (cfg.gradleContinuous) args.push('-t');
    if (cfg.gradleStacktrace) args.push('--stacktrace');
    if (cfg.gradleVmOptions) args.push(`-Dorg.gradle.jvmargs=${ex(cfg.gradleVmOptions)}`);
    args.push(...prog);
  } else if (cfg.type === 'npm') {
    const pm = String(cfg.packageManager || packageManagerFor(cwd || ws).cmd);
    command = quoteCmd(pm);
    const s = String(cfg.npmScript || cfg.script || 'start');
    args = (pm === 'npm' || pm === 'bun') ? ['run', s] : [s];
    if (cfg.nodeOptions) env.NODE_OPTIONS = ex(cfg.nodeOptions);
    if (prog.length) {
      if (pm === 'npm') args.push('--', ...prog);
      else args.push(...prog);
    }
  } else if (cfg.type === 'android') {
    const a = resolveAndroidRun(cfg, { cwd: cwd || ws, ws, gradle: gradleWrapper(cwd || ws, ws || undefined), prog, env, quoteCmd });
    command = a.command;
    args = a.args;
  } else if (cfg.type === 'docker') {
    command = 'docker';
    if (cfg.dockerMode === 'image') {
      args = ['run'];
      if (cfg.dockerOptions) args.push(...splitArgs(ex(cfg.dockerOptions)));
      if (cfg.dockerImage) args.push(ex(cfg.dockerImage));
      args.push(...prog);
    } else {
      args = ['compose'];
      if (cfg.composeFile) args.push('-f', path.resolve(cwd || ws, ex(cfg.composeFile)));
      args.push('up');
      if (cfg.dockerOptions) args.push(...splitArgs(ex(cfg.dockerOptions)));
      if (cfg.composeServices) args.push(...splitArgs(ex(cfg.composeServices)));
      args.push(...prog);
    }
  } else if (cfg.type === 'python' && cfg.pythonMode) {
    const py = String(cfg.pythonPath || '').trim();
    command = py ? quoteCmd(/[\\/]/.test(py) ? path.resolve(ws || '', ex(py)) : py) : pythonCommand(cwd || ws);
    if (cfg.pythonMode === 'module') {
      if (!cfg.module) throw new Error('No module name specified');
      args = ['-u', '-m', String(cfg.module), ...prog];
    } else {
      if (!cfg.file) throw new Error('No script specified');
      args = ['-u', ex(cfg.file), ...prog];
    }
  } else {
    // generic / detected / npm / node / gradle / docker: command + args (+ main class for a plain `java`)
    args = [...args, ...(command === 'java' && cfg.mainClass ? [String(cfg.mainClass)] : []), ...prog];
  }
  return { name: String(cfg.name || command || 'Run'), command, args, cwd, env, temps };
}

/** "Build Project" step: compile whatever the working directory is. */
function detectBuildCommand(dir: string, ws: string): { command: string; args: string[]; label: string } | null {
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  if (has('pom.xml')) return { command: mvnWrapper(dir, ws || undefined), args: ['-B', 'compile'], label: 'Maven compile' };
  if (has('build.gradle') || has('build.gradle.kts')) return { command: gradleWrapper(dir, ws || undefined), args: ['classes'], label: 'Gradle classes' };
  if (has('Cargo.toml')) return { command: 'cargo', args: ['build'], label: 'cargo build' };
  if (has('go.mod')) return { command: 'go', args: ['build', './...'], label: 'go build' };
  if (has('package.json')) {
    try {
      const scripts = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts || {};
      if (scripts.build) { const pm = packageManagerFor(dir); return { command: pm.cmd, args: pm.run('build'), label: `${pm.cmd} run build` }; }
    } catch {}
  }
  return null;
}

export function resolveTask(t: any, cfg: any, ws: string): ResolvedRun | null {
  const cwd = t.cwd || cfg.cwd || ws;
  if (t.kind === 'maven') return resolveRunConfig({ name: `mvn ${t.goals || ''}`.trim(), type: 'maven', goals: t.goals, profiles: t.profiles, cwd }, ws);
  if (t.kind === 'gradle') return resolveRunConfig({ name: `gradle ${t.gradleTasks || ''}`.trim(), type: 'gradle', gradleTasks: t.gradleTasks, cwd }, ws);
  if (t.kind === 'npm') return resolveRunConfig({ name: `npm run ${t.npmScript || ''}`.trim(), type: 'npm', npmScript: t.npmScript, cwd }, ws);
  if (t.kind === 'shell') {
    return resolveRunConfig({
      name: 'Shell script', type: 'shell', shellMode: t.scriptFile ? 'file' : 'inline',
      scriptFile: t.scriptFile, scriptText: t.script, interpreter: t.interpreter, cwd,
    }, ws);
  }
  if (t.kind === 'build') {
    const abs = path.resolve(ws || process.cwd(), cwd);
    const b = detectBuildCommand(abs, ws);
    return b ? { name: b.label, command: b.command, args: b.args, cwd: abs, env: {}, temps: [] } : null;
  }
  return null;
}

// ---- persistent run configurations (.jetide/runConfigurations.json) ----
export const RUN_CONFIG_FILE = (ws: string) => path.join(ws, '.jetide', 'runConfigurations.json');
const expandVars = (s: string, ws: string) =>
  s.replace(/\$\{workspaceFolder\}/g, ws).replace(/\$\{workspaceFolderBasename\}/g, path.basename(ws));

/** Accepts the hand-written file format ({type:'npm',script}, {type:'python',file}, plain {command,args}, compounds) and returns what the runner executes. */
export function normalizeRunConfig(raw: any, ws: string): Record<string, any> | null {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const out: Record<string, any> = { name: raw.name.trim().slice(0, 120) };
  for (const k of [
    'id', 'type', 'script', 'file', 'pythonPath', 'mainClass', 'programArgs', 'envVars',
    'goals', 'profiles', 'settingsFile', 'mavenOpts', 'shellMode', 'scriptFile', 'scriptText', 'interpreter', 'interpreterOptions',
    'javaMode', 'jarPath', 'vmOptions', 'jrePath', 'classpath', 'pythonMode', 'module', 'compoundMode', 'singleInstance',
    'gradleTasks', 'gradleVmOptions', 'packageManager', 'npmScript', 'nodeOptions', 'dockerMode', 'composeFile', 'composeServices', 'dockerImage', 'dockerOptions',
    'androidMode', 'androidModule', 'androidVariant', 'androidPackage', 'androidActivity',
  ]) {
    if (typeof raw[k] === 'string') out[k] = raw[k];
  }
  for (const k of ['offline', 'skipTests', 'updateSnapshots', 'allowParallel', 'gradleOffline', 'gradleContinuous', 'gradleStacktrace']) {
    if (typeof raw[k] === 'boolean') out[k] = raw[k];
  }
  if (raw.threads != null && /^[\w.]+$/.test(String(raw.threads))) out.threads = String(raw.threads);
  if (Array.isArray(raw.beforeLaunch)) {
    out.beforeLaunch = raw.beforeLaunch.slice(0, 20)
      .filter((t: any) => t && ['config', 'maven', 'gradle', 'npm', 'shell', 'build'].includes(t.kind))
      .map((t: any) => ({
        id: String(t.id || Math.random().toString(36).slice(2, 9)), kind: t.kind, enabled: t.enabled !== false, stopOnError: t.stopOnError !== false,
        ...Object.fromEntries(['configName', 'goals', 'profiles', 'gradleTasks', 'npmScript', 'cwd', 'script', 'scriptFile', 'interpreter']
          .filter((k) => typeof t[k] === 'string').map((k) => [k, t[k]])),
      }));
  }
  if (Array.isArray(raw.compound)) {
    return { ...out, compound: raw.compound.map(String).slice(0, 20), command: '', args: [], cwd: ws };
  }
  const cwd = path.resolve(ws, expandVars(String(raw.cwd || '.'), ws));
  const userArgs: string[] = Array.isArray(raw.args) ? raw.args.map((a: unknown) => expandVars(String(a), ws)) : [];
  out.cwd = cwd;

  // Dynamic backward-compatibility: auto-migrate legacy configs without typed fields
  const cmd = String(raw.command || '').trim();
  if ((cmd === 'java' || raw.type === 'java') && !out.javaMode) {
    out.type = 'java';
    const jarIdx = userArgs.indexOf('-jar');
    if (jarIdx >= 0) {
      out.javaMode = 'jar';
      out.jarPath = out.jarPath || userArgs[jarIdx + 1] || '';
      const vm = userArgs.slice(0, jarIdx);
      const pr = userArgs.slice(jarIdx + 2);
      if (vm.length && !out.vmOptions) out.vmOptions = vm.join(' ');
      if (pr.length && !out.programArgs) out.programArgs = pr.join(' ');
    } else {
      out.javaMode = 'class';
      const vmParts: string[] = [];
      const progParts: string[] = [];
      let foundClass = false;
      for (let i = 0; i < userArgs.length; i++) {
        const a = userArgs[i];
        if (!foundClass) {
          if (a === '-cp' || a === '-classpath') {
            if (userArgs[i + 1] && !out.classpath) out.classpath = userArgs[i + 1];
            i++;
          } else if (a.startsWith('-')) {
            vmParts.push(a);
          } else {
            out.mainClass = out.mainClass || a;
            foundClass = true;
          }
        } else {
          progParts.push(a);
        }
      }
      if (vmParts.length && !out.vmOptions) out.vmOptions = vmParts.join(' ');
      if (progParts.length && !out.programArgs) out.programArgs = progParts.join(' ');
    }
  } else if (/(^|[\\/])mvnw?(\.cmd)?$/i.test(cmd) && out.type !== 'maven') {
    out.type = 'maven';
    const goals = userArgs.filter((a) => !a.startsWith('-'));
    if (goals.length && !out.goals) out.goals = goals.join(' ');
  } else if (/(^|[\\/])gradlew?(\.cmd)?$/i.test(cmd) && out.type !== 'gradle') {
    out.type = 'gradle';
    const tasks = userArgs.filter((a) => !a.startsWith('-'));
    if (tasks.length && !out.gradleTasks) out.gradleTasks = tasks.join(' ');
  } else if (['npm', 'pnpm', 'yarn', 'bun'].includes(cmd) && out.type !== 'npm') {
    out.type = 'npm';
    out.packageManager = cmd;
    if (userArgs[0] === 'run' && userArgs[1]) out.npmScript = userArgs[1];
    else if (userArgs[0]) out.npmScript = userArgs[0];
  } else if (cmd === 'docker' && out.type !== 'docker') {
    out.type = 'docker';
    out.dockerMode = userArgs[0] === 'compose' ? 'compose' : 'image';
  }

  if (raw.type === 'npm' && typeof raw.script === 'string' && raw.script) {
    const pm = packageManagerFor(cwd);
    out.command = pm.cmd;
    out.args = [...pm.run(raw.script), ...(userArgs.length ? [...(pm.cmd === 'npm' || pm.cmd === 'bun' ? ['--'] : []), ...userArgs] : [])];
  } else if (raw.type === 'python' && typeof raw.file === 'string' && raw.file) {
    out.command = typeof raw.pythonPath === 'string' && raw.pythonPath
      ? path.resolve(ws, expandVars(raw.pythonPath, ws))
      : pythonCommand(cwd);
    out.args = ['-u', raw.file, ...userArgs];
  } else if (raw.type === 'node' && typeof raw.file === 'string' && raw.file) {
    out.command = 'node';
    out.args = [raw.file, ...userArgs];
  } else if (raw.type === 'java' && typeof raw.mainClass === 'string' && raw.mainClass) {
    out.command = 'java';
    out.args = Array.isArray(raw.classpath) && raw.classpath.length ? ['-cp', raw.classpath.map((c: unknown) => path.resolve(ws, expandVars(String(c), ws))).join(path.delimiter)] : [];
    out.mainClass = raw.mainClass;
    if (userArgs.length) out.programArgs = userArgs.join(' ');
  } else if (
    raw.type === 'maven' || raw.type === 'shell' || raw.type === 'java' ||
    raw.type === 'gradle' || raw.type === 'npm' || raw.type === 'docker' || raw.type === 'android' ||
    (raw.type === 'python' && (raw.pythonMode || raw.module))
  ) {
    // typed configurations: the real command line is built at run time by resolveRunConfig()
    out.command = String(raw.command || (raw.type === 'maven' ? 'mvn' : raw.type === 'shell' ? 'bash' : raw.type === 'java' ? 'java' : raw.type === 'gradle' ? 'gradle' : raw.type === 'npm' ? 'npm' : raw.type === 'docker' ? 'docker' : raw.type === 'android' ? 'adb' : 'python'));
    out.args = userArgs;
  } else {
    out.command = expandVars(String(raw.command || ''), ws);
    if (!out.command) return null;
    out.args = userArgs;
  }
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    out.env = Object.fromEntries(Object.entries(raw.env)
      .filter(([k]) => /^[A-Za-z_]\w*$/.test(k))
      .map(([k, v]) => [k, expandVars(String(v), ws)]));
  }
  return out;
}

export function readRunConfigFile(ws: string): Array<Record<string, any>> {
  try {
    const parsed = JSON.parse(stripJsonc(fs.readFileSync(RUN_CONFIG_FILE(ws), 'utf8')));
    const list: unknown[] = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.configurations) ? parsed.configurations : [];
    return list.slice(0, 100).map((c) => normalizeRunConfig(c, ws)).filter((c): c is Record<string, any> => !!c).map((c) => ({ ...c, shared: true }));
  } catch { return []; }
}

function detectEditorConfigs(dirPath: string): Array<{ name: string; command: string; args: string[]; cwd: string }> {
  const out: Array<{ name: string; command: string; args: string[]; cwd: string }> = [];
  // .vscode/launch.json and tasks.json
  const launchPath = path.join(dirPath, '.vscode', 'launch.json');
  if (fs.existsSync(launchPath)) {
    try {
      const text = fs.readFileSync(launchPath, 'utf-8');
      const data = JSON.parse(stripJsonc(text));
      for (const c of Array.isArray(data.configurations) ? data.configurations : []) {
        if (c.name && (c.program || c.runtimeExecutable || c.command)) {
          const cmd = c.runtimeExecutable || (c.type === 'node' ? 'node' : (c.type === 'python' ? 'python' : ''));
          if (cmd || c.program) {
            out.push({
              name: `launch: ${c.name}`,
              command: cmd || c.program,
              args: Array.isArray(c.args) ? c.args : (c.program && cmd ? [c.program] : []),
              cwd: c.cwd ? path.resolve(dirPath, c.cwd) : dirPath,
            });
          }
        }
      }
    } catch {}
  }
  const tasksPath = path.join(dirPath, '.vscode', 'tasks.json');
  if (fs.existsSync(tasksPath)) {
    try {
      const text = fs.readFileSync(tasksPath, 'utf-8');
      const data = JSON.parse(stripJsonc(text));
      for (const t of Array.isArray(data.tasks) ? data.tasks : []) {
        if (t.label && t.command) {
          out.push({
            name: `task: ${t.label}`,
            command: t.command,
            args: Array.isArray(t.args) ? t.args : [],
            cwd: t.options?.cwd ? path.resolve(dirPath, t.options.cwd) : dirPath,
          });
        }
      }
    } catch {}
  }
  return out;
}

export function detectAllWorkspaceConfigs(dirPath: string): Array<{ name: string; command: string; args: string[]; cwd: string; [key: string]: any }> {
  const configs: Array<{ name: string; command: string; args: string[]; cwd: string; [key: string]: any }> = [];

  try {
    if (!fs.existsSync(dirPath)) return configs;
    configs.push(...detectEditorConfigs(dirPath));
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });

    // Root-level checks
    const files = entries.filter(e => !e.isDirectory()).map(e => e.name);
    const fileSet = new Set(files.map(f => f.toLowerCase()));

    // 1. Maven / Spring Boot Root
    if (fileSet.has('pom.xml')) {
      const mvnCmd = mvnWrapper(dirPath);
      const mvRoot = mavenRunArgs(dirPath);
      configs.push({
        name: `${mvRoot.label}: ${path.basename(dirPath)}`,
        type: 'maven',
        command: mvnCmd,
        goals: mvRoot.args.join(' '),
        args: [],
        cwd: dirPath,
      });
    }

    // 1b. Gradle root
    if (fileSet.has('build.gradle') || fileSet.has('build.gradle.kts')) {
      const gr = gradleRunArgs(dirPath);
      configs.push({
        name: `${gr.label}: ${path.basename(dirPath)}`,
        type: 'gradle',
        command: gradleWrapper(dirPath),
        gradleTasks: gr.args.join(' '),
        args: [],
        cwd: dirPath,
      });
    }

    // 2. Node.js Root
    if (fileSet.has('package.json')) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(dirPath, 'package.json'), 'utf-8'));
        if (pkg.scripts) {
          const pm = packageManagerFor(dirPath);
          const label = pkg.name || path.basename(dirPath);
          const order = ['dev', 'start', 'serve', 'build', 'test', 'lint'];
          const names = Object.keys(pkg.scripts).sort((a, b) => ((order.indexOf(a) + 1) || 99) - ((order.indexOf(b) + 1) || 99));
          for (const s of names.slice(0, 25)) {
            configs.push({
              name: `${pm.cmd} ${s} (${label})`,
              type: 'npm',
              command: pm.cmd,
              packageManager: pm.cmd as any,
              npmScript: s,
              args: [],
              cwd: dirPath,
            });
          }
        }
      } catch {}
    }

    // 3. Cargo Root
    if (fileSet.has('cargo.toml')) {
      configs.push({
        name: `cargo run (${path.basename(dirPath)})`,
        command: 'cargo',
        args: ['run'],
        cwd: dirPath,
      });
    }

    // 4. Docker Compose
    if (fileSet.has('docker-compose.yml') || fileSet.has('docker-compose.yaml')) {
      configs.push({
        name: `Docker Compose (${path.basename(dirPath)})`,
        type: 'docker',
        command: 'docker',
        dockerMode: 'compose',
        composeFile: fileSet.has('docker-compose.yml') ? 'docker-compose.yml' : 'docker-compose.yaml',
        args: [],
        cwd: dirPath,
      });
    }

    // 4b. Android / Flutter / React Native apps (first, so a mobile project selects its app by default)
    configs.unshift(...(detectMobileConfigs(dirPath) as any[]));

    // 5. Python entrypoints in root
    for (const f of files) {
      if (f.endsWith('.py')) {
        configs.push({
          name: `Python: ${f}`,
          type: 'python',
          command: pythonCommand(dirPath),
          pythonMode: 'script',
          file: f,
          args: [],
          cwd: dirPath,
        });
      }
    }

    // 6. Subdirectory modules (e.g. multi-service Maven / Node apps like service-gateway, service-ingestor)
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name.startsWith('.') || isExcludedDir(ent.name, dirPath)) continue;

      const subPath = path.join(dirPath, ent.name);
      try {
        const subFiles = fs.readdirSync(subPath);
        const subSet = new Set(subFiles.map(f => f.toLowerCase()));

        if (subSet.has('pom.xml')) {
          const mvnCmd = mvnWrapper(subPath, dirPath);
          const mvSub = mavenRunArgs(subPath);
          configs.push({
            name: `${mvSub.label}: ${ent.name}`,
            type: 'maven',
            command: mvnCmd,
            goals: mvSub.args.join(' '),
            args: [],
            cwd: subPath,
          });
        } else if (subSet.has('build.gradle') || subSet.has('build.gradle.kts')) {
          const gr = gradleRunArgs(subPath);
          configs.push({
            name: `${gr.label}: ${ent.name}`,
            type: 'gradle',
            command: gradleWrapper(subPath, dirPath),
            gradleTasks: gr.args.join(' '),
            args: [],
            cwd: subPath,
          });
        } else if (subSet.has('package.json')) {
          configs.push({
            name: `npm run dev (${ent.name})`,
            type: 'npm',
            command: 'npm',
            packageManager: 'npm',
            npmScript: 'dev',
            args: [],
            cwd: subPath,
          });
        } else if (subSet.has('cargo.toml')) {
          configs.push({
            name: `cargo run (${ent.name})`,
            command: 'cargo',
            args: ['run'],
            cwd: subPath,
          });
        }
      } catch {}
    }
  } catch {}

  return configs;
}
