import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { resolveOnPathSync } from '../lspBootstrap/lspBootstrap';

export interface CppBuildStep { cmd: string; args: string[]; cwd: string }
export interface CppBuildPlan { steps: CppBuildStep[]; exe: string; cwd: string; label: string }

const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';
const CXX_SRC = /\.(cc|cpp|cxx|c\+\+)$/i;
const C_SRC = /\.c$/i;
const key = (p: string) => (IS_WIN ? path.resolve(p).toLowerCase() : path.resolve(p));
const inside = (parent: string, child: string) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};
const shortHash = (s: string) => createHash('sha1').update(key(s)).digest('hex').slice(0, 10);

function which(names: string[]): string | null {
  for (const n of names) { try { const p = resolveOnPathSync(n); if (p) return p; } catch {} }
  return null;
}

/** Topmost CMakeLists.txt inside the workspace (the project root); without a workspace, the nearest one. */
function findCMakeRoot(startDir: string, workspace?: string): string | null {
  const limit = workspace && inside(workspace, startDir) ? workspace : undefined;
  let found: string | null = null;
  for (let d = path.resolve(startDir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'CMakeLists.txt'))) found = d;
    if (limit && key(d) === key(limit)) break;
    if (!limit && found) break;
    if (path.dirname(d) === d) break;
  }
  return found;
}

function cmakeExecutables(root: string): Array<{ name: string; sources: string[] }> {
  const out: Array<{ name: string; sources: string[] }> = [];
  const queue = [root];
  for (let budget = 100; queue.length && budget > 0; budget--) {
    const dir = queue.shift()!;
    let text: string;
    try { text = fs.readFileSync(path.join(dir, 'CMakeLists.txt'), 'utf8'); } catch { continue; }
    text = text.replace(/#.*$/gm, '');
    const project = /\bproject\s*\(\s*([\w.-]+)/i.exec(text)?.[1] ?? '';
    for (const m of text.matchAll(/\badd_executable\s*\(\s*([^\s)]+)([^)]*)\)/gi)) {
      if (/\b(IMPORTED|ALIAS)\b/.test(m[2])) continue;
      const name = m[1].replace(/\$\{PROJECT_NAME\}/g, project);
      if (!name || /[${}]/.test(name)) continue;               // cannot be resolved statically
      const sources = m[2].split(/\s+/).map((s) => s.replace(/^"|"$/g, ''))
        .filter((s) => CXX_SRC.test(s) || C_SRC.test(s)).map((s) => path.resolve(dir, s));
      out.push({ name, sources });
    }
    for (const m of text.matchAll(/\badd_subdirectory\s*\(\s*"?([^\s)"]+)/gi)) {
      const sub = path.resolve(dir, m[1]);
      if (inside(root, sub) && fs.existsSync(path.join(sub, 'CMakeLists.txt'))) queue.push(sub);
    }
  }
  return out;
}

function pickTarget(root: string, file: string): { name: string } | null {
  const exes = cmakeExecutables(root);
  return exes.find((e) => e.sources.some((s) => key(s) === key(file))) ?? (exes.length === 1 ? exes[0] : null);
}

/** Transitive closure of `#include "x.h"` -> x.cpp / x.c next to the header (same language family as the main file). */
function gatherLocalSources(file: string): string[] {
  const isC = C_SRC.test(file);
  const exts = isC ? ['.c'] : ['.cpp', '.cc', '.cxx', '.c++'];
  const seen = new Set<string>([key(file)]);
  const queue = [path.resolve(file)];
  const out: string[] = [];
  while (queue.length && seen.size < 64) {
    const f = queue.shift()!;
    let text = '';
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/^\s*#\s*include\s*"([^"]+)"/gm)) {
      const hdr = path.resolve(path.dirname(f), m[1]);
      const stem = hdr.replace(/\.[^./\\]+$/, '');
      for (const e of exts) {
        const cand = stem + e;
        if (!seen.has(key(cand)) && fs.existsSync(cand)) { seen.add(key(cand)); out.push(cand); queue.push(cand); }
      }
      if (!seen.has(key(hdr)) && fs.existsSync(hdr)) { seen.add(key(hdr)); queue.push(hdr); }   // follow the header's own includes
    }
  }
  return out;
}

function includeDirs(sources: string[]): string[] {
  const out = new Set<string>();
  for (const s of sources) {
    const d = path.dirname(s);
    out.add(d);
    for (const c of [path.join(d, 'include'), path.join(d, '..', 'include')]) if (fs.existsSync(c)) out.add(path.resolve(c));
  }
  return [...out];
}

export interface CppToolchain { cmake?: string; cc?: string; cxx?: string }
/** A configured path wins when it exists; a bare command name is looked up on PATH; otherwise auto-detect. */
const pick = (custom: string | undefined, names: string[]) =>
  custom?.trim() ? (fs.existsSync(custom.trim()) ? custom.trim() : which([custom.trim(), ...names])) : which(names);

export function planCppBuild(file: string, workspace: string | undefined, debug: boolean, tc: CppToolchain = {}): CppBuildPlan | { error: string } {
  const abs = path.resolve(file);
  const dir = path.dirname(abs);
  const base = path.basename(abs).replace(/\.[^.]+$/, '');

  const cmakeRoot = findCMakeRoot(dir, workspace);
  const target = cmakeRoot ? pickTarget(cmakeRoot, abs) : null;
  if (cmakeRoot && target) {
    const cmake = pick(tc.cmake, ['cmake']);
    if (!cmake) return { error: 'This file belongs to a CMake project but cmake was not found on PATH (Settings > SDKs & Toolchains > CMake).' };
    const buildDir = path.join(os.homedir(), '.jetide', 'cmake-build', shortHash(cmakeRoot));
    const outDir = path.join(buildDir, 'bin');
    fs.mkdirSync(buildDir, { recursive: true });
    return {
      label: `CMake: ${target.name}`,
      cwd: cmakeRoot,
      exe: path.join(outDir, target.name + EXE),
      steps: [
        { cmd: cmake, cwd: cmakeRoot, args: ['-S', cmakeRoot, '-B', buildDir, '-DCMAKE_BUILD_TYPE=Debug',
          `-DCMAKE_RUNTIME_OUTPUT_DIRECTORY=${outDir}`, `-DCMAKE_RUNTIME_OUTPUT_DIRECTORY_DEBUG=${outDir}`] },
        { cmd: cmake, cwd: cmakeRoot, args: ['--build', buildDir, '--config', 'Debug', '--target', target.name, '--parallel'] },
      ],
    };
  }

  const isC = C_SRC.test(abs);
  const compiler = pick(isC ? tc.cc : tc.cxx, isC ? ['gcc', 'clang', 'cc'] : ['g++', 'clang++', 'c++']);
  if (!compiler) return { error: `No ${isC ? 'C' : 'C++'} compiler found on PATH. Install one or set it in Settings > SDKs & Toolchains.` };
  const sources = [abs, ...gatherLocalSources(abs)];
  const outDir = path.join(os.homedir(), '.jetide', 'run', 'c');
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const exe = path.join(outDir, `${base}-${shortHash(abs)}${EXE}`);      // two projects with a main.cpp never clash
  return {
    label: `C/C++: ${path.basename(abs)}`,
    cwd: dir,
    exe,
    steps: [{
      cmd: compiler, cwd: dir,
      args: [...(debug ? ['-g', '-O0'] : []), ...sources, ...includeDirs(sources).map((d) => `-I${d}`), '-o', exe, ...(isC && !IS_WIN ? ['-lm'] : [])],
    }],
  };
}
