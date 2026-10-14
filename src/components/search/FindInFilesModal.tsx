import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useIDE } from '../../context/IDEContext';
import { Search, Replace, X } from 'lucide-react';
import { tabStore } from '../../store/tabStore';
import { colorizeBlock, languageOfFile } from '../../utils/syntaxColor';
import { useVirtualList } from '../../hooks/useVirtualList';
import { buildMatcher, ColorizedLine, GrepMatch, StagedReplaceFile } from './findInFiles/LineRenderers';
import { FindPreviewPane } from './findInFiles/FindPreviewPane';
import { StagedReplaceDialog } from './findInFiles/StagedReplaceDialog';

interface FindInFilesModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialMode?: 'find' | 'replace';
  initialQuery?: string;
  initialScope?: string | null;
}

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
  const [staged, setStaged] = useState<StagedReplaceFile[] | null>(null);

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
          const cache = previewCacheRef.current;
          if (d.content.length < 2_000_000) {
            if (cache.size >= 20) cache.delete(cache.keys().next().value as string);
            cache.set(filePath, d.content);
          }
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
      if (staged) {
        e.preventDefault();
        setStaged(null);
        return;
      }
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

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-[2px] flex items-start justify-center pt-10 z-[200] select-none font-sans"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Find in Files"
        className="w-[1020px] max-w-[95vw] h-[730px] max-h-[90vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl overflow-hidden flex flex-col font-sans animate-fade-in"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* HEADER BAR */}
        <div className="h-10 bg-jb-sidebar border-b border-jb-border/80 px-3.5 flex items-center justify-between text-jb-text select-none shrink-0">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setMode('find')}
              className={`px-3 py-1 rounded text-[12px] font-medium transition-colors ${
                mode === 'find'
                  ? 'bg-jb-bg text-white border border-jb-border/70 shadow-sm font-semibold'
                  : 'text-jb-textDim hover:text-white hover:bg-jb-hover/60'
              }`}
            >
              Find in Files
            </button>
            <button
              onClick={() => setMode('replace')}
              className={`px-3 py-1 rounded text-[12px] font-medium transition-colors ${
                mode === 'replace'
                  ? 'bg-jb-bg text-white border border-jb-border/70 shadow-sm font-semibold'
                  : 'text-jb-textDim hover:text-white hover:bg-jb-hover/60'
              }`}
            >
              Replace in Files
            </button>
            <span className="text-[11.5px] text-jb-textDim/80 ml-2">
              {isLoading
                ? 'Searching...'
                : matches.length > 0
                ? `${matches.length >= 250 ? '250+' : matches.length} matches in ${totalFiles} file${totalFiles === 1 ? '' : 's'}`
                : query.trim()
                ? 'No matches'
                : ''}
            </span>
          </div>

          <div className="flex items-center gap-3 text-[11px] text-jb-textDim">
            {/* File Mask Filter in header like IntelliJ */}
            <div className="flex items-center gap-1.5 bg-jb-bg border border-jb-border/70 rounded px-2 py-0.5">
              <span className="text-jb-textDim/70 text-[10.5px]">File mask:</span>
              <input
                type="text"
                placeholder="*.ts, *.java, *.py"
                value={fileMask}
                onChange={(e) => setFileMask(e.target.value)}
                className="bg-transparent border-none outline-none text-white text-[11px] w-28 placeholder:text-jb-textDim/40 font-mono"
              />
              {fileMask && (
                <button onClick={() => setFileMask('')} className="text-jb-textDim hover:text-white">
                  <X className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
            <button
              onClick={onClose}
              className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white transition-colors"
              title="Close (Esc)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* CONTROLS AREA */}
        <div className="p-3 bg-jb-panel border-b border-jb-border/80 flex flex-col gap-2 shrink-0">
          {/* SEARCH INPUT ROW */}
          <div className="flex items-center gap-2">
            <div className="relative flex-1 flex items-center bg-jb-bg border border-jb-border/80 rounded-md px-3 py-1.5 focus-within:border-jb-blue focus-within:ring-1 focus-within:ring-jb-blue/40 transition-all">
              <Search className="w-4 h-4 text-jb-textDim mr-2.5 shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Search..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full bg-transparent border-none outline-none text-white text-[13px] placeholder:text-jb-textDim/60 font-sans"
              />
              {query && (
                <button
                  onClick={() => setQuery('')}
                  className="p-0.5 text-jb-textDim hover:text-white mr-1.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
              {/* TOGGLES: Match Case, Regex inside search box like VS Code / IntelliJ */}
              <div className="flex items-center gap-1 border-l border-jb-border/60 pl-2 text-[11px]">
                <button
                  onClick={() => setIsCaseSensitive(!isCaseSensitive)}
                  className={`px-1.5 py-0.5 rounded font-mono font-semibold transition-colors ${
                    isCaseSensitive
                      ? 'bg-jb-blue text-white shadow-sm'
                      : 'text-jb-textDim hover:text-white hover:bg-white/10'
                  }`}
                  title="Match Case (Alt+C)"
                >
                  Cc
                </button>
                <button
                  onClick={() => setIsRegex(!isRegex)}
                  className={`px-1.5 py-0.5 rounded font-mono font-semibold transition-colors ${
                    isRegex
                      ? 'bg-jb-blue text-white shadow-sm'
                      : 'text-jb-textDim hover:text-white hover:bg-white/10'
                  }`}
                  title="Regular Expression (Alt+R)"
                >
                  .*
                </button>
              </div>
            </div>
          </div>

          {/* REPLACE INPUT ROW (If Replace mode) */}
          {mode === 'replace' && (
            <div className="flex items-center gap-2">
              <div className="relative flex-1 flex items-center bg-jb-bg border border-jb-border/80 rounded-md px-3 py-1.5 focus-within:border-jb-blue focus-within:ring-1 focus-within:ring-jb-blue/40 transition-all">
                <Replace className="w-4 h-4 text-jb-textDim mr-2.5 shrink-0" />
                <input
                  type="text"
                  placeholder="Replace with..."
                  value={replacement}
                  onChange={(e) => setReplacement(e.target.value)}
                  className="w-full bg-transparent border-none outline-none text-white text-[13px] placeholder:text-jb-textDim/60 font-sans"
                />
              </div>

              <button
                onClick={handleReplaceAll}
                disabled={!query.trim() || matches.length === 0 || isLoading}
                className="px-3.5 py-1.5 bg-jb-blue hover:bg-blue-600 disabled:opacity-40 text-white rounded-md text-[12px] font-medium transition-colors shrink-0 shadow-sm"
              >
                Preview &amp; Replace ({matches.length >= 250 ? '250+' : matches.length})
              </button>
            </div>
          )}

          {/* SCOPE ROW (IntelliJ style tabs: In Project / Directory) */}
          <div className="flex items-center justify-between text-[11px] text-jb-textDim pt-0.5">
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setScopePath(null)}
                className={`px-2.5 py-0.5 rounded text-[11px] font-medium transition-colors ${
                  !scopePath
                    ? 'bg-jb-bg text-white border border-jb-border/80 shadow-sm font-semibold'
                    : 'text-jb-textDim hover:text-white hover:bg-jb-hover/60'
                }`}
              >
                In Project
              </button>
              {scopePath && (
                <span className="flex items-center gap-1 bg-jb-bg border border-jb-border/80 rounded px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm">
                  <span className="text-jb-blue font-bold">Directory:</span>
                  <span className="max-w-[200px] truncate">{scopePath.split(/[\\/]/).pop()}</span>
                  <button onClick={() => setScopePath(null)} className="hover:text-jb-red ml-1" title="Clear folder scope">
                    <X className="w-2.5 h-2.5" />
                  </button>
                </span>
              )}
            </div>
            {statusMessage && (
              <span className="text-jb-green font-medium truncate ml-auto">
                {statusMessage}
              </span>
            )}
          </div>
        </div>

        {/* MIDDLE SECTION: RESULTS LIST (Upper half, IntelliJ style) */}
        <div ref={vlist.ref} role="listbox" aria-label="Search results" className="h-[250px] shrink-0 overflow-y-auto bg-jb-bg border-y border-jb-border/70 select-none">
          {matches.length === 0 ? (
            <div className="p-8 text-center text-jb-textDim text-[12.5px]">
              {isLoading ? (
                <div className="animate-pulse">Searching across workspace files...</div>
              ) : query.trim() ? (
                'No matches found'
              ) : (
                'Type a search term above'
              )}
            </div>
          ) : (
            <>
            {vlist.padTop > 0 && <div style={{ height: vlist.padTop }} />}
            {matches.slice(vlist.start, vlist.end).map((m, k) => {
              const idx = vlist.start + k;
              const isSelected = idx === selectedIndex;
              const targetFile = m.filePath || m.file || '';
              const fileName = targetFile.split(/[\\/]/).pop() || targetFile;
              const textContent = m.lineContent || m.content || '';

              return (
                <div
                  key={`${targetFile}-${m.line}-${idx}`}
                  style={{ height: 26 }}
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => setSelectedIndex(idx)}
                  onDoubleClick={() => handleOpenMatch(m)}
                  className={`flex items-center justify-between cursor-pointer px-3 py-1 text-[12px] border-l-2 transition-colors ${
                    isSelected
                      ? 'bg-jb-selection text-white font-medium border-jb-blue'
                      : 'border-transparent hover:bg-jb-hover/60 text-jb-text'
                  }`}
                >
                  <div className="flex items-center gap-2 truncate flex-1 mr-3 min-w-0">
                    <span className="font-mono text-[12px] truncate">
                      <ColorizedLine text={textContent} lang={languageOfFile(fileName)} re={matcher} />
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 text-jb-textDim font-mono text-[11px]">
                    <span className="text-jb-textDim/90 font-medium">{fileName}</span>
                    <span className="text-jb-textDim/60">{m.line}</span>
                  </div>
                </div>
              );
            })}
            {vlist.padBottom > 0 && <div style={{ height: vlist.padBottom }} />}
            </>
          )}
        </div>

        <FindPreviewPane
          selectedMatch={selectedMatch}
          workspacePath={workspacePath}
          previewLoading={previewLoading}
          previewContent={previewContent}
          previewColors={previewColors}
          colorKey={colorKey}
          matcher={matcher}
          previewBefore={PREVIEW_BEFORE}
          previewAfter={PREVIEW_AFTER}
          activeLineRef={activeLineRef}
          previewContainerRef={previewContainerRef}
        />

        {staged && (
          <StagedReplaceDialog
            query={query}
            replacement={replacement}
            staged={staged}
            setStaged={setStaged}
            onConfirmReplace={handleReplaceAll}
          />
        )}

        {/* FOOTER BAR */}
        <div className="h-8 bg-jb-sidebar border-t border-jb-border/80 px-3 flex items-center justify-between text-[11px] text-jb-textDim select-none shrink-0">
          <div className="flex items-center gap-3">
            <span><kbd className="font-mono text-[10px] bg-jb-bg px-1 py-0.5 rounded border border-jb-border text-white">↑</kbd> <kbd className="font-mono text-[10px] bg-jb-bg px-1 py-0.5 rounded border border-jb-border text-white">↓</kbd> to navigate</span>
            <span><kbd className="font-mono text-[10px] bg-jb-bg px-1.5 py-0.5 rounded border border-jb-border text-white">↵</kbd> or double-click to open</span>
            <span><kbd className="font-mono text-[10px] bg-jb-bg px-1.5 py-0.5 rounded border border-jb-border text-white">esc</kbd> to close</span>
          </div>

          {selectedMatch && (
            <button
              onClick={() => handleOpenMatch(selectedMatch)}
              className="px-2.5 py-0.5 bg-jb-blue hover:bg-blue-600 text-white rounded text-[11.5px] font-medium transition-colors shadow-sm"
            >
              Open in Editor
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
