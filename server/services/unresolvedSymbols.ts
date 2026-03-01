import * as fs from 'fs';
import * as path from 'path';
import { isSameFile } from '../core/state';
import { isBroadRoot } from '../core/security';
import { findProjectRoot } from '../lsp/lspManager';
import { listFilesAsync } from '../languageEngine/languageDefinitionEngine';
import { indexWorkspaceAllSymbols } from '../languageEngine/languageCompletionEngine';
import { jdkImportCandidates, isJdkLangClass } from '../languageEngine/libraryClassResolver';
import { importCandidates, tsGlobalNames, typesExportNames, pythonFactsFor } from '../languageEngine/symbolSources';
import { BoundedMap } from '../platform/boundedMap';

export const arityCache = new BoundedMap<string, number>(2000);

export interface UnresolvedSymbolResult {
  symbol: string;
  line: number;
  startColumn: number;
  endColumn: number;
  candidates: Array<{ label: string; importStatement: string }>;
}

/** Blanks out comments and string literals (same length, newlines kept) so regex scanners only see code. */
export function maskNonCode(code: string, language: string): string {
  const py = language === 'python';
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  let out = '';
  let i = 0;
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];
    let end = -1;
    if (!py && c === '/' && n === '/') {
      end = code.indexOf('\n', i); if (end < 0) end = code.length;
    } else if (!py && c === '/' && n === '*') {
      end = code.indexOf('*/', i + 2); end = end < 0 ? code.length : end + 2;
    } else if (py && c === '#') {
      end = code.indexOf('\n', i); if (end < 0) end = code.length;
    } else if ((py || language === 'java') && (code.startsWith('"""', i) || (py && code.startsWith("'''", i)))) {
      const q = code.substr(i, 3);
      end = code.indexOf(q, i + 3); end = end < 0 ? code.length : end + 3;
    } else if (c === '"' || c === "'" || (c === '`' && language !== 'java' && !py)) {
      let j = i + 1;
      while (j < code.length && code[j] !== c && (code[j] !== '\n' || c === '`')) { if (code[j] === '\\') j++; j++; }
      end = Math.min(code.length, j + 1);
    }
    if (end < 0) { out += c; i++; } else { out += blank(code.slice(i, end)); i = end; }
  }
  return out;
}

