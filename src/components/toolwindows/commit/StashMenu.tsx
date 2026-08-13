import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Archive } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { promptDialog, confirmDialog } from '../../../utils/dialogs';

interface Stash { index: number; ref: string; message: string; date: string }

export const StashMenu: React.FC = () => {
  const { workspacePath, gitStatus, refreshGit } = useIDE();
  const repo = gitStatus?.repoPath || workspacePath;
  const [open, setOpen] = useState(false);
  const [stashes, setStashes] = useState<Stash[]>([]);
  const [note, setNote] = useState('');
  const [view, setView] = useState<{ title: string; files: Array<{ status: string; path: string }>; patch: string } | null>(null);
  const show = async (s: Stash) => {
    try {
      const d = await (await fetch(`/api/git/stash/show?path=${encodeURIComponent(repo)}&index=${s.index}`)).json();
      if (!d.success) { setNote(String(d.output || 'Cannot show stash').split('\n').pop() || ''); return; }
      setNote('');
      setView({ title: s.message, files: d.files || [], patch: d.patch || '' });
    } catch (e: any) { setNote(e.message); }
  };

  const load = useCallback(() => {
    fetch(`/api/git/stash/list?path=${encodeURIComponent(repo)}`).then((r) => r.json()).then((d) => setStashes(d.stashes || [])).catch(() => {});
  }, [repo]);
  useEffect(() => { if (open) load(); }, [open, load]);

  const run = async (op: 'push' | 'apply' | 'pop' | 'drop', extra: object = {}) => {
    try {
      const res = await fetch(`/api/git/stash/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath: repo, ...extra }) });
      const d = await res.json();
      setNote(d.success ? '' : (d.output || 'Stash failed').split('\n').pop());
      await refreshGit();
      window.dispatchEvent(new CustomEvent('jetide:git-refresh'));   // reload open tabs
      load();
    } catch (e: any) {
      setNote(e?.message || 'Stash request failed');
    }
  };

  useEffect(() => {
    if (!open) return;
    const handleDown = (e: MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest?.('[data-stash-menu]')) setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', handleDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('mousedown', handleDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  if (!gitStatus?.isGit) return null;
  return (
    <div className="relative" data-stash-menu onClick={(e) => e.stopPropagation()}>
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
                  <button className="text-jb-textMuted hover:underline" onClick={() => show(s)}>View</button>
                  <button className="text-jb-blue hover:underline" onClick={() => run('apply', { index: s.index })}>Apply</button>
                  <button className="text-jb-green hover:underline" onClick={() => run('pop', { index: s.index })}>Pop</button>
                  <button className="text-jb-red hover:underline" onClick={async () => { if (await confirmDialog({ title: 'Drop Stash', message: 'Drop this stash? This cannot be undone.', okText: 'Drop', danger: true })) void run('drop', { index: s.index }); }}>Drop</button>
                </div>
              </div>
            ))}
          </div>
          {note && <div className="px-3 py-1.5 text-jb-red text-[11px]">{note}</div>}
        </div>
      )}
      {view && createPortal(
        <div className="fixed inset-0 z-[300] bg-black/60 flex items-center justify-center p-6" onClick={() => setView(null)}>
          <div className="w-full max-w-5xl h-[80vh] bg-jb-panel border border-jb-border rounded-lg flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="h-9 px-4 bg-jb-sidebar border-b border-jb-border flex items-center justify-between text-[12px] shrink-0">
              <span className="text-white font-semibold truncate">Stash: {view.title}</span>
              <button className="text-jb-textDim hover:text-white" onClick={() => setView(null)}>✕</button>
            </div>
            <div className="flex flex-1 min-h-0">
              <div className="w-64 border-r border-jb-border overflow-y-auto text-[12px] shrink-0">
                {view.files.map((f) => (
                  <div key={f.path} className="px-3 py-1 truncate" title={f.path}><span className="text-jb-textDim mr-2">{f.status}</span>{f.path}</div>
                ))}
              </div>
              <div className="flex-1 overflow-auto p-3 font-mono text-[12px] select-text whitespace-pre">
                {view.patch.split('\n').slice(0, 8000).map((l, i) => (
                  <div key={i} className={l.startsWith('+') && !l.startsWith('+++') ? 'text-jb-green' : l.startsWith('-') && !l.startsWith('---') ? 'text-jb-red' : l.startsWith('@@') ? 'text-jb-blue' : 'text-jb-text'}>{l || ' '}</div>
                ))}
                {view.patch.split('\n').length > 8000 && <div className="text-jb-textDim pt-2">… diff truncated (8000 lines)</div>}
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};