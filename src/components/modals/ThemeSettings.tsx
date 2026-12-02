import React, { useRef, useState } from 'react';
import { Check, Download, Search, Trash2, Upload } from 'lucide-react';
import { allThemes, selectTheme, useThemeState, ThemeDef } from '../../theme/themeManager';
import { afterExtensionChange } from '../../utils/extensions';
import { postFile } from '../../utils/api';
import { IconThemePicker } from './IconThemePicker';

async function api(url: string, body?: unknown) {
  const r = await fetch(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const d = await r.json();
  if (!d.success) throw new Error(d.error || 'Request failed');
  return d;
}

/** background, sidebar, accent and a keyword colour: enough to judge a theme before clicking it. */
const Swatches: React.FC<{ t: ThemeDef }> = ({ t }) => {
  const kw = t.monaco?.rules?.find((r) => r.token === 'keyword')?.foreground;
  const colors = [t.tokens.bg, t.tokens.sidebar, t.tokens.blue, kw ? `#${kw}` : t.tokens.green];
  return (
    <span className="flex shrink-0 -space-x-1" aria-hidden>
      {colors.map((c, i) => <span key={i} style={{ background: c }} className="w-3 h-3 rounded-full border border-jb-border/80" />)}
    </span>
  );
};
const isExtTheme = (t: ThemeDef) => t.source.includes('.');                 // extension ids are "publisher.name"
const origin = (t: ThemeDef) => (t.source === 'builtin' ? 'built-in' : isExtTheme(t) ? t.source : 'imported');

export const ThemeSettings: React.FC = () => {
  const { current } = useThemeState();
  const themes = allThemes();
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [q, setQ] = useState('');
  const [results, setResults] = useState<any[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const run = async (fn: () => Promise<any>, ok: string, refresh = true) => {
    setBusy(true); setMsg('');
    try {
      const d = await fn();
      if (refresh) await afterExtensionChange();
      const first = (d?.installed ?? [])[0];
      if (first) selectTheme(first.id);
      setMsg(ok);
    } catch (e: any) { setMsg(`Failed: ${e.message}`); } finally { setBusy(false); }
  };
  const search = () => run(async () => { setResults((await api(`/api/themes/search?q=${encodeURIComponent(q)}`)).results); return null; }, '', false);

  return (
    <div className="space-y-4">
      <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Theme & Appearance</h3>
      <div className="border border-jb-border rounded divide-y divide-jb-border/60 max-h-52 overflow-y-auto">
        {themes.map((t) => (
          <div
            key={t.id}
            role="button"
            tabIndex={0}
            onClick={() => selectTheme(t.id)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTheme(t.id); } }}
            className={`px-3 py-1.5 flex items-center gap-2 cursor-pointer text-[12.5px] ${t.id === current.id ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'}`}
          >
            <span className="w-4">{t.id === current.id && <Check className="w-3.5 h-3.5 text-jb-blue" />}</span>
            <Swatches t={t} />
            <span className="flex-1 truncate">{t.name}</span>
            <span className="text-[10.5px] text-jb-textDim truncate max-w-[40%]" title={origin(t)}>{t.type} · {origin(t)}</span>
            {t.source !== 'builtin' && !isExtTheme(t) && (
              <button title="Remove" disabled={busy} onClick={(e) => { e.stopPropagation(); void run(async () => { await api('/api/themes/delete', { id: t.id }); if (t.id === current.id) selectTheme('darcula'); return null; }, 'Removed'); }} className="p-1 text-jb-textDim hover:text-jb-red">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        ))}
      </div>

      <IconThemePicker />

      <div className="flex gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/theme.json (VS Code colour theme)" className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white text-[12px] outline-none focus:border-jb-blue" />
        <button disabled={busy || !url.trim()} onClick={() => run(async () => { const d = await api('/api/themes/install', { url: url.trim() }); setUrl(''); return d; }, 'Installed')} className="px-3 py-1.5 bg-jb-blue text-white rounded text-[12px] disabled:opacity-40 flex items-center gap-1"><Download className="w-3.5 h-3.5" />Install</button>
        <button disabled={busy} onClick={() => fileRef.current?.click()} title="Theme .json / .jsonc or an extension .vsix" className="px-3 py-1.5 bg-jb-sidebar border border-jb-border rounded text-[12px] flex items-center gap-1"><Upload className="w-3.5 h-3.5" />File…</button>
        <input ref={fileRef} type="file" accept=".json,.jsonc,.vsix" hidden onChange={(e) => {
          const f = e.target.files?.[0]; e.target.value = '';
          if (!f) return;
          if (/\.vsix$/i.test(f.name)) void run(() => postFile('/api/ext/install-vsix', f), `Installed ${f.name}`);
          else void run(async () => api('/api/themes/install', { json: await f.text(), name: f.name.replace(/\.[^.]+$/, '') }), 'Installed');
        }} />
      </div>

      <div className="flex gap-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void search(); }} placeholder="Search Open VSX themes (Enter)…" className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white text-[12px] outline-none focus:border-jb-blue" />
        <button disabled={busy} onClick={() => void search()} className="px-3 py-1.5 bg-jb-sidebar border border-jb-border rounded"><Search className="w-3.5 h-3.5" /></button>
      </div>
      <div className="space-y-1 max-h-48 overflow-y-auto">
        {results.map((r) => (
          <div key={`${r.namespace}.${r.name}`} className="flex items-center gap-2 px-2 py-1.5 border border-jb-border/50 rounded text-[12px]">
            <div className="flex-1 min-w-0"><div className="text-white truncate">{r.displayName} <span className="text-jb-textDim">{r.namespace}</span></div><div className="text-[11px] text-jb-textDim truncate">{r.description}</div></div>
            <button disabled={busy} onClick={() => run(() => api('/api/themes/install', { extension: { namespace: r.namespace, name: r.name } }), `Installed ${r.displayName}`)} className="px-2 py-1 bg-jb-blue text-white rounded text-[11px] disabled:opacity-40">Install</button>
          </div>
        ))}
      </div>
      {(msg || busy) && <div className="text-[11.5px] text-jb-textMuted">{busy ? 'Working…' : msg}</div>}
    </div>
  );
};
