import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, Download, Star, X, Trash2, Check, Puzzle, ExternalLink, Upload } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { selectTheme, useThemeState } from '../../../theme/themeManager';
import { setIconTheme, getIconThemeId, useIconTheme } from '../../../utils/iconTheme';
import { afterExtensionChange } from '../../../utils/extensions';
import { postJson, postFile } from '../../../utils/api';

interface Ext {
  id: string; namespace: string; name: string; displayName: string; description: string; version: string;
  downloads?: number; rating?: number; icon?: string; license?: string;
  themes?: Array<{ id: string; name: string; type: string }>;
  iconThemes?: Array<{ id: string; label: string }>;
  snippets?: unknown[]; languages?: string[]; grammars?: number;
}

const fmt = (n = 0) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n));
const CATEGORIES = ['', 'Themes', 'Programming Languages', 'Snippets', 'Formatters', 'Linters', 'Other'];
const openLink = (u: string) => void fetch('/api/env/open-url', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: u }) });

const Icon: React.FC<{ src?: string; size?: number }> = ({ src, size = 40 }) =>
  src ? <img src={src} alt="" style={{ width: size, height: size }} className="rounded object-contain shrink-0 bg-jb-bg" />
      : <div style={{ width: size, height: size }} className="rounded bg-jb-blue/15 text-jb-blue flex items-center justify-center shrink-0"><Puzzle className="w-1/2 h-1/2" /></div>;

// ---------------- minimal, dependency-free markdown renderer for README files ----------------
export const Markdown: React.FC<{ text: string; base: string }> = ({ text, base }) => {
  const abs = (u: string) => (/^(https?:|data:)/i.test(u) ? u : base + u.replace(/^\.?\//, ''));
  const clean = text.replace(/<!--[\s\S]*?-->/g, '').replace(/<img[^>]*?src=["']([^"']+)["'][^>]*>/gi, '![]($1)').replace(/<\/?(?!code|pre)[a-z][^>]*>/gi, '');
  const inline = (s: string, k: string): React.ReactNode[] => {
    const out: React.ReactNode[] = [];
    const re = /!\[([^\]]*)\]\(([^)\s]+)[^)]*\)|\[([^\]]+)\]\(([^)\s]+)[^)]*\)|`([^`]+)`|\*\*([^*]+)\*\*|(?<![\w*])\*([^*\n]+)\*(?![\w*])/g;
    let last = 0, m: RegExpExecArray | null, i = 0;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const key = `${k}-${i++}`;
      if (m[2]) out.push(<img key={key} src={abs(m[2])} alt={m[1]} className="inline-block max-w-full align-middle" />);
      else if (m[4]) out.push(<a key={key} href="#" onClick={(e) => { e.preventDefault(); if (/^https?:/i.test(m![4])) openLink(m![4]); }} className="text-jb-blue hover:underline">{m[3]}</a>);
      else if (m[5]) out.push(<code key={key} className="px-1 rounded bg-jb-sidebar font-mono text-[12px]">{m[5]}</code>);
      else if (m[6]) out.push(<strong key={key} className="text-white">{m[6]}</strong>);
      else if (m[7]) out.push(<em key={key}>{m[7]}</em>);
      last = m.index + m[0].length;
    }
    out.push(s.slice(last));
    return out;
  };
  const lines = clean.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0, n = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf: string[] = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      blocks.push(<pre key={n++} className="my-2 p-3 rounded bg-jb-sidebar border border-jb-border overflow-x-auto font-mono text-[12px] text-jb-text">{buf.join('\n')}</pre>);
    } else if (/^#{1,6}\s/.test(l)) {
      const lvl = l.match(/^#+/)![0].length;
      blocks.push(<div key={n++} className={`font-semibold text-white mt-4 mb-2 ${lvl === 1 ? 'text-[20px] border-b border-jb-border pb-1' : lvl === 2 ? 'text-[16px] border-b border-jb-border/60 pb-1' : 'text-[14px]'}`}>{inline(l.replace(/^#+\s*/, ''), `h${n}`)}</div>);
      i++;
    } else if (/^\s*([-*+]|\d+\.)\s/.test(l)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*+]|\d+\.)\s/, ''));
      blocks.push(<ul key={n++} className="list-disc pl-6 my-2 space-y-0.5">{items.map((it, j) => <li key={j}>{inline(it, `l${n}-${j}`)}</li>)}</ul>);
    } else if (/^\|/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) { if (!/^\|[\s:|-]+\|?$/.test(lines[i])) rows.push(lines[i].split('|').slice(1, -1).map((c) => c.trim())); i++; }
      blocks.push(
        <div key={n++} className="my-2 overflow-x-auto"><table className="text-[12px] border-collapse">
          {rows.map((r, ri) => <tr key={ri}>{r.map((c, ci) => (ri === 0
            ? <th key={ci} className="border border-jb-border px-2 py-1 bg-jb-sidebar text-left">{inline(c, `t${n}-${ri}-${ci}`)}</th>
            : <td key={ci} className="border border-jb-border px-2 py-1">{inline(c, `t${n}-${ri}-${ci}`)}</td>))}</tr>)}
        </table></div>);
    } else if (/^>\s?/.test(l)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      blocks.push(<div key={n++} className="my-2 pl-3 border-l-2 border-jb-blue/60 text-jb-textMuted">{inline(buf.join(' '), `q${n}`)}</div>);
    } else if (/^---+\s*$/.test(l)) { blocks.push(<hr key={n++} className="my-3 border-jb-border" />); i++; }
    else if (!l.trim()) i++;
    else {
      const buf: string[] = [];
      while (i < lines.length && lines[i].trim() && !/^(```|#{1,6}\s|\s*([-*+]|\d+\.)\s|\||>)/.test(lines[i])) buf.push(lines[i++]);
      blocks.push(<p key={n++} className="my-2 leading-relaxed">{inline(buf.join(' '), `p${n}`)}</p>);
    }
  }
  return <div className="text-[13px] text-jb-text">{blocks}</div>;
};

