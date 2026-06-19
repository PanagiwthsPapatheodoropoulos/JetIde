import React, { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { tabStore } from '../../store/tabStore';

interface Hit { group: string; artifact: string; version: string; packaging?: string; managed?: boolean; bom?: string }
interface Starters {
  bootVersion: string; detected: boolean;
  groups: Array<{ name: string; items: Array<{ id: string; name: string; description: string }> }>;
  coords: Record<string, { group: string; artifact: string; version: string; scope: string; bom?: string }>;
}
const BUILD_FILE = /(^|[\\/])(pom\.xml|build\.gradle(\.kts)?)$/i;
const SCOPES = [
  { id: 'compile', label: 'compile (implementation)' }, { id: 'runtime', label: 'runtime (runtimeOnly)' },
  { id: 'provided', label: 'provided (compileOnly)' }, { id: 'test', label: 'test (testImplementation)' },
];

export const AddDependencyModal: React.FC = () => {
  const { activeTab, tabs, notify, openFile } = useIDE();
  const tabRef = useRef(activeTab);
  tabRef.current = activeTab;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [target, setTarget] = useState('');
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<Hit | null>(null);
  const [versions, setVersions] = useState<string[]>([]);
  const [version, setVersion] = useState('');
  const [scope, setScope] = useState('compile');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'central' | 'spring'>('central');
  const [starters, setStarters] = useState<Starters | null>(null);
  const [starterQuery, setStarterQuery] = useState('');

  useEffect(() => {
    const on = async () => {
      const t = tabRef.current;
      if (!t) { notify('Open a file of your project first'); return; }
      let file = BUILD_FILE.test(t.path) ? t.path : '';
      if (!file) {
        try { file = (await (await fetch(`/api/deps/find-build-file?path=${encodeURIComponent(t.path)}`)).json())?.file || ''; } catch {}
      }
      if (!file) { notify('No pom.xml or build.gradle(.kts) found above this file'); return; }
      setTarget(file);
      setQuery(''); setHits([]); setPicked(null); setVersions([]); setVersion(''); setScope('compile'); setError(null);
      setMode('central'); setStarterQuery('');
      setOpen(true);
    };
    window.addEventListener('jetide:add-dependency', on);
    return () => window.removeEventListener('jetide:add-dependency', on);
  }, [notify]);

  useEffect(() => {
    if (!open || query.trim().length < 2) { setHits([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const d = await (await fetch(`/api/deps/search?q=${encodeURIComponent(query.trim())}`, { signal: ctl.signal })).json();
        if (d.success) { setHits(d.results); setError(null); } else setError(d.error || 'Search failed');
      } catch (e: any) { if (e?.name !== 'AbortError') setError('Maven Central is not reachable'); }
      finally { if (!ctl.signal.aborted) setSearching(false); }
    }, 300);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [query, open]);

  useEffect(() => {
    if (!picked) return;
    setVersion(picked.version);
    setVersions([]);
    if (picked.managed) return;                 // starters inherit their version from the Boot BOM / parent
    let alive = true;
    fetch(`/api/deps/versions?g=${encodeURIComponent(picked.group)}&a=${encodeURIComponent(picked.artifact)}`)
      .then((r) => r.json()).then((d) => { if (alive && d.success) setVersions(d.versions); }).catch(() => {});
    return () => { alive = false; };
  }, [picked]);

  useEffect(() => {
    if (!open || mode !== 'spring' || !target) return;
    let alive = true;
    setStarters(null);
    fetch(`/api/project/spring/starters?file=${encodeURIComponent(target)}`)
      .then((r) => r.json())
      .then((d) => { if (!alive) return; if (d.success) { setStarters(d); setError(null); } else setError(d.error || 'Could not load Spring starters'); })
      .catch(() => { if (alive) setError('Spring Initializr is not reachable'); });
    return () => { alive = false; };
  }, [open, mode, target]);

  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open]);

  if (!open) return null;

  const sq = starterQuery.trim().toLowerCase();
  const starterGroups = (starters?.groups ?? [])
    .map((g) => ({ ...g, items: g.items.filter((i) => !sq || i.id.includes(sq) || i.name.toLowerCase().includes(sq) || i.description.toLowerCase().includes(sq)) }))
    .filter((g) => g.items.length);

  const submit = async () => {
    if (!target || !picked) return;
    setBusy(true); setError(null);
    try {
      const n = (p: string) => p.replace(/\\/g, '/').toLowerCase();
      const openTab = tabsRef.current.find((x) => n(x.path) === n(target));
      const res = await fetch('/api/deps/add-edit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: target, ...(openTab ? { code: tabStore.getContent(openTab.id) } : {}), group: picked.group, artifact: picked.artifact, version, scope }),
      });
      const d = await res.json();
      if (!d.success) { setError(d.error || 'Could not add the dependency'); return; }
      if (openTab) {
        // undoable editor edit; autosave then writes the file and the backend refreshes the Java project
        window.dispatchEvent(new CustomEvent('jetide:reload-tab', { detail: { path: openTab.path, content: d.content } }));
      } else {
        const w = await (await fetch('/api/fs/write', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: target, content: d.content }),
        })).json();
        if (!w.success) { setError(w.error || 'Could not write the build file'); return; }
        void openFile(target, target.split(/[\\/]/).pop() || target);
      }
      notify(`Added ${picked.group}:${picked.artifact}${version ? ':' + version : ''}`);
      setOpen(false);
    } catch (e: any) { setError(e?.message || 'Network error'); }
    finally { setBusy(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/70 flex items-start justify-center pt-[12vh] z-[260] font-sans select-none" onClick={() => setOpen(false)}>
      <div className="w-[560px] max-w-[94vw] bg-jb-panel border border-jb-border rounded-xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-jb-border">
          <span className="text-white text-[13px] font-semibold truncate">Add Dependency <span className="text-jb-textDim font-normal text-[11px]" title={target}>→ {target.split(/[\\/]/).slice(-2).join('/')}</span></span>
          <button onClick={() => setOpen(false)} className="text-jb-textDim hover:text-white"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-3">
          <div className="flex gap-1 text-[12px]">
            {(['central', 'spring'] as const).map((m) => (
              <button key={m} onClick={() => { setMode(m); setPicked(null); setError(null); }}
                className={`px-2.5 py-1 rounded ${mode === m ? 'bg-jb-active text-white' : 'text-jb-textMuted hover:text-white'}`}>
                {m === 'central' ? 'Maven Central' : 'Spring Boot Starters'}
              </button>
            ))}
          </div>
          {mode === 'spring' && (
            <div className="space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-jb-textDim" />
                <input autoFocus value={starterQuery} onChange={(e) => setStarterQuery(e.target.value)} placeholder="Filter starters (Web, JPA, Security, Validation…)"
                  className="w-full bg-jb-bg border border-jb-border rounded pl-8 pr-2 py-1.5 text-[12.5px] text-white focus:outline-none focus:border-jb-blue" />
              </div>
              {starters && <div className="text-[11px] text-jb-textDim">Compatible with Spring Boot {starters.bootVersion}{starters.detected ? ' (detected in this project)' : ' (project version not detected, showing the latest)'}</div>}
              <div className="max-h-[220px] overflow-y-auto border border-jb-border/70 rounded">
                {!starters && !error && <div className="px-3 py-2 text-[12px] text-jb-textDim">Loading…</div>}
                {starterGroups.map((g) => (
                  <div key={g.name}>
                    <div className="px-3 py-1 text-[10.5px] uppercase tracking-wider text-jb-textMuted bg-jb-sidebar sticky top-0">{g.name}</div>
                    {g.items.map((i) => {
                      const c = starters!.coords[i.id];
                      const on = picked?.group === c.group && picked?.artifact === c.artifact;
                      return (
                        <div key={i.id} onClick={() => { setPicked({ group: c.group, artifact: c.artifact, version: c.version, managed: !c.version, bom: c.bom }); setScope(c.scope); }}
                          className={`px-3 py-1.5 cursor-pointer text-[12px] ${on ? 'bg-jb-active text-white' : 'hover:bg-jb-hover text-jb-text'}`}>
                          <div className="font-medium">{i.name} <span className="text-jb-textDim font-mono text-[10.5px]">{c.artifact}</span></div>
                          <div className="text-jb-textDim text-[10.5px] line-clamp-1">{i.description}</div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          )}
          <div className={mode === 'spring' ? 'hidden' : 'relative'}>
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-jb-textDim" />
            <input autoFocus value={query} onChange={(e) => { setQuery(e.target.value); setPicked(null); }}
              placeholder="Search Maven Central (name, or group:artifact)…"
              className="w-full bg-jb-bg border border-jb-border rounded pl-8 pr-2 py-1.5 text-[12.5px] text-white focus:outline-none focus:border-jb-blue" />
          </div>
          <div className={`${mode === 'spring' ? 'hidden' : ''} max-h-[220px] overflow-y-auto border border-jb-border/70 rounded divide-y divide-jb-border/40`}>
            {searching && <div className="px-3 py-2 text-[12px] text-jb-textDim">Searching…</div>}
            {!searching && hits.length === 0 && query.trim().length >= 2 && <div className="px-3 py-2 text-[12px] text-jb-textDim">No results</div>}
            {hits.map((h) => {
              const on = picked?.group === h.group && picked?.artifact === h.artifact;
              return (
                <div key={`${h.group}:${h.artifact}`} onClick={() => setPicked(h)}
                  className={`px-3 py-1.5 cursor-pointer text-[12px] flex items-center justify-between ${on ? 'bg-jb-active text-white' : 'hover:bg-jb-hover text-jb-text'}`}>
                  <span className="truncate"><span className="font-medium">{h.artifact}</span> <span className="text-jb-textDim">{h.group}</span></span>
                  <span className="text-jb-textDim font-mono text-[11px] ml-2 shrink-0">{h.version}</span>
                </div>
              );
            })}
          </div>
          {picked && (
            <div className="grid grid-cols-2 gap-3 text-[12px]">
              <label className="space-y-1"><span className="text-jb-textDim">Version</span>
                <select value={version} onChange={(e) => setVersion(e.target.value)} className="w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-white">
                  <option value="">(managed by BOM / parent)</option>
                  {[...new Set([picked.version, ...versions].filter(Boolean))].map((v) => <option key={v} value={v}>{v}</option>)}
                </select></label>
              <label className="space-y-1"><span className="text-jb-textDim">Scope</span>
                <select value={scope} onChange={(e) => setScope(e.target.value)} className="w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-white">
                  {SCOPES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                </select></label>
            </div>
          )}
          {picked?.bom && (
            <div className="p-2 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[11.5px]">
              This starter has no version of its own: it needs the <b>{picked.bom}</b> BOM in your dependencyManagement / platform(), otherwise the build cannot resolve it.
            </div>
          )}
          {error && <div className="p-2 rounded bg-red-500/15 border border-red-500/40 text-red-300 text-[11.5px]">{error}</div>}
        </div>
        <div className="px-4 py-3 border-t border-jb-border flex justify-end gap-2">
          <button onClick={() => setOpen(false)} className="px-3 py-1.5 rounded border border-jb-border text-[12px] text-jb-textDim hover:text-white">Cancel</button>
          <button disabled={!picked || busy} onClick={submit} className="px-3 py-1.5 rounded bg-jb-blue text-white text-[12px] font-semibold disabled:opacity-50">{busy ? 'Adding…' : 'Add'}</button>
        </div>
      </div>
    </div>
  );
};
