import React, { useEffect, useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';

export interface SpringOptions {
  type: string; language: string; bootVersion: string; javaVersion: string; packaging: string;
  groupId: string; artifactId: string; name: string; description: string; packageName: string; version: string; dependencies: string[];
}
interface Item { id: string; name: string }
interface Meta {
  bootVersions: Item[]; bootDefault: string; javaVersions: Item[]; javaDefault: string; languages: Item[]; languageDefault: string;
  packagings: Item[]; packagingDefault: string; types: Item[]; typeDefault: string;
  groups: Array<{ name: string; items: Array<{ id: string; name: string; description: string }> }>;
  defaults: { groupId: string; artifactId: string; version: string; name: string; description: string; packageName: string };
}

const field = 'w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-[12px] text-white focus:outline-none focus:border-jb-blue';
const Sel: React.FC<{ label: string; value: string; items: Item[]; onChange: (v: string) => void }> = ({ label, value, items, onChange }) => (
  <label className="space-y-1 text-[11.5px] text-jb-textDim">{label}
    <select value={value} onChange={(e) => onChange(e.target.value)} className={field}>
      {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
    </select>
  </label>
);

export const SpringInitializrForm: React.FC<{ value: SpringOptions | null; onChange: (v: SpringOptions) => void }> = ({ value, onChange }) => {
  const [meta, setMeta] = useState<Meta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');

  useEffect(() => {
    let alive = true;
    fetch('/api/project/spring/metadata').then((r) => r.json()).then((d) => {
      if (!alive) return;
      if (!d.success) { setError(d.error || 'Spring Initializr is not reachable'); return; }
      const m: Meta = d.metadata;
      setMeta(m);
      if (!value) onChange({
        type: m.typeDefault, language: m.languageDefault, bootVersion: m.bootDefault, javaVersion: m.javaDefault, packaging: m.packagingDefault,
        groupId: m.defaults.groupId, artifactId: '', name: '', description: m.defaults.description, packageName: '', version: m.defaults.version, dependencies: [],
      });
    }).catch(() => alive && setError('Spring Initializr is not reachable'));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byId = useMemo(() => new Map((meta?.groups ?? []).flatMap((g) => g.items.map((i) => [i.id, i] as const))), [meta]);
  const matches = useMemo(() => {
    if (!meta) return [];
    const s = q.trim().toLowerCase();
    return meta.groups.flatMap((g) => g.items).filter((i) => !s || i.id.includes(s) || i.name.toLowerCase().includes(s) || i.description.toLowerCase().includes(s)).slice(0, 60);
  }, [meta, q]);

  if (error) return <div className="mt-3 p-2.5 rounded-md bg-red-500/15 border border-red-500/40 text-red-300 text-[11.5px]">{error}</div>;
  if (!meta || !value) return <div className="mt-3 text-[12px] text-jb-textDim">Loading Spring Initializr metadata…</div>;
  const set = (p: Partial<SpringOptions>) => onChange({ ...value, ...p });
  const toggle = (id: string) => set({ dependencies: value.dependencies.includes(id) ? value.dependencies.filter((d) => d !== id) : [...value.dependencies, id] });

  return (
    <div className="mt-3 p-3 rounded-lg border border-jb-border/70 bg-jb-bg/40 space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <Sel label="Build" value={value.type} items={meta.types} onChange={(v) => set({ type: v })} />
        <Sel label="Language" value={value.language} items={meta.languages} onChange={(v) => set({ language: v })} />
        <Sel label="Packaging" value={value.packaging} items={meta.packagings} onChange={(v) => set({ packaging: v })} />
        <Sel label="Spring Boot" value={value.bootVersion} items={meta.bootVersions} onChange={(v) => set({ bootVersion: v })} />
        <Sel label="Java" value={value.javaVersion} items={meta.javaVersions} onChange={(v) => set({ javaVersion: v })} />
        <label className="space-y-1 text-[11.5px] text-jb-textDim">Version
          <input className={field} value={value.version} onChange={(e) => set({ version: e.target.value })} /></label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1 text-[11.5px] text-jb-textDim">Group
          <input className={field} value={value.groupId} onChange={(e) => set({ groupId: e.target.value })} /></label>
        <label className="space-y-1 text-[11.5px] text-jb-textDim">Artifact (default: project name)
          <input className={field} value={value.artifactId} onChange={(e) => set({ artifactId: e.target.value })} /></label>
        <label className="space-y-1 text-[11.5px] text-jb-textDim">Package name (default: derived)
          <input className={field} value={value.packageName} onChange={(e) => set({ packageName: e.target.value })} /></label>
        <label className="space-y-1 text-[11.5px] text-jb-textDim">Description
          <input className={field} value={value.description} onChange={(e) => set({ description: e.target.value })} /></label>
      </div>
      <div className="space-y-1.5">
        <div className="text-[11.5px] text-jb-textDim">Dependencies ({value.dependencies.length})</div>
        <div className="flex flex-wrap gap-1">
          {value.dependencies.map((id) => (
            <button key={id} onClick={() => toggle(id)} className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-jb-blue/20 border border-jb-blue/40 text-[11px] text-white">
              {byId.get(id)?.name ?? id}<X className="w-3 h-3" />
            </button>
          ))}
        </div>
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-jb-textDim" />
          <input className={`${field} pl-7`} placeholder="Search starters (Web, JPA, Lombok, Security…)" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="max-h-[180px] overflow-y-auto border border-jb-border/60 rounded divide-y divide-jb-border/40">
          {matches.map((i) => {
            const on = value.dependencies.includes(i.id);
            return (
              <div key={i.id} onClick={() => toggle(i.id)} className={`px-2 py-1 cursor-pointer text-[11.5px] ${on ? 'bg-jb-blue/15 text-white' : 'text-jb-text hover:bg-jb-hover'}`}>
                <div className="font-medium">{on ? '✓ ' : ''}{i.name}</div>
                <div className="text-jb-textDim text-[10.5px] line-clamp-1">{i.description}</div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
