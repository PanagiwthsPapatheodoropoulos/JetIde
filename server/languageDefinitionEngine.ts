import { execFile, spawn } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveLibraryClassDefinition, jdkTypeSummary } from './libraryClassResolver';
import { resolveDesktopDir } from './platform';
import { SCAN_SKIP } from './ignore';
import { isBinaryExt, isExcludedDir, userExcludeNames, isUserExcludedPath } from './excludes';
import { regexIsSafe } from './safeRegex';
import { BoundedMap } from './boundedMap';
import { contentEpoch, structureEpoch } from './fsEpoch';

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const FILE_BUDGET_MS = 400;     // per file, JS fallback only
const MAX_LINE = 10_000;        // a bounded line bounds the backtracking too
export interface SymbolDefinition {
  name: string;
  kind: 'class' | 'interface' | 'component' | 'function' | 'method' | 'variable' | 'type' | 'annotation';
  filePath: string;
  line: number;
  column: number;
  signature: string;
  doc: string;
}

interface WorkspaceIndex {
  epoch: number;
  timestamp: number;
  symbols: Map<string, SymbolDefinition[]>;
  files: string[];
}

const workspaceCache = new Map<string, WorkspaceIndex>();

// Extract preceding documentation comments (Javadoc, docstrings, or // comments)
function extractPrecedingDoc(lines: string[], targetLineIdx: number): string {
  const docLines: string[] = [];
  let idx = targetLineIdx - 1;

  while (idx >= 0) {
    const l = lines[idx].trim();
    if (!l) {
      idx--;
      continue;
    }
    if (l.endsWith('*/') || l.startsWith('*') || l.startsWith('/**') || l.startsWith('/*') || l.startsWith('///') || l.startsWith('//') || l.startsWith('#')) {
      const clean = l.replace(/^\/\*\*?/, '').replace(/\*\/$/, '').replace(/^\*\s?/, '').replace(/^\/\/\/?\s?/, '').replace(/^#\s?/, '');
      docLines.unshift(clean);
      idx--;
    } else {
      break;
    }
  }

  return docLines.join('\n').trim();
}

// Universal workspace scanner across all major languages
const indexRefreshing = new Set<string>();
const fileSymCache = new BoundedMap<string, { mtimeMs: number; size: number; syms: SymbolDefinition[] }>(15000);

function isBroadDir(p: string): boolean {
  const n = path.resolve(p).toLowerCase();
  return n === os.homedir().toLowerCase() || n === resolveDesktopDir().toLowerCase() || n === path.parse(n).root.toLowerCase();
}

/** Unchanged files are only stat()ed, never re-read or re-parsed. */
function parseFileSymbolsCached(filePath: string, ext: string, addSymbol: (sym: SymbolDefinition) => void) {
  let st: fs.Stats;
  try { st = fs.statSync(filePath); } catch { fileSymCache.delete(filePath); return; }
  if (st.size > 1_000_000) return;                       // generated / minified
  let entry = fileSymCache.get(filePath);
  if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
    const syms: SymbolDefinition[] = [];
    parseFileSymbols(filePath, ext, (s) => syms.push(s));
    entry = { mtimeMs: st.mtimeMs, size: st.size, syms };
    fileSymCache.set(filePath, entry);
  }
  for (const s of entry.syms) addSymbol(s);
}

const indexBuilding = new Set<string>();

export function indexWorkspaceSymbols(workspacePath: string): WorkspaceIndex {
  const empty: WorkspaceIndex = { epoch: -1, timestamp: 0, symbols: new Map(), files: [] };
  if (!workspacePath || !fs.existsSync(workspacePath) || isBroadDir(workspacePath)) return empty;
  const cached = workspaceCache.get(workspacePath);
  const age = cached ? Date.now() - cached.timestamp : Infinity;
  const stale = !cached || (cached.epoch !== contentEpoch() && age >= 3000) || age >= 300_000;
  if (stale && !indexBuilding.has(workspacePath)) {
    indexBuilding.add(workspacePath);
    void buildWorkspaceIndexAsync(workspacePath).catch(() => {}).finally(() => indexBuilding.delete(workspacePath));
  }
  return cached ?? empty;                      // never blocks the request
}

