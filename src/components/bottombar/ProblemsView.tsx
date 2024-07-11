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
