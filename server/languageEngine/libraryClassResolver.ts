import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync, execFileSync, execFile } from 'child_process';
import { promisify } from 'util';
const execFileAsync = promisify(execFile);
import { resolveOnPathSync, collectJavaCandidates } from '../lspBootstrap/lspBootstrap';

export interface LibraryDefinitionResult {
  found: boolean;
  filePath?: string;
  line?: number;
  column?: number;
  isReadOnly?: boolean;
  isDecompiled?: boolean;
  sourceLabel?: string;
  banner?: string;
}


// Dynamic decompiled class finder for classes reconstructed from bytecode by JDT.LS or compiler
function findDecompiledClassFile(word: string, libDir: string): LibraryDefinitionResult | null {
  const decompiledDir = path.join(libDir, 'decompiled');
  if (!fs.existsSync(decompiledDir)) return null;

  function search(dir: string, depth = 0): string | null {
    if (depth > 6) return null;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          const res = search(full, depth + 1);
          if (res) return res;
        } else if (ent.isFile() && (ent.name === `${word}.java` || ent.name === `${word}.class.java`)) {
          return full;
        }
      }
    } catch {}
    return null;
  }

  const foundPath = search(decompiledDir);
  if (foundPath) {
    return {
      found: true,
      filePath: foundPath,
      line: 1,
      column: 1,
      isReadOnly: true,
      isDecompiled: true,
      sourceLabel: `Decompiled • ${word}.class`,
      banner: `Decompiled .class file • Source code reconstructed from bytecode`,
    };
  }
  return null;
}

// Locate installed JDK path and src.zip
let jdkInfoCache: { jdkDir: string; srcZip: string; jarBin: string; versionLabel: string } | null | undefined;

let jdkClassIndex: Map<string, string> | null = null;
let jdkClassAll: Map<string, string[]> | null = null;
const jdkRank = (entry: string): number =>
  /(^|\/)java\/lang\//.test(entry) ? 0 : /(^|\/)java\/util\//.test(entry) ? 1 :
  /(^|\/)java\/(io|nio|time|math|net)\//.test(entry) ? 2 : /(^|\/)javax?\//.test(entry) ? 3 : 4;

let jdkIndexFailedAt = 0;
let jdkIndexPromise: Promise<void> | null = null;

