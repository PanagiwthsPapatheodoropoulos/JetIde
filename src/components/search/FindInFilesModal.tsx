import React, { useState, useEffect, useRef, useMemo, useLayoutEffect } from 'react';
import { useIDE } from '../../context/IDEContext';
import { Search, Replace, X } from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { tabStore } from '../../store/tabStore';
import { colorizeBlock, colorizeLine, highlightIn, languageOfFile } from '../../utils/syntaxColor';
import { useVirtualList } from '../../hooks/useVirtualList';

interface GrepMatch {
  filePath?: string;
  file?: string;
  line: number;
  column?: number;
  lineContent?: string;
  content?: string;
  relPath?: string;
  preview?: string;
}

interface FindInFilesModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: 'find' | 'replace';
  initialQuery?: string;
  initialScope?: string | null;
}

const buildMatcher = (q: string, isRegex: boolean, cs: boolean): RegExp | null => {
  if (!q) return null;
  try { return new RegExp(isRegex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), cs ? 'g' : 'gi'); } catch { return null; }
};

const ColorizedLine = React.memo(function ColorizedLine({ text, lang, re }: { text: string; lang: string; re: RegExp | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    el.textContent = text;                       // instant plain text, upgraded to coloured HTML a moment later
    highlightIn(el, re, false);
    void colorizeLine(text, lang).then((html) => {
      if (!alive || !html) return;
      el.innerHTML = html;
      highlightIn(el, re, false);
    });
    return () => { alive = false; };
  }, [text, lang, re]);
  return <span ref={ref} className="block overflow-hidden text-ellipsis" style={{ whiteSpace: 'pre' }} />;
});

const HtmlLine = React.memo(function HtmlLine({ html, text, re, boxed }: { html?: string; text: string; re: RegExp | null; boxed?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (html) el.innerHTML = html; else el.textContent = text;
    if (re && new RegExp(re.source, re.flags.replace('g', '')).test(text)) highlightIn(el, re, !!boxed);
  }, [html, text, re, boxed]);
  return <span ref={ref} style={{ whiteSpace: 'pre' }} />;
});

