import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveOnPathAsync } from '../lspBootstrap/lspBootstrap';
import { resolveSpawn } from '../platform/spawnUtil';
import { isExcludedDir } from '../fs/excludes';

const SRC = /\.(c|cc|cpp|cxx|c\+\+|h|hh|hpp|hxx)$/i;
const exists = (p: string) => fs.promises.access(p).then(() => true, () => false);
const IS_WIN = process.platform === 'win32';

async function scan(ws: string): Promise<{ files: string[]; ownDb: boolean }> {
  const files: string[] = [];
  let ownDb = false;
  const queue: Array<[string, number]> = [[ws, 0]];
  let budget = 4000;
  while (queue.length && budget > 0) {
    const [dir, depth] = queue.shift()!;
    let ents: fs.Dirent[];
    try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    budget -= ents.length;
    if (await exists(path.join(dir, 'build', 'compile_commands.json'))) ownDb = true;
    for (const e of ents) {
      if (e.isFile()) {
        if (e.name === 'compile_commands.json' || e.name === 'compile_flags.txt') ownDb = true;
        else if (SRC.test(e.name) && files.length < 3000) files.push(path.join(dir, e.name));
      } else if (e.isDirectory() && depth < 6 && !e.name.startsWith('.') && !isExcludedDir(e.name)) queue.push([path.join(dir, e.name), depth + 1]);
    }
  }
  return { files, ownDb };
}

const includeCache = new Map<string, { t: number; dirs: string[] }>();
/** Asks the REAL compiler where its standard headers live ("#include <...> search starts here:"). */
async function systemIncludes(compiler: string, lang: 'c' | 'c++'): Promise<string[]> {
  const key = `${compiler}|${lang}`;
  const hit = includeCache.get(key);
  if (hit && Date.now() - hit.t < 600_000) return hit.dirs;
  const text = await new Promise<string>((resolve) => {
    let err = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const sp = resolveSpawn(compiler, ['-E', '-x', lang, '-v', '-o', IS_WIN ? 'NUL' : '/dev/null', '-']);
      const c = spawn(sp.file, sp.args, { windowsHide: true, windowsVerbatimArguments: sp.verbatim });
      timer = setTimeout(() => { try { c.kill(); } catch {} resolve(err); }, 8000);
      c.stderr.setEncoding('utf8');
      c.stderr.on('data', (d: string) => { if (err.length < 200_000) err += d; });
      c.stdin.on('error', () => {});
      c.on('error', () => { if (timer) clearTimeout(timer); resolve(''); });
      c.on('close', () => { if (timer) clearTimeout(timer); resolve(err); });
      c.stdin.end('');
    } catch { resolve(''); }
  });
  const m = /#include <\.\.\.> search starts here:\r?\n([\s\S]*?)End of search list\./.exec(text);
  const cand = (m?.[1] ?? '').split(/\r?\n/).map((l) => l.trim().replace(/ \(framework directory\)$/, '')).filter(Boolean);
  const dirs = (await Promise.all(cand.map(async (d) => ((await exists(d)) ? d : '')))).filter(Boolean);
  includeCache.set(key, { t: Date.now(), dirs });
  return dirs;
}

async function firstOnPath(names: string[]): Promise<string> {
  for (const n of names) { const p = await resolveOnPathAsync(n); if (p) return p; }
  return '';
}

/**
 * Raw C/C++ folder without compile_commands.json: clangd would not find <stdio.h> & co.
 * Generates a managed compile database (outside the project) with the system include dirs of the compiler found on PATH.
 * Returns the directory for --compile-commands-dir, or null when the project has its own database / no compiler exists.
 */
export async function ensureClangdFallback(ws: string): Promise<string | null> {
  try {
    const { files, ownDb } = await scan(ws);
    if (ownDb || !files.length) return null;
    const cxx = await firstOnPath(['g++', 'clang++', 'c++']);
    const cc = await firstOnPath(['gcc', 'clang', 'cc']);
    if (!cxx && !cc) return null;
    const cxxDirs = cxx ? await systemIncludes(cxx, 'c++') : [];
    const cDirs = cc ? await systemIncludes(cc, 'c') : cxxDirs;
    const hasCxx = files.some((f) => /\.(cc|cpp|cxx|c\+\+)$/i.test(f));
    const entries = files.map((f) => {
      const isC = /\.c$/i.test(f) || (!hasCxx && /\.h$/i.test(f));
      const tool = isC ? (cc || cxx) : (cxx || cc);
      const dirs = isC ? cDirs : cxxDirs;
      const header = /\.(h|hh|hpp|hxx)$/i.test(f);
      const args = [
        tool, ...(header ? [isC ? '-xc-header' : '-xc++-header'] : []), ...(isC ? [] : ['-std=c++17']),
        ...dirs.flatMap((d) => ['-isystem', d]), `-I${ws}`, `-I${path.join(ws, 'include')}`, `-I${path.dirname(f)}`, f,
      ];
      return { directory: ws, file: f, arguments: args };
    });
    const dir = path.join(os.homedir(), '.jetide', 'clangd-fallback', crypto.createHash('sha1').update(path.resolve(ws).toLowerCase()).digest('hex').slice(0, 12));
    await fs.promises.mkdir(dir, { recursive: true });
    const file = path.join(dir, 'compile_commands.json');
    const json = JSON.stringify(entries);
    const same = (await fs.promises.readFile(file, 'utf8').catch(() => null)) === json;
    if (!same) {
      const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      await fs.promises.writeFile(tmp, json);
      try { await fs.promises.rename(tmp, file); }
      catch {                                          // Windows: destination open in clangd (EPERM/EBUSY)
        try { await fs.promises.copyFile(tmp, file); } catch { /* keep the previous database */ }
        finally { await fs.promises.rm(tmp, { force: true }); }
      }
    }
    return dir;
  } catch { return null; }
}
