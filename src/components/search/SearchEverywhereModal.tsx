import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useIDE } from '../../context/IDEContext';
import { Search, FileCode, Play, GitBranch, Settings, X, Terminal, Clock, Sparkles } from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { DEFAULT_ACTIONS, effectiveCombo } from '../../utils/keymap';
import { readRecentFiles } from '../../utils/recentFiles';
import { fuzzyScore } from '../../utils/fuzzy';
import { useIconThemesList, setIconTheme, getIconThemeId } from '../../utils/iconTheme';

const getRelativeDir = (fullPath: string, wsPath: string | null): string => {
  if (!fullPath) return '';
  let norm = fullPath;
  if (wsPath) {
    const wsNorm = wsPath.replace(/\\/g, '/').replace(/\/+$/, '');
    const pNorm = fullPath.replace(/\\/g, '/');
    if (pNorm.toLowerCase().startsWith(wsNorm.toLowerCase())) {
      norm = pNorm.slice(wsNorm.length).replace(/^\/+/, '');
    }
  }
  const lastSlash = Math.max(norm.lastIndexOf('/'), norm.lastIndexOf('\\'));
  if (lastSlash === -1) return '';
  const dirPart = norm.substring(0, lastSlash);
  return dirPart.replace(/\//g, '\\');
};

export const SearchEverywhereModal: React.FC = () => {
  const {
    searchEverywhereOpen,
    setSearchEverywhereOpen,
    workspaceTree,
    workspacePath,
    openFile,
    executeRun,
    pull,
    push,
    setActiveBottomTab,
    setBottomWindowOpen
  } = useIDE();

  const [query, setQuery] = useState('');
  const [activeCategory, setActiveCategory] = useState<'all' | 'recent' | 'files' | 'symbols' | 'actions'>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const [fileHits, setFileHits] = useState<Array<{ name: string; path: string }>>([]);

  useEffect(() => {
    if (searchEverywhereOpen) {
      const mode = (window as any).__jetide_search_mode;
      (window as any).__jetide_search_mode = undefined;
      setActiveCategory(mode === 'recent' ? 'recent' : mode === 'symbols' ? 'symbols' : mode === 'files' ? 'files' : mode === 'actions' ? 'actions' : 'all');
      setQuery('');
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [searchEverywhereOpen]);

  useEffect(() => {
    setFileHits([]);
  }, [workspacePath]);

  const lineMatch = query.match(/:(\d+)(?::(\d+))?$/);
  const isSymbolMode = query.startsWith('@');
  const cleanTerm = isSymbolMode ? query.slice(1).trim() : (lineMatch ? query.slice(0, lineMatch.index) : query).trim();

  const [symbols, setSymbols] = useState<Array<{ name: string; kind: string; filePath: string; line: number; column: number }>>([]);
  useEffect(() => {
    const term = isSymbolMode ? cleanTerm : (activeCategory === 'symbols' ? cleanTerm : '');
    if (!searchEverywhereOpen || !workspacePath || term.length < 2) { setSymbols([]); return; }
    let alive = true;
    const t = setTimeout(() => {
      fetch(`/api/fs/symbols?path=${encodeURIComponent(workspacePath)}&q=${encodeURIComponent(term)}`)
        .then((r) => r.json())
        .then((d) => { if (alive && d.success) setSymbols(d.symbols || []); })
        .catch(() => {});
    }, 150);
    return () => { alive = false; clearTimeout(t); };
  }, [cleanTerm, isSymbolMode, activeCategory, searchEverywhereOpen, workspacePath]);

  // Flatten workspace files
  const flattenFiles = (nodes: any[]): any[] => {
    let result: any[] = [];
    for (const node of nodes) {
      if (!node.isDir) result.push(node);
      if (node.children) result = result.concat(flattenFiles(node.children));
    }
    return result;
  };

  const recentList = useMemo(() => readRecentFiles(workspacePath), [workspacePath, searchEverywhereOpen]);
  const q = cleanTerm.toLowerCase();

  // the backend scores the files and returns only the top 50 (was: 50k objects + scoring on the UI thread per keystroke)
  useEffect(() => {
    if (!searchEverywhereOpen || !workspacePath || !['all', 'files'].includes(activeCategory)) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/fs/find-files?path=${encodeURIComponent(workspacePath)}&q=${encodeURIComponent(cleanTerm)}&limit=50`, { signal: ctrl.signal })
        .then((r) => r.json())
        .then((d) => { if (d.success && Array.isArray(d.files)) setFileHits(d.files); })
        .catch(() => {});
    }, cleanTerm ? 60 : 0);
    return () => { clearTimeout(t); ctrl.abort(); };
  }, [searchEverywhereOpen, workspacePath, cleanTerm, activeCategory]);
  const filteredFiles = fileHits;

  // Available Actions
  // Generated from the keymap: same actions everywhere, and the shortcut shown is the user's own
  const iconThemes = useIconThemesList();
  const currentIconTheme = getIconThemeId();
  interface ActionItem {
    id: string;
    name: string;
    shortcut: string;
    icon: React.ReactNode;
    action: () => void | boolean;
  }
  const actions: ActionItem[] = DEFAULT_ACTIONS
    .filter((a) => !['searchEverywhere', 'actionSearch', 'goToFile'].includes(a.id))
    .map((a) => ({
      id: a.id,
      name: `${a.group}: ${a.label}`,
      shortcut: effectiveCombo(a.id),
      icon: <Settings className="w-3.5 h-3.5 text-jb-textMuted" />,
      action: () => window.dispatchEvent(new CustomEvent('jetide:run-action', { detail: a.id })),
    }));

  actions.push({
    id: 'iconTheme:built-in',
    name: 'Preferences: File Icon Theme -> Built-in (Modern VS Code / JetBrains)',
    shortcut: currentIconTheme === null ? 'Active' : '',
    icon: <Sparkles className="w-3.5 h-3.5 text-jb-blue" />,
    action: () => void setIconTheme(null),
  });

  for (const t of iconThemes) {
    actions.push({
      id: `iconTheme:${t.id}`,
      name: `Preferences: File Icon Theme -> ${t.label} (${t.ext})`,
      shortcut: currentIconTheme === t.id ? 'Active' : '',
      icon: <Sparkles className="w-3.5 h-3.5 text-jb-green" />,
      action: () => void setIconTheme(t.id),
    });
  }

  const filteredActions = actions.filter(a => !q || a.name.toLowerCase().includes(q));

  const items: Array<{ type: 'file' | 'action' | 'symbol'; data: any }> = [];

  if (activeCategory === 'recent') {
    const qNorm = cleanTerm.toLowerCase();
    const filteredRecent = qNorm
      ? recentList.filter((r) => r.name.toLowerCase().includes(qNorm) || r.path.toLowerCase().includes(qNorm))
      : recentList;
    filteredRecent.forEach((r) => items.push({ type: 'file', data: r }));
  } else {
    if (activeCategory === 'all' || activeCategory === 'files') {
      filteredFiles.slice(0, activeCategory === 'files' ? 50 : 15).forEach(f => items.push({ type: 'file', data: f }));
    }
    if (isSymbolMode || activeCategory === 'all' || activeCategory === 'symbols') {
      symbols.slice(0, activeCategory === 'symbols' ? 50 : 10).forEach(s => items.push({ type: 'symbol', data: s }));
    }
    if (!isSymbolMode && (activeCategory === 'all' || activeCategory === 'actions')) {
      const actionList = (activeCategory === 'all' && !q) ? filteredActions.slice(0, 8) : (activeCategory === 'actions' ? filteredActions.slice(0, 50) : filteredActions.slice(0, 15));
      actionList.forEach(a => items.push({ type: 'action', data: a }));
    }
  }

  const handleSelect = (item: { type: 'file' | 'action' | 'symbol'; data: any }) => {
    if (item.type === 'file') {
      const line = item.data.gotoLine || (lineMatch ? parseInt(lineMatch[1], 10) : undefined);
      const col = lineMatch && lineMatch[2] ? parseInt(lineMatch[2], 10) : 1;
      openFile(item.data.path, item.data.name).then(() => {
        if (line) {
          setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line, column: col } })), 80);
        }
      });
    } else if (item.type === 'symbol') {
      const { filePath, line, column } = item.data;
      openFile(filePath, filePath.split(/[\\/]/).pop() || filePath).then(() => {
        setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line, column } })), 80);
      });
    } else if (item.type === 'action') {
      item.data.action();
    }
    setSearchEverywhereOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      setSearchEverywhereOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex(prev => (prev + 1) % Math.max(1, items.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex(prev => (prev - 1 + items.length) % Math.max(1, items.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (items[selectedIndex]) {
        handleSelect(items[selectedIndex]);
      }
    }
  };

  if (!searchEverywhereOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-[2px] flex items-start justify-center pt-14 z-[200] select-none font-sans"
      onClick={() => setSearchEverywhereOpen(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Search Everywhere"
        className="w-[640px] max-w-[92vw] bg-jb-panel border border-jb-border rounded-lg shadow-2xl overflow-hidden flex flex-col font-sans animate-fade-in"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* CATEGORY TABS */}
        <div className="flex items-center justify-between border-b border-jb-border/70 bg-jb-sidebar px-3 py-1.5 text-[12px]">
          <div className="flex items-center gap-1">
            {(['all', 'recent', 'files', 'symbols', 'actions'] as const).map((cat) => {
              const label = cat.charAt(0).toUpperCase() + cat.slice(1);
              const isActive = activeCategory === cat;
              return (
                <button
                  key={cat}
                  onClick={() => { setActiveCategory(cat); setSelectedIndex(0); }}
                  className={`px-3 py-1 rounded text-[11.5px] font-medium transition-all ${
                    isActive
                      ? 'bg-jb-bg text-white border border-jb-border/80 shadow-sm font-semibold'
                      : 'text-jb-textDim hover:text-jb-text hover:bg-jb-hover/60'
                  }`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <div className="text-[11px] text-jb-textDim flex items-center gap-1 font-mono pr-1">
            Double <kbd className="bg-jb-bg border border-jb-border px-1.5 py-0.5 rounded text-[10px] text-white">Shift</kbd>
          </div>
        </div>

        {/* SEARCH INPUT */}
        <div className="p-2.5 border-b border-jb-border/70 bg-jb-bg flex items-center">
          <div className="w-full flex items-center bg-jb-sidebar/70 border border-jb-border/80 rounded-md px-3 py-1.5 focus-within:border-jb-blue focus-within:ring-1 focus-within:ring-jb-blue/40 transition-all">
            <Search className="w-4 h-4 text-jb-textDim shrink-0 mr-2.5" />
            <input
              ref={inputRef}
              type="text"
              placeholder="Search files by name (append : to go to line or @ to go to symbol)..."
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelectedIndex(0);
              }}
              className="w-full bg-transparent border-none outline-none text-white text-[13px] placeholder:text-jb-textDim/60 font-sans"
            />
            {query && (
              <button
                onClick={() => { setQuery(''); setSelectedIndex(0); }}
                className="text-jb-textDim hover:text-white p-0.5 transition-colors shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* RESULTS LIST */}
        <div role="listbox" aria-label="Results" className="max-h-[420px] overflow-y-auto py-1.5 bg-jb-panel">
          {items.length === 0 ? (
            <div className="p-8 text-center text-jb-textDim text-[12.5px]">
              {query.trim() ? 'No matching files, symbols, or actions' : 'Type to search workspace...'}
            </div>
          ) : (
            items.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              const rel = item.type === 'file' ? getRelativeDir(item.data.path, workspacePath) : '';
              return (
                <div
                  key={idx}
                  ref={(el) => { if (isSelected && el) el.scrollIntoView({ block: 'nearest' }); }}
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => handleSelect(item)}
                  className={`px-3 py-1.5 mx-1.5 my-0.5 rounded flex items-center justify-between cursor-pointer text-[13px] transition-colors ${
                    isSelected
                      ? 'bg-jb-selection text-white font-medium'
                      : 'hover:bg-jb-hover/60 text-jb-text'
                  }`}
                >
                  <div className="flex items-center gap-2.5 truncate flex-1 mr-2">
                    {item.type === 'file' ? (
                      <span className="shrink-0">{getFileIcon(item.data.name)}</span>
                    ) : item.type === 'symbol' ? (
                      <span className="w-4 h-4 rounded bg-jb-green/20 text-jb-green flex items-center justify-center font-mono text-[10px] font-bold shrink-0">
                        {String(item.data.kind || 's')[0].toUpperCase()}
                      </span>
                    ) : (
                      <span className="shrink-0">{item.data.icon}</span>
                    )}
                    <span className="font-semibold text-white truncate shrink-0">{item.data.name}</span>
                    {item.type === 'file' && rel && (
                      <span className="text-[11.5px] text-jb-textDim/70 truncate font-normal ml-1">
                        {rel}
                      </span>
                    )}
                    {item.type === 'symbol' && (
                      <span className="text-[11.5px] text-jb-textDim/70 truncate font-normal ml-1">
                        {String(item.data.filePath).split(/[\\/]/).pop()}:{item.data.line}
                      </span>
                    )}
                  </div>
                  {item.type === 'action' && item.data.shortcut && (
                    <kbd className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-jb-bg border border-jb-border/60 text-jb-textDim shrink-0 ml-auto">
                      {item.data.shortcut}
                    </kbd>
                  )}
                  {item.type === 'symbol' && item.data.kind && (
                    <span className="text-[10px] text-jb-textDim/60 uppercase font-mono shrink-0 ml-auto">
                      {item.data.kind}
                    </span>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* FOOTER HINTS */}
        <div className="h-7 bg-jb-sidebar border-t border-jb-border/70 px-3 flex items-center justify-between text-[11px] text-jb-textDim select-none">
          <div className="flex items-center gap-3">
            <span><kbd className="font-mono text-[10px] bg-jb-bg px-1 py-0.5 rounded border border-jb-border text-white">↑</kbd> <kbd className="font-mono text-[10px] bg-jb-bg px-1 py-0.5 rounded border border-jb-border text-white">↓</kbd> to navigate</span>
            <span><kbd className="font-mono text-[10px] bg-jb-bg px-1.5 py-0.5 rounded border border-jb-border text-white">↵</kbd> to open</span>
            <span><kbd className="font-mono text-[10px] bg-jb-bg px-1.5 py-0.5 rounded border border-jb-border text-white">esc</kbd> to close</span>
          </div>
          <span className="text-[10.5px] text-jb-textDim opacity-80 font-mono">
            {items.length} {items.length === 1 ? 'result' : 'results'}
          </span>
        </div>
      </div>
    </div>
  );
};