function detectJavaUnresolved(
  lines: string[],
  code: string,
  filePath: string,
  workspacePath: string,
  results: UnresolvedSymbolResult[]
): void {
  const importedSimpleNames = new Set<string>();
  const wildcardPackages = new Set<string>();

  for (const l of lines) {
    const impMatch = l.match(/^\s*import\s+(?:static\s+)?([^;]+);/);
    if (impMatch) {
      const full = impMatch[1].trim();
      if (full.endsWith('.*')) {
        wildcardPackages.add(full.slice(0, -2));
      } else {
        const parts = full.split('.');
        importedSimpleNames.add(parts[parts.length - 1]);
      }
    }
  }

  const inScopeLocal = new Set<string>();
  for (const l of lines) {
    const declMatch = l.match(/\b(?:class|interface|enum|record|@interface)\s+([A-Za-z0-9_]+)/);
    if (declMatch) inScopeLocal.add(declMatch[1]);
  }

  const javaLangDefaults = { has: (n: string) => isJdkLangClass(n) };   // the call sites keep using .has()

  const javaKeywords = new Set([
    'public', 'private', 'protected', 'static', 'final', 'abstract', 'void', 'int',
    'long', 'double', 'float', 'boolean', 'byte', 'short', 'char', 'return', 'new',
    'this', 'super', 'class', 'interface', 'enum', 'record', 'extends', 'implements',
    'throws', 'throw', 'try', 'catch', 'finally', 'if', 'else', 'while', 'for',
    'switch', 'case', 'default', 'break', 'continue', 'instanceof', 'null', 'true',
    'false', 'var', 'const', 'goto', 'native', 'synchronized', 'transient', 'volatile'
  ]);

  const jdkCandidates = (n: string) =>
    jdkImportCandidates(n).map((fqn) => ({ label: fqn, importStatement: `import ${fqn};` }));
  const fqnOfStmt = (s: string) => /^import\s+(?:static\s+)?([\w.]+);/.exec(s)?.[1] ?? '';
  const pkgOfStmt = (s: string) => fqnOfStmt(s).replace(/\.[^.]+$/, '');

  let currentPackage = '';
  const pkgMatch = code.match(/^\s*package\s+([^;]+);/m);
  if (pkgMatch) {
    currentPackage = pkgMatch[1].trim();
  }

  const effectiveRoot = findProjectRoot(filePath, workspacePath, 'java');
  const wsSymbols = effectiveRoot ? indexWorkspaceAllSymbols(effectiveRoot) : (workspacePath ? indexWorkspaceAllSymbols(workspacePath) : new Map());

  for (let i = 0; i < lines.length; i++) {
    const lineStr = lines[i];
    if (lineStr.trim().startsWith('//') || lineStr.trim().startsWith('*') || lineStr.trim().startsWith('import ') || lineStr.trim().startsWith('package ')) {
      continue;
    }

    // Annotations
    const annRegex = /@([A-Za-z0-9_]+)\b/g;
    let m: RegExpExecArray | null;
    while ((m = annRegex.exec(lineStr)) !== null) {
      const name = m[1];
      if (importedSimpleNames.has(name) || inScopeLocal.has(name) || javaLangDefaults.has(name)) continue;

      const learned = importCandidates(workspacePath, 'java', name);
      if (learned.some((s) => wildcardPackages.has(pkgOfStmt(s)))) continue;
      const candidates = [...jdkCandidates(name), ...learned.map((s) => ({ label: fqnOfStmt(s) || name, importStatement: s }))];
      const isCoveredByWildcard = candidates.some(c => {
        const match = c.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
        return match && wildcardPackages.has(match[1]);
      });
      if (isCoveredByWildcard) continue;

      const wsSym = wsSymbols.get(name) || wsSymbols.get(`@${name}`);
      if (wsSym && wsSym.language === 'java' && wsSym.importStatement) {
        const wsMatch = wsSym.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
        if (wsMatch && (wildcardPackages.has(wsMatch[1]) || (currentPackage && wsMatch[1] === currentPackage))) {
          continue;
        }
        if (!candidates.some((c: any) => c.importStatement === wsSym.importStatement)) {
          candidates.push({ label: wsSym.name, importStatement: wsSym.importStatement });
        }
      }
      if (candidates.length > 0) {
        results.push({
          symbol: `@${name}`,
          line: i + 1,
          startColumn: m.index + 1,
          endColumn: m.index + 1 + m[0].length,
          candidates,
        });
      }
    }

    // Types & Classes
    const idRegex = /\b([A-Z][a-zA-Z0-9_]*)\b/g;
    while ((m = idRegex.exec(lineStr)) !== null) {
      if (m.index > 0 && (lineStr[m.index - 1] === '@' || lineStr[m.index - 1] === '.')) continue;
      const name = m[1];
      if (importedSimpleNames.has(name) || inScopeLocal.has(name) || javaLangDefaults.has(name) || javaKeywords.has(name)) continue;

      // how THIS project already imports the name (Spring / Lombok / JPA ... are learned from its own sources)
      const seen = importCandidates(workspacePath, 'java', name);
      if (seen.some((s) => wildcardPackages.has(pkgOfStmt(s)))) continue;
      if (currentPackage && seen.some((s) => pkgOfStmt(s) === currentPackage)) continue;   // same package: no import needed

      const candidates = jdkCandidates(name);
      for (const s of seen) {
        if (!candidates.some((c) => c.importStatement === s)) candidates.push({ label: fqnOfStmt(s) || name, importStatement: s });
      }
      const isCoveredByWildcard = candidates.some(c => {
        const match = c.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
        return match && wildcardPackages.has(match[1]);
      });
      if (isCoveredByWildcard) continue;

      const wsSym = wsSymbols.get(name);
      if (wsSym && wsSym.language === 'java' && wsSym.importStatement) {
        if (isSameFile(wsSym.filePath, filePath)) {
          continue;
        }
        const wsMatch = wsSym.importStatement.match(/import\s+(?:static\s+)?(.+)\.[^.]+;/);
        if (wsMatch && (wildcardPackages.has(wsMatch[1]) || (currentPackage && wsMatch[1] === currentPackage))) {
          continue;
        }
        if (!candidates.some((c: any) => c.importStatement === wsSym.importStatement)) {
          candidates.push({ label: wsSym.name, importStatement: wsSym.importStatement });
        }
      }
      if (candidates.length > 0) {
        results.push({
          symbol: name,
          line: i + 1,
          startColumn: m.index + 1,
          endColumn: m.index + 1 + m[0].length,
          candidates,
        });
      }
    }
  }
}

