import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Search, Download, Star, Check, Upload } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { selectTheme, useThemeState } from '../../../theme/themeManager';
import { setIconTheme, getIconThemeId } from '../../../utils/iconTheme';
import { afterExtensionChange } from '../../../utils/extensions';
import { postJson, postFile } from '../../../utils/api';
import { Ext, Icon, Markdown, fmt } from './ExtensionMarkdown';
import { ExtensionDetail } from './ExtensionDetailModal';

export { Markdown };

const CATEGORIES = ['', 'Themes', 'Programming Languages', 'Snippets', 'Formatters', 'Linters', 'Other'];

// ---------------- sidebar ----------------
export const ExtensionsWindow: React.FC = () => {
  const { notify } = useIDE();
  const { current } = useThemeState();
  const [tab, setTab] = useState<'browse' | 'installed'>('browse');
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('');
  const [items, setItems] = useState<Ext[]>([]);
  const [total, setTotal] = useState(0);
  const [installed, setInstalled] = useState<Ext[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [open, setOpen] = useState<Ext | null>(null);
  const installedIds = new Set(installed.map((e) => e.id));

  const loadInstalled = useCallback(async () => {
    try { setInstalled((await (await fetch('/api/ext/list')).json()).extensions || []); } catch {}
  }, []);
  useEffect(() => {
    void loadInstalled();
    // installs from Settings, a VSIX drop or another window keep this list in sync
    window.addEventListener('jetide:extensions-changed', loadInstalled);
    return () => window.removeEventListener('jetide:extensions-changed', loadInstalled);
  }, [loadInstalled]);

  const searchSeq = useRef(0);
  const search = useCallback(async (offset = 0) => {
    const my = ++searchSeq.current;                       // a slow old answer must never overwrite a newer one
    setLoading(true); setErr('');
    try {
      const d = await (await fetch(`/api/ext/search?q=${encodeURIComponent(q)}&category=${encodeURIComponent(cat)}&offset=${offset}`)).json();
      if (my !== searchSeq.current) return;
      if (!d.success) throw new Error(d.error || 'Search failed');
      setItems((p) => (offset ? [...p, ...d.extensions] : d.extensions));
      setTotal(d.total);
    } catch (e: any) { if (my === searchSeq.current) setErr(e.message); } finally { if (my === searchSeq.current) setLoading(false); }
  }, [q, cat]);
  useEffect(() => {
    if (tab !== 'browse') return;
    const t = setTimeout(() => void search(0), 350);
    return () => clearTimeout(t);
  }, [search, tab]);

  const act = async (e: Ext, kind: 'install' | 'uninstall') => {
    setBusyId(e.id);
    try {
      await postJson(`/api/ext/${kind}`, { namespace: e.namespace, name: e.name });
      if (kind === 'uninstall') {
        if (current.source === e.id) selectTheme('darcula');
        if (getIconThemeId()?.startsWith(e.id + '::')) await setIconTheme(null);
      }
      await afterExtensionChange();            // themes + snippets + icon list; fires jetide:extensions-changed (the list above reloads itself)
      notify(kind === 'install' ? `Installed ${e.displayName}` : `Uninstalled ${e.displayName}`);
    } catch (x: any) { notify(`✗ ${x.message}`); } finally { setBusyId(null); }
  };

  const list = tab === 'browse' ? items : installed.filter((e) => `${e.displayName} ${e.id}`.toLowerCase().includes(q.toLowerCase()));

  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const installVsix = async (file: File) => {
    if (!/\.vsix$/i.test(file.name)) { notify(`✗ ${file.name} is not a .vsix file`); return; }
    setBusyId('vsix');
    try {
      const d = await postFile<{ extension: Ext }>('/api/ext/install-vsix', file);
      await afterExtensionChange();
      const first = d.extension.themes?.[0];
      if (first) selectTheme(first.id);
      setTab('installed');
      notify(`Installed ${d.extension.displayName}`);
    } catch (x: any) { notify(`✗ ${x.message}`); } finally { setBusyId(null); }
  };
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

  return (
    <div
      className="relative w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden font-sans"
      onDragEnter={(e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current++; setDragging(true); }}
      onDragOver={(e) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
      onDragLeave={() => { dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault(); dragDepth.current = 0; setDragging(false);
        const f = e.dataTransfer.files?.[0];
        if (f) void installVsix(f);
      }}
    >
      {dragging && <div className="absolute inset-0 z-40 bg-jb-blue/15 border-2 border-dashed border-jb-blue flex items-center justify-center text-[12px] text-white pointer-events-none">Drop a .vsix file to install</div>}
      <div className="h-9 px-3 border-b border-jb-border flex items-center bg-jb-sidebar shrink-0">
        <span className="font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted">Extensions</span>
        <button disabled={busyId === 'vsix'} onClick={() => fileRef.current?.click()} title="Install from VSIX…" className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded text-[11.5px] text-jb-text hover:bg-jb-hover hover:text-white disabled:opacity-50">
          <Upload className="w-3.5 h-3.5" />{busyId === 'vsix' ? 'Installing…' : 'Install from VSIX…'}
        </button>
        <input ref={fileRef} type="file" accept=".vsix" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void installVsix(f); }} />
      </div>
      <div className="p-2 space-y-1.5 border-b border-jb-border shrink-0">
        <div className="flex items-center gap-1.5 bg-jb-bg border border-jb-border rounded px-2 h-7 focus-within:border-jb-blue">
          <Search className="w-3.5 h-3.5 text-jb-textDim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Open VSX" className="flex-1 bg-transparent outline-none text-white text-[12px]" />
        </div>
        <div className="flex items-center gap-1 text-[11.5px]">
          {(['browse', 'installed'] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`px-2 py-0.5 rounded capitalize ${tab === t ? 'bg-jb-active text-white' : 'text-jb-textMuted hover:text-white'}`}>
              {t}{t === 'installed' ? ` (${installed.length})` : ''}
            </button>
          ))}
          {tab === 'browse' && (
            <select value={cat} onChange={(e) => setCat(e.target.value)} className="ml-auto bg-jb-bg border border-jb-border rounded px-1 py-0.5 text-jb-text max-w-[120px]">
              {CATEGORIES.map((c) => <option key={c} value={c}>{c || 'All categories'}</option>)}
            </select>
          )}
        </div>
      </div>
      <div className="flex-1 overflow-y-auto">
        {err && <div className="p-3 text-jb-red text-[12px]">{err}</div>}
        {!err && !loading && list.length === 0 && <div className="p-4 text-center text-jb-textDim text-[12px]">{tab === 'installed' ? 'No extensions installed' : 'No results'}</div>}
        {list.map((e) => (
          <div key={e.id} onClick={() => setOpen(e)} className="flex gap-2.5 px-3 py-2 cursor-pointer hover:bg-jb-hover border-b border-jb-border/30">
            <Icon src={e.icon} size={36} />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-white truncate">{e.displayName}</span>
                <span className="text-[10.5px] text-jb-textDim shrink-0">{e.version}</span>
              </div>
              <div className="text-[11.5px] text-jb-textMuted truncate">{e.description}</div>
              <div className="flex items-center gap-2 mt-0.5 text-[11px] text-jb-textDim">
                <span className="truncate">{e.namespace}{e.license ? ` · ${e.license}` : ''}</span>
                {e.downloads ? <span className="flex items-center gap-0.5 shrink-0"><Download className="w-2.5 h-2.5" />{fmt(e.downloads)}</span> : null}
                {e.rating ? <span className="flex items-center gap-0.5 shrink-0"><Star className="w-2.5 h-2.5 text-jb-amber fill-jb-amber" />{e.rating.toFixed(1)}</span> : null}
                <span className="flex-1" />
                {installedIds.has(e.id) ? (
                  <span className="text-jb-green flex items-center gap-0.5"><Check className="w-3 h-3" />Installed</span>
                ) : (
                  <button disabled={busyId === e.id} onClick={(ev) => { ev.stopPropagation(); void act(e, 'install'); }} className="px-2 py-0.5 rounded bg-jb-blue text-white text-[11px] disabled:opacity-50">{busyId === e.id ? '…' : 'Install'}</button>
                )}
              </div>
            </div>
          </div>
        ))}
        {tab === 'browse' && items.length < total && !loading && (
          <button onClick={() => void search(items.length)} className="w-full py-2 text-[12px] text-jb-blue hover:bg-jb-hover">Load more ({total - items.length})</button>
        )}
        {loading && <div className="p-3 text-center text-jb-textDim text-[12px] animate-pulse">Loading…</div>}
      </div>
      {open && (
        <ExtensionDetail
          ext={open}
          inst={installed.find((x) => x.id === open.id)}
          busy={busyId === open.id}
          onAct={(k) => void act(open, k)}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
};
