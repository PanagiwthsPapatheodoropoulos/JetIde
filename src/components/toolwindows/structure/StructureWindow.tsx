import React from 'react';
import { useIDE } from '../../../context/IDEContext';
import {
  JavaClassIcon,
  JavaInterfaceIcon,
  JavaEnumIcon,
  JavaRecordIcon,
  JavaAnnotationIcon,
} from '../../icons/FileIcons';
import { useDocumentSymbols } from '../../../hooks/useDocumentSymbols';
import { useDebouncedTabContent } from '../../../store/tabStore';

export type StructureSymbolKind =
  | 'class'
  | 'interface'
  | 'enum'
  | 'record'
  | 'annotation'
  | 'method'
  | 'function'
  | 'field'
  | 'variable'
  | 'property'
  | 'package'
  | 'constant';

interface SymbolItem {
  name: string;
  kind: StructureSymbolKind;
  line: number;
  depth?: number;
}

const KIND_MAP: Record<number, StructureSymbolKind> = {
  2: 'package',     // Module
  3: 'package',     // Namespace
  4: 'package',     // Package
  5: 'class',       // Class
  6: 'method',      // Method
  7: 'property',    // Property
  8: 'field',       // Field (member variable)
  9: 'method',      // Constructor
  10: 'enum',       // Enum
  11: 'interface',  // Interface
  12: 'function',   // Function
  13: 'variable',   // Variable
  14: 'constant',   // Constant
  22: 'constant',   // EnumMember
  23: 'class',      // Struct
};

