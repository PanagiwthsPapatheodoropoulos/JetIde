import * as fs from 'fs';
import * as path from 'path';
import { cppToolchain } from '../../core/state';
import { planCppBuild } from '../../projects/cppBuild';
import { pythonCommand, mvnWrapper, mavenRunArgs, gradleWrapper, gradleRunArgs, runTmpDir } from './configResolution';

const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';

function findUpFile(start: string, name: string): string | null {
  for (let d = start; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, name))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/** A file with relative imports (`from . import x`) only works as `python -m pkg.mod` from the package root. */
function pythonModuleFor(file: string): { name: string; root: string } | null {
  try {
    if (!/^\s*from\s+\.+[\w.]*\s+import\b/m.test(fs.readFileSync(file, 'utf8'))) return null;
  } catch { return null; }
  let dir = path.dirname(file);
  if (!fs.existsSync(path.join(dir, '__init__.py'))) return null;
  const base = path.basename(file, '.py');
  const parts = base === '__main__' ? [] : [base];
  while (fs.existsSync(path.join(dir, '__init__.py'))) {
    parts.unshift(path.basename(dir));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return { name: parts.join('.'), root: dir };
}

/** src/bin/x.rs -> --bin x, examples/x.rs -> --example x, [[bin]] entries from Cargo.toml, src/main.rs next to src/bin -> --bin <package>. */
function cargoRunArgs(root: string, file: string): string[] {
  const rel = path.relative(root, file).replace(/\\/g, '/');
  let m = /^src\/bin\/([^/]+)\.rs$/.exec(rel) || /^src\/bin\/([^/]+)\/main\.rs$/.exec(rel);
  if (m) return ['run', '--bin', m[1]];
  m = /^examples\/([^/]+)\.rs$/.exec(rel) || /^examples\/([^/]+)\/main\.rs$/.exec(rel);
  if (m) return ['run', '--example', m[1]];
  try {
    const toml = fs.readFileSync(path.join(root, 'Cargo.toml'), 'utf8');
    for (const block of toml.split(/^\[\[bin\]\]/m).slice(1)) {
      const body = block.split(/^\[/m)[0];
      const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(body)?.[1];
      const p = /^\s*path\s*=\s*"([^"]+)"/m.exec(body)?.[1];
      if (name && p && p.replace(/^\.\//, '') === rel) return ['run', '--bin', name];
    }
    if (rel === 'src/main.rs' && fs.existsSync(path.join(root, 'src', 'bin'))) {
      const pkg = /\[package\][\s\S]*?^\s*name\s*=\s*"([^"]+)"/m.exec(toml)?.[1];
      if (pkg) return ['run', '--bin', pkg];
    }
  } catch {}
  return ['run'];
}

