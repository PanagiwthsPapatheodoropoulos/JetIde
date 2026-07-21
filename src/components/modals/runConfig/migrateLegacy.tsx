import React from 'react';
import { RunConfig } from '../../../types/ide';
import { Code2, Terminal, FileCode, Box, Layers, Smartphone } from 'lucide-react';
import { JavaClassIcon, MavenIcon, DockerIcon, PythonFileIcon } from '../../icons/FileIcons';

export const IS_WIN = typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent);
export const INPUT = 'w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-white outline-none focus:border-jb-blue font-mono text-[12px]';
export const SHELLS = ['powershell.exe', 'pwsh', 'bash', 'sh', 'zsh', 'cmd.exe'];
export const uid = () => Math.random().toString(36).slice(2, 9);
export const splitTokens = (s: string): string[] => s.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
export const joinTokens = (a: string[]): string => a.map((x) => (/\s/.test(x) && !/["']/.test(x) ? `"${x}"` : x)).join(' ');

/**
 * Dynamically migrates legacy/raw command configurations (e.g. java -jar, raw mvn, gradlew, npm run, python -m)
 * into first-class typed configurations with dedicated options.
 */
export function migrateLegacyConfig(c: RunConfig, ws: string): RunConfig {
  void ws;
  if (!c || c.compound || c.type === 'android') return c;   // typed android configs must never be rewritten into plain gradle ones
  const clone: RunConfig = { ...c };
  const cmd = String(clone.command || '').trim();
  const rawArgs = Array.isArray(clone.args) ? clone.args : [];

  // 1. Legacy Java: command === 'java' or type === 'java' without javaMode
  if (cmd === 'java' || clone.type === 'java') {
    if (!clone.javaMode) {
      clone.type = 'java';
      const jarIdx = rawArgs.indexOf('-jar');
      if (jarIdx >= 0) {
        clone.javaMode = 'jar';
        clone.jarPath = clone.jarPath || rawArgs[jarIdx + 1] || '';
        const vmParts = rawArgs.slice(0, jarIdx);
        const progParts = rawArgs.slice(jarIdx + 2);
        if (vmParts.length && !clone.vmOptions) clone.vmOptions = vmParts.join(' ');
        if (progParts.length && !clone.programArgs) clone.programArgs = progParts.join(' ');
        clone.args = [];
      } else {
        clone.javaMode = 'class';
        const vmParts: string[] = [];
        const progParts: string[] = [];
        let foundClass = false;
        for (let i = 0; i < rawArgs.length; i++) {
          const a = rawArgs[i];
          if (!foundClass) {
            if (a === '-cp' || a === '-classpath') {
              if (rawArgs[i + 1] && !clone.classpath) clone.classpath = rawArgs[i + 1];
              i++;
            } else if (a.startsWith('-')) {
              vmParts.push(a);
            } else {
              clone.mainClass = clone.mainClass || a;
              foundClass = true;
            }
          } else {
            progParts.push(a);
          }
        }
        if (vmParts.length && !clone.vmOptions) clone.vmOptions = vmParts.join(' ');
        if (progParts.length && !clone.programArgs) clone.programArgs = progParts.join(' ');
        clone.args = [];
      }
    }
  }

  // 2. Legacy / Detected Maven: mvn or mvnw
  else if (/(^|[\\/])mvnw?(\.cmd)?$/i.test(cmd)) {
    if (clone.type !== 'maven') {
      clone.type = 'maven';
      const goals: string[] = [];
      const prog: string[] = [];
      for (let i = 0; i < rawArgs.length; i++) {
        const a = rawArgs[i];
        if (a === '-s' && rawArgs[i + 1]) { clone.settingsFile = clone.settingsFile || rawArgs[++i]; }
        else if (a === '-P' && rawArgs[i + 1]) { clone.profiles = clone.profiles || rawArgs[++i]; }
        else if (a.startsWith('-P')) { clone.profiles = clone.profiles || a.slice(2); }
        else if (a === '-T' && rawArgs[i + 1]) { clone.threads = clone.threads || rawArgs[++i]; }
        else if (a.startsWith('-T')) { clone.threads = clone.threads || a.slice(2); }
        else if (a === '-o') { clone.offline = true; }
        else if (a === '-DskipTests') { clone.skipTests = true; }
        else if (a === '-U') { clone.updateSnapshots = true; }
        else if (!a.startsWith('-')) { goals.push(a); }
        else { prog.push(a); }
      }
      if (goals.length && !clone.goals) clone.goals = goals.join(' ');
      if (prog.length && !clone.programArgs) clone.programArgs = prog.join(' ');
      clone.command = 'mvn';
      clone.args = [];
    }
  }

  // 3. Legacy / Detected Gradle: gradle or gradlew
  else if (/(^|[\\/])gradlew?(\.cmd)?$/i.test(cmd)) {
    if (clone.type !== 'gradle') {
      clone.type = 'gradle';
      const tasks: string[] = [];
      const prog: string[] = [];
      for (let i = 0; i < rawArgs.length; i++) {
        const a = rawArgs[i];
        if (a === '--offline') { clone.gradleOffline = true; }
        else if (a === '-t' || a === '--continuous') { clone.gradleContinuous = true; }
        else if (a === '--stacktrace') { clone.gradleStacktrace = true; }
        else if (a.startsWith('-Dorg.gradle.jvmargs=')) { clone.gradleVmOptions = clone.gradleVmOptions || a.slice(21); }
        else if (!a.startsWith('-')) { tasks.push(a); }
        else { prog.push(a); }
      }
      if (tasks.length && !clone.gradleTasks) clone.gradleTasks = tasks.join(' ');
      if (prog.length && !clone.programArgs) clone.programArgs = prog.join(' ');
      clone.command = 'gradle';
      clone.args = [];
    }
  }

  // 4. Legacy / Detected npm, pnpm, yarn, bun
  else if (['npm', 'pnpm', 'yarn', 'bun'].includes(cmd)) {
    if (clone.type !== 'npm') {
      clone.type = 'npm';
      clone.packageManager = cmd as any;
      let script = '';
      const prog: string[] = [];
      if (rawArgs[0] === 'run') {
        script = rawArgs[1] || '';
        prog.push(...rawArgs.slice(2).filter((x) => x !== '--'));
      } else if (rawArgs[0]) {
        script = rawArgs[0];
        prog.push(...rawArgs.slice(1).filter((x) => x !== '--'));
      }
      if (script && !clone.npmScript) clone.npmScript = script;
      if (prog.length && !clone.programArgs) clone.programArgs = prog.join(' ');
      clone.args = [];
    }
  }

  // 5. Legacy / Detected Python
  else if (/(^|[\\/])python(3)?(\.exe)?$/i.test(cmd)) {
    if (clone.type !== 'python' || (!clone.pythonMode)) {
      clone.type = 'python';
      const mIdx = rawArgs.indexOf('-m');
      if (mIdx >= 0) {
        clone.pythonMode = 'module';
        clone.module = clone.module || rawArgs[mIdx + 1] || '';
        clone.programArgs = clone.programArgs || rawArgs.slice(mIdx + 2).join(' ');
      } else {
        clone.pythonMode = 'script';
        const pyFile = rawArgs.find((a) => a.endsWith('.py') || !a.startsWith('-'));
        if (pyFile && !clone.file) clone.file = pyFile.replace(/^["']|["']$/g, '');
        const rest = rawArgs.filter((a) => a !== pyFile && a !== '-u');
        if (rest.length && !clone.programArgs) clone.programArgs = rest.join(' ');
      }
      clone.args = [];
    }
  }

  // 6. Legacy / Detected Docker
  else if (cmd === 'docker') {
    if (clone.type !== 'docker') {
      clone.type = 'docker';
      if (rawArgs[0] === 'compose') {
        clone.dockerMode = 'compose';
        const fIdx = rawArgs.indexOf('-f');
        if (fIdx >= 0) clone.composeFile = rawArgs[fIdx + 1];
        const upIdx = rawArgs.indexOf('up');
        if (upIdx >= 0) clone.composeServices = rawArgs.slice(upIdx + 1).filter((a) => !a.startsWith('-')).join(' ');
      } else {
        clone.dockerMode = 'image';
        clone.dockerImage = rawArgs.slice(-1)[0] || '';
      }
      clone.args = [];
    }
  }

  return clone;
}

export interface Template { id: string; name: string; icon: React.ReactNode; make: () => Partial<RunConfig> }

export const TEMPLATES: Template[] = [
  { id: 'compound', name: 'Compound', icon: <Layers className="w-3.5 h-3.5 text-jb-amber" />, make: () => ({ compound: [], compoundMode: 'parallel', command: '', args: [] }) },
  { id: 'application', name: 'Application', icon: <JavaClassIcon className="w-3.5 h-3.5" />, make: () => ({ type: 'java', javaMode: 'class', command: 'java', args: [], mainClass: '' }) },
  { id: 'jar', name: 'JAR Application', icon: <JavaClassIcon className="w-3.5 h-3.5" />, make: () => ({ type: 'java', javaMode: 'jar', command: 'java', args: [], jarPath: '' }) },
  { id: 'maven', name: 'Maven', icon: <MavenIcon className="w-3.5 h-3.5" />, make: () => ({ type: 'maven', command: 'mvn', args: [], goals: 'spring-boot:run' }) },
  { id: 'junit', name: 'JUnit (Maven)', icon: <Code2 className="w-3.5 h-3.5 text-jb-red" />, make: () => ({ type: 'maven', command: 'mvn', args: [], goals: 'test' }) },
  { id: 'gradle', name: 'Gradle', icon: <Box className="w-3.5 h-3.5 text-jb-green" />, make: () => ({ type: 'gradle', command: 'gradle', args: [], gradleTasks: 'bootRun' }) },
  { id: 'shell', name: 'Shell Script', icon: <Terminal className="w-3.5 h-3.5 text-jb-text" />, make: () => ({ type: 'shell', command: IS_WIN ? 'powershell.exe' : 'bash', args: [], shellMode: 'inline', interpreter: IS_WIN ? 'powershell.exe' : 'bash', scriptText: '' }) },
  { id: 'python', name: 'Python', icon: <PythonFileIcon className="w-3.5 h-3.5" />, make: () => ({ type: 'python', command: IS_WIN ? 'python' : 'python3', args: [], pythonMode: 'script', file: 'main.py' }) },
  { id: 'npm', name: 'npm', icon: <FileCode className="w-3.5 h-3.5 text-jb-red" />, make: () => ({ type: 'npm', command: 'npm', packageManager: 'npm', npmScript: 'dev', args: [] }) },
  { id: 'docker', name: 'Docker', icon: <DockerIcon className="w-3.5 h-3.5" />, make: () => ({ type: 'docker', command: 'docker', dockerMode: 'compose', composeFile: 'docker-compose.yml', composeServices: '', args: [] }) },
];

TEMPLATES.push(
  { id: 'android', name: 'Android App', icon: <Smartphone className="w-3.5 h-3.5 text-jb-green" />, make: () => ({ type: 'android', androidMode: 'native', androidVariant: 'Debug', command: '', args: [] }) },
  { id: 'flutter', name: 'Flutter', icon: <Smartphone className="w-3.5 h-3.5 text-jb-blue" />, make: () => ({ type: 'android', androidMode: 'flutter', command: '', args: [] }) },
  { id: 'reactnative', name: 'React Native (Android)', icon: <Smartphone className="w-3.5 h-3.5 text-jb-amber" />, make: () => ({ type: 'android', androidMode: 'reactnative', command: '', args: [] }) },
);

export const typeKey = (c: RunConfig): 'compound' | 'maven' | 'shell' | 'java' | 'python' | 'gradle' | 'npm' | 'docker' | 'android' | 'generic' => {
  if (c.compound) return 'compound';
  if (c.type === 'maven') return 'maven';
  if (c.type === 'shell') return 'shell';
  if (c.type === 'java') return 'java';
  if (c.type === 'python') return 'python';
  if (c.type === 'gradle') return 'gradle';
  if (c.type === 'npm') return 'npm';
  if (c.type === 'docker') return 'docker';
  if (c.type === 'android') return 'android';
  return 'generic';
};

export const iconFor = (c: RunConfig) => {
  switch (typeKey(c)) {
    case 'compound': return <Layers className="w-3.5 h-3.5 shrink-0 text-jb-amber" />;
    case 'maven': return <MavenIcon className="w-3.5 h-3.5 shrink-0" />;
    case 'shell': return <Terminal className="w-3.5 h-3.5 shrink-0 text-jb-text" />;
    case 'python': return <PythonFileIcon className="w-3.5 h-3.5 shrink-0" />;
    case 'gradle': return <Box className="w-3.5 h-3.5 shrink-0 text-jb-green" />;
    case 'npm': return <FileCode className="w-3.5 h-3.5 shrink-0 text-jb-red" />;
    case 'docker': return <DockerIcon className="w-3.5 h-3.5 shrink-0" />;
    case 'android': return <Smartphone className="w-3.5 h-3.5 shrink-0 text-jb-green" />;
    default: return <JavaClassIcon className="w-3.5 h-3.5 shrink-0" />;
  }
};
