import React, { useCallback, useEffect, useState } from 'react';
import { Archive } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { promptDialog } from '../../../utils/dialogs';

interface Stash { index: number; ref: string; message: string; date: string }

export const StashMenu: React.FC = () => {
  const { workspacePath, gitStatus, refreshGit } = useIDE();
  const repo = gitStatus?.repoPath || workspacePath;
  const [open, setOpen] = useState(false);
  const [stashes, setStashes] = useState<Stash[]>([]);
  const [note, setNote] = useState('');

  const load = useCallback(() => {
    fetch(`/api/git/stash/list?path=${encodeURIComponent(repo)}`).then((r) => r.json()).then((d) => setStashes(d.stashes || [])).catch(() => {});
  }, [repo]);
  useEffect(() => { if (open) load(); }, [open, load]);

  const run = async (op: 'push' | 'apply' | 'pop' | 'drop', extra: object = {}) => {
    const d = await (await fetch(`/api/git/stash/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath: repo, ...extra }) })).json();
    setNote(d.success ? '' : (d.output || 'Stash failed').split('\n').pop());
    await refreshGit();
    window.dispatchEvent(new CustomEvent('jetide:git-refresh'));   // reload open tabs
    load();
  };

  if (!gitStatus?.isGit) return null;
  return (
    <div className="relative" onClick={(e) => e.stopPropagation()}>
      <button onClick={() => setOpen((o) => !o)} className="p-1 text-jb-textDim hover:text-white rounded" title="Stash"><Archive className="w-3.5 h-3.5" /></button>
      {open && (
        <div className="absolute right-0 top-7 w-72 bg-jb-menu border border-jb-border rounded shadow-2xl z-50 text-[12px]">
          <button className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white" onClick={async () => { const m = await promptDialog('Stash message (optional):'); if (m !== null) await run('push', { message: m, includeUntracked: true }); }}>Stash changes…</button>
          <div className="border-t border-jb-border/60 max-h-56 overflow-y-auto">
            {stashes.length === 0 && <div className="px-3 py-2 text-jb-textDim">No stashes</div>}
            {stashes.map((s) => (
              <div key={s.ref} className="px-3 py-1.5 border-b border-jb-border/30">
                <div className="truncate text-white">{s.message}</div>
                <div className="flex gap-2 text-[11px] mt-0.5">
                  <span className="text-jb-textDim flex-1">{s.date}</span>
                  <button className="text-jb-blue hover:underline" onClick={() => run('apply', { index: s.index })}>Apply</button>
                  <button className="text-jb-green hover:underline" onClick={() => run('pop', { index: s.index })}>Pop</button>
                  <button className="text-jb-red hover:underline" onClick={() => { if (window.confirm('Drop this stash?')) void run('drop', { index: s.index }); }}>Drop</button>
                </div>
              </div>
            ))}
          </div>
          {note && <div className="px-3 py-1.5 text-jb-red text-[11px]">{note}</div>}
        </div>
      )}
    </div>
  );
};