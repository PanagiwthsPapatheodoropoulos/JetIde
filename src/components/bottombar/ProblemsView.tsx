import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useIDE } from '../../context/IDEContext';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Lightbulb,
  Copy,
  ExternalLink,
  Search,
  X,
  ChevronsDownUp,
  ChevronsUpDown,
} from 'lucide-react';
import { getIdeMarkers, subscribeDiagnostics, stripJsonc } from '../../utils/diagnostics';
import { getCachedLspDiagnostics } from '../../utils/monacoLspBridge';
import { tabStore, useContentVersion } from '../../store/tabStore';
import { useRunState } from '../../store/runStore';
import { parseCompilerOutput } from '../../utils/compilerOutput';
import { getFileIcon } from '../icons/FileIcons';

interface DiagnosticProblem {
  id: string;
  message: string;
  severity: 'error' | 'warning';
  fileName: string;
  filePath: string;
  line: number;
  col: number;
  source?: string;
  code?: string;
}

interface FileProblemGroup {
  key: string;
  filePath: string;
  fileName: string;
  directoryPath: string;
  problems: DiagnosticProblem[];
  errorCount: number;
  warningCount: number;
}

interface ContextMenuState {
  x: number;
  y: number;
  problem?: DiagnosticProblem;
  fileGroup?: FileProblemGroup;
}

function normalizeFsPath(p: string): string {
  if (!p) return '';
  let clean = p.replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/');
  if (/^\/[a-zA-Z]:/.test(clean)) {
    clean = clean.slice(1);
  }
  return clean.toLowerCase();
}

function parsePathInfo(filePath: string, fallbackFileName: string) {
  if (!filePath) {
    return { fileName: fallbackFileName || 'File', directoryPath: '' };
  }
  const isWindows = filePath.includes('\\') || /^[a-zA-Z]:/.test(filePath);
  const sep = isWindows ? '\\' : '/';
  const clean = filePath.replace(/\\/g, sep);
  const idx = clean.lastIndexOf(sep);
  if (idx >= 0) {
    return {
      fileName: clean.slice(idx + 1) || fallbackFileName,
      directoryPath: clean.slice(0, idx),
    };
  }
  return {
    fileName: fallbackFileName || clean,
    directoryPath: '',
  };
}