function detectTsUnresolved(
  lines: string[],
  code: string,
  filePath: string,
  workspacePath: string,
  results: UnresolvedSymbolResult[]
): void {
  // 1. Index local in-scope declarations so local variables, components, types are never flagged
  const inScopeLocal = new Set<string>();
  for (const l of lines) {
    // Declarations: function, class, interface, type, enum
    const declMatches = l.matchAll(/\b(?:function\*?|class|interface|type|enum)\s+([A-Za-z0-9_]+)/g);
    for (const dm of declMatches) {
      if (dm[1]) inScopeLocal.add(dm[1]);
    }

    // Variable declarations: const, let, var
    const varMatches = l.matchAll(/\b(?:const|let|var)\s+([A-Za-z0-9_]+)/g);
    for (const vm of varMatches) {
      if (vm[1]) inScopeLocal.add(vm[1]);
    }

    // Destructured variable declarations: const { foo, bar: alias } = ...
    const destructureMatches = l.matchAll(/\b(?:const|let|var)\s+\{([^}]+)\}/g);
    for (const dm of destructureMatches) {
      dm[1].split(',').forEach((s: string) => {
        const sym = s.trim().split(/\s*:\s*/)[0].trim().split(/\s+as\s+/)[0].trim();
        if (/^[a-zA-Z0-9_]+$/.test(sym)) inScopeLocal.add(sym);
      });
    }
  }

  // 2. Collect all imported symbols (single & multi-line imports)
  const importedSymbols = new Set<string>();
  const impRegex = /import\s+(?:([a-zA-Z0-9_]+)\s*,?\s*)?(?:\{([^}]+)\})?\s*from/g;
  let impM: RegExpExecArray | null;
  while ((impM = impRegex.exec(code)) !== null) {
    if (impM[1]) importedSymbols.add(impM[1].trim());
    if (impM[2]) {
      impM[2].split(',').forEach((s: string) => {
        const sym = s.trim().split(/\s+as\s+/)[0].trim();
        if (sym) importedSymbols.add(sym);
      });
    }
  }
  const starImpRegex = /import\s+\*\s+as\s+([a-zA-Z0-9_]+)\s+from/g;
  while ((impM = starImpRegex.exec(code)) !== null) {
    if (impM[1]) importedSymbols.add(impM[1].trim());
  }

  const effectiveRoot = findProjectRoot(filePath, workspacePath, 'typescript');
  const root = effectiveRoot || workspacePath;
  const globalNames = tsGlobalNames(root);                // lib.dom / lib.es* / @types/node, read from the real .d.ts files
  const reactNames = typesExportNames(root, 'react');     // hooks, FC, ReactNode ... from @types/react
  const wsSymbols = effectiveRoot ? indexWorkspaceAllSymbols(effectiveRoot) : (workspacePath ? indexWorkspaceAllSymbols(workspacePath) : new Map());

  for (let i = 0; i < lines.length; i++) {
    const lineStr = lines[i];
    if (lineStr.trim().startsWith('//') || lineStr.trim().startsWith('*') || lineStr.trim().startsWith('import ')) continue;

    const idRegex = /\b([A-Z][a-zA-Z0-9_]*|use[A-Z][a-zA-Z0-9_]*)\b/g;
    let m: RegExpExecArray | null;
    while ((m = idRegex.exec(lineStr)) !== null) {
      if (m.index > 0 && (lineStr[m.index - 1] === '.' || lineStr[m.index - 1] === '@')) continue;
      const name = m[1];
      if (importedSymbols.has(name) || inScopeLocal.has(name) || globalNames.has(name)) continue;

      // Skip if this token is on the left-hand side of a declaration
      const prefix = lineStr.substring(0, m.index).trim();
      if (/(?:const|let|var|function\*?|class|interface|type|enum)\s*$/.test(prefix)) continue;
      if (/(?:export\s+(?:default\s+)?(?:const|let|var|function\*?|class|interface|type|enum))\s*$/.test(prefix)) continue;

      // Skip if it's an object property key, e.g. `{ Name: value }`
      const afterPrefix = lineStr.substring(m.index + m[0].length).trim();
      if (afterPrefix.startsWith(':') && !afterPrefix.startsWith('::')) {
        if (prefix.endsWith('{') || prefix.endsWith(',')) continue;
      }

      const candidates: Array<{ label: string; importStatement: string }> = [];
      if (reactNames.has(name)) candidates.push({ label: `react.${name}`, importStatement: `import { ${name} } from 'react';` });
      for (const stmt of importCandidates(workspacePath, 'js', name)) {
        if (!candidates.some((c) => c.importStatement === stmt)) {
          candidates.push({ label: /from '([^']+)'/.exec(stmt)?.[1] ?? name, importStatement: stmt });
        }
      }

      const wsSym = wsSymbols.get(name);
      if (wsSym && ['typescript', 'javascript'].includes(wsSym.language)) {
        // Guard: Never import from the same file!
        if (isSameFile(wsSym.filePath, filePath)) {
          continue;
        }
        const fromDir = path.dirname(path.resolve(filePath));
        const toFile = path.resolve(wsSym.filePath);
        const cleanRel = path.relative(fromDir, toFile).replace(/\\/g, '/').replace(/\.(tsx?|jsx?)$/, '');
        if (/^[a-zA-Z]:/.test(cleanRel) || cleanRel.startsWith('/')) {
          continue;
        }
        const importPath = cleanRel.startsWith('.') ? cleanRel : `./${cleanRel}`;
        candidates.push({ label: `${name} (${importPath})`, importStatement: `import { ${name} } from '${importPath}';` });
      }

      if (candidates.length > 0) {
        results.push({
          symbol: name,
          line: i + 1,
          startColumn: m.index + 1,
          endColumn: m.index + 1 + m[0].length,
          candidates,
        });
      }
    }
  }
}

