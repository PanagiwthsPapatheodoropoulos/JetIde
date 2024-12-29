import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, GitCommit, GripVertical, X } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';

type Action = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';
interface Row { hash: string; shortHash: string; author: string; date: string; message: string; pushed: boolean; action: Action; text: string }
const ACTIONS: Array<[Action, string]> = [['pick', 'Pick'], ['reword', 'Reword'], ['squash', 'Squash'], ['fixup', 'Fixup'], ['drop', 'Drop']];
const COLOR: Record<Action, string> = { pick: 'text-jb-text', reword: 'text-jb-blue', squash: 'text-jb-amber', fixup: 'text-jb-amber', drop: 'text-jb-red line-through' };

export const InteractiveRebaseModal: React.FC<{ repo: string; onto: string; label: string; onClose: () => void }> = ({ repo, onto, label, onClose }) => {
  const { runGit } = useIDE();
  const [rows, setRows] = useState<Row[]>([]);
  const [original, setOriginal] = useState<string[]>([]);
  const [meta, setMeta] = useState({ merges: 0, upstream: '' });
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const [drag, setDrag] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`/api/git/rebase-todo?path=${encodeURIComponent(repo)}&onto=${encodeURIComponent(onto)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        if (!d.success) { setErr(d.output || d.error || 'Cannot read the commits'); return; }
        setRows(d.commits.map((c: any) => ({ ...c, action: 'pick' as Action, text: c.message })));
        setOriginal(d.commits.map((c: any) => c.hash));
        setMeta({ merges: d.merges || 0, upstream: d.upstream || '' });
      })
      .catch((e) => alive && setErr(e.message))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [repo, onto]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const move = (from: number, to: number) => {
    if (to < 0 || to >= rows.length || from === to) return;
    setRows((p) => { const n = [...p]; const [x] = n.splice(from, 1); n.splice(to, 0, x); return n; });
  };
  const patch = (i: number, p: Partial<Row>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...p } : x)));

  const firstKept = rows.findIndex((r) => r.action !== 'drop');
  const firstBad = firstKept >= 0 && (rows[firstKept].action === 'squash' || rows[firstKept].action === 'fixup');
  const reordered = rows.some((r, i) => r.hash !== original[i]);
  const changed = reordered || rows.some((r) => r.action !== 'pick' && !(r.action === 'reword' && r.text.trim() === r.message));
  const pushedCount = rows.filter((r) => r.pushed).length;
  const canStart = rows.length > 0 && firstKept >= 0 && !firstBad && changed;
  const summary = useMemo(() => {
    const c = (a: Action) => rows.filter((r) => r.action === a).length;
    return `${c('reword')} reword · ${c('squash') + c('fixup')} squash/fixup · ${c('drop')} drop${reordered ? ' · reordered' : ''}`;
  }, [rows, reordered]);

  const start = () => {
    const todo = rows.map((r) => ({
      action: r.action,
      hash: r.hash,
      message: r.action === 'reword' && r.text.trim() && r.text.trim() !== r.message ? r.text.trim() : undefined,
    }));
    onClose();
    void runGit('Rebasing…', () => fetch('/api/git/rebase-interactive', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: repo, onto, todo }),
    }), 'Rebase finished', { repoChanged: true });
  };

  return (
    <div className="fixed inset-0 z-[240] bg-black/60 flex items-center justify-center p-6 font-sans" onClick={onClose}>
      <div className="w-full max-w-3xl max-h-[85vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden text-[12px] text-jb-text" onClick={(e) => e.stopPropagation()}>
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-4 flex items-center gap-3 shrink-0">
          <span className="font-semibold text-white">Interactive Rebase from <span className="font-mono text-jb-amber">{label}</span></span>
          <span className="text-jb-textDim">oldest at the top, applied top to bottom</span>
          <button onClick={onClose} className="ml-auto p-1 rounded hover:bg-jb-hover" title="Close (Esc)"><X className="w-4 h-4" /></button>
        </div>

        {meta.merges > 0 && <div className="px-4 py-1.5 bg-jb-amber/10 text-jb-amber flex items-center gap-2"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{meta.merges} merge commit(s) in this range are not replayed (they are flattened, like plain `git rebase -i`).</div>}
        {pushedCount > 0 && changed && <div className="px-4 py-1.5 bg-jb-amber/10 text-jb-amber flex items-center gap-2"><AlertTriangle className="w-3.5 h-3.5 shrink-0" />{pushedCount} commit(s) are already on {meta.upstream}. Rewriting history means the next push needs "Force push".</div>}
        {firstBad && <div className="px-4 py-1.5 bg-jb-red/10 text-jb-red">The first kept commit cannot be squashed or fixed up.</div>}
        {err && <div className="p-4 text-jb-red whitespace-pre-wrap">{err}</div>}
        {loading && <div className="p-6 text-jb-textDim animate-pulse">Reading commits…</div>}

        <div className="flex-1 overflow-y-auto divide-y divide-jb-border/30">
          {rows.map((r, i) => (
            <div key={r.hash} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()}
              onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }}
              className={`px-3 py-1.5 flex items-center gap-2 ${drag === i ? 'opacity-50' : ''}`}>
              <GripVertical className="w-3.5 h-3.5 text-jb-textDim cursor-grab shrink-0" />
              <select value={r.action} onChange={(e) => patch(i, { action: e.target.value as Action })}
                className="bg-jb-bg border border-jb-border rounded px-1.5 py-0.5 text-white w-24 shrink-0">
                {ACTIONS.map(([a, l]) => <option key={a} value={a} disabled={(a === 'squash' || a === 'fixup') && i === 0}>{l}</option>)}
              </select>
              <GitCommit className={`w-3.5 h-3.5 shrink-0 ${r.pushed ? 'text-jb-textDim' : 'text-jb-blue'}`} />
              {r.action === 'reword' ? (
                <input value={r.text} onChange={(e) => patch(i, { text: e.target.value })} className="flex-1 min-w-0 bg-jb-bg border border-jb-blue rounded px-2 py-0.5 text-white outline-none" />
              ) : (
                <span className={`flex-1 min-w-0 truncate ${COLOR[r.action]}`} title={r.message}>{r.message}</span>
              )}
              <span className="font-mono text-[10.5px] text-jb-textDim shrink-0">{r.shortHash} · {r.author}</span>
              <button onClick={() => move(i, i - 1)} disabled={i === 0} className="p-0.5 rounded hover:bg-jb-hover disabled:opacity-30" title="Move up"><ArrowUp className="w-3.5 h-3.5" /></button>
              <button onClick={() => move(i, i + 1)} disabled={i === rows.length - 1} className="p-0.5 rounded hover:bg-jb-hover disabled:opacity-30" title="Move down"><ArrowDown className="w-3.5 h-3.5" /></button>
            </div>
          ))}
        </div>

        <div className="h-12 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-between shrink-0">
          <span className="text-jb-textDim">{summary} · to set a squash group's final message, Reword its first commit</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-3 py-1.5 rounded hover:bg-jb-hover">Cancel</button>
            <button disabled={!canStart} onClick={start} className="px-4 py-1.5 rounded bg-jb-blue hover:bg-blue-600 text-white font-medium disabled:opacity-40">Start Rebase</button>
          </div>
        </div>
      </div>
    </div>
  );
};
