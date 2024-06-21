import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, ChevronUp, Folder, FolderOpen, FolderPlus, RefreshCw, Search, X } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { promptDialog } from '../../utils/dialogs';
import { basename } from '../../utils/paths';

interface Entry { name: string; path: string; project?: string }
interface Root { name: string; path: string }

export const OpenFolderModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const { setWorkspacePath, workspacePath } = useIDE();
  const [cwd, setCwd] = useState('');
  const [input, setInput] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [roots, setRoots] = useState<Root[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [newWin, setNewWin] = useState(false);
  const seq = useRef(0);

  const go = useCallback(async (p: string) => {
    const my = ++seq.current;
    setBusy(true); setErr('');
    try {
      const d = await (await fetch(`/api/fs/browse?path=${encodeURIComponent(p)}`)).json();
      if (my !== seq.current) return;
      if (!d.success) throw new Error(d.error || 'Cannot open this folder');
      setCwd(d.path); setInput(d.path); setParent(d.parent); setEntries(d.entries); setRoots(d.roots); setSel(null); setFilter('');
      try { localStorage.setItem('jetide_last_browse', d.path); } catch {}
    } catch (e: any) { if (my === seq.current) setErr(e.message); }
    finally { if (my === seq.current) setBusy(false); }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setNewWin(false);
    let start = '';
    try { start = localStorage.getItem('jetide_last_browse') || ''; } catch {}
    void go(start || (workspacePath ? workspacePath.replace(/[\\/][^\\/]*$/, '') : ''));
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isOpen) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [isOpen, onClose]);

  const crumbs = useMemo(() => {
    const sep = cwd.includes('\\') ? '\\' : '/';
    let acc = '';
    return cwd.split(/[\\/]/).filter(Boolean).map((p, i) => {
      acc = i === 0 && /^[a-zA-Z]:$/.test(p) ? p + '\\' : (acc || (sep === '/' ? '/' : '')) + (acc.endsWith(sep) || (i === 0 && sep === '/') ? '' : sep) + p;
      return { name: p, path: acc };
    });
  }, [cwd]);
  const shown = useMemo(() => entries.filter((e) => e.name.toLowerCase().includes(filter.toLowerCase())), [entries, filter]);

  const open = async (p: string) => {
    setBusy(true); setErr('');
    try {
      await postJson('/api/fs/grant', { path: p });
      if (newWin) {
        try { localStorage.setItem('jetide_pending_ws', p); } catch {}
        window.open(window.location.href.split(/[?#]/)[0] + '?newwin=1', '_blank');
      } else setWorkspacePath(p);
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
    const api = (window as any).electronAPI;
    let p: string | null = null;
    try {
      if (api?.openDirectory) p = await api.openDirectory(cwd || undefined);
      else { const d = await (await fetch('/api/fs/pick-folder')).json(); if (d.path) p = d.path; }
    } catch {}
    if (p) void go(p);
  };

  if (!isOpen) return null;
  const target = sel ?? cwd;
  const iconBtn = 'p-1.5 rounded border border-jb-border bg-jb-bg hover:bg-jb-hover disabled:opacity-40';
  return (
    <div className="fixed inset-0 z-[260] flex items-center justify-center bg-black/60 backdrop-blur-[2px] font-sans select-none text-[12.5px]" onMouseDown={onClose}>
      <div className="flex h-[540px] w-[780px] max-w-[96vw] max-h-[92vh] flex-col overflow-hidden rounded-lg border border-jb-border bg-jb-panel text-jb-text shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="h-10 shrink-0 flex items-center justify-between border-b border-jb-border bg-jb-sidebar px-4">
          <div className="flex items-center gap-2"><FolderOpen className="w-4 h-4 text-jb-blue" /><span className="text-[13.5px] font-semibold text-white">Open Folder</span></div>
          <button onClick={onClose} className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex items-center gap-2 border-b border-jb-border px-3 py-2">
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