function detectPythonUnresolved(
  lines: string[],
  workspacePath: string,
  results: UnresolvedSymbolResult[]
): void {
  const facts = pythonFactsFor(workspacePath);       // builtins + stdlib module names from the REAL interpreter
  const text = lines.join('\n');                     // already masked (no strings / comments)
  const importedSymbols = new Set<string>();
  const local = new Set<string>();

  for (const l of lines) {
    const impMatch = l.match(/^\s*(?:from\s+[\w\.]+\s+import\s+([\w,\s\*]+)|import\s+([\w,\s]+))/);
    if (impMatch) (impMatch[1] || impMatch[2] || '').split(',').forEach((s) => importedSymbols.add(s.trim().split(/\s+as\s+/).pop()!.trim()));
    const cls = /^\s*class\s+(\w+)/.exec(l);
    if (cls) local.add(cls[1]);
    for (const m of l.matchAll(/(?:^|[;,(\s])(\w+)\s*(?::[^=\n]+)?=(?!=)/g)) local.add(m[1]);      // assignments and kwargs
    for (const m of l.matchAll(/\bfor\s+([\w,\s]+?)\s+in\b/g)) m[1].split(',').forEach((n) => local.add(n.trim()));
    for (const m of l.matchAll(/\bas\s+(\w+)/g)) local.add(m[1]);
  }
  for (const m of text.matchAll(/\bdef\s+(\w+)\s*\(([^)]*)\)/g)) {                                   // may span lines
    local.add(m[1]);
    for (const p of m[2].split(',')) { const n = p.trim().replace(/^\*+/, '').split(/[:=]/)[0].trim(); if (n) local.add(n); }
  }
  for (const m of text.matchAll(/\blambda\s+([^:]*):/g)) m[1].split(',').forEach((p) => local.add(p.trim().split('=')[0].trim()));

  for (let i = 0; i < lines.length; i++) {
    const lineStr = lines[i];
    if (/^\s*(#|from\s|import\s)/.test(lineStr)) continue;
    const idRegex = /\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g;
    let m: RegExpExecArray | null;
    while ((m = idRegex.exec(lineStr)) !== null) {
      const name = m[1];
      if (m.index > 0 && lineStr[m.index - 1] === '.') continue;
      if (importedSymbols.has(name) || local.has(name) || facts.builtins.has(name)) continue;
      if (/^\s*=(?!=)/.test(lineStr.slice(m.index + name.length))) continue;                           // assignment / kwarg
      if (/\b(?:def|class|import|from|as|global|nonlocal)\s+$/.test(lineStr.slice(0, m.index))) continue;

      const candidates = importCandidates(workspacePath, 'py', name)
        .map((s) => ({ label: s.replace(/^from\s+/, '').replace(/\s+import\s+/, '.'), importStatement: s }));
      if (facts.stdlib.has(name) && !candidates.some((c) => c.importStatement === `import ${name}`)) {
        candidates.push({ label: `${name} (stdlib)`, importStatement: `import ${name}` });
      }
      if (candidates.length) {
        results.push({ symbol: name, line: i + 1, startColumn: m.index + 1, endColumn: m.index + 1 + name.length, candidates });
      }
    }
  }
}

export function detectUnresolvedSymbols(
  language: string,
  code: string,
  filePath: string,
  workspacePath: string
): UnresolvedSymbolResult[] {
  if (!code || !language) return [];
  const results: UnresolvedSymbolResult[] = [];
  const lines = maskNonCode(code, language).split('\n');

  if (language === 'java') {
    detectJavaUnresolved(lines, code, filePath, workspacePath, results);
  } else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
    detectTsUnresolved(lines, code, filePath, workspacePath, results);
  } else if (language === 'python') {
    detectPythonUnresolved(lines, workspacePath, results);
  }

  return results;
}

export function countTypeParams(text: string, name: string): number {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`\\b(?:class|interface|struct|enum|trait|record|type|typealias|protocol|object)\\s+${esc}\\s*<`).exec(text);
  if (!m) return 0;
  let angle = 1, nest = 0, count = 1;
  for (let i = m.index + m[0].length; i < text.length && i - m.index < 800; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') nest++;
    else if (c === ')' || c === ']' || c === '}') nest--;
    else if (nest === 0) {
      if (c === '<') angle++;
      else if (c === '>' && text[i - 1] !== '-' && text[i - 1] !== '=') { if (--angle === 0) return count; }
      else if (c === ',' && angle === 1) count++;
    }
  }
  return 0;
}

