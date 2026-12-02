import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useIDE } from '../../context/IDEContext';
import { subscribeDiagnostics } from '../../utils/diagnostics';
import { useContentVersion } from '../../store/tabStore';
import { useRunState } from '../../store/runStore';
import { parseCompilerOutput } from '../../utils/compilerOutput';
import {
  collectDiagnosticProblems,
  ContextMenuState,
  DiagnosticProblem,
  FileProblemGroup,
  normalizeFsPath,
  parsePathInfo,
} from './problems/typesAndUtils';
import { ProblemsToolbar } from './problems/ProblemsToolbar';
import { ProblemsTree } from './problems/ProblemsTree';
import { ProblemContextMenu } from './problems/ProblemContextMenu';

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

  // Incremental build output parsing with 3-line overlap so large compiler streams don't re-parse from line 0
  const parsedUpToRef = useRef<{ outputRef: unknown; len: number; baseDir: string; problems: DiagnosticProblem[] }>({
    outputRef: null,
    len: 0,
    baseDir: '',
    problems: [],
  });

  useEffect(() => {
    if (!runState.output || runState.output.length === 0) {
      parsedUpToRef.current = { outputRef: null, len: 0, baseDir: '', problems: [] };
      setBuildProblems([]);
      return;
    }
    const timer = setTimeout(() => {
      const outArr = runState.output;
      const baseDir = runState.config?.cwd || workspacePath || (activeTab?.path ? activeTab.path.replace(/[/\\][^/\\]+$/, '') : '');
      const prev = parsedUpToRef.current;
      const canIncremental = prev.baseDir === baseDir && outArr.length >= prev.len && prev.len > 0;
      const startIdx = canIncremental ? Math.max(0, prev.len - 3) : 0;
      const sliceText = outArr.slice(startIdx).map((o: any) => (typeof o === 'string' ? o : o.text || '')).join('\n');
      const parsed = parseCompilerOutput(sliceText, baseDir).map((bp) => ({
        id: bp.id,
        message: bp.message,
        severity: bp.severity,
        fileName: bp.fileName,
        filePath: bp.filePath,
        line: bp.line,
        col: bp.col,
        source: bp.source,
      }));
      let merged: DiagnosticProblem[];
      if (canIncremental) {
        const seen = new Set(prev.problems.map((p) => `${p.filePath || ''}:${p.line}:${p.col || 0}:${p.message}`));
        const added = parsed.filter((p) => {
          const k = `${p.filePath || ''}:${p.line}:${p.col || 0}:${p.message}`;
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        merged = added.length ? [...prev.problems, ...added] : prev.problems;
      } else {
        merged = parsed;
      }
      parsedUpToRef.current = { outputRef: outArr, len: outArr.length, baseDir, problems: merged };
      setBuildProblems(merged);
    }, 300);
    return () => clearTimeout(timer);
  }, [runState.output, runState.config?.cwd, workspacePath, activeTab?.path]);

  // Compute diagnostics
  useEffect(() => {
    setProblems(collectDiagnosticProblems(tabs, buildProblems, workspacePath, jsonCacheRef.current));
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
      <ProblemsToolbar
        searchFilter={searchFilter}
        setSearchFilter={setSearchFilter}
        severityFilter={severityFilter}
        setSeverityFilter={setSeverityFilter}
        totalErrors={totalErrors}
        totalWarnings={totalWarnings}
        currentFileOnly={currentFileOnly}
        setCurrentFileOnly={setCurrentFileOnly}
        onCollapseAll={collapseAll}
        onExpandAll={expandAll}
      />

      {/* 2. PROBLEMS TREE CONTENT */}
      <ProblemsTree
        totalProblems={problems.length}
        fileGroups={fileGroups}
        collapsedFiles={collapsedFiles}
        selectedId={selectedId}
        onResetFilters={() => {
          setSearchFilter('');
          setSeverityFilter('all');
          setCurrentFileOnly(false);
        }}
        onToggleCollapse={toggleCollapse}
        onFileContextMenu={handleFileContextMenu}
        onProblemClick={(p) => void handleProblemClick(p)}
        onProblemContextMenu={handleProblemContextMenu}
      />

      {/* 3. CONTEXT MENU PORTAL (matches Screenshot 1) */}
      {contextMenu && (
        <ProblemContextMenu
          contextMenu={contextMenu}
          collapsedFiles={collapsedFiles}
          onClose={() => setContextMenu(null)}
          onShowQuickFixes={(p) => void handleShowQuickFixes(p)}
          onCopyMessage={(p) => void handleCopyMessage(p)}
          onProblemClick={(p) => void handleProblemClick(p)}
          onCopyLocation={(p) => void handleCopyLocation(p)}
          onCopyFilePath={(fp) => void handleCopyFilePath(fp)}
          onOpenFile={(fp, fn) => void openFile(fp, fn)}
          onCopyFileProblems={(grp) => void handleCopyFileProblems(grp)}
          onToggleCollapse={toggleCollapse}
        />
      )}
    </div>
  );
};
