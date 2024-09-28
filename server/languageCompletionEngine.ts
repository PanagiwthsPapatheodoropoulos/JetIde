import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveDesktopDir } from './platform';
import { listFilesAsync } from './languageDefinitionEngine';
import { BoundedMap } from './boundedMap';
import { contentEpoch } from './fsEpoch';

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

export function parseContentForSymbols(filePath: string, ext: string, content: string, symbolMap: Map<string, WorkspaceSymbol>, workspacePath: string) {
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

      // 1. JAVA
      if (ext === '.java') {
        // Annotation declaration: public @interface MyAnnotation
        const annDecl = line.match(/(?:public)?\s*@interface\s+([A-Za-z0-9_]+)/);
        if (annDecl) {
          const annName = annDecl[1];
          symbolMap.set(`@${annName}`, {
            name: `@${annName}`,
            kind: 'annotation',
            filePath,
            language: 'java',
            methods: [],
            fields: [],
            importStatement: packageName ? `import ${packageName}.${annName};` : undefined,
          });
          continue;
        }

        // Class, Interface, Record, Enum declaration
        const classMatch = line.match(/(?:public|protected|private)?\s*(?:static)?\s*(?:abstract|final)?\s*(class|interface|record|enum)\s+([A-Za-z0-9_]+)/);
        if (classMatch) {
          const kind = classMatch[1] as any;
          const className = classMatch[2];
          currentSymbol = {
            name: className,
            kind: kind === 'class' ? 'class' : kind === 'interface' ? 'interface' : kind === 'enum' ? 'enum' : 'record',
            filePath,
            language: 'java',
            methods: [],
            fields: [],
            importStatement: packageName ? `import ${packageName}.${className};` : undefined,
          };
          symbolMap.set(className, currentSymbol);

          // If record, parse components as fields and accessor methods: record Foo(String id, int count)
          const recordParen = line.match(/record\s+[A-Za-z0-9_]+\s*\(([^)]*)\)/);
          if (recordParen) {
            const rParams = recordParen[1].split(',');
            for (const rp of rParams) {
              const rMatch = rp.trim().match(/([\w<>\[\], ?]+)\s+([a-zA-Z0-9_]+)$/);
              if (rMatch) {
                const rType = rMatch[1].trim();
                const rName = rMatch[2].trim();
                currentSymbol.fields.push({ name: rName, type: rType });
                currentSymbol.methods.push({
                  name: `${rName}()`,
                  sig: `${rType} ${rName}()`,
                  doc: `Record accessor for ${rName}`,
                  returnType: rType,
                });
              }
            }
          }
          continue;
        }

        if (currentSymbol) {
          // Java Method: public ReturnType methodName(ArgType a, ArgType b) or interface method ReturnType methodName(...)
          const methodMatch = line.match(/(?:(?:public|protected|private)\s+)?(?:static\s+)?(?:final\s+)?(?:synchronized\s+)?(?:default\s+)?([\w<>\[\], ?]+)\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*throws\s+[^{;]+)?/);
          if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'return', 'throw', 'new', 'class', 'interface', 'record', 'enum'].includes(methodMatch[2])) {
            const rawReturnType = methodMatch[1].trim();
            const methodName = methodMatch[2].trim();
            const params = methodMatch[3].trim();
            if (!['class', 'interface', 'record', 'new', 'return', 'package', 'import'].includes(rawReturnType) && methodName !== currentSymbol.name) {
              currentSymbol.methods.push({
                name: `${methodName}(${params})`,
                sig: `${rawReturnType} ${methodName}(${params})`,
                doc: `Method in ${currentSymbol.name} returning ${rawReturnType}`,
                returnType: rawReturnType,
              });
              continue;
            }
          }

          // Java Field: private final CompanyBlocklistService blocklistService;
          const fieldMatch = line.match(/(?:(?:public|private|protected)\s+)?(?:static\s+)?(?:final\s+)?([\w<>\[\], ?]+)\s+([a-zA-Z0-9_]+)\s*(?:=|;)/);
          if (fieldMatch && !line.includes('(') && !['return', 'throw', 'new', 'import', 'package', 'class', 'interface'].includes(fieldMatch[1].trim())) {
            const fieldType = fieldMatch[1].trim();
            const fieldName = fieldMatch[2].trim();
            if (!['class', 'interface', 'record', 'return', 'case', 'break'].includes(fieldName)) {
              currentSymbol.fields.push({
                name: fieldName,
                type: fieldType,
              });

              // Automatically provide getter/setter representation
              const cap = fieldName.charAt(0).toUpperCase() + fieldName.slice(1);
              const getterPrefix = fieldType === 'boolean' ? 'is' : 'get';
              currentSymbol.methods.push({
                name: `${getterPrefix}${cap}()`,
                sig: `${fieldType} ${getterPrefix}${cap}()`,
                doc: `Getter for ${fieldName} in ${currentSymbol.name}`,
                returnType: fieldType,
              });
              currentSymbol.methods.push({
                name: `set${cap}(${fieldType} ${fieldName})`,
                sig: `void set${cap}(${fieldType} ${fieldName})`,
                doc: `Setter for ${fieldName} in ${currentSymbol.name}`,
                returnType: 'void',
              });
            }
          }
        }
      }

      // 2. PYTHON
      else if (ext === '.py') {
        const pyClass = line.match(/^class\s+([A-Za-z0-9_]+)(?:\(([^)]*)\))?:/);
        if (pyClass) {
          const className = pyClass[1];
          currentSymbol = {
            name: className,
            kind: 'class',
            filePath,
            language: 'python',
            methods: [],
            fields: [],
          };
          symbolMap.set(className, currentSymbol);
          continue;
        }

        if (currentSymbol) {
          // Method in class
          const methodMatch = line.match(/^\s+def\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*->\s*([^:]+))?:/);
          if (methodMatch) {
            const methodName = methodMatch[1];
            const params = methodMatch[2].replace(/^self,?\s*/, '');
            const ret = methodMatch[3] ? ` -> ${methodMatch[3].trim()}` : '';
            currentSymbol.methods.push({
              name: `${methodName}(${params})`,
              sig: `def ${methodName}(${params})${ret}`,
              doc: `Method in Python class ${currentSymbol.name}`,
            });
            continue;
          }

          // Field in __init__: self.username = ...
          const attrMatch = line.match(/^\s+self\.([a-zA-Z0-9_]+)\s*=/);
          if (attrMatch) {
            const attrName = attrMatch[1];
            if (!currentSymbol.fields.some(f => f.name === attrName)) {
              currentSymbol.fields.push({
                name: attrName,
                type: 'attribute',
              });
            }
          }
        }

        // Custom Decorator function: def my_decorator(func):
        const decMatch = line.match(/^def\s+([a-zA-Z0-9_]+)\s*\([^)]*func[^)]*\):/);
        if (decMatch) {
          symbolMap.set(`@${decMatch[1]}`, {
            name: `@${decMatch[1]}`,
            kind: 'decorator',
            filePath,
            language: 'python',
            methods: [],
            fields: [],
          });
        }
      }

      // 3. TYPESCRIPT / JAVASCRIPT / REACT TSX
      else if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
        const cleanRelPath = filePath.replace(/\\/g, '/').replace(/\.(tsx?|jsx?)$/, '');
        const baseFileName = path.basename(cleanRelPath);

        // Exported React component / function / hook:
        // export const Button: React.FC = ...
        // export const Button = (...) => ...
        // export function Button(...)
        // export const useMemo = ...
        const exportFnMatch = line.match(/^export\s+(?:const|function|let)\s+([A-Za-z0-9_]+)/);
        if (exportFnMatch) {
          const fnName = exportFnMatch[1];
          symbolMap.set(fnName, {
            name: fnName,
            kind: /^[A-Z]/.test(fnName) ? 'class' : 'function',
            filePath,
            language: 'typescript',
            methods: [],
            fields: [],
            importStatement: `import { ${fnName} } from './${baseFileName}';`,
          });
        }

        // Export default component / function
        const defaultFnMatch = line.match(/^export\s+default\s+(?:function)?\s*([A-Za-z0-9_]+)/);
        if (defaultFnMatch && defaultFnMatch[1]) {
          const defName = defaultFnMatch[1];
          symbolMap.set(defName, {
            name: defName,
            kind: /^[A-Z]/.test(defName) ? 'class' : 'function',
            filePath,
            language: 'typescript',
            methods: [],
            fields: [],
            importStatement: `import ${defName} from './${baseFileName}';`,
          });
        }

        // Class declaration
        const tsClass = line.match(/(?:export\s+)?(?:default\s+)?class\s+([A-Za-z0-9_]+)/);
        if (tsClass) {
          const className = tsClass[1];
          const isDefault = line.includes('default');
          currentSymbol = {
            name: className,
            kind: 'class',
            filePath,
            language: 'typescript',
            methods: [],
            fields: [],
            importStatement: isDefault
              ? `import ${className} from './${baseFileName}';`
              : `import { ${className} } from './${baseFileName}';`,
          };
          symbolMap.set(className, currentSymbol);
          continue;
        }

        // Interface declaration
        const tsIface = line.match(/(?:export\s+)?interface\s+([A-Za-z0-9_]+)/);
        if (tsIface) {
          const ifaceName = tsIface[1];
          currentSymbol = {
            name: ifaceName,
            kind: 'interface',
            filePath,
            language: 'typescript',
            methods: [],
            fields: [],
            importStatement: `import { ${ifaceName} } from './${baseFileName}';`,
          };
          symbolMap.set(ifaceName, currentSymbol);
          continue;
        }

        if (currentSymbol) {
          if (line === '}' || line.startsWith('}')) {
            currentSymbol = null;
            continue;
          }

          // Class or interface method
          const methodMatch = line.match(/(?:public|private|protected)?\s*(?:async\s+)?([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*:\s*([^;{]+))?/);
          if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(methodMatch[1])) {
            const methodName = methodMatch[1];
            const params = methodMatch[2];
            const ret = methodMatch[3] ? `: ${methodMatch[3].trim()}` : '';
            currentSymbol.methods.push({
              name: `${methodName}(${params})`,
              sig: `${methodName}(${params})${ret}`,
              doc: `Member in ${currentSymbol.name}`,
            });
            continue;
          }

          // Field or property: name: string; or name: number = 0; or name = 0;
          const propMatch = line.match(/(?:public|private|protected|readonly)?\s*([a-zA-Z0-9_]+)(?:\?)?(?:\s*:\s*([^;=]+))?(?:\s*=\s*[^;]+)?;/);
          if (propMatch && !['return', 'const', 'let', 'var', 'import', 'export'].includes(propMatch[1])) {
            currentSymbol.fields.push({
              name: propMatch[1],
              type: propMatch[2] ? propMatch[2].trim() : 'any',
            });
          }
        }
      }

      // 4. C#
      else if (ext === '.cs') {
        const csClass = line.match(/(?:public|private|internal)?\s*(?:static)?\s*(class|interface|struct|record)\s+([A-Za-z0-9_]+)/);
        if (csClass) {
          const className = csClass[2];
          currentSymbol = {
            name: className,
            kind: csClass[1] === 'interface' ? 'interface' : 'class',
            filePath,
            language: 'csharp',
            methods: [],
            fields: [],
          };
          symbolMap.set(className, currentSymbol);
          continue;
        }

        if (currentSymbol) {
          // C# Method
          const methodMatch = line.match(/(?:public|private|protected|internal)\s+(?:static\s+)?([\w<>\[\]]+)\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)/);
          if (methodMatch && !['if', 'for', 'while', 'switch'].includes(methodMatch[2])) {
            currentSymbol.methods.push({
              name: `${methodMatch[2]}(${methodMatch[3]})`,
              sig: `${methodMatch[1]} ${methodMatch[2]}(${methodMatch[3]})`,
              doc: `Method in ${currentSymbol.name}`,
            });
          }

          // C# Property: public string Name { get; set; }
          const propMatch = line.match(/(?:public|private|protected)\s+([\w<>\[\]]+)\s+([a-zA-Z0-9_]+)\s*\{\s*get/);
          if (propMatch) {
            currentSymbol.fields.push({
              name: propMatch[2],
              type: propMatch[1],
            });
          }
        }
      }

      // 5. GO
      else if (ext === '.go') {
        const goType = line.match(/^type\s+([A-Za-z0-9_]+)\s+(struct|interface)/);
        if (goType) {
          const typeName = goType[1];
          currentSymbol = {
            name: typeName,
            kind: goType[2] === 'interface' ? 'interface' : 'struct',
            filePath,
            language: 'go',
            methods: [],
            fields: [],
          };
          symbolMap.set(typeName, currentSymbol);
          continue;
        }

        // Go Receiver Method: func (u *User) GetName() string
        const goMethod = line.match(/^func\s+\(\w+\s+\*?([A-Za-z0-9_]+)\)\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)(?:\s*([^{]+))?/);
        if (goMethod) {
          const receiverType = goMethod[1];
          const methodName = goMethod[2];
          const params = goMethod[3];
          const ret = goMethod[4] ? ` ${goMethod[4].trim()}` : '';
          const existing = symbolMap.get(receiverType);
          if (existing) {
            existing.methods.push({
              name: `${methodName}(${params})`,
              sig: `func (${receiverType}) ${methodName}(${params})${ret}`,
              doc: `Method on ${receiverType}`,
            });
          }
        }
      }

      // 6. RUST
      else if (ext === '.rs') {
        const rustStruct = line.match(/(?:pub\s+)?(struct|enum|trait)\s+([A-Za-z0-9_]+)/);
        if (rustStruct) {
          const structName = rustStruct[2];
          currentSymbol = {
            name: structName,
            kind: rustStruct[1] === 'trait' ? 'interface' : 'struct',
            filePath,
            language: 'rust',
            methods: [],
            fields: [],
          };
          symbolMap.set(structName, currentSymbol);
          continue;
        }

        // Rust impl methods
        const implMatch = line.match(/^impl(?:\s+<[^>]+>)?\s+([A-Za-z0-9_]+)/);
        if (implMatch) {
          const targetType = implMatch[1];
          const existing = symbolMap.get(targetType);
          if (existing) currentSymbol = existing;
        }

        if (currentSymbol) {
          const rustFn = line.match(/(?:pub\s+)?fn\s+([a-zA-Z0-9_]+)\s*\(([^)]*)\)(?:\s*->\s*([^{]+))?/);
          if (rustFn) {
            const fnName = rustFn[1];
            const params = rustFn[2];
            const ret = rustFn[3] ? ` -> ${rustFn[3].trim()}` : '';
            currentSymbol.methods.push({
              name: `${fnName}(${params})`,
              sig: `pub fn ${fnName}(${params})${ret}`,
              doc: `Method on ${currentSymbol.name}`,
            });
          }
        }
      }
    }
  } catch {}
}