/** Files of one Go package share declarations: run the package, or this file plus its helper files (never other mains). */
function goRunTarget(file: string): string[] {
  const dir = path.dirname(file);
  try {
    const mains = fs.readdirSync(dir).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')).map((f) => path.join(dir, f))
      .map((f) => {
        let t = '';
        try { t = fs.readFileSync(f, 'utf8'); } catch {}
        const isMain = /^\s*package\s+main\b/m.test(t) && !/^\/\/\s*(?:go:build|\+build)\s+ignore\b/m.test(t);
        return { f, isMain, hasMain: isMain && /^func\s+main\s*\(/m.test(t) };
      }).filter((x) => x.isMain);
    if (findUpFile(dir, 'go.mod') && mains.filter((x) => x.hasMain).length <= 1) return ['.'];
    const self = path.resolve(file);
    return [self, ...mains.filter((x) => !x.hasMain && path.resolve(x.f) !== self).map((x) => x.f)];
  } catch { return [file]; }
}

export function detectRunnerConfig(filePath: string, cwd?: string): { command: string; args: string[]; name: string; cwd: string } {
  const ext = path.extname(filePath).toLowerCase();
  const dir = path.dirname(filePath);
  const fileName = path.basename(filePath);
  const baseName = path.basename(filePath, ext);
  const effectiveCwd = cwd || dir;

  // Python
  if (ext === '.py') {
    const mod = pythonModuleFor(filePath);
    if (mod) {
      return { command: pythonCommand(effectiveCwd), args: ['-u', '-m', mod.name], name: `Python: ${mod.name}`, cwd: mod.root };
    }
    return {
      command: pythonCommand(effectiveCwd),
      args: ['-u', filePath],
      name: `Python: ${fileName}`,
      cwd: effectiveCwd
    };
  }

  // Java / Maven / Spring Boot
  if (ext === '.java') {
    let parent = dir;
    let mavenRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'pom.xml'))) {
        mavenRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }

    if (mavenRoot) {
      const mvnCmd = mvnWrapper(mavenRoot);
      const mv = mavenRunArgs(mavenRoot);
      let mvArgs = mv.args;
      if (mv.label === 'Maven') {   // plain Maven (no Spring/Quarkus/exec plugin): run THIS file's main class
        try {
          const src = fs.readFileSync(filePath, 'utf-8');
          const pk = (src.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1];
          if (/static\s+void\s+main\s*\(/.test(src)) mvArgs = ['compile', 'exec:java', `-Dexec.mainClass=${pk ? pk + '.' : ''}${baseName}`];
        } catch {}
      }
      return {
        command: mvnCmd,
        args: mvArgs,
        name: `${mv.label} (${path.basename(mavenRoot)})`,
        cwd: mavenRoot
      };
    }

    for (let g = dir; g && g !== path.dirname(g); g = path.dirname(g)) {
      if (fs.existsSync(path.join(g, 'build.gradle')) || fs.existsSync(path.join(g, 'build.gradle.kts'))) {
        const gr = gradleRunArgs(g);
        return { command: gradleWrapper(g), args: gr.args, name: `${gr.label} (${path.basename(g)})`, cwd: g };
      }
    }
    let pkg = '';
    try { pkg = (fs.readFileSync(filePath, 'utf-8').match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1] || ''; } catch {}
    const srcRoot = pkg ? path.resolve(dir, ...pkg.split('.').map(() => '..')) : dir;
    const outDir = runTmpDir('java');
    return {
      command: 'javac',
      args: ['-d', outDir, '-sourcepath', srcRoot, filePath, '&&', 'java', '-cp', outDir, pkg ? `${pkg}.${baseName}` : baseName],
      name: `Java: ${baseName}`,
      cwd: srcRoot
    };
  }

  // Rust
  if (ext === '.rs') {
    let parent = dir;
    let cargoRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'Cargo.toml'))) {
        cargoRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }
    if (cargoRoot) {
      const runArgs = cargoRunArgs(cargoRoot, filePath);
      return {
        command: 'cargo',
        args: runArgs,
        name: `Cargo: ${path.basename(cargoRoot)}${runArgs[1] ? ` (${runArgs[2]})` : ''}`,
        cwd: cargoRoot
      };
    }
    return {
      command: 'rustc',
      args: [filePath, '-o', path.join(runTmpDir('rust'), baseName + EXE_SUFFIX), '&&', path.join(runTmpDir('rust'), baseName + EXE_SUFFIX)],
      name: `Rust: ${baseName}`,
      cwd: dir
    };
  }

  // Go
  if (ext === '.go') {
    return {
      command: 'go',
      args: ['run', ...goRunTarget(filePath)],
      name: `Go: ${fileName}`,
      cwd: dir
    };
  }

  // C# / .NET
  if (ext === '.cs') {
    return {
      command: 'dotnet',
      args: ['run'],
      name: `.NET: ${baseName}`,
      cwd: dir
    };
  }

  // TypeScript / JavaScript
  if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
    let parent = dir;
    let pkgRoot: string | null = null;
    while (parent && parent !== path.dirname(parent)) {
      if (fs.existsSync(path.join(parent, 'package.json'))) {
        pkgRoot = parent;
        break;
      }
      parent = path.dirname(parent);
    }
    if (pkgRoot) {
      try {
        const pkg = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf-8'));
        if (pkg.scripts && pkg.scripts.dev) {
          return {
            command: 'npm',
            args: ['run', 'dev'],
            name: `npm dev (${pkg.name || path.basename(pkgRoot)})`,
            cwd: pkgRoot
          };
        }
      } catch {}
    }
    return {
      command: 'npx',
      args: ['tsx', filePath],
      name: `Node/TS: ${fileName}`,
      cwd: dir
    };
  }

  // C / C++
  if (['.c', '.cpp', '.cc', '.cxx'].includes(ext)) {
    const plan = planCppBuild(filePath, cwd, false, cppToolchain());
    if ('error' in plan) {
      return { command: 'echo', args: [plan.error.replace(/["']/g, '')], name: `C/C++: ${fileName}`, cwd: dir };
    }
    const [first, ...rest] = plan.steps;
    const args = [...first.args];
    for (const s of rest) args.push('&&', s.cmd, ...s.args);
    args.push('&&', plan.exe);
    return { command: first.cmd, args, name: plan.label, cwd: plan.cwd };
  }

  // If XML / POM / Config in a project, run the project toolchain instead of node!
  if (['.xml', '.json', '.yaml', '.yml', '.md', '.txt', '.properties'].includes(ext)) {
    // Check if Maven project
    let cur = dir;
    while (cur && cur !== path.dirname(cur)) {
      if (fs.existsSync(path.join(cur, 'pom.xml'))) {
        const mvn = mvnWrapper(cur);
        const mv2 = mavenRunArgs(cur);
        return {
          command: mvn,
          args: mv2.args,
          name: `${mv2.label} (${path.basename(cur)})`,
          cwd: cur
        };
      }
      if (fs.existsSync(path.join(cur, 'package.json'))) {
        return {
          command: 'npm',
          args: ['run', 'dev'],
          name: `npm dev (${path.basename(cur)})`,
          cwd: cur
        };
      }
      cur = path.dirname(cur);
    }

    return {
      command: 'echo',
      args: [`File ${fileName} is a configuration/data file. To run this project, select a code file or launch your project service.`],
      name: `Info: ${fileName}`,
      cwd: dir
    };
  }

  // Script interpreters
  const scriptInterpreters: Record<string, { cmd: string; args?: string[] }> = {
    '.sh': { cmd: 'bash' },
    '.bash': { cmd: 'bash' },
    '.zsh': { cmd: 'zsh' },
    '.rb': { cmd: 'ruby' },
    '.php': { cmd: 'php' },
    '.lua': { cmd: 'lua' },
    '.pl': { cmd: 'perl' },
    '.pm': { cmd: 'perl' },
    '.r': { cmd: 'Rscript' },
    '.kts': { cmd: 'kotlinc', args: ['-script'] },
    '.swift': { cmd: 'swift' },
    '.dart': { cmd: 'dart', args: ['run'] },
    '.ps1': { cmd: process.platform === 'win32' ? 'powershell' : 'pwsh', args: ['-ExecutionPolicy', 'Bypass', '-File'] },
    '.bat': { cmd: 'cmd.exe', args: ['/c'] },
    '.cmd': { cmd: 'cmd.exe', args: ['/c'] },
  };
  if (scriptInterpreters[ext]) {
    const inter = scriptInterpreters[ext];
    return {
      command: inter.cmd,
      args: [...(inter.args || []), filePath],
      name: `${inter.cmd}: ${fileName}`,
      cwd: effectiveCwd
    };
  }

  // Default fallback
  return {
    command: 'node',
    args: [filePath],
    name: `Run: ${fileName}`,
    cwd: dir
  };
}