export const FindInFilesModal: React.FC<FindInFilesModalProps> = ({
  isOpen,
  onClose,
  initialMode = 'find',
  initialQuery = '',
  initialScope = null,
}) => {
  const { workspacePath, openFile, refreshTree, flushAutoSaves, reloadTabsFromDisk } = useIDE();

  const [mode, setMode] = useState<'find' | 'replace'>(initialMode);
  const [query, setQuery] = useState(initialQuery);
  const [replacement, setReplacement] = useState('');
  const [isCaseSensitive, setIsCaseSensitive] = useState(false);
  const [isRegex, setIsRegex] = useState(false);
  const [fileMask, setFileMask] = useState('');
  const [scopePath, setScopePath] = useState<string | null>(initialScope || null);

  const [matches, setMatches] = useState<GrepMatch[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [staged, setStaged] = useState<Array<{ filePath: string; relPath: string; count: number; samples: Array<{ line: number; before: string; after: string }>; on: boolean }> | null>(null);

  const selectedMatch = matches[selectedIndex] || null;
  const vlist = useVirtualList(matches.length, 26, 12);
  useEffect(() => { vlist.scrollToIndex(selectedIndex); }, [selectedIndex]);       // eslint-disable-line react-hooks/exhaustive-deps
  const [previewContent, setPreviewContent] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const previewCacheRef = useRef<Map<string, string>>(new Map());
  const activeLineRef = useRef<HTMLDivElement>(null);
  const previewContainerRef = useRef<HTMLDivElement>(null);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const debounceTimerRef = useRef<any>(null);

  // Load preview content when selectedMatch changes
  useEffect(() => {
    if (!selectedMatch) {
      setPreviewContent('');
      return;
    }
    const filePath = selectedMatch.filePath || selectedMatch.file || '';
    if (!filePath) {
      setPreviewContent('');
      return;
    }

    const openText = tabStore.getContent(filePath);
    if (openText) {
      setPreviewContent(openText);
      return;
    }

    const cached = previewCacheRef.current.get(filePath);
    if (cached !== undefined) {
      setPreviewContent(cached);
      return;
    }

    let alive = true;
    setPreviewLoading(true);
    fetch(`/api/fs/read?path=${encodeURIComponent(filePath)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (d.success && typeof d.content === 'string') {
          previewCacheRef.current.set(filePath, d.content);
          setPreviewContent(d.content);
        } else {
          setPreviewContent(selectedMatch.lineContent || selectedMatch.content || '');
        }
      })
      .catch(() => {
        if (alive) setPreviewContent(selectedMatch.lineContent || selectedMatch.content || '');
      })
      .finally(() => {
        if (alive) setPreviewLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [selectedMatch?.filePath, selectedMatch?.file]);

  // Center active line in preview container
  useEffect(() => {
    if (activeLineRef.current && previewContainerRef.current) {
      const t = setTimeout(() => {
        activeLineRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 50);
      return () => clearTimeout(t);
    }
  }, [selectedMatch?.line, selectedMatch?.filePath, selectedMatch?.file, previewContent]);

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    if (isOpen) {
      if (initialQuery !== undefined) {
        setQuery(initialQuery);
      }
      setScopePath(initialScope || null);
      setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 60);
      setStatusMessage(null);
    }
  }, [isOpen, initialQuery, initialScope]);

  // Debounced search when query or filters change
  useEffect(() => {
    const effectiveRoot = scopePath || workspacePath;
    if (!isOpen || !effectiveRoot) return;

    if (!query.trim()) {
      setMatches([]);
      setIsLoading(false);
      return;
    }

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    setIsLoading(true);
    let stale = false;
    const ctrl = new AbortController();
    debounceTimerRef.current = setTimeout(async () => {
      try {
        const res = await fetch('/api/fs/grep', {
          signal: ctrl.signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query,
            workspacePath: effectiveRoot,
            isRegex,
            isCaseSensitive,
            fileMask: fileMask.trim() || undefined,
          }),
        });
        const data = await res.json();
        if (stale) return;
        if (data.success && Array.isArray(data.matches)) {
          // ripgrep returns files in parallel order: keep every file's hits together
          const order = new Map<string, number>();
          for (const m of data.matches as GrepMatch[]) { const k = m.filePath || m.file || ''; if (!order.has(k)) order.set(k, order.size); }
          setMatches([...data.matches].sort((a: GrepMatch, b: GrepMatch) =>
            (order.get(a.filePath || a.file || '') ?? 0) - (order.get(b.filePath || b.file || '') ?? 0) || a.line - b.line));
          setSelectedIndex(0);
        } else {
          setMatches([]);
        }
      } catch {
        if (!stale) setMatches([]);
      } finally {
        if (!stale) setIsLoading(false);
      }
    }, 200);

    return () => {
      stale = true;
      ctrl.abort();
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [query, isCaseSensitive, isRegex, fileMask, isOpen, workspacePath, scopePath]);

  // Step 1 of Replace in Files: NOTHING is written. The backend lists every file with a before/after sample, the user ticks what to change.
  const stageReplace = async (effectiveRoot: string) => {
    setIsLoading(true);
    setStatusMessage(null);
    try {
      await flushAutoSaves();
      const res = await fetch('/api/fs/replace-in-files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, replacement, workspacePath: effectiveRoot, isRegex, isCaseSensitive, fileMask: fileMask.trim() || undefined, dryRun: true }),
      });
      const d = await res.json();
      if (!d.success) setStatusMessage(`Preview failed: ${d.error || 'Unknown error'}`);
      else if (!d.files.length) setStatusMessage('Nothing to replace');
      else setStaged(d.files.map((f: any) => ({ ...f, on: true })));
    } catch (e: any) {
      setStatusMessage(`Preview failed: ${e.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  // Handle Replace All
  const handleReplaceAll = async () => {
    const effectiveRoot = scopePath || workspacePath;
    if (!query.trim() || !effectiveRoot) return;
    if (!staged) { await stageReplace(effectiveRoot); return; }     // first click = preview, the button in the preview dialog = write
    const only = staged.filter((f) => f.on).map((f) => f.filePath);
    setStaged(null);
    if (!only.length) return;

    setIsLoading(true);
    setStatusMessage(null);
    try {
      await flushAutoSaves();            // replace works on disk: write pending edits first
      const res = await fetch('/api/fs/replace-in-files', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          replacement,
          filePaths: only,
          workspacePath: effectiveRoot,
          isRegex,
          isCaseSensitive,
          fileMask: fileMask.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setStatusMessage(`Replaced ${data.totalReplacements} occurrence(s) in ${data.filesModified} file(s).${data.skipped?.length ? ` ${data.skipped.length} file(s) changed on disk meanwhile and were skipped.` : ''}`);
        await reloadTabsFromDisk(data.changedFiles);   // otherwise open editors autosave the OLD text back
        await refreshTree();
        // Re-run grep to show updated state
        setMatches([]);
      } else {
        setStatusMessage(`Replace failed: ${data.error || 'Unknown error'}`);
      }
    } catch (e: any) {
      setStatusMessage(`Replace failed: ${e.message}`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleOpenMatch = (match: GrepMatch) => {
    const targetFile = match.filePath || match.file || '';
    if (!targetFile) return;
    const fileName = targetFile.split(/[\\/]/).pop() || targetFile;
    openFile(targetFile, fileName).then(() => {
      setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('jetide:reveal-line', {
            detail: { line: match.line, column: match.column || 1 },
          })
        );
      }, 80);
    });
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey && (e.key === 'c' || e.key === 'C')) {
      e.preventDefault();
      setIsCaseSensitive((prev) => !prev);
    } else if (e.altKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      setIsRegex((prev) => !prev);
    } else if (e.key === 'Escape') {
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, matches.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + matches.length) % Math.max(1, matches.length));
    } else if (e.key === 'Enter' && matches[selectedIndex]) {
      e.preventDefault();
      handleOpenMatch(matches[selectedIndex]);
    }
  };

  const matcher = useMemo(() => buildMatcher(query, isRegex, isCaseSensitive), [query, isRegex, isCaseSensitive]);
  const PREVIEW_BEFORE = 80, PREVIEW_AFTER = 160, TOKEN_CONTEXT = 300;
  const [previewColors, setPreviewColors] = useState<{ key: string; from: number; lines: string[] } | null>(null);
  const colorKey = selectedMatch ? `${selectedMatch.filePath || selectedMatch.file}:${selectedMatch.line}:${previewContent.length}` : '';
  useEffect(() => {
    if (!selectedMatch || !previewContent) { setPreviewColors(null); return; }
    const file = selectedMatch.filePath || selectedMatch.file || '';
    const all = previewContent.replace(/\r\n?/g, '\n').split('\n');
    const from = Math.max(1, selectedMatch.line - TOKEN_CONTEXT);        // start well above the window: comments / strings keep their state
    const to = Math.min(all.length, selectedMatch.line + PREVIEW_AFTER);
    let alive = true;
    const t = setTimeout(() => {
      void colorizeBlock(all.slice(from - 1, to), languageOfFile(file)).then((lines) => {
        if (alive) setPreviewColors(lines ? { key: colorKey, from, lines } : null);
      });
    }, 40);
    return () => { alive = false; clearTimeout(t); };
  }, [previewContent, colorKey]);

  if (!isOpen) return null;

  // Group matches by file
  const fileGroups = matches.reduce((acc, m) => {
    const key = m.filePath || m.file || 'unknown';
    if (!acc[key]) acc[key] = [];
    acc[key].push(m);
    return acc;
  }, {} as Record<string, GrepMatch[]>);

  const totalFiles = Object.keys(fileGroups).length;

  const renderPreview = () => {
    if (!selectedMatch) {
      return (
        <div className="flex flex-col items-center justify-center h-full text-jb-textDim text-[12.5px] select-none">
          <span>Select a search result to preview code</span>
        </div>
      );
    }

    if (previewLoading && !previewContent) {
      return (
        <div className="flex items-center justify-center h-full text-jb-textDim text-[12.5px] animate-pulse select-none">
          Loading file preview...
        </div>
      );
    }

    const allLines = previewContent ? previewContent.split('\n') : [selectedMatch.lineContent || selectedMatch.content || ''];
    const targetLine = selectedMatch.line;
    const startLine = Math.max(1, targetLine - PREVIEW_BEFORE);
    const endLine = Math.min(allLines.length, targetLine + PREVIEW_AFTER);
    const colors = previewColors && previewColors.key === colorKey ? previewColors : null;

    const lines: React.ReactNode[] = [];

    if (startLine > 1) {
      lines.push(
        <div key="above" className="text-jb-textDim/40 text-[10.5px] italic pl-14 py-0.5 select-none font-mono">
          ... {startLine - 1} lines above
        </div>
      );
    }

    for (let l = startLine; l <= endLine; l++) {
