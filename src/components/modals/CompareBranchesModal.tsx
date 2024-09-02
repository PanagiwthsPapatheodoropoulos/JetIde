import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, GitCommit, X } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { DiffViewerModal } from '../editor/DiffViewerModal';
import { getFileIcon } from '../icons/FileIcons';

interface Commit { hash: string; shortHash: string; author: string; date: string; message: string }
interface FileChange { status: string; path: string; oldPath?: string }
interface Result { ahead: Commit[]; behind: Commit[]; files: FileChange[]; stat: string }

const statusCls = (s: string) => (s === 'A' ? 'text-jb-green' : s === 'D' ? 'text-jb-red' : s === 'R' ? 'text-jb-amber' : 'text-jb-blue');

/** "Compare with 'main'": commits that exist on only one side and the files that differ; double-click opens the diff. */
export const CompareBranchesModal: React.FC<{ base: string; target: string; onClose: () => void }> = ({ base, target, onClose }) => {
  const { gitStatus, workspacePath } = useIDE();
  const repo = gitStatus?.repoPath || workspacePath;
  const [swap, setSwap] = useState(false);
  const left = swap ? target : base;
  const right = swap ? base : target;
  const [data, setData] = useState<Result | null>(null);
  const [err, setErr] = useState('');
  const [diffFile, setDiffFile] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setData(null); setErr('');
    fetch(`/api/git/compare?path=${encodeURIComponent(repo)}&base=${encodeURIComponent(left)}&target=${encodeURIComponent(right)}`)
      .then((r) => r.json())
      .then((d) => { if (!alive) return; if (d.success) setData(d); else setErr(d.output || d.error || 'Compare failed'); })
      .catch((e) => alive && setErr(e.message));
    return () => { alive = false; };
  }, [repo, left, right]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !diffFile) onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, diffFile]);

  const fileList = useMemo(() => (data?.files ?? []).map((f) => f.path), [data]);
  const commits = (title: string, list: Commit[]) => (
    <div>
      <div className="px-3 py-1 bg-jb-sidebar text-jb-textMuted text-[11.5px] sticky top-0">{title} <span className="text-jb-textDim">({list.length}{list.length >= 300 ? '+' : ''})</span></div>
      {list.length === 0 && <div className="px-3 py-2 text-jb-textDim">Nothing</div>}
      {list.map((c) => (
        <div key={c.hash} className="flex items-start gap-2 px-3 py-1.5 border-b border-jb-border/20" title={c.hash}>
          <GitCommit className="w-3.5 h-3.5 mt-0.5 text-jb-textDim shrink-0" />
          <div className="min-w-0">
            <div className="truncate text-white">{c.message}</div>
            <div className="text-[10.5px] text-jb-textDim font-mono truncate">{c.shortHash} · {c.author} · {c.date}</div>
          </div>
        </div>
      ))}
    </div>
  );

  return (
    <div className="fixed inset-0 z-[210] bg-black/60 flex items-center justify-center p-6 font-sans" onClick={onClose}>
      <div className="w-full max-w-6xl h-[80vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden text-[12px] text-jb-text" onClick={(e) => e.stopPropagation()}>
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-4 flex items-center gap-3 shrink-0">
          <span className="font-semibold text-white truncate">Compare <span className="text-jb-amber font-mono">{left}</span> ↔ <span className="text-jb-green font-mono">{right}</span></span>
          {data && <span className="text-jb-textDim shrink-0">{data.stat || 'No file differences'}</span>}
          <button onClick={() => setSwap((s) => !s)} className="ml-auto flex items-center gap-1 px-2 py-0.5 rounded border border-jb-border hover:bg-jb-hover" title="Swap sides"><ArrowLeftRight className="w-3.5 h-3.5" />Swap</button>
          <button onClick={onClose} className="p-1 rounded hover:bg-jb-hover" title="Close (Esc)"><X className="w-4 h-4" /></button>
        </div>
        {err && <div className="p-4 text-jb-red whitespace-pre-wrap">{err}</div>}
        {!err && !data && <div className="p-6 text-jb-textDim animate-pulse">Comparing…</div>}
        {data && (
          <div className="flex flex-1 min-h-0">
            <div className="w-1/2 overflow-y-auto border-r border-jb-border">
              {commits(`In ${right}, not in ${left}`, data.ahead)}
              {commits(`In ${left}, not in ${right}`, data.behind)}
            </div>
            <div className="w-1/2 overflow-y-auto">
              <div className="px-3 py-1 bg-jb-sidebar text-jb-textMuted text-[11.5px] sticky top-0 flex justify-between">
                <span>Changed files ({data.files.length})</span><span className="text-jb-textDim">double-click for diff</span>
              </div>
              {data.files.length === 0 && <div className="px-3 py-3 text-jb-textDim">The two branches have identical content.</div>}
              {data.files.map((f) => {
                const name = f.path.split('/').pop() || f.path;
                return (
                  <div key={f.path} onDoubleClick={() => setDiffFile(f.path)} className="flex items-center gap-2 px-3 py-1 cursor-pointer hover:bg-jb-hover" title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}>
                    <span className={`font-mono font-bold text-[11px] w-3 text-center ${statusCls(f.status)}`}>{f.status}</span>
                    <span className="shrink-0">{getFileIcon(name)}</span>
                    <span className="truncate font-mono text-[11.5px]">{f.path}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <DiffViewerModal isOpen={!!diffFile} onClose={() => setDiffFile(null)} filePath={diffFile} repoPath={repo}
        refName={left} rightRef={right} fileList={fileList} onNavigateFile={setDiffFile} />
    </div>
  );
};
