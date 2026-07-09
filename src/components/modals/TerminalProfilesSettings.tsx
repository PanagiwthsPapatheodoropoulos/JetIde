import React, { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';

interface Profile { id: string; label: string; path: string; args: string; env: string }
const field = 'w-full bg-jb-bg border border-jb-border rounded px-2 py-1 text-[12px] text-white font-mono outline-none focus:border-jb-blue';

export const TerminalProfilesSettings: React.FC<{ settings: Record<string, any>; onChange: (k: string, v: unknown) => void }> = ({ settings, onChange }) => {
  const list: Profile[] = Array.isArray(settings.terminalProfiles) ? settings.terminalProfiles : [];
  const [builtin, setBuiltin] = useState<Array<{ id: string; label: string }>>([]);
  useEffect(() => { fetch('/api/env/shells').then((r) => r.json()).then((d) => d.success && setBuiltin(d.shells)).catch(() => {}); }, []);
  const set = (next: Profile[]) => onChange('terminalProfiles', next);
  const patch = (i: number, p: Partial<Profile>) => set(list.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const all = [...builtin.filter((b) => !b.id.startsWith('custom:')), ...list.filter((p) => p.id && p.path).map((p) => ({ id: `custom:${p.id.toLowerCase()}`, label: p.label || p.id }))];

  return (
    <div className="space-y-4">
      <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Terminal Profiles</h3>
      <label className="block text-[11px] text-jb-textDim uppercase font-semibold">Default profile
        <select className={`${field} mt-1 font-sans`} value={settings.defaultTerminalProfile || ''} onChange={(e) => onChange('defaultTerminalProfile', e.target.value)}>
          <option value="">First detected</option>
          {all.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </label>
      <p className="text-[11.5px] text-jb-textDim">PowerShell, CMD, Git Bash and WSL are detected automatically. Add custom profiles for other shells or custom arguments / environment (e.g. <code>wsl.exe -d Ubuntu</code>, <code>bash --login -i</code>).</p>
      {list.map((p, i) => (
        <div key={i} className="p-3 rounded border border-jb-border bg-jb-bg/40 space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <input className={field} placeholder="id (letters, digits, - _)" value={p.id} onChange={(e) => patch(i, { id: e.target.value.replace(/[^\w.-]/g, '') })} />
            <input className={field} placeholder="Label" value={p.label} onChange={(e) => patch(i, { label: e.target.value })} />
          </div>
          <input className={field} placeholder="Executable (absolute path, or a name on PATH)" value={p.path} onChange={(e) => patch(i, { path: e.target.value })} />
          <input className={field} placeholder='Arguments, e.g. -d Ubuntu --cd ~' value={p.args} onChange={(e) => patch(i, { args: e.target.value })} />
          <textarea className={field} rows={2} placeholder="Environment, one KEY=VALUE per line" value={p.env} onChange={(e) => patch(i, { env: e.target.value })} />
          <button onClick={() => set(list.filter((_, j) => j !== i))} className="text-jb-red text-[11.5px] flex items-center gap-1"><Trash2 className="w-3 h-3" />Remove</button>
        </div>
      ))}
      <button onClick={() => set([...list, { id: `shell${list.length + 1}`, label: '', path: '', args: '', env: '' }])} className="flex items-center gap-1 px-2.5 py-1 text-[12px] border border-jb-border rounded hover:bg-jb-hover text-jb-text">
        <Plus className="w-3.5 h-3.5" />Add profile
      </button>
    </div>
  );
};
