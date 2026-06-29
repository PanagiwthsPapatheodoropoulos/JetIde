import React, { useRef, useState } from 'react';
import { Download, Upload, Trash2, Check } from 'lucide-react';
import { Pack, applyPack, loadProfiles, saveProfiles, snapshotPack, validatePack } from '../../utils/profiles';
import { confirmDialog } from '../../utils/dialogs';

interface RegistryItem { name: string; description?: string; author?: string; url: string }

export const ProfilesSettings: React.FC = () => {
  const [profiles, setProfiles] = useState<Pack[]>(loadProfiles);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [registryUrl, setRegistryUrl] = useState(() => localStorage.getItem('jetide_pack_registry') || '');
  const [registry, setRegistry] = useState<RegistryItem[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const persist = (p: Pack[]) => { setProfiles(p); saveProfiles(p); };
  const add = (p: Pack) => persist([...loadProfiles().filter((x: Pack) => x.name !== p.name), p]);
  const act = async (fn: () => Promise<string>) => { setBusy(true); setMsg(''); try { setMsg(await fn()); } catch (e: any) { setMsg(`Failed: ${e.message}`); } finally { setBusy(false); } };
  const fetchText = async (u: string) => { const d = await (await fetch(`/api/dev/packs/fetch?url=${encodeURIComponent(u)}`)).json(); if (!d.success) throw new Error(d.error); return d.text as string; };
  const download = (p: Pack) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(p, null, 2)], { type: 'application/json' }));
    a.download = `${p.name.replace(/[^\w.-]+/g, '-')}.jetide-pack.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const input = 'bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white text-[12px] outline-none focus:border-jb-blue';

  return (
    <div className="space-y-4">
      <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Profiles & Persona Packs</h3>
      <p className="text-[11.5px] text-jb-textDim">A profile saves your font, tab size, theme and keymap. A persona pack is the same thing as a shareable JSON file; machine paths (Python, JDK, Git) are never included.</p>

      <div className="flex gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Save current setup as…" className={`${input} flex-1`} />
        <button disabled={!name.trim()} onClick={() => { add(snapshotPack(name.trim())); setName(''); setMsg('Saved'); }} className="px-3 py-1.5 bg-jb-blue text-white rounded text-[12px] disabled:opacity-40">Save profile</button>
      </div>

      <div className="border border-jb-border rounded divide-y divide-jb-border/60 max-h-48 overflow-y-auto">
        {profiles.length === 0 && <div className="p-3 text-jb-textDim text-[12px]">No profiles yet.</div>}
        {profiles.map((p) => (
          <div key={p.name} className="flex items-center gap-2 px-3 py-1.5 text-[12.5px]">
            <div className="flex-1 min-w-0"><div className="truncate text-white">{p.name}</div>{p.description && <div className="text-[11px] text-jb-textDim truncate">{p.description}</div>}</div>
            <button disabled={busy} onClick={() => act(() => applyPack(p))} className="flex items-center gap-1 text-jb-green hover:underline text-[11.5px]"><Check className="w-3 h-3" />Apply</button>
            <button onClick={() => download(p)} title="Export" className="text-jb-textDim hover:text-white"><Download className="w-3.5 h-3.5" /></button>
            <button onClick={() => persist(profiles.filter((x) => x.name !== p.name))} title="Delete" className="text-jb-textDim hover:text-jb-red"><Trash2 className="w-3.5 h-3.5" /></button>
          </div>
        ))}
      </div>

      <div className="flex gap-2">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…/my.jetide-pack.json" className={`${input} flex-1`} />
        <button disabled={busy || !url.trim()} onClick={() => act(async () => { add(validatePack(JSON.parse(await fetchText(url.trim())))); setUrl(''); return 'Pack installed (apply it from the list)'; })} className="px-3 py-1.5 bg-jb-blue text-white rounded text-[12px] disabled:opacity-40">Install from URL</button>
        <button disabled={busy} onClick={() => fileRef.current?.click()} className="px-3 py-1.5 bg-jb-sidebar border border-jb-border rounded text-[12px] flex items-center gap-1"><Upload className="w-3.5 h-3.5" />File…</button>
        <input ref={fileRef} type="file" accept=".json" hidden onChange={(e) => {
          const f = e.target.files?.[0]; e.target.value = '';
          if (f) void act(async () => { add(validatePack(JSON.parse(await f.text()))); return 'Pack imported'; });
        }} />
      </div>

      <div className="space-y-2">
        <div className="text-[11px] uppercase font-semibold text-jb-textDim">Marketplace registry</div>
        <div className="flex gap-2">
          <input value={registryUrl} onChange={(e) => setRegistryUrl(e.target.value)} placeholder="https://…/registry.json  (array of { name, description, author, url })" className={`${input} flex-1`} />
          <button disabled={busy || !registryUrl.trim()} onClick={() => act(async () => {
            localStorage.setItem('jetide_pack_registry', registryUrl.trim());
            const list = JSON.parse(await fetchText(registryUrl.trim()));
            if (!Array.isArray(list)) throw new Error('Registry must be a JSON array');
            setRegistry(list.filter((x) => x && typeof x.name === 'string' && typeof x.url === 'string').slice(0, 100));
            return `${list.length} pack(s) listed`;
          })} className="px-3 py-1.5 bg-jb-sidebar border border-jb-border rounded text-[12px]">Browse</button>
        </div>
        {registry.map((r) => (
          <div key={r.url} className="flex items-center gap-2 px-2 py-1.5 border border-jb-border/50 rounded text-[12px]">
            <div className="flex-1 min-w-0"><div className="text-white truncate">{r.name} {r.author && <span className="text-jb-textDim">{r.author}</span>}</div><div className="text-[11px] text-jb-textDim truncate">{r.description}</div></div>
            <button disabled={busy} onClick={() => act(async () => {
              const p = validatePack(JSON.parse(await fetchText(r.url)));
              const ok = await confirmDialog({
                title: 'Apply Persona Pack',
                message: `Apply '${p.name}' from ${r.url}?\n\nIt overwrites your editor, theme and keymap settings. Only continue if you trust the source.`,
                okText: 'Apply',
              });
              if (!ok) return 'Cancelled';
              add(p);
              return applyPack(p);
            })} className="px-2 py-1 bg-jb-blue text-white rounded text-[11px] disabled:opacity-40">Install & apply</button>
          </div>
        ))}
      </div>
      {(msg || busy) && <div className="text-[11.5px] text-jb-textMuted">{busy ? 'Working…' : msg}</div>}
    </div>
  );
};