async function buildWorkspaceIndexAsync(workspacePath: string): Promise<void> {
  const epoch = contentEpoch();
  const symbols = new Map<string, SymbolDefinition[]>();
  const files: string[] = [];
  const addSymbol = (sym: SymbolDefinition) => {
    const list = symbols.get(sym.name) || [];
    list.push(sym);
    symbols.set(sym.name, list);
  };
  let n = 0;
  for (const fullPath of await listFilesAsync(workspacePath)) {
    files.push(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    if (['.ts', '.tsx', '.js', '.jsx', '.java', '.py', '.rs', '.go', '.cs'].includes(ext)) parseFileSymbolsCached(fullPath, ext, addSymbol);
    if ((++n & 31) === 0) await new Promise((r) => setImmediate(r));
  }
  workspaceCache.set(workspacePath, { epoch, timestamp: Date.now(), symbols, files });
}

function parseFileSymbols(filePath: string, ext: string, addSymbol: (sym: SymbolDefinition) => void) {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

      // 1. TypeScript / JavaScript / TSX / JSX
      if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
        // React component: export const MyComponent: React.FC...
        const compMatch = line.match(/(?:export\s+)?const\s+([A-Za-z0-9_]+)\s*:\s*(?:React\.)?(?:FC|FunctionComponent)/);
        if (compMatch) {
          const name = compMatch[1];
          addSymbol({
            name,
            kind: 'component',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `(component) ${name}: React.FC`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }

        // Functions: export function myFunc(...) or function myFunc(...)
        const fnMatch = line.match(/(?:export\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)/);
        if (fnMatch) {
          const name = fnMatch[1];
          addSymbol({
            name,
            kind: 'function',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `function ${name}(${fnMatch[2]})`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }

        // Interfaces and Types
        const ifaceMatch = line.match(/(?:export\s+)?(interface|type)\s+([A-Za-z0-9_]+)/);
        if (ifaceMatch) {
          const kind = ifaceMatch[1] as 'interface' | 'type';
          const name = ifaceMatch[2];
          addSymbol({
            name,
            kind: kind === 'interface' ? 'interface' : 'type',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `${kind} ${name}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }

        // Classes
        const classMatch = line.match(/(?:export\s+)?class\s+([A-Za-z0-9_]+)/);
        if (classMatch) {
          const name = classMatch[1];
          addSymbol({
            name,
            kind: 'class',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `class ${name}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
      }

      // 2. Java
      if (ext === '.java') {
        // Class, interface, record, enum
        const classMatch = line.match(/(?:public|protected|private)?\s*(?:static)?\s*(?:abstract|final)?\s*(class|interface|record|enum)\s+([A-Za-z0-9_]+)/);
        if (classMatch) {
          const kind = classMatch[1];
          const name = classMatch[2];
          addSymbol({
            name,
            kind: kind === 'interface' ? 'interface' : 'class',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `public ${kind} ${name}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }

        // Java Methods: public ReturnType methodName(...)
        const methodMatch = line.match(/(?:public|protected|private)\s+(?:static\s+)?([\w<>[\]]+)\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)/);
        if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'return'].includes(methodMatch[2])) {
          const ret = methodMatch[1];
          const name = methodMatch[2];
          const params = methodMatch[3];
          addSymbol({
            name,
            kind: 'method',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `${ret} ${name}(${params})`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
      }

      // 3. Python
      if (ext === '.py') {
        const pyClass = line.match(/^class\s+([A-Za-z0-9_]+)(?:\(([^)]*)\))?:/);
        if (pyClass) {
          const name = pyClass[1];
          const bases = pyClass[2] ? `(${pyClass[2]})` : '';
          addSymbol({
            name,
            kind: 'class',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `class ${name}${bases}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }

        const pyDef = line.match(/^\s*def\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*->\s*([^:]+))?:/);
        if (pyDef) {
          const name = pyDef[1];
          const params = pyDef[2];
          const ret = pyDef[3] ? ` -> ${pyDef[3].trim()}` : '';
          addSymbol({
            name,
            kind: 'function',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `def ${name}(${params})${ret}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
      }

      // 4. Rust
      if (ext === '.rs') {
        const fnMatch = line.match(/(?:pub\s+)?fn\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*->\s*([^{]+))?/);
        if (fnMatch) {
          const name = fnMatch[1];
          const ret = fnMatch[3] ? ` -> ${fnMatch[3].trim()}` : '';
          addSymbol({
            name,
            kind: 'function',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `fn ${name}(${fnMatch[2]})${ret}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
        const structMatch = line.match(/(?:pub\s+)?(struct|enum|trait)\s+([A-Za-z0-9_]+)/);
        if (structMatch) {
          const kind = structMatch[1];
          const name = structMatch[2];
          addSymbol({
            name,
            kind: 'class',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `${kind} ${name}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
      }

      // 5. Go
      if (ext === '.go') {
        const fnMatch = line.match(/^func\s+(?:\([^)]+\)\s+)?([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*([^{]+))?/);
        if (fnMatch) {
          const name = fnMatch[1];
          const ret = fnMatch[3] ? ` ${fnMatch[3].trim()}` : '';
          addSymbol({
            name,
            kind: 'function',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `func ${name}(${fnMatch[2]})${ret}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
        const typeMatch = line.match(/^type\s+([A-Za-z0-9_]+)\s+(struct|interface)/);
        if (typeMatch) {
          const name = typeMatch[1];
          const kind = typeMatch[2];
          addSymbol({
            name,
            kind: kind === 'interface' ? 'interface' : 'class',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `type ${name} ${kind}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
      }

      // 6. C#
      if (ext === '.cs') {
        const classMatch = line.match(/(?:public|protected|private)?\s*(?:static)?\s*(?:abstract|partial)?\s*(class|interface|struct)\s+([A-Za-z0-9_]+)/);
        if (classMatch) {
          const kind = classMatch[1];
          const name = classMatch[2];
          addSymbol({
            name,
            kind: kind === 'interface' ? 'interface' : 'class',
            filePath,
            line: i + 1,
            column: line.indexOf(name) + 1,
            signature: `${kind} ${name}`,
            doc: extractPrecedingDoc(lines, i),
          });
          continue;
        }
      }
    }
  } catch {}
}

// Resolve Definition for Ctrl+Click / F12
export async function resolveSymbolDefinition(
  word: string,
  line: number,
  column: number,
  currentFilePath: string,
  code: string,
  workspacePath: string
): Promise<{ found: boolean; filePath?: string; line?: number; column?: number }> {
  if (!word) return { found: false };

  // Sanitize numeric internal model URIs like '1' or '\1'
  if (currentFilePath === '1' || currentFilePath === '\\1' || currentFilePath === '/1' || currentFilePath === '\\\\1') {
    currentFilePath = '';
  }

  // Never attempt definition lookup on numeric literals or non-symbol keywords
  if (/^\d+$/.test(word)) return { found: false };
  const NON_DEFINITION_KEYWORDS = new Set([
    'true', 'false', 'null', 'undefined', 'if', 'else', 'return', 'for', 'while',
    'switch', 'case', 'break', 'continue', 'import', 'export', 'from', 'package',
    'void', 'int', 'boolean', 'char', 'float', 'double', 'long', 'byte', 'short',
    'const', 'let', 'var', 'def', 'fn', 'func', 'class', 'interface', 'struct'
  ]);
  if (NON_DEFINITION_KEYWORDS.has(word)) return { found: false };

  const lines = code.split('\n');
  const currentLine = lines[line - 1] || '';

  // 1. Check if on an import statement: e.g. import ... from './UserCard'
  const importMatch = currentLine.match(/from\s+['"]([^'"]+)['"]/);
  if (importMatch && currentFilePath) {
    const importRel = importMatch[1];
    const baseDir = path.dirname(currentFilePath);
    const candidates = [
      path.resolve(baseDir, importRel),
      path.resolve(baseDir, `${importRel}.ts`),
      path.resolve(baseDir, `${importRel}.tsx`),
      path.resolve(baseDir, `${importRel}.js`),
      path.resolve(baseDir, `${importRel}.jsx`),
      path.resolve(baseDir, importRel, 'index.ts'),
      path.resolve(baseDir, importRel, 'index.tsx'),
      path.resolve(baseDir, importRel, 'index.js'),
    ];

    for (const cand of candidates) {
      if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
        const importStart = currentLine.indexOf(importRel);
        if (importStart <= column && column <= importStart + importRel.length + 2) {
          return { found: true, filePath: cand, line: 1, column: 1 };
        }
      }
    }
  }

  // 2. Search local declarations in current file first
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const declRegex = new RegExp(`(?:function|const|let|var|class|interface|type|def|fn|func|struct)\\s+${escapeRe(word)}(?![\\w$])`);
    if (declRegex.test(l)) {
      return {
        found: true,
        filePath: currentFilePath,
        line: i + 1,
        column: l.indexOf(word) + 1,
      };
    }
    const javaMethodRegex = new RegExp(`(?:public|protected|private)\\s+(?:static\\s+)?[\\w<>\\[\\]]+\\s+${escapeRe(word)}\\s*\\(`);    if (javaMethodRegex.test(l)) {
      return {
        found: true,
        filePath: currentFilePath,
        line: i + 1,
        column: l.indexOf(word) + 1,
      };
    }
  }

  // 3. Search workspace symbols index
  const index = indexWorkspaceSymbols(workspacePath);
  const matches = index.symbols.get(word);
  if (matches && matches.length > 0) {
    const otherFileMatch = matches.find(m => m.filePath.toLowerCase() !== currentFilePath.toLowerCase());
    const bestMatch = otherFileMatch || matches[0];
    return {
      found: true,
      filePath: bestMatch.filePath,
      line: bestMatch.line,
      column: bestMatch.column,
    };
  }

  // 4. Resolve external library / JDK / framework decompiled classes (IntelliJ style)
  const libResult = await resolveLibraryClassDefinition(word, currentFilePath, workspacePath);
  if (libResult && libResult.found && libResult.filePath) {
    return libResult;
  }

  return { found: false };
}

// Resolve Hover Data (Signature, Types, Javadoc, Source)
export function resolveSymbolHover(
  word: string,
  line: number,
  column: number,
  currentFilePath: string,
  code: string,
  workspacePath: string,
  language: string
): { found: boolean; signature?: string; doc?: string; source?: string } {
  if (!word) return { found: false };

  // 1. Real JDK declaration + Javadoc from the installed JDK's src.zip (no hand-written text)
  if (language === 'java') {
    const s = jdkTypeSummary(word);
    if (s) return { found: true, signature: s.signature, doc: s.doc, source: s.pkg };
  }

  // 2. Search workspace symbols
  const index = indexWorkspaceSymbols(workspacePath);
  const matches = index.symbols.get(word);
  if (matches && matches.length > 0) {
    const best = matches.find(m => m.filePath.toLowerCase() === currentFilePath.toLowerCase()) || matches[0];
    const relPath = path.relative(workspacePath, best.filePath).replace(/\\/g, '/');
    return {
      found: true,
      signature: best.signature,
      doc: best.doc || `Declared in \`${relPath}:${best.line}\``,
      source: `${relPath}:${best.line}`,
    };
  }

  // 3. Search local declaration in current file
  const lines = code.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (new RegExp(`\\b${escapeRe(word)}\\b`).test(l)) {
      if (l.includes('function') || l.includes('class') || l.includes('def') || l.includes('const') || l.includes('public')) {
        return {
          found: true,
          signature: l.trim().replace(/\{$/, '').trim(),
          doc: extractPrecedingDoc(lines, i) || `Local declaration at line ${i + 1}`,
          source: `Line ${i + 1}`,
        };
      }
    }
  }

  return { found: false };
}


const GREP_SKIP_DIRS = SCAN_SKIP;

const listFilesCache = new BoundedMap<string, { t: number; epoch: number; files: string[] }>(20);

/** Cached until a file is created / deleted / renamed / a git operation ran (safety expiry: 30s). Saves don't invalidate it. */
export async function listFilesAsync(root: string): Promise<string[]> {
  const hit = listFilesCache.get(root);
  if (hit && hit.epoch === structureEpoch() && Date.now() - hit.t < 30_000) return hit.files;
  const epoch = structureEpoch();
  const files = await listFilesUncached(root);
  listFilesCache.set(root, { t: Date.now(), epoch, files });
  return files;
}

function gitList(root: string, args: string[]): Promise<string[] | null> {
  return new Promise((resolve) =>
    execFile(process.env.JETIDE_GIT_PATH || 'git', ['-c', 'core.quotePath=false', 'ls-files', '-z', ...args],
      { cwd: root, maxBuffer: 256 * 1024 * 1024, windowsHide: true, timeout: 20000 },
      (err, so) => resolve(err ? null : String(so).split('\0').filter(Boolean))));
}

/** Git repo: ask git (honours .gitignore, nested ignores, global excludes). Otherwise walk the tree. */
async function listFilesUncached(root: string): Promise<string[]> {
  const [tracked, deleted] = await Promise.all([
    gitList(root, ['--cached', '--others', '--exclude-standard']),
    gitList(root, ['--deleted']),
  ]);
  if (tracked) {
    const gone = new Set(deleted ?? []);
    const out: string[] = [];
    for (const rel of tracked) {
      if (gone.has(rel) || isBinaryExt(path.extname(rel)) || /(^|\/)\.jetide\//.test(rel) || isUserExcludedPath(rel)) continue;
      out.push(path.join(root, rel));
    }
    return out;
  }
  return walkFiles(root);
}

async function walkFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const stack = [root];
  let n = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!isExcludedDir(e.name)) stack.push(path.join(dir, e.name));
      } else if (e.isFile() && !isBinaryExt(path.extname(e.name))) {
        out.push(path.join(dir, e.name));
      }
    }
    if ((++n & 63) === 0) await new Promise((r) => setImmediate(r));   // let LSP / terminal traffic through
  }
  return out;
}

let RG: string | null = null;
try {
  RG = (createRequire(import.meta.url)('@vscode/ripgrep') as { rgPath: string }).rgPath;
  RG = RG.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');       // a binary cannot be executed from inside an asar
  if (!fs.existsSync(RG)) RG = null;
} catch { RG = null; }

type GrepHit = { filePath: string; relPath: string; line: number; column: number; lineContent: string };

/** Multi-threaded ripgrep search. Resolves null when rg cannot handle the request, so the JS engine takes over. */
function rgSearch(root: string, query: string, caseSensitive: boolean, isRegex: boolean, fileMask: string | undefined, limit: number, shouldCancel: () => boolean): Promise<GrepHit[] | null> {
  return new Promise((resolve) => {
    const args = ['--json', '--hidden', '--max-filesize', '2M', ...[...GREP_SKIP_DIRS, ...userExcludeNames()].flatMap((d) => ['-g', `!${d}`]), caseSensitive ? '-s' : '-i'];
    if (!isRegex) args.push('-F');
    for (const m of (fileMask || '').split(',').map((s) => s.trim()).filter(Boolean)) args.push('-g', /[*?]/.test(m) ? m : `*${m}`);
    args.push('-e', query, '--', '.');

    let proc: ReturnType<typeof spawn>;
    try { proc = spawn(RG!, args, { cwd: root, windowsHide: true }); } catch { resolve(null); return; }
    const out: GrepHit[] = [];
    let buf = '';
    let done = false;
    const tick = setInterval(() => { if (shouldCancel()) finish(); }, 50);
    const finish = (value: GrepHit[] | null = out) => {
      if (done) return;
      done = true;
      clearInterval(tick);
      try { proc.kill(); } catch {}
      resolve(value);
    };

    proc.stdout!.setEncoding('utf8');
    proc.stdout!.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.startsWith('{"type":"match"')) continue;
        try {
          const d = JSON.parse(line).data;
          const rel = String(d.path?.text ?? '').replace(/^\.[\\/]/, '');
          out.push({
            filePath: path.join(root, rel),
            relPath: rel.replace(/\\/g, '/'),
            line: d.line_number,
            column: Buffer.from(String(d.lines?.text ?? ''), 'utf8').subarray(0, d.submatches?.[0]?.start ?? 0).toString('utf8').length + 1,
            lineContent: String(d.lines?.text ?? '').replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, ' ').trim().slice(0, 400),
          });
        } catch {}
        if (out.length >= limit) { finish(); return; }
      }
    });
    proc.on('error', () => finish(null));
    proc.on('close', (code) => { if (code === 2 && !out.length) finish(null); else finish(); });   // 2 = pattern rg cannot parse
  });
}

export async function searchWorkspaceFiles(
  workspacePath: string,
  query: string,
  caseSensitive = false,
  isRegex = false,
  fileMask?: string,
  limit = 250,
  shouldCancel: () => boolean = () => false
): Promise<Array<{ filePath: string; relPath: string; line: number; column: number; lineContent: string }>> {
  const results: Array<{ filePath: string; relPath: string; line: number; column: number; lineContent: string }> = [];
  if (!query || !workspacePath || !fs.existsSync(workspacePath)) return results;

  let matcher: RegExp;
  try {
    const flags = caseSensitive ? 'gm' : 'gim';
    matcher = isRegex ? new RegExp(query, flags) : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  } catch { return results; }

  if (RG) {
    const fast = await rgSearch(workspacePath, query, caseSensitive, isRegex, fileMask, limit, shouldCancel);
    if (fast) return fast;
  }
  if (isRegex && !regexIsSafe(query)) return results;     // JS engine only: nested quantifiers can backtrack for minutes

  const masks = (fileMask || '').split(',').map((m) => m.trim().toLowerCase()).filter(Boolean).map((m) =>
    /[*?]/.test(m)
      ? new RegExp('^' + m.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
      : new RegExp(m.replace(/[.+^${}()|[\]\\*?]/g, '\\$&') + '$')
  );

  let scanned = 0;
  for (const filePath of await listFilesAsync(workspacePath)) {
    if (shouldCancel()) return results;
    if (masks.length && !masks.some((re) => re.test(path.basename(filePath).toLowerCase()))) continue;
    let content: string;
    try {
      const st = await fs.promises.stat(filePath);
      if (st.size > 2 * 1024 * 1024) continue;
      content = await fs.promises.readFile(filePath, 'utf-8');
    } catch { continue; }
    if (content.includes('\0')) continue;
    if ((++scanned & 31) === 0) await new Promise((r) => setImmediate(r));

    // literal search: cheap substring pre-check; regex search: no whole-file exec() (one bad exec would freeze the backend)
    if (!isRegex && !(caseSensitive ? content.includes(query) : content.toLowerCase().includes(query.toLowerCase()))) continue;
    const lines = content.split('\n');
    const relPath = path.relative(workspacePath, filePath).replace(/\\/g, '/');
    const t0 = Date.now();
    for (let i = 0; i < lines.length; i++) {
      if ((i & 15) === 0 && (shouldCancel() || Date.now() - t0 > FILE_BUDGET_MS)) break;
      matcher.lastIndex = 0;
      const m = matcher.exec(lines[i].length > MAX_LINE ? lines[i].slice(0, MAX_LINE) : lines[i]);
      if (!m) continue;
      results.push({
        filePath, relPath, line: i + 1, column: m.index + 1,
        lineContent: lines[i].replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, ' ').trim().slice(0, 400),
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

// ============================================================================
// SIGNATURE HELP (Parameter Hints for functions, methods & annotations)
// ============================================================================

export interface SignatureParamInfo {
  label: string;
  documentation?: string;
}

export interface SignatureHelpItem {
  label: string;
  documentation?: string;
  parameters: SignatureParamInfo[];
}

export interface SignatureHelpResponse {
  found: boolean;
  signatures: SignatureHelpItem[];
  activeSignature: number;
  activeParameter: number;
}

