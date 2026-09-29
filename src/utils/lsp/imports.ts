import type * as Monaco from 'monaco-editor';
import { BoundedMap, escapeRegex } from './shared';

/** Calculate exact 1-based line number where a new import should be inserted. */
export function calculateImportInsertPosition(code: string, language: string): number {
  const lines = code.split('\n');
  let lastImportLine = -1;
  let packageLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (language === 'java') {
      if (/^import\s+/.test(trimmed)) lastImportLine = i + 1;
      else if (/^package\s+/.test(trimmed)) packageLine = i + 1;
    } else if (language === 'python') {
      if (/^(?:import|from)\s+/.test(trimmed)) lastImportLine = i + 1;
    } else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
      if (/^import\s+/.test(trimmed)) lastImportLine = i + 1;
    } else if (language === 'csharp') {
      if (/^using\s+/.test(trimmed)) lastImportLine = i + 1;
      else if (/^namespace\s+/.test(trimmed)) packageLine = i + 1;
    } else if (language === 'rust') {
      if (/^use\s+/.test(trimmed)) lastImportLine = i + 1;
    } else if (language === 'go') {
      if (/^import\s+/.test(trimmed)) lastImportLine = i + 1;
      else if (/^package\s+/.test(trimmed)) packageLine = i + 1;
    }
  }

  if (lastImportLine > 0) return lastImportLine + 1;
  if (packageLine > 0) return packageLine + 1;
  return 1;
}

/** Shared auto-import text edit across all languages (Java, React/TSX, Python, C#, Rust, Go). */
export function buildImportEdit(
  candidate: any,
  code: string,
  language: string = 'java'
): Monaco.languages.TextEdit[] | undefined {
  let importStatement: string | undefined = candidate.importStatement;

  // Dynamic import derivation for Java from candidate detail / label:
  if (!importStatement && language === 'java') {
    let qualifiedPath = '';
    const detail = typeof candidate.detail === 'string' ? candidate.detail.trim() : '';
    const label = typeof candidate.label === 'string' ? candidate.label.trim() : (candidate.label?.label || '');

    // 1. If detail is a fully-qualified class path: e.g. "org.springframework.http.ResponseEntity"
    if (/^[a-zA-Z_$][a-zA-Z0-9_$]*(?:\.[a-zA-Z_$][a-zA-Z0-9_$]*)+$/.test(detail)) {
      qualifiedPath = detail;
    } else {
      // 2. Or if label has the form "ClassName - package.name":
      const dashMatch = label.match(/^([a-zA-Z0-9_$]+)\s*-\s*([a-zA-Z0-9_$.]+)$/);
      if (dashMatch) {
        qualifiedPath = `${dashMatch[2]}.${dashMatch[1]}`;
      }
    }

    // Never generate import for java.lang.* or classes in the current package
    if (qualifiedPath && !qualifiedPath.startsWith('java.lang.')) {
      const currentPkgMatch = code.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
      const classPkg = qualifiedPath.substring(0, qualifiedPath.lastIndexOf('.'));
      if (!currentPkgMatch || currentPkgMatch[1] !== classPkg) {
        importStatement = `import ${qualifiedPath};`;
      }
    }
  }

  if (!importStatement || !importStatement.trim()) return undefined;
  const trimmedStmt = importStatement.trim();

  // If import statement already exists verbatim, don't re-add
  if (code.includes(trimmedStmt)) return undefined;

  // Check language-specific already-imported rules
  const rawSymbol = typeof candidate.label === 'string' ? candidate.label : (candidate.label?.label || '');
  const candidateSymbol = rawSymbol.replace(/^[@#]/, '').split(/\s*-\s*/)[0].trim();
  if (candidateSymbol) {
    if (language === 'java') {
      // Check wildcard import (e.g. import java.util.*;)
      const m = trimmedStmt.match(/^import\s+([a-zA-Z0-9_.]+)\.([a-zA-Z0-9_]+);/);
      if (m && code.includes(`import ${m[1]}.*;`)) return undefined;
    } else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
      const lines = code.split('\n');
      for (const l of lines) {
        if (/^\s*import\s+/.test(l) && new RegExp(`\\b${escapeRegex(candidateSymbol)}\\b`).test(l)) {
          return undefined;
        }
      }
    }
  }

  const lines = code.split('\n');
  const lineCount = lines.length;
  const insertLine = calculateImportInsertPosition(code, language);

  if (insertLine > lineCount) {
    const lastLineLen = lines[lineCount - 1].length;
    return [
      {
        range: {
          startLineNumber: lineCount,
          startColumn: lastLineLen + 1,
          endLineNumber: lineCount,
          endColumn: lastLineLen + 1,
        },
        text: `\n${trimmedStmt}\n`,
      },
    ];
  }

  return [
    {
      range: {
        startLineNumber: insertLine,
        startColumn: 1,
        endLineNumber: insertLine,
        endColumn: 1,
      },
      text: `${trimmedStmt}\n`,
    },
  ];
}

export interface UnresolvedOccurrence {
  symbol: string;
  line: number;
  startColumn: number;
  endColumn: number;
  candidates: Array<{ label: string; importStatement: string }>;
}

// In-memory cache of unresolved symbol occurrences per model URI
export const modelUnresolvedMap = new BoundedMap<string, UnresolvedOccurrence[]>(200);
const lspActiveUntil = new Map<string, number>();     // language -> don't bother the regex scanner until then

/**
 * Scans editor model for unresolved symbols (Java, React/TS, Python) and sets Monaco warning markers.
 */
export async function scanModelUnresolvedSymbols(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  workspacePath: string
): Promise<void> {
  if (!model || model.isDisposed()) return;
  const uri = model.uri.toString();
  const lang = model.getLanguageId();
  const code = model.getValue();
  const filePath = model.uri.fsPath || model.uri.path;

  if (!['java', 'typescript', 'javascript', 'typescriptreact', 'javascriptreact', 'python'].includes(lang)) {
    modelUnresolvedMap.delete(uri);
    monaco.editor.setModelMarkers(model, 'jetide-unresolved', []);
    return;
  }

  if ((lspActiveUntil.get(lang) ?? 0) > Date.now()) return;
  try {
    const res = await fetch('/api/lsp/unresolved', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: lang,
        code,
        filePath,
        workspacePath,
      }),
    });

    if (!res.ok) return;
    const data = await res.json();
    if (model.isDisposed()) return;
    if (data.lspActive) {
      lspActiveUntil.set(lang, Date.now() + 30_000);
      modelUnresolvedMap.delete(uri);
      monaco.editor.setModelMarkers(model, 'jetide-unresolved', []);
      return;
    }

    if (data.success && Array.isArray(data.unresolved)) {
      modelUnresolvedMap.set(uri, data.unresolved);
      const markers: Monaco.editor.IMarkerData[] = data.unresolved.map((u: any) => ({
        severity: monaco.MarkerSeverity.Warning,
        message: `Cannot resolve symbol '${u.symbol}' (Alt+Enter to import)`,
        startLineNumber: u.line,
        startColumn: u.startColumn,
        endLineNumber: u.line,
        endColumn: u.endColumn,
        code: 'unresolved-symbol',
        source: 'JetIDE',
      }));
      monaco.editor.setModelMarkers(model, 'jetide-unresolved', markers);
    } else {
      modelUnresolvedMap.delete(uri);
      monaco.editor.setModelMarkers(model, 'jetide-unresolved', []);
    }
  } catch (e) {
    if (!(e instanceof TypeError)) console.error('Error scanning unresolved symbols', e);   // TypeError = backend offline, the watchdog handles it
  }
}

