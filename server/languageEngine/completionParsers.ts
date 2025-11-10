import * as path from 'path';
import type { WorkspaceSymbol } from './languageCompletionEngine';

export function parseJavaLine(
  line: string, filePath: string, packageName: string,
  symbolMap: Map<string, WorkspaceSymbol>, currentSymbol: WorkspaceSymbol | null
): WorkspaceSymbol | null {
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
    return currentSymbol;
  }

  // Class, Interface, Record, Enum declaration
  const classMatch = line.match(/(?:public|protected|private)?\s*(?:static)?\s*(?:abstract|final)?\s*(class|interface|record|enum)\s+([A-Za-z0-9_]+)/);
  if (classMatch) {
    const kind = classMatch[1] as any;
    const className = classMatch[2];
    const next: WorkspaceSymbol = {
      name: className,
      kind: kind === 'class' ? 'class' : kind === 'interface' ? 'interface' : kind === 'enum' ? 'enum' : 'record',
      filePath,
      language: 'java',
      methods: [],
      fields: [],
      importStatement: packageName ? `import ${packageName}.${className};` : undefined,
    };
    symbolMap.set(className, next);

    // If record, parse components as fields and accessor methods: record Foo(String id, int count)
    const recordParen = line.match(/record\s+[A-Za-z0-9_]+\s*\(([^)]*)\)/);
    if (recordParen) {
      const rParams = recordParen[1].split(',');
      for (const rp of rParams) {
        const rMatch = rp.trim().match(/([\w<>\[\], ?]+)\s+([a-zA-Z0-9_]+)$/);
        if (rMatch) {
          const rType = rMatch[1].trim();
          const rName = rMatch[2].trim();
          next.fields.push({ name: rName, type: rType });
          next.methods.push({
            name: `${rName}()`,
            sig: `${rType} ${rName}()`,
            doc: `Record accessor for ${rName}`,
            returnType: rType,
          });
        }
      }
    }
    return next;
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
        return currentSymbol;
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
  return currentSymbol;
}

export function parsePythonLine(
  line: string, filePath: string,
  symbolMap: Map<string, WorkspaceSymbol>, currentSymbol: WorkspaceSymbol | null
): WorkspaceSymbol | null {
  const pyClass = line.match(/^class\s+([A-Za-z0-9_]+)(?:\(([^)]*)\))?:/);
  if (pyClass) {
    const className = pyClass[1];
    const next: WorkspaceSymbol = {
      name: className,
      kind: 'class',
      filePath,
      language: 'python',
      methods: [],
      fields: [],
    };
    symbolMap.set(className, next);
    return next;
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
      return currentSymbol;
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
  return currentSymbol;
}

export function parseTsLine(
  line: string, filePath: string,
  symbolMap: Map<string, WorkspaceSymbol>, currentSymbol: WorkspaceSymbol | null
): WorkspaceSymbol | null {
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
    const next: WorkspaceSymbol = {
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
    symbolMap.set(className, next);
    return next;
  }

  // Interface declaration
  const tsIface = line.match(/(?:export\s+)?interface\s+([A-Za-z0-9_]+)/);
  if (tsIface) {
    const ifaceName = tsIface[1];
    const next: WorkspaceSymbol = {
      name: ifaceName,
      kind: 'interface',
      filePath,
      language: 'typescript',
      methods: [],
      fields: [],
      importStatement: `import { ${ifaceName} } from './${baseFileName}';`,
    };
    symbolMap.set(ifaceName, next);
    return next;
  }

  if (currentSymbol) {
    if (line === '}' || line.startsWith('}')) {
      return null;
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
      return currentSymbol;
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
  return currentSymbol;
}

export function parseCsharpLine(
  line: string, filePath: string,
  symbolMap: Map<string, WorkspaceSymbol>, currentSymbol: WorkspaceSymbol | null
): WorkspaceSymbol | null {
  const csClass = line.match(/(?:public|private|internal)?\s*(?:static)?\s*(class|interface|struct|record)\s+([A-Za-z0-9_]+)/);
  if (csClass) {
    const className = csClass[2];
    const next: WorkspaceSymbol = {
      name: className,
      kind: csClass[1] === 'interface' ? 'interface' : 'class',
      filePath,
      language: 'csharp',
      methods: [],
      fields: [],
    };
    symbolMap.set(className, next);
    return next;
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
  return currentSymbol;
}

export function parseGoLine(
  line: string, filePath: string,
  symbolMap: Map<string, WorkspaceSymbol>, currentSymbol: WorkspaceSymbol | null
): WorkspaceSymbol | null {
  const goType = line.match(/^type\s+([A-Za-z0-9_]+)\s+(struct|interface)/);
  if (goType) {
    const typeName = goType[1];
    const next: WorkspaceSymbol = {
      name: typeName,
      kind: goType[2] === 'interface' ? 'interface' : 'struct',
      filePath,
      language: 'go',
      methods: [],
      fields: [],
    };
    symbolMap.set(typeName, next);
    return next;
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
  return currentSymbol;
}

export function parseRustLine(
  line: string, filePath: string,
  symbolMap: Map<string, WorkspaceSymbol>, currentSymbol: WorkspaceSymbol | null
): WorkspaceSymbol | null {
  const rustStruct = line.match(/(?:pub\s+)?(struct|enum|trait)\s+([A-Za-z0-9_]+)/);
  if (rustStruct) {
    const structName = rustStruct[2];
    const next: WorkspaceSymbol = {
      name: structName,
      kind: rustStruct[1] === 'trait' ? 'interface' : 'struct',
      filePath,
      language: 'rust',
      methods: [],
      fields: [],
    };
    symbolMap.set(structName, next);
    return next;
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
  return currentSymbol;
}
