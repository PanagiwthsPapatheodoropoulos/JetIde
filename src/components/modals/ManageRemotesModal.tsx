import React, { useCallback, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { Remote } from '../../utils/gitHost';
import { promptDialog, confirmDialog } from '../../utils/dialogs';

export const ManageRemotesModal: React.FC<{ repo: string; onClose: () => void }> = ({ repo, onClose }) => {
  const [remotes, setRemotes] = useState<Remote[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [err, setErr] = useState('');
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');

  const load = useCallback(async () => {
    const d = await (await fetch(`/api/git/remotes?path=${encodeURIComponent(repo)}`)).json();
    const list: Remote[] = d.remotes || [];
    setRemotes(list);
    setUrls(Object.fromEntries(list.map((r) => [r.name, r.fetchUrl])));
  }, [repo]);
  useEffect(() => { void load().catch((e) => setErr(e.message)); }, [load]);

  const act = async (body: object) => {
    setErr('');
    try {
      const d = await (await fetch('/api/git/remote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath: repo, ...body }) })).json();
      if (!d.success) setErr((d.output || d.error || 'Failed').trim());
      await load();
      window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
    } catch (e: any) { setErr(e.message); }
  };

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const handleAdd = async () => {
    if (!url.trim()) return;
    const remoteName = name.trim() || (remotes.some((r) => r.name === 'origin') ? `remote-${remotes.length + 1}` : 'origin');
    await act({ action: 'add', name: remoteName, url: url.trim() });
    setName('');
    setUrl('');
  };

  const input = 'bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none focus:border-jb-blue';
  return (
    <div className="fixed inset-0 bg-black/60 z-[240] flex items-center justify-center p-4" onClick={onClose}>
      <div className="w-full max-w-2xl bg-jb-panel border border-jb-border rounded-lg shadow-2xl text-[12.5px]" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-jb-border bg-jb-sidebar">
          <span className="font-semibold text-white">Git Remotes</span>
          <button onClick={onClose} className="p-1 rounded hover:bg-jb-hover"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-2">
          {remotes.length === 0 && <div className="text-jb-textDim">No remotes configured. Paste a repository URL below to connect:</div>}
          {remotes.map((r) => (
            <div key={r.name} className="flex items-center gap-2">
              <span className="w-24 truncate text-white font-medium" title={r.name}>{r.name}</span>
              <input value={urls[r.name] ?? ''} onChange={(e) => setUrls((u) => ({ ...u, [r.name]: e.target.value }))} className={`${input} flex-1 font-mono text-[12px]`} />
              <button disabled={(urls[r.name] ?? '') === r.fetchUrl} onClick={() => act({ action: 'set-url', name: r.name, url: urls[r.name] })} className="px-2 py-1 rounded bg-jb-blue text-white disabled:opacity-40">Save</button>
              <button onClick={async () => { const n = await promptDialog(`Rename '${r.name}' to:`, r.name); if (n?.trim() && n !== r.name) void act({ action: 'rename', name: r.name, newName: n.trim() }); }} className="px-2 py-1 rounded border border-jb-border hover:bg-jb-hover">Rename</button>
              <button onClick={async () => { if (await confirmDialog({ title: 'Remove Remote', message: `Remove remote '${r.name}'?`, okText: 'Remove', danger: true })) void act({ action: 'remove', name: r.name }); }} className="px-2 py-1 rounded border border-jb-border hover:bg-jb-hover text-jb-red">Remove</button>
            </div>
          ))}
          <div className="flex items-center gap-2 pt-2 border-t border-jb-border">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="origin (optional)" className={`${input} w-32 text-[11.5px]`} />
            <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') void handleAdd(); }} placeholder="https://github.com/owner/repo.git" className={`${input} flex-1 font-mono text-[12px]`} autoFocus />
            <button disabled={!url.trim()} onClick={handleAdd} className="px-3 py-1 rounded bg-jb-blue text-white disabled:opacity-40 hover:bg-blue-600 transition-colors">Connect</button>
          </div>
          {err && <div className="text-jb-red text-[11.5px] whitespace-pre-wrap">{err}</div>}
        </div>
      </div>
    </div>
  );
};