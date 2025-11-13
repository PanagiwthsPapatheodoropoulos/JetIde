import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveLibraryClassDefinition, jdkTypeSummary } from './libraryClassResolver';
import { resolveDesktopDir } from '../platform/platform';
import { BoundedMap } from '../platform/boundedMap';
import { contentEpoch } from '../fs/fsEpoch';
import { type SymbolDefinition, extractPrecedingDoc, parseFileSymbols } from './symbolParser';
import { listFilesAsync } from './workspaceSearch';

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface WorkspaceIndex {
  epoch: number;
  timestamp: number;
  symbols: Map<string, SymbolDefinition[]>;
  files: string[];
}

const workspaceCache = new Map<string, WorkspaceIndex>();

// Universal workspace scanner across all major languages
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
  const declRegex = new RegExp(`(?:function|const|let|var|class|interface|type|def|fn|func|struct)\\s+${escapeRe(word)}(?![\\w$])`);
  const javaMethodRegex = new RegExp(`(?:public|protected|private)\\s+(?:static\\s+)?[\\w<>\\[\\]]+\\s+${escapeRe(word)}\\s*\\(`);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (declRegex.test(l)) {
      return {
        found: true,
        filePath: currentFilePath,
        line: i + 1,
        column: l.indexOf(word) + 1,
      };
    }
    if (javaMethodRegex.test(l)) {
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
  const wordRe = new RegExp(`\\b${escapeRe(word)}\\b`);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (wordRe.test(l)) {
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