/** Builds the class index from the installed JDK's real src.zip (once). Awaitable, so callers never need a hardcoded fallback. */
function ensureJdkIndex(): Promise<void> {
  if (jdkClassIndex) return Promise.resolve();
  if (jdkIndexPromise) return jdkIndexPromise;
  const info = findJdkInfo();
  if (!info || Date.now() - jdkIndexFailedAt < 60_000) return Promise.resolve();
  jdkIndexPromise = new Promise<void>((resolve) => {
    execFile(info.jarBin, ['tf', info.srcZip], { windowsHide: true, timeout: 60000, maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => {
      jdkIndexPromise = null;
      if (err) { jdkIndexFailedAt = Date.now(); resolve(); return; }
      const idx = new Map<string, string>();
      const all = new Map<string, string[]>();
      for (const line of String(stdout).split(/\r?\n/)) {
        if (!line.endsWith('.java')) continue;
        const name = line.slice(line.lastIndexOf('/') + 1, -5);
        if (name === 'package-info' || name === 'module-info') continue;
        (all.get(name) ?? all.set(name, []).get(name)!).push(line);
        const prev = idx.get(name);
        if (!prev || jdkRank(line) < jdkRank(prev)) idx.set(name, line);
      }
      if (idx.size) { jdkClassIndex = idx; jdkClassAll = all; }
      resolve();
    });
  });
  return jdkIndexPromise;
}

function lookupJdkEntry(word: string): string | undefined {
  void ensureJdkIndex();
  return jdkClassIndex?.get(word);
}

let jdkInfoCheckedAt = 0;

export function resetJdkInfoCache(): void {
  jdkInfoCache = undefined;
  jdkClassIndex = null;
  jdkClassAll = null;
  jdkIndexFailedAt = 0;
  jdkInfoCheckedAt = 0;
}

/** Any installed JDK that ships lib/src.zip + bin/jar: Settings JDK, JAVA_HOME, PATH, then every install root. */
function findJdkInfo(): { jdkDir: string; srcZip: string; jarBin: string; versionLabel: string } | null {
  if (jdkInfoCache) return jdkInfoCache;
  if (jdkInfoCache === null && Date.now() - jdkInfoCheckedAt < 15_000) return null;   // negative result: re-probe every 15s
  jdkInfoCheckedAt = Date.now();

  const jarName = process.platform === 'win32' ? 'jar.exe' : 'jar';
  const homes = new Set<string>();
  for (const h of [process.env.JETIDE_JAVA_HOME, process.env.JAVA_HOME]) if (h) homes.add(h);
  for (const bin of collectJavaCandidates()) {
    try { homes.add(path.dirname(path.dirname(fs.realpathSync(bin)))); } catch {}
  }
  for (const dir of homes) {
    const srcZip = path.join(dir, 'lib', 'src.zip');
    const jarBin = path.join(dir, 'bin', jarName);
    if (!fs.existsSync(srcZip) || !fs.existsSync(jarBin)) continue;
    let versionLabel = path.basename(dir).toUpperCase();
    try {
      const m = fs.readFileSync(path.join(dir, 'release'), 'utf8').match(/JAVA_VERSION="?([\d._+-]+)/);
      if (m) versionLabel = `JDK ${m[1]}`;
    } catch {}
    return (jdkInfoCache = { jdkDir: dir, srcZip, jarBin, versionLabel });
  }
  jdkInfoCache = null;
  return null;
}

// Find Python standard library Lib directory
let pythonLibCache: string | null = null;

/** Asks the real interpreter where its stdlib is (works for venv/pyenv/conda/any OS). */
let pythonLibProbing = false;
let pythonLibProbedAt = 0;

/** Never blocks: the first call starts an async probe and returns null, later calls hit the cache. */
function findPythonLibDir(): string | null {
  if (pythonLibCache) return pythonLibCache;
  if (pythonLibProbing || Date.now() - pythonLibProbedAt < 30_000) return null;
  pythonLibProbing = true;
  pythonLibProbedAt = Date.now();
  const bins = [
    process.env.JETIDE_PYTHON_OVERRIDE,
    resolveOnPathSync(process.platform === 'win32' ? 'python' : 'python3'),
    resolveOnPathSync('python'),
  ].filter(Boolean) as string[];
  void (async () => {
    for (const bin of bins) {
      const out = await new Promise<string>((res) =>
        execFile(bin, ['-c', 'import sysconfig;print(sysconfig.get_paths()["stdlib"])'], { timeout: 5000, windowsHide: true },
          (e, so) => res(e ? '' : String(so).trim())));
      if (out && fs.existsSync(out)) { pythonLibCache = out; break; }
    }
    pythonLibProbing = false;
  })();
  return null;
}

const SAFE_ZIP_ENTRY = /^[\w./$-]+\.java$/;
const insideDir = (sub: string, parent: string): boolean => {
  const rel = path.relative(parent, path.resolve(parent, sub));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
};

export async function resolveLibraryClassDefinition(
  rawWord: string,
  currentFilePath: string,
  workspacePath: string
): Promise<LibraryDefinitionResult | null> {
  const word = rawWord.replace(/^@/, '');
  if (!word) return null;

  const ext = path.extname(currentFilePath).toLowerCase();

  // 1. JAVA: JDK Classes and dynamic decompiled libraries
  if (ext === '.java') {
    const libDir = path.join(workspacePath || os.tmpdir(), '.jetide', 'libraries');

    // A. Check if it's a known JDK class in src.zip
    await ensureJdkIndex();
    const entryInZip = lookupJdkEntry(word);
    if (entryInZip && SAFE_ZIP_ENTRY.test(entryInZip) && !entryInZip.includes('..')) {
      const targetSubPath = entryInZip.replace(/^(?:java|jdk)\.[\w.]+\//, '');
      const outDir = path.join(libDir, 'jdk');
      const finalFile = path.join(outDir, targetSubPath);
      if (!insideDir(finalFile, outDir)) return null;
      const jdkInfo = findJdkInfo();

      if (!fs.existsSync(finalFile)) {
        if (jdkInfo) {
          try {
            fs.mkdirSync(outDir, { recursive: true });
            await execFileAsync(jdkInfo.jarBin, ['xf', jdkInfo.srcZip, entryInZip], {
              cwd: outDir,
              windowsHide: true,
              timeout: 15000,
            });
            const extractedAt = path.join(outDir, entryInZip);
            if (fs.existsSync(extractedAt) && extractedAt !== finalFile) {
              fs.mkdirSync(path.dirname(finalFile), { recursive: true });
              fs.copyFileSync(extractedAt, finalFile);
            }
          } catch {}
        }
      }

      if (fs.existsSync(finalFile)) {
        const vLabel = jdkInfo ? jdkInfo.versionLabel : 'JDK';
        return {
          found: true,
          filePath: finalFile,
          line: 1,
          column: 1,
          isReadOnly: true,
          isDecompiled: false,
          sourceLabel: `${vLabel} / ${entryInZip}`,
          banner: `Java Standard Library (${vLabel}) • ${entryInZip}`,
        };
      }
    }

    // B. Check if class was dynamically decompiled into library cache (by JDT.LS)
    const decompiledResult = findDecompiledClassFile(word, libDir);
    if (decompiledResult) {
      return decompiledResult;
    }
  }

  // 2. PYTHON: Standard Library Modules (os, sys, json, pathlib, etc.)
  if (ext === '.py') {
    const pythonLib = findPythonLibDir();
    if (pythonLib) {
      const singlePy = path.join(pythonLib, `${word}.py`);
      if (fs.existsSync(singlePy)) {
        return {
          found: true,
          filePath: singlePy,
          line: 1,
          column: 1,
          isReadOnly: true,
          isDecompiled: false,
          sourceLabel: `Python Stdlib / ${word}.py`,
          banner: `Python Standard Library • ${singlePy}`,
        };
      }
      const pkgPy = path.join(pythonLib, word, '__init__.py');
      if (fs.existsSync(pkgPy)) {
        return {
          found: true,
          filePath: pkgPy,
          line: 1,
          column: 1,
          isReadOnly: true,
          isDecompiled: false,
          sourceLabel: `Python Stdlib / ${word}/__init__.py`,
          banner: `Python Standard Library • ${pkgPy}`,
        };
      }
    }
  }

  // 3. TYPESCRIPT / JAVASCRIPT: node_modules/@types
  if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
    const nodeModules = path.join(workspacePath, 'node_modules');
    if (fs.existsSync(nodeModules)) {
      const candidateDts: string[] = [
        path.join(nodeModules, '@types', 'node', `${word.toLowerCase()}.d.ts`),
        path.join(nodeModules, '@types', word.toLowerCase(), 'index.d.ts'),
      ];
      const reactDts = path.join(nodeModules, '@types', 'react', 'index.d.ts');
      try {
        const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (fs.existsSync(reactDts) && new RegExp(`(?:function|class|interface|type|const|namespace)\\s+${esc}(?![\\w$])`).test(fs.readFileSync(reactDts, 'utf-8'))) {
          candidateDts.push(reactDts);       // only if react really declares this symbol
        }
      } catch {}
      for (const dts of candidateDts) {
        if (fs.existsSync(dts)) {
          return {
            found: true,
            filePath: dts,
            line: 1,
            column: 1,
            isReadOnly: true,
            isDecompiled: false,
            sourceLabel: path.relative(workspacePath, dts).replace(/\\/g, '/'),
            banner: `Library Type Definition (Read-Only)`,
          };
        }
      }
    }
  }

  return null;
}

const jdkExtracting = new Set<string>();

/** Completion-path lookup: uses an already extracted JDK source, otherwise extracts in the background (no execFileSync). */
function peekJdkSource(word: string): LibraryDefinitionResult | null {
  const entry = lookupJdkEntry(word);
  const info = findJdkInfo();
  if (!entry || !info || !SAFE_ZIP_ENTRY.test(entry) || entry.includes('..')) return null;
  const outDir = path.join(os.tmpdir(), '.jetide', 'libraries', 'jdk');
  const finalFile = path.join(outDir, entry.replace(/^(?:java|jdk)\.[\w.]+\//, ''));
  if (!insideDir(finalFile, outDir)) return null;
  if (fs.existsSync(finalFile)) return { found: true, filePath: finalFile };
  if (!jdkExtracting.has(entry)) {
    jdkExtracting.add(entry);
    fs.mkdirSync(outDir, { recursive: true });
    execFile(info.jarBin, ['xf', info.srcZip, entry], { cwd: outDir, windowsHide: true, timeout: 15000 }, () => {
      try {
        const at = path.join(outDir, entry);
        if (fs.existsSync(at) && at !== finalFile) { fs.mkdirSync(path.dirname(finalFile), { recursive: true }); fs.copyFileSync(at, finalFile); }
      } catch {}
      jdkExtracting.delete(entry);
    });
  }
  return null;
}



/** True when `simpleName` is a top-level java.lang class of the INSTALLED JDK (needs no import). Read from its src.zip index. */
export function isJdkLangClass(simpleName: string): boolean {
  lookupJdkEntry(simpleName);                                   // starts building the index when missing
  return !!jdkClassAll?.get(simpleName)?.some((e) => /^(?:[\w.]+\/)?java\/lang\/[^/]+\.java$/.test(e));
}

/** Every public JDK class with this simple name, as fully qualified names (java.util.List, java.awt.List ...). */
export function jdkImportCandidates(simpleName: string): string[] {
  lookupJdkEntry(simpleName);                       // starts building the index when it is not there yet
  const entries = jdkClassAll?.get(simpleName);
  if (!entries) return [];
  const out: string[] = [];
  for (const e of entries) {
    const fqn = e.replace(/^[\w.]+\//, '').replace(/\.java$/, '').replace(/\//g, '.');
    const pkg = fqn.slice(0, fqn.lastIndexOf('.'));
    if (!/^javax?\./.test(fqn) || /(^|\.)internal(\.|$)/.test(pkg) || pkg === 'java.lang') continue;   // java.lang needs no import
    out.push(fqn);
  }
  return out.sort((a, b) => jdkRank(a.replace(/\./g, '/')) - jdkRank(b.replace(/\./g, '/')));
}

/** Real declaration + first Javadoc paragraph of a JDK type, read from the installed JDK's src.zip. */
export function jdkTypeSummary(typeName: string): { signature: string; doc: string; pkg: string } | null {
  try {
    const def = peekJdkSource(typeName);
    if (!def?.found || !def.filePath) return null;
    const src = fs.readFileSync(def.filePath, 'utf8');
    const pkg = (src.match(/^\s*package\s+([\w.]+)\s*;/m) || [])[1] || '';
    const dm = new RegExp(`^((?:(?:public|abstract|final|sealed|non-sealed|strictfp)\\s+)*(?:class|interface|enum|record|@interface)\\s+${typeName}\\b[^{;]*)`, 'm').exec(src);
    if (!dm) return null;
    const before = src.slice(0, dm.index);
    const start = before.lastIndexOf('/**');
    const end = before.lastIndexOf('*/');
    let doc = '';
    if (start >= 0 && end > start) {
      doc = before.slice(start + 3, end).split('\n').map((l) => l.replace(/^\s*\*\s?/, '')).join('\n')
        .replace(/\{@(?:code|link|linkplain|literal|value)\s+([^}]*)\}/g, '`$1`').replace(/<[^>]+>/g, '')
        .split(/\n\s*\n|\n@\w+/)[0].trim();
    }
    return { signature: dm[1].replace(/\s+/g, ' ').trim(), doc, pkg };
  } catch { return null; }
}