/**
 * IntelliJ-style Optimize Imports (Ctrl+Alt+O):
 * Removes unreferenced imports, sorts and groups imports cleanly per language standards.
 */
/** Keeps everything above the first import (shebang, docstring, 'use client', license) exactly where it is. */
export function optimizeImports(code: string, language: string): string {
  if (!code || !language) return code;
  if (language === 'java') return optimizeImportsRaw(code, language);
  const isPy = language === 'python';
  if (!isPy && !['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) return code;
  const lines = code.split('\n');
  const first = lines.findIndex((l) => (isPy ? /^(?:import|from)\s/ : /^import\s/).test(l));
  if (first <= 0) return optimizeImportsRaw(code, language);
  return lines.slice(0, first).join('\n') + '\n' + optimizeImportsRaw(lines.slice(first).join('\n'), language);
}

function optimizeImportsRaw(code: string, language: string): string {
  if (!code || !language) return code;

  // 1. JAVA
  if (language === 'java') {
    const lines = code.split('\n');
    let packageText = '';
    const headerLines: string[] = [];
    const importLines: string[] = [];
    const bodyLines: string[] = [];
    let pastPackage = false;

    // Locate package line
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!pastPackage && trimmed.startsWith('package ') && trimmed.endsWith(';')) {
        packageText = trimmed;
        pastPackage = true;
      } else if (!pastPackage && (trimmed.startsWith('/*') || trimmed.startsWith('//') || trimmed.startsWith('*'))) {
        headerLines.push(lines[i]);
      } else if (trimmed.startsWith('import ') && trimmed.endsWith(';')) {
        pastPackage = true;
        importLines.push(trimmed);
      } else {
        if (trimmed.length > 0) pastPackage = true;
        bodyLines.push(lines[i]);
      }
    }

    if (importLines.length === 0) return code;

    const body = bodyLines.join('\n');
    const keptImports: string[] = [];

    for (const imp of importLines) {
      if (imp.includes('.*')) {
        keptImports.push(imp);
        continue;
      }
      const match = imp.match(/import\s+(?:static\s+)?(?:[a-zA-Z0-9_.]+\.)([a-zA-Z0-9_]+);/);
      if (match) {
        const simpleName = match[1];
        if (new RegExp(`\\b${escapeRegex(simpleName)}\\b`).test(body)) {
          keptImports.push(imp);
        }
      } else {
        keptImports.push(imp);
      }
    }

    const getGroup = (stmt: string): number => {
      if (stmt.startsWith('import static ')) return 4;
      if (stmt.startsWith('import java.') || stmt.startsWith('import javax.')) return 1;
      if (stmt.startsWith('import org.') || stmt.startsWith('import com.')) return 2;
      return 3;
    };

    const g1 = keptImports.filter(s => getGroup(s) === 1).sort();
    const g2 = keptImports.filter(s => getGroup(s) === 2).sort();
    const g3 = keptImports.filter(s => getGroup(s) === 3).sort();
    const g4 = keptImports.filter(s => getGroup(s) === 4).sort();

    const importSections: string[] = [];
    if (g1.length) importSections.push(g1.join('\n'));
    if (g2.length) importSections.push(g2.join('\n'));
    if (g3.length) importSections.push(g3.join('\n'));
    if (g4.length) importSections.push(g4.join('\n'));

    const formattedImports = importSections.join('\n\n');

    let firstBodyIdx = 0;
    while (firstBodyIdx < bodyLines.length && bodyLines[firstBodyIdx].trim() === '') {
      firstBodyIdx++;
    }
    const cleanBody = bodyLines.slice(firstBodyIdx).join('\n');

    let result = '';
    if (headerLines.length > 0) {
      result += headerLines.join('\n').trim() + '\n\n';
    }
    if (packageText) {
      result += packageText + '\n\n';
    }
    if (formattedImports) {
      result += formattedImports + '\n\n';
    }
    result += cleanBody;
    return result;
  }

  // 2. TYPESCRIPT / JAVASCRIPT / REACT
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
    const lines = code.split('\n');
    const importEntries: Array<{ raw: string; isSideEffect?: boolean }> = [];
    const nonImportLines: string[] = [];

    const singleImportRegex = /^\s*import\s+(?:(\*\s+as\s+[a-zA-Z0-9_]+)|([a-zA-Z0-9_]+)(?:\s*,\s*\{([^}]*)\})?|\{([^}]*)\})\s+from\s+['"]([^'"]+)['"];?/;
    const sideEffectRegex = /^\s*import\s+['"]([^'"]+)['"];?/;

    let inMultilineImport = false;
    let multilineAccum = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      if (inMultilineImport) {
        multilineAccum += ' ' + trimmed;
        if (trimmed.includes('from ') || trimmed.includes(';')) {
          inMultilineImport = false;
          importEntries.push({ raw: multilineAccum });
          multilineAccum = '';
        }
        continue;
      }

      if (/^\s*import\s+/.test(trimmed) && !trimmed.includes('from ') && !sideEffectRegex.test(trimmed)) {
        inMultilineImport = true;
        multilineAccum = trimmed;
        continue;
      }

      if (sideEffectRegex.test(trimmed)) {
        importEntries.push({ raw: trimmed, isSideEffect: true });
      } else if (singleImportRegex.test(trimmed)) {
        importEntries.push({ raw: trimmed });
      } else {
        nonImportLines.push(line);
      }
    }

    if (importEntries.length === 0) return code;

    const body = nonImportLines.join('\n');
    const keptImports: string[] = [];

    for (const entry of importEntries) {
      if (entry.isSideEffect) {
        keptImports.push(entry.raw);
        continue;
      }

      const match = entry.raw.match(singleImportRegex);
      if (!match) {
        keptImports.push(entry.raw);
        continue;
      }

      const namespaceImport = match[1];
      const defaultImport = match[2];
      const namedImports1 = match[3];
      const namedImports2 = match[4];
      const source = match[5];

      if (namespaceImport) {
        const name = namespaceImport.replace(/\*\s+as\s+/, '').trim();
        if (new RegExp(`\\b${escapeRegex(name)}\\b`).test(body)) {
          keptImports.push(entry.raw);
        }
        continue;
      }

      let keptDefault: string | null = null;
      if (defaultImport) {
        if (new RegExp(`\\b${escapeRegex(defaultImport)}\\b`).test(body)) {
          keptDefault = defaultImport;
        }
      }

      const rawNamed = (namedImports1 || namedImports2 || '').trim();
      const keptNamed: string[] = [];
      if (rawNamed) {
        const specifiers = rawNamed.split(',').map(s => s.trim()).filter(Boolean);
        for (const spec of specifiers) {
          const parts = spec.split(/\s+as\s+/);
          const usedIdentifier = parts[parts.length - 1].trim();
          if (new RegExp(`\\b${escapeRegex(usedIdentifier)}\\b`).test(body)) {
            keptNamed.push(spec);
          }
        }
      }

      if (!keptDefault && keptNamed.length === 0) {
        continue;
      }

      let rebuilt = 'import ';
      if (keptDefault && keptNamed.length > 0) {
        rebuilt += `${keptDefault}, { ${keptNamed.join(', ')} } from '${source}';`;
      } else if (keptDefault) {
        rebuilt += `${keptDefault} from '${source}';`;
      } else {
        rebuilt += `{ ${keptNamed.join(', ')} } from '${source}';`;
      }
      keptImports.push(rebuilt);
    }

    const isRelative = (stmt: string) => /from\s+['"]\.\.?\//.test(stmt) || /import\s+['"]\.\.?\//.test(stmt);
    const thirdParty = keptImports.filter(s => !isRelative(s)).sort();
    const relative = keptImports.filter(s => isRelative(s)).sort();

    const sections: string[] = [];
    if (thirdParty.length) sections.push(thirdParty.join('\n'));
    if (relative.length) sections.push(relative.join('\n'));

    const formattedImports = sections.join('\n\n');

    let firstNonEmpty = 0;
    while (firstNonEmpty < nonImportLines.length && nonImportLines[firstNonEmpty].trim() === '') {
      firstNonEmpty++;
    }
    const cleanBody = nonImportLines.slice(firstNonEmpty).join('\n');

    return (formattedImports ? formattedImports + '\n\n' : '') + cleanBody;
  }

  // 3. PYTHON
  if (language === 'python') {
    const lines = code.split('\n');
    const importLines: string[] = [];
    const nonImportLines: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      // top-level, single-line, comment-free imports only; anything indented / parenthesised / continued stays untouched
      if (line === trimmed && /^(?:import\s+[a-zA-Z0-9_.]+|from\s+[a-zA-Z0-9_.]+\s+import\s+)/.test(trimmed) && !/[(\\]\s*$/.test(trimmed) && !trimmed.includes('#')) {
        importLines.push(trimmed);
      } else {
        nonImportLines.push(line);
      }
    }

    if (importLines.length === 0) return code;

    const body = nonImportLines.join('\n');
    const keptImports: string[] = [];

    for (const imp of importLines) {
      if (/^from\s+([a-zA-Z0-9_.]+)\s+import\s+(.+)$/.test(imp)) {
        const match = imp.match(/^from\s+([a-zA-Z0-9_.]+)\s+import\s+(.+)$/);
        if (!match) continue;
        const mod = match[1];
        const rawNames = match[2];
        if (rawNames.trim() === '*') {
          keptImports.push(imp);
          continue;
        }
        const names = rawNames.split(',').map(n => n.trim()).filter(Boolean);
        const usedNames: string[] = [];
        for (const n of names) {
          const aliasMatch = n.match(/([a-zA-Z0-9_]+)\s+as\s+([a-zA-Z0-9_]+)/);
          const checkSymbol = aliasMatch ? aliasMatch[2] : n;
          if (new RegExp(`\\b${escapeRegex(checkSymbol)}\\b`).test(body)) {
            usedNames.push(n);
          }
        }
        if (usedNames.length > 0) {
          keptImports.push(`from ${mod} import ${usedNames.join(', ')}`);
        }
      } else if (/^import\s+([a-zA-Z0-9_.]+(?:\s+as\s+([a-zA-Z0-9_]+))?)/.test(imp)) {
        const match = imp.match(/^import\s+([a-zA-Z0-9_.]+(?:\s+as\s+([a-zA-Z0-9_]+))?)/);
        if (!match) continue;
        const checkSymbol = match[2] || match[1].split('.')[0];
        if (new RegExp(`\\b${escapeRegex(checkSymbol)}\\b`).test(body)) {
          keptImports.push(imp);
        }
      } else {
        keptImports.push(imp);
      }
    }

    const isLocal = (s: string) => s.includes('from .') || s.startsWith('import .');
    const standardOrThird = keptImports.filter(s => !isLocal(s)).sort();
    const local = keptImports.filter(s => isLocal(s)).sort();

    const sections: string[] = [];
    if (standardOrThird.length) sections.push(standardOrThird.join('\n'));
    if (local.length) sections.push(local.join('\n'));

    const formattedImports = sections.join('\n');

    let firstBodyIdx = 0;
    while (firstBodyIdx < nonImportLines.length && nonImportLines[firstBodyIdx].trim() === '') {
      firstBodyIdx++;
    }
    const cleanBody = nonImportLines.slice(firstBodyIdx).join('\n');

    return (formattedImports ? formattedImports + '\n\n' : '') + cleanBody;
  }

  return code;
}