/** Text of `line` up to `column` without splitting the whole document (this runs on every keystroke). */
export function linePrefixOf(code: string, line: number, column: number): string {
  let start = 0;
  for (let i = 1; i < line; i++) {
    const nl = code.indexOf('\n', start);
    if (nl < 0) return '';
    start = nl + 1;
  }
  let end = code.indexOf('\n', start);
  if (end < 0) end = code.length;
  return code.slice(start, Math.min(end, start + Math.max(0, column - 1))).replace(/\r$/, '');
}

/** Foo.h <-> Foo.cpp without clangd: same folder, conventional sibling folders, then a workspace-wide name match. */
export async function siblingSourceHeader(file: string, ws: string): Promise<string | null> {
  const ext = path.extname(file).toLowerCase();
  const stem = path.basename(file, path.extname(file));
  const isHeader = ['.h', '.hpp', '.hh', '.hxx'].includes(ext);
  const wanted = isHeader ? ['.cpp', '.cc', '.cxx', '.c++', '.c'] : ['.h', '.hpp', '.hh', '.hxx'];
  const dir = path.dirname(file);
  const folders = [dir, ...['src', 'source', 'include', 'inc', 'lib'].flatMap((n) => [path.join(dir, '..', n), path.join(dir, n)])];
  for (const d of folders) for (const e of wanted) {
    const cand = path.resolve(d, stem + e);
    if (fs.existsSync(cand)) return cand;
  }
  if (ws && !isBroadRoot(ws) && fs.existsSync(ws)) {
    const files = await listFilesAsync(ws).catch(() => [] as string[]);
    for (const e of wanted) {
      const hit = files.find((f) => path.basename(f).toLowerCase() === (stem + e).toLowerCase());
      if (hit) return hit;
    }
  }
  return null;
}