export const ProblemsView: React.FC = () => {
  const { tabs, activeTab, openFile, notify, workspacePath } = useIDE();
  const runState = useRunState();
  const contentVersion = useContentVersion(300);
  const [problems, setProblems] = useState<DiagnosticProblem[]>([]);
  const [buildProblems, setBuildProblems] = useState<DiagnosticProblem[]>([]);
  const [markerRevision, setMarkerRevision] = useState(0);
  const jsonCacheRef = useRef(new Map<string, { text: string; err: any }>());

  // Selection & keyboard navigation
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // Group collapse state (all expanded by default)
  const [collapsedFiles, setCollapsedFiles] = useState<Set<string>>(new Set());

  // Filters & search
  const [searchFilter, setSearchFilter] = useState('');
  const [severityFilter, setSeverityFilter] = useState<'all' | 'errors' | 'warnings'>('all');
  const [currentFileOnly, setCurrentFileOnly] = useState(false);

  // Context menu
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  // Diagnostics subscription
  useEffect(() => subscribeDiagnostics(() => setMarkerRevision((r) => (r + 1) % 1000000)), []);

  // Debounced build output parsing so massive terminal streams never stutter the problems tree
  useEffect(() => {
    if (!runState.output || runState.output.length === 0) {
      setBuildProblems([]);
      return;
    }
    const timer = setTimeout(() => {
      const rawText = runState.output.map((o: any) => (typeof o === 'string' ? o : o.text || '')).join('\n');
      const baseDir = runState.config?.cwd || workspacePath || (activeTab?.path ? activeTab.path.replace(/[/\\][^/\\]+$/, '') : '');
      const parsed = parseCompilerOutput(rawText, baseDir);
      setBuildProblems(
        parsed.map((bp) => ({
          id: bp.id,
          message: bp.message,
          severity: bp.severity,
          fileName: bp.fileName,
          filePath: bp.filePath,
          line: bp.line,
          col: bp.col,
          source: bp.source,
        }))
      );
    }, 500);
    return () => clearTimeout(timer);
  }, [runState.output, runState.config?.cwd, workspacePath, activeTab?.path]);

  // Compute diagnostics
  useEffect(() => {
    const list: DiagnosticProblem[] = [];

    // 1. Monaco markers (computed by LSP / language workers)
    const markers = getIdeMarkers();
    for (let i = 0; i < markers.length; i++) {
      const m = markers[i];
      if (m.severity < 4) continue; // skip hints / info
      const rawFsPath = m.resource?.fsPath || m.resource?.path || '';
      let cleanFsPath = rawFsPath.replace(/^file:\/\/\/?/i, '').replace(/\\/g, '/');
      if (/^\/[a-zA-Z]:/.test(cleanFsPath)) {
        cleanFsPath = cleanFsPath.slice(1);
      }
      const norm = normalizeFsPath(cleanFsPath);
      const matchingTab = tabs.find((t) => normalizeFsPath(t.path) === norm);
      const fileName = matchingTab?.name || cleanFsPath.split(/[\\/]/).filter(Boolean).pop() || 'File';
      const filePath = matchingTab?.path || (cleanFsPath
        ? (/^[a-zA-Z]:/.test(cleanFsPath) ? cleanFsPath.replace(/\//g, '\\') : '/' + cleanFsPath.replace(/^\/+/, ''))
        : '');

      list.push({
        id: `monaco-${i}-${m.startLineNumber}-${cleanFsPath}`,
        message: m.message,
        severity: m.severity === 8 ? 'error' : 'warning',
        fileName,
        filePath,
        line: m.startLineNumber,
        col: m.startColumn,
      });
    }

    // 1b. Workspace-wide: problems the language servers reported for files that are NOT open in a tab
    const openNorm = new Set(tabs.map((t) => normalizeFsPath(t.path)));
    const wsNorm = normalizeFsPath(workspacePath).replace(/\/+$/, '');
    for (const { filePath, diagnostics } of getCachedLspDiagnostics()) {
      const norm = normalizeFsPath(filePath);
      if (openNorm.has(norm) || (wsNorm && !norm.startsWith(wsNorm + '/'))) continue;
      const info = parsePathInfo(filePath, '');
      diagnostics.forEach((d: any, i: number) => {
        if (d.severity !== 1 && d.severity !== 2) return;
        list.push({
          id: `lsp-${norm}-${i}-${d.range?.start?.line}`,
          message: String(d.message ?? ''),
          severity: d.severity === 1 ? 'error' : 'warning',
          fileName: info.fileName,
          filePath,
          line: (d.range?.start?.line ?? 0) + 1,
          col: (d.range?.start?.character ?? 0) + 1,
          source: d.source,
        });
      });
    }

    // 2. Exact syntax validation across open tabs
    for (const tab of tabs) {
      if (tab.language !== 'json') continue;
      const text = tabStore.getContent(tab.id);
      if (!text) continue;

      const tabNorm = normalizeFsPath(tab.path);
      const lspAlreadyFlagged = list.some((p) => p.severity === 'error' && normalizeFsPath(p.filePath) === tabNorm);
      if (tab.language === 'json' && !lspAlreadyFlagged) {
        let cachedJson = jsonCacheRef.current.get(tab.id);
        if (!cachedJson || cachedJson.text !== text) {
          let parseErr: any = null;
          try {
            JSON.parse(stripJsonc(text));
          } catch (err: any) {
            parseErr = err;
          }
          cachedJson = { text, err: parseErr };
          jsonCacheRef.current.set(tab.id, cachedJson);
        }
        const e = cachedJson.err;
        if (e) {
          const lines = text.split('\n');
          let line = 1;
          let col = 1;
          const match = e.message.match(/position (\d+)/);
          if (match) {
            const pos = parseInt(match[1], 10);
            let count = 0;
            for (let i = 0; i < lines.length; i++) {
              if (count + lines[i].length >= pos) {
                line = i + 1;
                col = Math.max(1, pos - count);
                break;
              }
              count += lines[i].length + 1;
            }
          }
          list.push({
            id: `json-${tab.id}`,
            message: `JSON Parse Error: ${e.message}`,
            severity: 'error',
            fileName: tab.name,
            filePath: tab.path,
            line,
            col,
          });
        }
      }
    }

    // 3. Compiler / build output problems from runState
    for (const bp of buildProblems) {
      list.push(bp);
    }

    setProblems(list);
  }, [tabs, activeTab, markerRevision, contentVersion, buildProblems, workspacePath]);

  // Total counts before filtering
  const { totalErrors, totalWarnings } = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    for (const p of problems) {
      if (p.severity === 'error') errors++;
      else warnings++;
    }
    return { totalErrors: errors, totalWarnings: warnings };
  }, [problems]);

  // Group problems by file and apply filters
  const fileGroups = useMemo(() => {
    const map = new Map<string, FileProblemGroup>();

    for (const prob of problems) {
      // Severity filter
      if (severityFilter === 'errors' && prob.severity !== 'error') continue;
      if (severityFilter === 'warnings' && prob.severity !== 'warning') continue;

      // Current file only filter
      if (currentFileOnly) {
        const activeNorm = normalizeFsPath(activeTab?.path || '');
        const probNorm = normalizeFsPath(prob.filePath);
        if (activeNorm && probNorm && activeNorm !== probNorm) continue;
      }

      // Search query filter
      if (searchFilter.trim()) {
        const q = searchFilter.trim().toLowerCase();
        if (q.startsWith(':')) {
          const lineNum = parseInt(q.slice(1), 10);
          if (!isNaN(lineNum) && prob.line !== lineNum) continue;
        } else {
          const matchesMsg = prob.message.toLowerCase().includes(q);
          const matchesFile = prob.fileName.toLowerCase().includes(q);
          const matchesPath = prob.filePath.toLowerCase().includes(q);
          const matchesLine = String(prob.line).includes(q);
          if (!matchesMsg && !matchesFile && !matchesPath && !matchesLine) continue;
        }
      }

      const key = normalizeFsPath(prob.filePath) || prob.fileName;
      let group = map.get(key);
      if (!group) {
        const pathInfo = parsePathInfo(prob.filePath, prob.fileName);
        group = {
          key,
          filePath: prob.filePath,
          fileName: pathInfo.fileName,
          directoryPath: pathInfo.directoryPath,
          problems: [],
          errorCount: 0,
          warningCount: 0,
        };
        map.set(key, group);
      }

      group.problems.push(prob);
      if (prob.severity === 'error') group.errorCount++;
      else group.warningCount++;
    }

    const result = Array.from(map.values());

    // Sort problems inside each group by line then col
    for (const group of result) {
      group.problems.sort((a, b) => a.line - b.line || a.col - b.col);
    }

    // Sort groups: files with errors first, then total count descending, then name
    result.sort((a, b) => {
      if (a.errorCount !== b.errorCount) return b.errorCount - a.errorCount;
      if (a.problems.length !== b.problems.length) return b.problems.length - a.problems.length;
      return a.fileName.localeCompare(b.fileName);
    });

    return result;
  }, [problems, severityFilter, currentFileOnly, searchFilter, activeTab]);

  // Flat list of currently visible problems (for keyboard navigation)
  const flatVisibleProblems = useMemo(() => {
    const list: DiagnosticProblem[] = [];
    for (const group of fileGroups) {
      if (collapsedFiles.has(group.filePath || group.key)) continue;
      for (const p of group.problems) {
        list.push(p);
      }
    }
    return list;
  }, [fileGroups, collapsedFiles]);

  const selectedProblem = useMemo(() => {
    if (!selectedId) return null;
    return problems.find((p) => p.id === selectedId) || null;
  }, [selectedId, problems]);

  // Context menu dismissal listeners
  useEffect(() => {
    if (!contextMenu) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest?.('[data-ctx-menu]')) return;
      setContextMenu(null);
    };
    const handleWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const handleScroll = () => setContextMenu(null);
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleWindowKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleWindowKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [contextMenu]);

  // Actions
  const handleProblemClick = useCallback(
    async (p: DiagnosticProblem) => {
      setSelectedId(p.id);
      if (p.filePath) {
        await openFile(p.filePath, p.fileName);
      }
      const monaco = (window as any).monaco;
      setTimeout(() => {
        const ed = (window as any).__jetide_active_editor ?? monaco?.editor?.getEditors?.()?.[0];
        if (ed) {
          ed.revealLineInCenter(p.line);
          ed.setPosition({ lineNumber: p.line, column: p.col });
          ed.focus();
        }
      }, 150);
    },
    [openFile]
  );

  const handleShowQuickFixes = useCallback(
    async (p: DiagnosticProblem) => {
      setSelectedId(p.id);
      if (p.filePath) {
        await openFile(p.filePath, p.fileName);
      }
      setTimeout(() => {
        const monaco = (window as any).monaco;
        const ed = (window as any).__jetide_active_editor ?? monaco?.editor?.getEditors?.()?.[0];
        if (ed) {
          ed.revealLineInCenter(p.line);
          ed.setPosition({ lineNumber: p.line, column: p.col });
          ed.focus();
          setTimeout(() => {
            try {
              ed.getAction('editor.action.quickFix')?.run() ||
                ed.trigger('problems', 'editor.action.quickFix', null);
            } catch {}
          }, 120);
        }
      }, 150);
    },
    [openFile]
  );

  const handleCopyMessage = useCallback(
    async (p: DiagnosticProblem) => {
      try {
        await navigator.clipboard.writeText(p.message);
        notify?.('Problem description copied to clipboard', 2500);
      } catch (err) {
        console.warn('Failed to copy', err);
      }
    },
    [notify]
  );

  const handleCopyLocation = useCallback(
    async (p: DiagnosticProblem) => {
      try {
        const loc = `${p.filePath || p.fileName}:${p.line}:${p.col}`;
        await navigator.clipboard.writeText(loc);
        notify?.(`Copied location: ${p.fileName}:${p.line}`, 2500);
      } catch (err) {
        console.warn('Failed to copy', err);
      }
    },
    [notify]
  );

  const handleCopyFilePath = useCallback(
    async (filePath: string) => {
      try {
        await navigator.clipboard.writeText(filePath);
        notify?.('File path copied to clipboard', 2500);
      } catch (err) {
        console.warn('Failed to copy', err);
      }
    },
    [notify]
  );

  const handleCopyFileProblems = useCallback(
    async (group: FileProblemGroup) => {
      try {
        const text = group.problems
          .map((p) => `[${p.severity.toUpperCase()}] ${p.message} (${p.fileName}:${p.line}:${p.col})`)
          .join('\n');
        await navigator.clipboard.writeText(text);
        notify?.(`Copied ${group.problems.length} problems for ${group.fileName}`, 2500);
      } catch (err) {
        console.warn('Failed to copy', err);
      }
    },
    [notify]
  );

  const toggleCollapse = useCallback((key: string) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const collapseAll = useCallback(() => {
    const allKeys = new Set(fileGroups.map((g) => g.filePath || g.key));
    setCollapsedFiles(allKeys);
  }, [fileGroups]);

  const expandAll = useCallback(() => {
    setCollapsedFiles(new Set());
  }, []);

  // Keyboard navigation inside Problems view
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'c' && (e.ctrlKey || e.metaKey)) {
      if (selectedProblem) {
        e.preventDefault();
        void handleCopyMessage(selectedProblem);
      }
    } else if (e.key === 'Enter' && e.altKey) {
      if (selectedProblem) {
        e.preventDefault();
        void handleShowQuickFixes(selectedProblem);
      }
    } else if (e.key === 'F4' || e.key === 'Enter') {
      if (selectedProblem) {
        e.preventDefault();
        void handleProblemClick(selectedProblem);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!flatVisibleProblems.length) return;
      const curIdx = flatVisibleProblems.findIndex((p) => p.id === selectedId);
      const nextIdx = curIdx < flatVisibleProblems.length - 1 ? curIdx + 1 : 0;
      setSelectedId(flatVisibleProblems[nextIdx].id);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!flatVisibleProblems.length) return;
      const curIdx = flatVisibleProblems.findIndex((p) => p.id === selectedId);
      const prevIdx = curIdx > 0 ? curIdx - 1 : flatVisibleProblems.length - 1;
      setSelectedId(flatVisibleProblems[prevIdx].id);
    }
  };

  const handleProblemContextMenu = (e: React.MouseEvent, p: DiagnosticProblem) => {
    e.preventDefault();
    e.stopPropagation();
    setSelectedId(p.id);
    setContextMenu({ x: e.clientX, y: e.clientY, problem: p });
  };

  const handleFileContextMenu = (e: React.MouseEvent, group: FileProblemGroup) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, fileGroup: group });
  };

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="h-full w-full bg-jb-bg flex flex-col text-[12px] select-none font-sans overflow-hidden focus:outline-none"
    >
      {/* 1. TOP TOOLBAR (VSCode / IntelliJ style) */}
      <div className="h-8 px-2.5 bg-jb-panel/60 border-b border-jb-border flex items-center justify-between gap-2 shrink-0 select-none text-[11.5px]">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          {/* Filter Input */}
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-jb-textDim pointer-events-none" />
            <input
              type="text"
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              placeholder="Filter problems (text, file, :line)..."
              className="w-full bg-jb-bg border border-jb-border/70 rounded pl-7 pr-6 py-0.5 text-[11.5px] text-jb-text placeholder:text-jb-textDim/60 focus:outline-none focus:border-jb-blue"
            />
            {searchFilter && (
              <button
                onClick={() => setSearchFilter('')}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-jb-textDim hover:text-white"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Severity Chips */}
          <button
            onClick={() => setSeverityFilter((s) => (s === 'errors' ? 'all' : 'errors'))}
            className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
              severityFilter === 'errors'
                ? 'bg-jb-red/20 text-jb-red border border-jb-red/40'
                : totalErrors > 0
                  ? 'text-jb-textMuted hover:text-jb-red hover:bg-jb-hover'
                  : 'text-jb-textDim/40 cursor-default'
            }`}
            title="Filter errors"
          >
            <AlertCircle className="w-3.5 h-3.5 text-jb-red" />
            <span>
              {totalErrors} {totalErrors === 1 ? 'Error' : 'Errors'}
            </span>
          </button>

          <button
            onClick={() => setSeverityFilter((s) => (s === 'warnings' ? 'all' : 'warnings'))}
            className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
              severityFilter === 'warnings'
                ? 'bg-jb-amber/20 text-jb-amber border border-jb-amber/40'
                : totalWarnings > 0
                  ? 'text-jb-textMuted hover:text-jb-amber hover:bg-jb-hover'
                  : 'text-jb-textDim/40 cursor-default'
            }`}
            title="Filter warnings"
          >
            <AlertTriangle className="w-3.5 h-3.5 text-jb-amber" />
            <span>
              {totalWarnings} {totalWarnings === 1 ? 'Warning' : 'Warnings'}
            </span>
          </button>

          <button
            onClick={() => setCurrentFileOnly((v) => !v)}
            className={`px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
              currentFileOnly
                ? 'bg-jb-blue/20 text-jb-blue border-jb-blue/40'
                : 'text-jb-textMuted border-transparent hover:bg-jb-hover hover:text-white'
            }`}
            title={currentFileOnly ? 'Showing current file only' : 'Filter by current file'}
          >
            Current File
          </button>
        </div>

        {/* Tree controls */}
        <div className="flex items-center gap-1 text-jb-textDim">
          <button
            onClick={collapseAll}
            className="p-1 rounded hover:text-white hover:bg-jb-hover transition-colors"
            title="Collapse All"
          >
            <ChevronsDownUp className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={expandAll}
            className="p-1 rounded hover:text-white hover:bg-jb-hover transition-colors"
            title="Expand All"
          >
            <ChevronsUpDown className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 2. PROBLEMS TREE CONTENT */}
      {problems.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-jb-textDim">
          <CheckCircle2 className="w-8 h-8 text-jb-green mb-2 opacity-85" />
          <span className="text-[13px] font-medium text-white mb-0.5">No problems found</span>
          <span className="text-[11.5px] text-jb-textDim">Syntax and language server diagnostics will appear here</span>
        </div>
      ) : fileGroups.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-jb-textDim">
          <Search className="w-7 h-7 text-jb-textDim mb-2 opacity-60" />
          <span className="text-[13px] font-medium text-white mb-1">No problems match the current filter</span>
          <button
            onClick={() => {
              setSearchFilter('');
              setSeverityFilter('all');
              setCurrentFileOnly(false);
            }}
            className="px-2.5 py-1 text-[11.5px] bg-jb-panel hover:bg-jb-hover border border-jb-border rounded text-jb-blue transition-colors mt-1"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto overflow-x-hidden p-1.5 space-y-1">
          {fileGroups.map((group) => {
            const isCollapsed = collapsedFiles.has(group.filePath || group.key);
            return (
              <div key={group.key} className="space-y-0.5">
                {/* File Header Row (matches Screenshot 1) */}
                <div
                  onClick={() => toggleCollapse(group.filePath || group.key)}
                  onContextMenu={(e) => handleFileContextMenu(e, group)}
                  className="flex items-center gap-1.5 px-2 py-1 rounded hover:bg-jb-hover/80 cursor-pointer select-none group text-[12px] transition-colors"
                >
                  <span className="text-jb-textDim group-hover:text-white p-0.5 -ml-1">
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </span>
                  <div className="shrink-0 flex items-center justify-center">
                    {getFileIcon(group.fileName, false, false, undefined, group.filePath)}
                  </div>
                  <span className="font-semibold text-white text-[12px] tracking-tight group-hover:text-jb-blue transition-colors">
                    {group.fileName}
                  </span>
                  {group.directoryPath && (
                    <span
                      className="text-jb-textDim text-[11px] truncate font-sans ml-1.5 max-w-[600px]"
                      title={group.directoryPath}
                    >
                      {group.directoryPath}
                    </span>
                  )}
                  <div className="ml-auto shrink-0 flex items-center gap-1.5 pl-2">
                    <span className="text-[11px] text-jb-textDim font-sans">
                      {group.problems.length} {group.problems.length === 1 ? 'problem' : 'problems'}
                    </span>
                  </div>
                </div>

                {/* Problem Items Nested Under File */}
                {!isCollapsed && (
                  <div className="space-y-0.5">
                    {group.problems.map((p) => {
                      const isSelected = selectedId === p.id;
                      return (
                        <div
                          key={p.id}
                          onClick={() => handleProblemClick(p)}
                          onContextMenu={(e) => handleProblemContextMenu(e, p)}
                          className={`flex items-start gap-2 pl-7 pr-3 py-1 rounded cursor-pointer transition-colors text-[12px] group leading-tight select-none ${
                            isSelected
                              ? 'bg-jb-active text-white'
                              : 'hover:bg-jb-hover text-jb-text'
                          }`}
                        >
                          {p.severity === 'error' ? (
                            <AlertCircle className="w-3.5 h-3.5 text-jb-red shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-jb-amber shrink-0 mt-0.5" />
                          )}
                          <span className="truncate flex-1 min-w-0 group-hover:text-white" title={p.message}>
                            {p.message}
                          </span>
                          <span className="text-jb-textDim font-mono text-[11px] shrink-0 ml-1.5 group-hover:text-jb-textMuted">
                            :{p.line}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 3. CONTEXT MENU PORTAL (matches Screenshot 1) */}
      {contextMenu &&
        createPortal(
          <div
            data-ctx-menu
            className="fixed z-[9999] min-w-[220px] bg-jb-menu border border-jb-border rounded-md shadow-2xl py-1 text-[12px] font-sans select-none animate-in fade-in zoom-in-95 duration-75"
            style={{
              left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 240)),
              top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 200)),
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {contextMenu.problem ? (
              <>
                <button
                  onClick={() => {
                    const prob = contextMenu.problem!;
                    setContextMenu(null);
                    void handleShowQuickFixes(prob);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white group transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Lightbulb className="w-3.5 h-3.5 text-jb-amber group-hover:text-white" />
                    <span className="text-jb-text group-hover:text-white font-medium">Show Quick-Fixes</span>
                  </div>
                  <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">Alt+Enter</span>
                </button>

                <button
                  onClick={() => {
                    const prob = contextMenu.problem!;
                    setContextMenu(null);
                    void handleCopyMessage(prob);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white group transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
                    <span className="text-jb-text group-hover:text-white font-medium">Copy Problem Description</span>
                  </div>
                  <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">Ctrl+C</span>
                </button>

                <button
                  onClick={() => {
                    const prob = contextMenu.problem!;
                    setContextMenu(null);
                    void handleProblemClick(prob);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white group transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <ExternalLink className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
                    <span className="text-jb-text group-hover:text-white font-medium">Jump to Source</span>
                  </div>
                  <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">F4</span>
                </button>

                <div className="my-1 border-t border-jb-border/60" />

                <button
                  onClick={() => {
                    const prob = contextMenu.problem!;
                    setContextMenu(null);
                    void handleCopyLocation(prob);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
                >
                  <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
                  <span className="group-hover:text-white">Copy Location</span>
                </button>
              </>
            ) : contextMenu.fileGroup ? (
              <>
                <button
                  onClick={() => {
                    const grp = contextMenu.fileGroup!;
                    setContextMenu(null);
                    void handleCopyFilePath(grp.filePath);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
                >
                  <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
                  <span className="group-hover:text-white">Copy File Path</span>
                </button>

                <button
                  onClick={() => {
                    const grp = contextMenu.fileGroup!;
                    setContextMenu(null);
                    if (grp.problems[0]) void handleProblemClick(grp.problems[0]);
                    else if (grp.filePath) void openFile(grp.filePath, grp.fileName);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
                >
                  <div className="flex items-center gap-2">
                    <ExternalLink className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
                    <span className="group-hover:text-white">Open File</span>
                  </div>
                  <span className="text-[11px] font-mono text-jb-textDim group-hover:text-white/80">Enter</span>
                </button>

                <div className="my-1 border-t border-jb-border/60" />

                <button
                  onClick={() => {
                    const grp = contextMenu.fileGroup!;
                    setContextMenu(null);
                    void handleCopyFileProblems(grp);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
                >
                  <Copy className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
                  <span className="group-hover:text-white">Copy All Problems in File</span>
                </button>

                <button
                  onClick={() => {
                    const grp = contextMenu.fileGroup!;
                    setContextMenu(null);
                    toggleCollapse(grp.filePath || grp.key);
                  }}
                  className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-jb-selection hover:text-white text-jb-text group transition-colors"
                >
                  <span className="group-hover:text-white">
                    {collapsedFiles.has(contextMenu.fileGroup.filePath || contextMenu.fileGroup.key) ? 'Expand Group' : 'Collapse Group'}
                  </span>
                </button>
              </>
            ) : null}
          </div>,
          document.body
        )}
    </div>
  );
};