export const StructureWindow: React.FC = () => {
  const { activeTab, workspacePath } = useIDE();

  const parseSymbols = (content: string, lang: string): SymbolItem[] => {
    const symbols: SymbolItem[] = [];
    const lines = content.split('\n');

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Package / Module
      const pkgMatch = line.match(/^\s*package\s+([A-Za-z0-9_.]+);?/);
      if (pkgMatch) {
        symbols.push({ name: pkgMatch[1], kind: 'package', line: i + 1, depth: 0 });
        continue;
      }

      // Interfaces
      const ifaceMatch = line.match(/^\s*(?:export\s+)?(?:public\s+)?interface\s+([A-Za-z0-9_]+)/);
      if (ifaceMatch) {
        symbols.push({ name: ifaceMatch[1], kind: 'interface', line: i + 1, depth: 0 });
        continue;
      }

      // Enums
      const enumMatch = line.match(/^\s*(?:export\s+)?(?:public\s+)?enum\s+([A-Za-z0-9_]+)/);
      if (enumMatch) {
        symbols.push({ name: enumMatch[1], kind: 'enum', line: i + 1, depth: 0 });
        continue;
      }

      // Records
      const recordMatch = line.match(/^\s*(?:export\s+)?(?:public\s+)?record\s+([A-Za-z0-9_]+)/);
      if (recordMatch) {
        symbols.push({ name: recordMatch[1], kind: 'record', line: i + 1, depth: 0 });
        continue;
      }

      // Classes
      const classMatch = line.match(/^\s*(?:export\s+)?(?:public\s+)?(?:abstract\s+)?class\s+([A-Za-z0-9_]+)/);
      if (classMatch) {
        symbols.push({ name: classMatch[1], kind: 'class', line: i + 1, depth: 0 });
        continue;
      }

      // Python Functions / Methods
      const pyDefMatch = line.match(/^(\s*)def\s+([A-Za-z0-9_]+)\s*\(/);
      if (pyDefMatch) {
        const isMethod = pyDefMatch[1].length > 0;
        symbols.push({
          name: pyDefMatch[2] + '()',
          kind: isMethod ? 'method' : 'function',
          line: i + 1,
          depth: isMethod ? 1 : 0,
        });
        continue;
      }

      // Standalone JS/TS functions
      const funcMatch = line.match(/^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z0-9_]+)\s*\(/);
      if (funcMatch) {
        symbols.push({ name: funcMatch[1] + '()', kind: 'function', line: i + 1, depth: 0 });
        continue;
      }

      // Java / C# / TS Methods
      const methodMatch = line.match(/^\s*(?:(?:public|private|protected|static|final|abstract|async|override|default|synchronized)\s+)+[\w<>[\]?]+\s+([A-Za-z0-9_]+)\s*\([^)]*\)\s*(?:throws\s+[\w,\s]+)?\s*\{?/);
      if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'synchronized', 'return'].includes(methodMatch[1])) {
        symbols.push({ name: methodMatch[1] + '()', kind: 'method', line: i + 1, depth: 1 });
        continue;
      }

      // Java / TS / C# Member Fields (Variables)
      if (!line.includes('(') && !line.includes(')')) {
        const fieldMatch = line.match(/^\s*(?:(?:public|private|protected|static|final|readonly|transient|volatile)\s+)+([\w<>[\]?]+)\s+([A-Za-z0-9_]+)\s*(?:=.*)?;?$/);
        if (fieldMatch && !['class', 'interface', 'enum', 'record', 'return', 'package'].includes(fieldMatch[1])) {
          symbols.push({ name: `${fieldMatch[2]}: ${fieldMatch[1]}`, kind: 'field', line: i + 1, depth: 1 });
          continue;
        }
      }
    }

    return symbols;
  };

  const content = useDebouncedTabContent(activeTab?.id, 300);
  const lsp = useDocumentSymbols(activeTab?.path, activeTab?.language, content, workspacePath);
  const fallback = React.useMemo(
    () => (activeTab ? parseSymbols(content, activeTab.language) : []),
    [content, activeTab?.language]
  );

  const isNoisySymbol = (name: string) => {
    const trimmed = (name || '').trim();
    if (!trimmed || trimmed === '<unknown>' || trimmed === '<anonymous>' || trimmed === '<function>') return true;
    if (trimmed.startsWith('"') || trimmed.startsWith("'")) return true;
    if (/\b(?:callback|anonymous)\b/i.test(trimmed)) return true;
    if (/\.(?:forEach|catch|then|map|filter|reduce|find|some|every)\b/i.test(trimmed)) return true;
    return false;
  };

  const rawSymbols: Array<SymbolItem & { depth?: number }> = lsp
    ? lsp
        .filter((s) => !isNoisySymbol(s.name))
        .map((s) => ({
          name: s.name,
          kind: KIND_MAP[s.kind] ?? 'variable',
          line: s.line,
          depth: s.depth,
        }))
    : fallback;

  const symbols = React.useMemo(() => {
    return [...rawSymbols].sort((a, b) => a.line - b.line);
  }, [rawSymbols]);

  const renderSymbolBadge = (kind: StructureSymbolKind) => {
    switch (kind) {
      case 'class':
        return <JavaClassIcon className="w-3.5 h-3.5 shrink-0" />;
      case 'interface':
        return <JavaInterfaceIcon className="w-3.5 h-3.5 shrink-0" />;
      case 'enum':
        return <JavaEnumIcon className="w-3.5 h-3.5 shrink-0" />;
      case 'record':
        return <JavaRecordIcon className="w-3.5 h-3.5 shrink-0" />;
      case 'annotation':
        return <JavaAnnotationIcon className="w-3.5 h-3.5 shrink-0" />;
      case 'method':
        return (
          <span
            className="w-3.5 h-3.5 rounded-[3px] bg-purple-500/20 text-purple-400 border border-purple-500/30 flex items-center justify-center font-mono text-[9.5px] font-bold shrink-0"
            title="Method"
          >
            m
          </span>
        );
      case 'function':
        return (
          <span
            className="w-3.5 h-3.5 rounded-[3px] bg-indigo-500/20 text-indigo-400 border border-indigo-500/30 flex items-center justify-center font-mono text-[8.5px] font-bold shrink-0"
            title="Function"
          >
            fn
          </span>
        );
      case 'field':
        return (
          <span
            className="w-3.5 h-3.5 rounded-[3px] bg-cyan-500/20 text-cyan-400 border border-cyan-500/30 flex items-center justify-center font-mono text-[9.5px] font-bold shrink-0"
            title="Field (Member Variable)"
          >
            f
          </span>
        );
      case 'variable':
        return (
          <span
            className="w-3.5 h-3.5 rounded-[3px] bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center font-mono text-[9.5px] font-bold shrink-0"
            title="Variable"
          >
            v
          </span>
        );
      case 'property':
        return (
          <span
            className="w-3.5 h-3.5 rounded-[3px] bg-fuchsia-500/20 text-fuchsia-400 border border-fuchsia-500/30 flex items-center justify-center font-mono text-[9.5px] font-bold shrink-0"
            title="Property"
          >
            p
          </span>
        );
      case 'package':
        return (
          <span
            className="w-3.5 h-3.5 rounded-[3px] bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center font-mono text-[8px] font-bold shrink-0"
            title="Package"
          >
            pkg
          </span>
        );
      case 'constant':
        return (
          <span
            className="w-3.5 h-3.5 rounded-[3px] bg-amber-500/20 text-amber-300 border border-amber-500/30 flex items-center justify-center font-mono text-[9.5px] font-bold shrink-0"
            title="Constant"
          >
            c
          </span>
        );
      default:
        return (
          <span className="w-3.5 h-3.5 rounded-[3px] bg-jb-hover text-jb-textDim flex items-center justify-center font-mono text-[9.5px] shrink-0">
            •
          </span>
        );
    }
  };

  return (
    <div className="w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden font-sans">
      {/* HEADER */}
      <div className="h-9 px-3 border-b border-jb-border flex items-center justify-between bg-jb-sidebar text-jb-text">
        <span className="font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted">Structure</span>
        <span className="text-[11px] text-jb-textDim truncate">{activeTab?.name || 'No file'}</span>
      </div>

      {/* SYMBOLS TREE */}
      <div className="flex-1 overflow-y-auto p-1">
        {symbols.length === 0 ? (
          <div className="p-4 text-center text-jb-textDim text-[12px]">
            No symbols detected in {activeTab?.name || 'editor'}
          </div>
        ) : (
          symbols.map((s, idx) => (
            <div
              key={idx}
              style={{ paddingLeft: 10 + (s.depth ?? 0) * 12 }}
              onClick={() => {
                window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line: s.line } }));
              }}
              className="px-2.5 py-1.5 rounded hover:bg-jb-hover cursor-pointer flex items-center justify-between text-[12px] group"
            >
              <div className="flex items-center gap-2 truncate">
                {renderSymbolBadge(s.kind)}
                <span className="truncate text-jb-text group-hover:text-white font-mono">{s.name}</span>
              </div>
              <span className="text-[11px] text-jb-textDim font-mono">:{s.line}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