// ---------------- detail page ----------------
const ExtensionDetail: React.FC<{ ext: Ext; inst?: Ext; busy: boolean; onAct: (k: 'install' | 'uninstall') => void; onClose: () => void }> = ({ ext, inst, busy, onAct, onClose }) => {
  const [d, setD] = useState<any>(null);
  const [tab, setTab] = useState<'details' | 'features'>('details');
  const iconTheme = useIconTheme();
  const { current } = useThemeState();
  useEffect(() => {
    let alive = true;
    fetch(`/api/ext/detail?ns=${encodeURIComponent(ext.namespace)}&name=${encodeURIComponent(ext.name)}`)
      .then((r) => r.json()).then((x) => alive && setD(x.success ? x.ext : null)).catch(() => {});
    return () => { alive = false; };
  }, [ext.namespace, ext.name]);

  const c = d?.contributes || {};
  const features: Array<[string, number, boolean]> = [
    ['Color themes', c.themes || 0, true], ['File icon themes', c.iconThemes || 0, true], ['Snippets', c.snippets || 0, true],
    ['Languages / grammars', (c.languages || 0) + (c.grammars || 0), false], ['Commands', c.commands || 0, false],
    ['Keybindings', c.keybindings || 0, false], ['Debuggers', c.debuggers || 0, false],
  ];

  return createPortal(
    <div className="fixed inset-0 z-[250] bg-black/60 flex items-center justify-center p-6" onClick={onClose}>
      <div className="w-full max-w-5xl h-[86vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="p-5 border-b border-jb-border bg-jb-sidebar flex gap-4">
          <Icon src={d?.icon || ext.icon} size={84} />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-3">
              <h2 className="text-[20px] font-semibold text-white truncate">{ext.displayName}</h2>
              <span className="text-[12px] text-jb-textDim">v{d?.version || ext.version}</span>
            </div>
            <div className="text-[12px] text-jb-textMuted mt-0.5">{ext.namespace}{d?.license ? ` · ${d.license}` : ''}</div>
            <div className="flex items-center gap-4 text-[12px] text-jb-textMuted mt-1">
              <span className="flex items-center gap-1"><Download className="w-3 h-3" />{fmt(d?.downloads ?? ext.downloads)}</span>
              {(d?.rating ?? ext.rating) ? <span className="flex items-center gap-1"><Star className="w-3 h-3 text-jb-amber fill-jb-amber" />{(d?.rating ?? ext.rating).toFixed(1)} ({d?.reviews ?? 0})</span> : null}
              {d?.repository && <button onClick={() => openLink(d.repository)} className="flex items-center gap-1 text-jb-blue hover:underline"><ExternalLink className="w-3 h-3" />Repository</button>}
            </div>
            <p className="text-[13px] text-jb-text mt-2">{ext.description}</p>
            <div className="flex flex-wrap items-center gap-2 mt-3">
              {inst ? (
                <button disabled={busy} onClick={() => onAct('uninstall')} className="px-3 py-1 rounded bg-jb-hover hover:bg-jb-border text-white text-[12px] flex items-center gap-1.5 disabled:opacity-50"><Trash2 className="w-3.5 h-3.5" />{busy ? 'Working…' : 'Uninstall'}</button>
              ) : (
                <button disabled={busy} onClick={() => onAct('install')} className="px-4 py-1 rounded bg-jb-blue hover:bg-blue-600 text-white text-[12px] font-medium disabled:opacity-50">{busy ? 'Installing…' : 'Install'}</button>
              )}
              {inst?.themes?.map((t) => (
                <button key={t.id} onClick={() => selectTheme(t.id)} className={`px-2.5 py-1 rounded border text-[11.5px] flex items-center gap-1 ${current.id === t.id ? 'border-jb-green text-jb-green' : 'border-jb-border text-jb-text hover:bg-jb-hover'}`}>
                  {current.id === t.id && <Check className="w-3 h-3" />}Color theme: {t.name}
                </button>
              ))}
              {inst?.iconThemes?.map((t) => {
                const id = `${inst.id}::${t.id}`;
                const on = iconTheme?.id === id;
                return (
                  <button key={id} onClick={() => setIconTheme(on ? null : id)} className={`px-2.5 py-1 rounded border text-[11.5px] flex items-center gap-1 ${on ? 'border-jb-green text-jb-green' : 'border-jb-border text-jb-text hover:bg-jb-hover'}`}>
                    {on && <Check className="w-3 h-3" />}File icons: {t.label}
                  </button>
                );
              })}
            </div>
          </div>
          <button onClick={onClose} className="self-start p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white"><X className="w-5 h-5" /></button>
        </div>
        <div className="flex border-b border-jb-border px-4 text-[12px]">
          {(['details', 'features'] as const).map((t) => (
            <button key={t} onClick={() => setTab(t)} className={`px-3 py-2 capitalize relative ${tab === t ? 'text-white' : 'text-jb-textMuted hover:text-white'}`}>
              {t}{tab === t && <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-jb-blue" />}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto p-6 select-text">
          {!d && <div className="text-jb-textDim animate-pulse">Loading…</div>}
          {d && tab === 'details' && (d.readme ? <Markdown text={d.readme} base={d.readmeBase} /> : <div className="text-jb-textDim">No README provided.</div>)}
          {d && tab === 'features' && (
            <div className="max-w-xl space-y-1.5 text-[13px]">
              {features.filter((f) => f[1] > 0).map(([label, count, ok]) => (
                <div key={label} className="flex items-center gap-2">
                  <span className={`w-4 text-center ${ok ? 'text-jb-green' : 'text-jb-amber'}`}>{ok ? '✓' : '–'}</span>
                  <span className="flex-1">{label}</span><span className="text-jb-textDim">{count}</span>
                  <span className={`text-[11px] ${ok ? 'text-jb-green' : 'text-jb-amber'}`}>{ok ? 'supported' : 'not supported in JetIDE'}</span>
                </div>
              ))}
              {features.every((f) => f[1] === 0) && <div className="text-jb-textDim">This extension contributes nothing JetIDE can read.</div>}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};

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
  useEffect(() => { const t = setTimeout(() => void search(0), 350); return () => clearTimeout(t); }, [search]);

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
