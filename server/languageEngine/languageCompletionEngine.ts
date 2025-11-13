import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveDesktopDir } from '../platform/platform';
import { listFilesAsync } from './languageDefinitionEngine';
import { BoundedMap } from '../platform/boundedMap';
import { contentEpoch } from '../fs/fsEpoch';
import { parseJavaLine, parsePythonLine, parseTsLine, parseCsharpLine, parseGoLine, parseRustLine } from './completionParsers';

export interface CompletionItem {
  label: string;
  kind: number; // 1: Method, 2: Function, 3: Constructor, 5: Field, 6: Class, 7: Interface, 14: Keyword, 27: Annotation/Custom
  detail: string;
  documentation?: string;
  insertText: string;
  insertTextRules?: number;
  importStatement?: string;
  sortText?: string;
  insertTextFormat?: number;
  isAnnotation?: boolean;
  filterText?: string;
}

export interface WorkspaceSymbol {
  name: string;
  kind: 'class' | 'interface' | 'record' | 'struct' | 'enum' | 'annotation' | 'function' | 'decorator';
  filePath: string;
  language: string;
  methods: Array<{ name: string; sig: string; doc: string; returnType?: string }>;
  fields: Array<{ name: string; type: string }>;
  importStatement?: string;
}

// In-memory symbol cache per workspace
const workspaceSymbolCache = new Map<string, { lastScan: number; epoch: number; symbols: Map<string, WorkspaceSymbol> }>();

// 15000, not 5000: under LRU a repo with more files than the limit misses on EVERY rescan
const fileSymbolCache = new BoundedMap<string, { mtimeMs: number; size: number; syms: Map<string, WorkspaceSymbol> }>(15000);

/** Only files whose mtime/size changed are re-read and re-parsed. */
export function parseFileCached(filePath: string, ext: string, into: Map<string, WorkspaceSymbol>, workspacePath: string) {
  let st: fs.Stats;
  try { st = fs.statSync(filePath); } catch { fileSymbolCache.delete(filePath); return; }
  if (st.size > 1_000_000) return;                         // generated / minified
  let entry = fileSymbolCache.get(filePath);
  if (!entry || entry.mtimeMs !== st.mtimeMs || entry.size !== st.size) {
    const syms = new Map<string, WorkspaceSymbol>();
    parseFileForWorkspaceSymbols(filePath, ext, syms, workspacePath);
    entry = { mtimeMs: st.mtimeMs, size: st.size, syms };
    fileSymbolCache.set(filePath, entry);
  }
  for (const [k, v] of entry.syms) into.set(k, v);
}

const symbolScanning = new Set<string>();

/** Returns the cached index immediately. A missing/stale index is (re)built in the background, time-sliced, so requests never block. */
export function indexWorkspaceAllSymbols(workspacePath: string): Map<string, WorkspaceSymbol> {
  const cached = workspaceSymbolCache.get(workspacePath);
  const age = cached ? Date.now() - cached.lastScan : Infinity;
  const stale = !cached || (cached.epoch !== contentEpoch() && age >= 3000) || age >= 300_000;
  if (stale && !symbolScanning.has(workspacePath)) {
    symbolScanning.add(workspacePath);
    void scanWorkspaceSymbolsAsync(workspacePath).catch(() => {}).finally(() => symbolScanning.delete(workspacePath));
  }
  return cached ? cached.symbols : new Map();
}

async function scanWorkspaceSymbolsAsync(workspacePath: string): Promise<void> {
  if (!workspacePath || !fs.existsSync(workspacePath)) return;
  const startEpoch = contentEpoch();            // edits made DURING the scan trigger another one
  try {
    const home = os.homedir().toLowerCase();
    const desktop = resolveDesktopDir().toLowerCase();
    const norm = path.resolve(workspacePath).toLowerCase();
    if (norm === home || norm === desktop || norm === path.parse(norm).root.toLowerCase()) {
      workspaceSymbolCache.set(workspacePath, { lastScan: Date.now(), epoch: startEpoch, symbols: new Map() });
      return;
    }
  } catch {}

  const symbols = new Map<string, WorkspaceSymbol>();
  const exts = new Set(['.java', '.py', '.ts', '.tsx', '.js', '.jsx', '.cs', '.go', '.rs']);
  let n = 0;
  for (const file of await listFilesAsync(workspacePath)) {
    if (symbols.size > 50000) break;
    const ext = path.extname(file).toLowerCase();
    if (exts.has(ext)) parseFileCached(file, ext, symbols, workspacePath);
    if ((++n & 31) === 0) await new Promise((r) => setImmediate(r));
  }
  workspaceSymbolCache.set(workspacePath, { lastScan: Date.now(), epoch: startEpoch, symbols });
}

function parseFileForWorkspaceSymbols(filePath: string, ext: string, symbolMap: Map<string, WorkspaceSymbol>, workspacePath: string) {
  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    parseContentForSymbols(filePath, ext, content, symbolMap, workspacePath);
  } catch {}
}

export function parseContentForSymbols(filePath: string, ext: string, content: string, symbolMap: Map<string, WorkspaceSymbol>, _workspacePath: string) {
  try {
    const lines = content.split('\n');

    let currentSymbol: WorkspaceSymbol | null = null;
    let packageName = '';

    // Extract package for Java
    if (ext === '.java') {
      for (const l of lines) {
        const pkgMatch = l.match(/^\s*package\s+([^;]+);/);
        if (pkgMatch) {
          packageName = pkgMatch[1].trim();
          break;
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const line = rawLine.trim();
      if (!line || line.startsWith('//') || line.startsWith('*')) continue;

      if (ext === '.java') currentSymbol = parseJavaLine(line, filePath, packageName, symbolMap, currentSymbol);
      else if (ext === '.py') currentSymbol = parsePythonLine(line, filePath, symbolMap, currentSymbol);
      else if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) currentSymbol = parseTsLine(line, filePath, symbolMap, currentSymbol);
      else if (ext === '.cs') currentSymbol = parseCsharpLine(line, filePath, symbolMap, currentSymbol);
      else if (ext === '.go') currentSymbol = parseGoLine(line, filePath, symbolMap, currentSymbol);
      else if (ext === '.rs') currentSymbol = parseRustLine(line, filePath, symbolMap, currentSymbol);
    }
  } catch {}
}
