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
