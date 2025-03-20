import React, { useMemo } from 'react';
import { ChevronRight, Folder, FileCode, Box, Braces } from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { useDocumentSymbols, DocSymbol } from '../../hooks/useDocumentSymbols';
import { useDebouncedTabContent, useCursorPosition } from '../../store/tabStore';

interface BreadcrumbsProps {
  filePath: string;
  workspacePath?: string;
  cursorLine?: number;
  code?: string;
  language?: string;
  symbols?: DocSymbol[] | null;
}

interface CrumbItem {
  label: string;
  isFolder: boolean;
  isFile: boolean;
  isSymbol?: boolean;
}

export const Breadcrumbs: React.FC<BreadcrumbsProps> = ({
  filePath,
  workspacePath,
  language,
  symbols,
}) => {
  const cursorLine = useCursorPosition().line;
  const code = useDebouncedTabContent(filePath, 300);      // tab id === file path
  const fetchedSymbols = useDocumentSymbols(filePath, language, code, workspacePath);
  const activeSymbols = symbols !== undefined ? symbols : fetchedSymbols;

  const crumbs = useMemo<CrumbItem[]>(() => {
    if (!filePath) return [];

    let relative = filePath;
    if (workspacePath) {
      const normWs = workspacePath.replace(/\\/g, '/');
      const normFile = filePath.replace(/\\/g, '/');
      if (normFile.startsWith(normWs)) {
        relative = normFile.substring(normWs.length).replace(/^\//, '');
      }
    }

    const segments = relative.split(/[\\/]/).filter(Boolean);
    const items: CrumbItem[] = segments.map((seg, i) => {
      const isLast = i === segments.length - 1;
      return {
        label: seg,
        isFolder: !isLast,
        isFile: isLast,
      };
    });

    // Extract current symbol at cursorLine using deepest symbol where line <= cursorLine <= endLine
    let currentSymbol = '';
    if (activeSymbols && activeSymbols.length > 0) {
      let best: DocSymbol | null = null;
      for (const s of activeSymbols) {
        if (s.line <= cursorLine && cursorLine <= s.endLine) {
          if (
            !best ||
            s.depth > best.depth ||
            (s.depth === best.depth && s.endLine - s.line < best.endLine - best.line)
          ) {
            best = s;
          }
        }
      }
      if (best) {
        currentSymbol = best.name;
      }
    } else if (code && cursorLine) {
      const lines = code.split('\n');
      for (let i = 0; i < Math.min(cursorLine, lines.length); i++) {
        const l = lines[i].trim();
        const classMatch = l.match(
          /(?:export\s+)?(?:default\s+)?(?:class|interface|type|enum)\s+([A-Za-z0-9_]+)/
        );
        if (classMatch) {
          currentSymbol = classMatch[1];
          continue;
        }
        const fnMatch = l.match(
          /(?:export\s+)?(?:const|function|def|public|private|protected)\s+([A-Za-z0-9_]+)\s*[:=(]/
        );
        if (fnMatch) {
          currentSymbol = fnMatch[1];
        }
      }
    }

    if (currentSymbol) {
      items.push({
        label: currentSymbol,
        isFolder: false,
        isFile: false,
        isSymbol: true,
      });
    }

    return items;
  }, [filePath, workspacePath, cursorLine, code, activeSymbols]);

  if (crumbs.length === 0) return null;

  return (
    <div className="h-6 bg-[#26282b] border-b border-jb-border/70 px-2.5 flex items-center gap-1 text-[11px] text-jb-textDim overflow-x-auto no-scrollbar select-none shrink-0 font-sans">
      {crumbs.map((crumb, idx) => {
        const isLast = idx === crumbs.length - 1;
        return (
          <React.Fragment key={idx}>
            {idx > 0 && <ChevronRight className="w-3 h-3 text-jb-textDim/50 shrink-0" />}
            <div
              className={`flex items-center gap-1.5 px-1 py-0.5 rounded hover:bg-jb-hover/60 hover:text-white transition-colors cursor-pointer truncate ${
                isLast ? 'text-white font-medium' : 'text-jb-textMuted'
              }`}
            >
              {crumb.isFolder ? (
                <Folder className="w-3 h-3 text-jb-amber shrink-0" />
              ) : crumb.isFile ? (
                <span className="shrink-0 scale-90">{getFileIcon(crumb.label)}</span>
              ) : (
                <Braces className="w-3 h-3 text-jb-purple shrink-0" />
              )}
              <span className="truncate max-w-[140px]">{crumb.label}</span>
            </div>
          </React.Fragment>
        );
      })}
    </div>
  );
};
