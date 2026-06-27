import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, ChevronUp, Folder, FolderOpen, FolderPlus, RefreshCw, Search, X, FileText, Check } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { promptDialog } from '../../utils/dialogs';
import { basename } from '../../utils/paths';
import { isNative, native } from '../../utils/native';
import { getFileIcon } from '../icons/FileIcons';

interface Entry { name: string; path: string; isDir?: boolean; project?: string }
interface Root { name: string; path: string }
interface Suggestion { name: string; path: string; isDir: boolean; ext?: string }

export const OpenFolderModal: React.FC<{ isOpen: boolean; mode?: 'folder' | 'file'; onClose: () => void }> = ({ isOpen, mode = 'folder', onClose }) => {
  const { setWorkspacePath, workspacePath, openFile } = useIDE();
  const [cwd, setCwd] = useState('');
  const [input, setInput] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [roots, setRoots] = useState<Root[]>([]);
  const [sel, setSel] = useState<{ path: string; isDir: boolean } | null>(null);
  const [filter, setFilter] = useState('');
  const [showFiles, setShowFiles] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [newWin, setNewWin] = useState(false);

  // Suggestions state
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedSugIdx, setSelectedSugIdx] = useState(0);
  const [dismissedGhost, setDismissedGhost] = useState(false);
  const suggestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const suggestSeqRef = useRef(0);
  const inputContainerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const sugListRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);

  const getSep = (p: string) => (p.includes('/') && !p.includes('\\') ? '/' : '\\');

  const isDirectInCwd = (val: string, activeCwd: string): boolean => {
    if (!activeCwd) return false;
    const sep = getSep(activeCwd);
    const cleanCwd = activeCwd.endsWith(sep) ? activeCwd : activeCwd + sep;
    const normVal = val.trim();
    if (!normVal || normVal.toLowerCase() === activeCwd.toLowerCase() || normVal.toLowerCase() === cleanCwd.toLowerCase()) return true;
    if (normVal.toLowerCase().startsWith(cleanCwd.toLowerCase())) {
      const token = normVal.slice(cleanCwd.length);
      return !token.includes('\\') && !token.includes('/');
    }
    return false;
  };

  const getLocalSuggestions = useCallback((val: string, activeCwd: string, activeEntries: Entry[]): Suggestion[] => {
    if (!activeCwd) return [];
    const sep = getSep(activeCwd);
    const cleanCwd = activeCwd.endsWith(sep) ? activeCwd : activeCwd + sep;
    const normVal = val.trim();

    if (!normVal || normVal.toLowerCase() === activeCwd.toLowerCase() || normVal.toLowerCase() === cleanCwd.toLowerCase()) {
      return activeEntries
        .filter((e) => (showFiles ? true : e.isDir !== false))
        .map((e) => ({
          name: e.name,
          path: e.path.endsWith(sep) || e.isDir === false ? e.path : e.path + sep,
          isDir: e.isDir !== false,
          ext: e.name.split('.').pop()?.toLowerCase() || '',
        }));
    }

    if (normVal.toLowerCase().startsWith(cleanCwd.toLowerCase())) {
      const token = normVal.slice(cleanCwd.length);
      if (!token.includes('\\') && !token.includes('/')) {
        const lowerToken = token.toLowerCase();
        return activeEntries
          .filter((e) => {
            if (!showFiles && e.isDir === false) return false;
            return !lowerToken || e.name.toLowerCase().includes(lowerToken);
          })
          .sort((a, b) => {
            const aStarts = a.name.toLowerCase().startsWith(lowerToken);
            const bStarts = b.name.toLowerCase().startsWith(lowerToken);
            if (aStarts !== bStarts) return aStarts ? -1 : 1;
            if ((a.isDir !== false) !== (b.isDir !== false)) return (a.isDir !== false) ? -1 : 1;
            return a.name.localeCompare(b.name);
          })
          .map((e) => ({
            name: e.name,
            path: e.path.endsWith(sep) || e.isDir === false ? e.path : e.path + sep,
            isDir: e.isDir !== false,
            ext: e.name.split('.').pop()?.toLowerCase() || '',
          }));
      }
    }

    return [];
  }, [showFiles]);

  const go = useCallback(async (p: string) => {
    const my = ++seq.current;
    setBusy(true); setErr('');
    try {
      const d = await (await fetch(`/api/fs/browse?path=${encodeURIComponent(p)}${showFiles ? '&files=1' : ''}`)).json();
      if (my !== seq.current) return;
      if (!d.success) throw new Error(d.error || 'Cannot open this folder');
      const sep = getSep(d.path);
      const folderInput = d.path.endsWith(sep) ? d.path : d.path + sep;
      setCwd(d.path);
      setInput(folderInput);
      setParent(d.parent);
      setEntries(d.entries);
      setRoots(d.roots);
      setSel(null);
      setFilter('');
      try { localStorage.setItem('jetide_last_browse', d.path); } catch {}

      // Immediately provide child suggestions and inline ghost completion for this directory
      const sugs: Suggestion[] = (d.entries || [])
        .filter((e: Entry) => (showFiles ? true : e.isDir !== false))
        .map((e: Entry) => ({
          name: e.name,
          path: e.path.endsWith(sep) || e.isDir === false ? e.path : e.path + sep,
          isDir: e.isDir !== false,
          ext: e.name.split('.').pop()?.toLowerCase() || '',
        }));
      setSuggestions(sugs);
      setSelectedSugIdx(sugs.length > 0 ? 0 : -1);
      setDismissedGhost(false);
      setShowSuggestions(false);
    } catch (e: any) { if (my === seq.current) setErr(e.message); }
    finally { if (my === seq.current) setBusy(false); }
  }, [showFiles]);

  // Query suggestions on typing
  const fetchSuggestions = useCallback(async (prefix: string, activeCwd?: string, openDropdown = false) => {
    const reqId = ++suggestSeqRef.current;
    try {
      const c = activeCwd ?? cwd;
      const res = await fetch(`/api/fs/suggest?prefix=${encodeURIComponent(prefix)}&cwd=${encodeURIComponent(c)}`);
      const data = await res.json();
      if (reqId !== suggestSeqRef.current) return;
      if (data.success && Array.isArray(data.suggestions)) {
        const list: Suggestion[] = showFiles ? data.suggestions : data.suggestions.filter((s: Suggestion) => s.isDir);
        setSuggestions(list);
        setSelectedSugIdx(list.length > 0 ? 0 : -1);
        if (openDropdown) setShowSuggestions(list.length > 0);
      }
    } catch {}
  }, [cwd, showFiles]);

  const handleInputChange = (val: string) => {
    setInput(val);
    setDismissedGhost(false);

    if (isDirectInCwd(val, cwd)) {
      const local = getLocalSuggestions(val, cwd, entries);
      setSuggestions(local);
      setSelectedSugIdx(local.length > 0 ? 0 : -1);
      setShowSuggestions(local.length > 0);
    }

    if (suggestTimerRef.current) clearTimeout(suggestTimerRef.current);
    suggestTimerRef.current = setTimeout(() => {
      void fetchSuggestions(val, cwd, true);
    }, 90);
  };

  const activeSug = useMemo(() => {
    if (selectedSugIdx >= 0 && suggestions[selectedSugIdx]) {
      return suggestions[selectedSugIdx];
    }
    return suggestions[0] || null;
  }, [selectedSugIdx, suggestions]);

  const ghostSuffix = useMemo(() => {
    if (dismissedGhost || !activeSug || !input) return '';
    const sep = getSep(input || cwd);

    // Normalize slashes to sep for robust matching across platforms
    const normInput = input.replace(/[\\/]+/g, sep);
    let target = activeSug.path.replace(/[\\/]+/g, sep);
    if (activeSug.isDir && !target.endsWith(sep)) {
      target += sep;
    }

    const lowerInput = normInput.toLowerCase();
    const lowerTarget = target.toLowerCase();

    // 1. Direct prefix match: target starts with typed input
    if (lowerTarget.startsWith(lowerInput)) {
      return target.slice(normInput.length);
    }

    // 2. Trailing slash tolerance: input has no trailing slash, but target is in directory
    const inputWithSlash = lowerInput.endsWith(sep) ? lowerInput : lowerInput + sep;
    if (lowerTarget.startsWith(inputWithSlash)) {
      const rest = target.slice(inputWithSlash.length);
      return (normInput.endsWith(sep) ? '' : sep) + rest;
    }

    // 3. Name-based match: activeSug.name starts with the token after the last slash
    const lastSlashIdx = Math.max(normInput.lastIndexOf('\\'), normInput.lastIndexOf('/'));
    const token = lastSlashIdx >= 0 ? normInput.slice(lastSlashIdx + 1).toLowerCase() : normInput.toLowerCase();
    if (token && activeSug.name.toLowerCase().startsWith(token)) {
      const rest = activeSug.name.slice(token.length);
      return rest + (activeSug.isDir ? sep : '');
    }

    return '';
  }, [dismissedGhost, activeSug, input, cwd]);

  useEffect(() => {
    if (ghostRef.current && inputRef.current) {
      ghostRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  }, [input, ghostSuffix]);

  useEffect(() => {
    if (selectedSugIdx >= 0 && sugListRef.current) {
      const el = sugListRef.current.children[selectedSugIdx] as HTMLElement | undefined;
      if (el) el.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedSugIdx]);

  useEffect(() => {
    if (!isOpen) return;
    setNewWin(false);
    setShowSuggestions(false);
    setDismissedGhost(false);
    let start = '';
    if (mode === 'file' && workspacePath) {
      start = workspacePath;
    } else {
      try { start = localStorage.getItem('jetide_last_browse') || ''; } catch {}
    }
    void go(start || (workspacePath ? workspacePath.replace(/[\\/][^\\/]*$/, '') : ''));
  }, [isOpen, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen) return;
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showSuggestions || ghostSuffix) {
          setShowSuggestions(false);
          setDismissedGhost(true);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [isOpen, onClose, showSuggestions, ghostSuffix]);

  // Click outside to close suggestion dropdown
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (inputContainerRef.current && !inputContainerRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const crumbs = useMemo(() => {
    const sep = cwd.includes('\\') ? '\\' : '/';
    let acc = '';
    return cwd.split(/[\\/]/).filter(Boolean).map((p, i) => {
      acc = i === 0 && /^[a-zA-Z]:$/.test(p) ? p + '\\' : (acc || (sep === '/' ? '/' : '')) + (acc.endsWith(sep) || (i === 0 && sep === '/') ? '' : sep) + p;
      return { name: p, path: acc };
    });
  }, [cwd]);

  const shown = useMemo(() => {
    return entries.filter((e) => {
      if (!showFiles && e.isDir === false) return false;
      return e.name.toLowerCase().includes(filter.toLowerCase());
    });
  }, [entries, filter, showFiles]);

  const openTarget = async (p: string, isDirectory: boolean) => {
    setBusy(true); setErr('');
    try {
      await postJson('/api/fs/grant', { path: p });
      if (isDirectory) {
        if (newWin) {
          try { localStorage.setItem('jetide_pending_ws', p); } catch {}
          window.open(window.location.href.split(/[?#]/)[0] + '?newwin=1', '_blank');
        } else {
          setWorkspacePath(p);
        }
      } else {
        const fn = basename(p) || 'file';
        await openFile(p, fn);
      }
      onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  const newFolder = async () => {
    const name = await promptDialog('New folder name:');
    if (!name?.trim()) return;
    try { const r = await postJson<{ path: string }>('/api/fs/create-project', { parentDir: cwd, name: name.trim() }); await go(r.path); }
    catch (e: any) { setErr(e.message); }
  };

  const systemDialog = async () => {
    let p: string | null = null;
    try {
      if (mode === 'file') {
        if (isNative) p = await native.openFile(cwd || undefined);
        else { const d = await (await fetch('/api/fs/pick-file')).json(); if (d.path) p = d.path; }
        if (p) void openTarget(p, false);
        return;
      }
      if (isNative) p = await native.openDirectory(cwd || undefined);
      else { const d = await (await fetch('/api/fs/pick-folder')).json(); if (d.path) p = d.path; }
    } catch {}
    if (p) void go(p);
  };

  const acceptSuggestion = useCallback((sug: Suggestion) => {
    setShowSuggestions(false);
    setSelectedSugIdx(0);
    setDismissedGhost(false);
    if (sug.isDir) {
      const sep = getSep(sug.path);
      const p = sug.path.endsWith(sep) ? sug.path : sug.path + sep;
      setInput(p);
      void go(p);
    } else {
      setInput(sug.path);
      void openTarget(sug.path, false);
    }
  }, [go, openTarget]);

  if (!isOpen) return null;
  const isSelectedDir = sel ? sel.isDir : true;
  const targetPath = sel ? sel.path : cwd;
  const targetName = targetPath ? basename(targetPath) : '';
  const iconBtn = 'p-1.5 rounded border border-jb-border bg-jb-bg hover:bg-jb-hover disabled:opacity-40 transition-colors';

  return (
    <div className="fixed inset-0 z-[260] flex items-center justify-center bg-black/60 backdrop-blur-[2px] font-sans select-none text-[12.5px] animate-fade-in" onMouseDown={onClose}>
      <div className="flex h-[560px] w-[820px] max-w-[96vw] max-h-[92vh] flex-col overflow-hidden rounded-lg border border-jb-border bg-jb-panel text-jb-text shadow-2xl animate-scale-in" onMouseDown={(e) => e.stopPropagation()}>
        {/* Title Bar */}
        <div className="h-10 shrink-0 flex items-center justify-between border-b border-jb-border bg-jb-sidebar px-4">
          <div className="flex items-center gap-2">
            <FolderOpen className="w-4 h-4 text-jb-blue" />
            <span className="text-[13.5px] font-semibold text-white">{mode === 'file' ? 'Open File' : 'Open File or Folder'}</span>
          </div>
          <button onClick={onClose} className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors"><X className="w-4 h-4" /></button>
        </div>

        {/* Path Input Bar with Auto-completion */}
        <div className="flex items-center gap-2 border-b border-jb-border px-3 py-2 bg-jb-panel relative">
          <button className={iconBtn} disabled={!parent || busy} onClick={() => parent && void go(parent)} title="Parent folder"><ChevronUp className="w-3.5 h-3.5" /></button>
          <button className={iconBtn} disabled={busy} onClick={() => void go(cwd)} title="Refresh"><RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} /></button>
          <input
            autoFocus value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void go(input.trim()); }}
            className="flex-1 min-w-0 rounded border border-jb-border bg-jb-bg px-2.5 py-1.5 font-mono text-[12px] text-white outline-none focus:border-jb-blue"
            placeholder="Type a path and press Enter"
          />
          <button className={`${iconBtn} flex items-center gap-1 px-2`} disabled={!cwd || busy} onClick={newFolder}><FolderPlus className="w-3.5 h-3.5" />New folder</button>
        </div>

        <div className="flex items-center gap-0.5 overflow-x-auto border-b border-jb-border/60 bg-jb-bg/40 px-3 py-1 text-[11.5px] no-scrollbar">
          {crumbs.map((c, i) => (
            <React.Fragment key={c.path}>
              {i > 0 && <ChevronRight className="w-3 h-3 shrink-0 text-jb-textDim" />}
              <button onClick={() => void go(c.path)} className="shrink-0 rounded px-1.5 py-0.5 text-jb-textMuted hover:bg-jb-hover hover:text-white">{c.name}</button>
            </React.Fragment>
          ))}
        </div>

        <div className="flex min-h-0 flex-1">
          <div className="w-44 shrink-0 overflow-y-auto border-r border-jb-border bg-jb-bg/40 py-2">
            <div className="px-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-jb-textDim">Places</div>
            {roots.map((r) => (
              <button key={r.path} onClick={() => void go(r.path)} className={`flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-jb-hover ${cwd === r.path ? 'bg-jb-active text-white' : ''}`}>
                <Folder className="w-3.5 h-3.5 shrink-0 text-jb-amber" /><span className="truncate">{r.name}</span>
              </button>
            ))}
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2 border-b border-jb-border/60 px-3 py-1.5">
              <Search className="w-3.5 h-3.5 text-jb-textDim" />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter folders" className="flex-1 bg-transparent text-white outline-none placeholder:text-jb-textDim" />
            </div>
            <div className="flex-1 overflow-y-auto py-1">
              {err && <div className="px-4 py-3 text-jb-red">{err}</div>}
              {!err && shown.length === 0 && <div className="px-4 py-6 text-center text-jb-textDim">{busy ? 'Loading…' : 'No sub-folders'}</div>}
              {shown.map((e) => (
                <div key={e.path} onClick={() => setSel(e.path)} onDoubleClick={() => void go(e.path)}
                  className={`flex cursor-pointer items-center gap-2 px-3 py-1 ${sel === e.path ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'}`}>
                  {e.project ? <FolderOpen className="w-4 h-4 shrink-0 text-jb-blue" /> : <Folder className="w-4 h-4 shrink-0 text-jb-textMuted" />}
                  <span className="flex-1 truncate">{e.name}</span>
                  {e.project && <span className="shrink-0 rounded bg-jb-blue/15 px-1.5 text-[10.5px] text-jb-blue">{e.project}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex h-12 shrink-0 items-center justify-between border-t border-jb-border bg-jb-sidebar px-4">
          <div className="flex items-center gap-4">
            <label className="flex cursor-pointer items-center gap-1.5 text-jb-textMuted"><input type="checkbox" className="accent-jb-blue" checked={newWin} onChange={(e) => setNewWin(e.target.checked)} />Open in new window</label>
            <button onClick={systemDialog} className="text-jb-blue hover:underline">System dialog…</button>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="rounded border border-jb-border bg-jb-bg px-4 py-1.5 hover:bg-jb-hover">Cancel</button>
            <button disabled={!target || busy} onClick={() => void open(target)} className="max-w-[220px] truncate rounded bg-jb-blue px-4 py-1.5 font-medium text-white hover:bg-blue-600 disabled:opacity-40">
              Open{target ? ` '${basename(target)}'` : ''}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
