import * as fs from 'fs';

export interface SymbolDefinition {
  name: string;
  kind: 'class' | 'interface' | 'component' | 'function' | 'method' | 'variable' | 'type' | 'annotation';
  filePath: string;
  line: number;
  column: number;
  signature: string;
  doc: string;
}

// Extract preceding documentation comments (Javadoc, docstrings, or // comments)
export function extractPrecedingDoc(lines: string[], targetLineIdx: number): string {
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

export function parseFileSymbols(filePath: string, ext: string, addSymbol: (sym: SymbolDefinition) => void) {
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
