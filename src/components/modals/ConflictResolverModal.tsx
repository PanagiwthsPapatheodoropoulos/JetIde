import React, { useEffect, useMemo, useState } from 'react';
import { X, GitMerge } from 'lucide-react';
import { DiffEditor } from '@monaco-editor/react';
import { useIDE } from '../../context/IDEContext';
import { MONACO_THEME } from '../../theme/themeManager';
import { detectLanguage } from '../../utils/language';
import { joinPath } from '../../utils/paths';
import { confirmDialog } from '../../utils/dialogs';

type Choice = 'ours' | 'theirs' | 'both' | 'both-rev' | 'custom' | null;
type Seg =
  | { t: 'text'; lines: string[] }
  | { t: 'c'; ours: string[]; theirs: string[]; base: string[]; oursLabel: string; theirsLabel: string; choice: Choice; custom: string };

function parse(src: string): Seg[] {
  const lines = src.split('\n');
  const out: Seg[] = [];
  let buf: string[] = [];
  const flush = () => { if (buf.length) out.push({ t: 'text', lines: buf }); buf = []; };
  let i = 0;
  while (i < lines.length) {
    const m = /^<{7}(?: (.*?))?\r?$/.exec(lines[i]);
    if (!m) { buf.push(lines[i++]); continue; }
    const ours: string[] = [], theirs: string[] = [], base: string[] = [];
    let mode = 0, theirsLabel = 'theirs', closed = false, j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (/^\|{7}/.test(l)) { mode = 2; continue; }            // diff3 base section
      if (/^={7}\r?$/.test(l)) { mode = 1; continue; }
      const e = /^>{7}(?: (.*?))?\r?$/.exec(l);
      if (e) { theirsLabel = e[1] || 'theirs'; closed = true; break; }
      if (mode === 0) ours.push(l); else if (mode === 1) theirs.push(l); else base.push(l);
    }
    if (!closed) { buf.push(lines[i++]); continue; }
    flush();
    out.push({ t: 'c', ours, theirs, base, oursLabel: m[1] || 'ours', theirsLabel, choice: null, custom: '' });
    i = j + 1;
  }
  flush();
  return out;
}
const resolved = (s: Extract<Seg, { t: 'c' }>): string[] =>
  s.choice === 'ours' ? s.ours : s.choice === 'theirs' ? s.theirs :
  s.choice === 'both' ? [...s.ours, ...s.theirs] : s.choice === 'both-rev' ? [...s.theirs, ...s.ours] :
  s.choice === 'custom' ? s.custom.split('\n') : [];

export const ConflictResolverModal: React.FC<{ file: string | null; onClose: () => void }> = ({ file, onClose }) => {
  const { gitStatus, workspacePath, refreshGit, reloadTabsFromDisk } = useIDE();
  const repo = gitStatus?.repoPath || workspacePath;
  const [segs, setSegs] = useState<Seg[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [showBase, setShowBase] = useState(false);
  const [versions, setVersions] = useState<{ base: string | null; diff3: string | null; oursLabel: string; theirsLabel: string } | null>(null);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose]);

  useEffect(() => {
    if (!file || !showBase) return;
    let alive = true;
    setVersions(null);
    fetch(`/api/git/conflict-versions?path=${encodeURIComponent(repo)}&file=${encodeURIComponent(file)}`)
      .then((r) => r.json())
      .then((d) => { if (alive && d.success) setVersions({ base: d.base, diff3: d.diff3 ?? null, oursLabel: d.oursLabel, theirsLabel: d.theirsLabel }); })
      .catch(() => {});
    return () => { alive = false; };
  }, [file, repo, showBase]);

  useEffect(() => {
    if (!file) return;
    setErr(''); setSegs([]);
    fetch(`/api/git/conflict-file?path=${encodeURIComponent(repo)}&file=${encodeURIComponent(file)}`)
      .then((r) => r.json())
      .then((d) => (d.success ? setSegs(parse(d.content)) : setErr(d.error || 'Cannot read file')))
      .catch((e) => setErr(e.message));
  }, [file, repo]);

  const conflicts = useMemo(() => segs.filter((s): s is Extract<Seg, { t: 'c' }> => s.t === 'c'), [segs]);
  const open = conflicts.filter((c) => !c.choice).length;
  // conflict ordinal per segment, and the common-ancestor text per conflict. The base is only shown when git's own
  // diff3 hunk has the same ours/theirs as the working-tree conflict (the file may have been edited by hand meanwhile).
  const cIdx = useMemo(() => { let n = -1; return segs.map((s) => (s.t === 'c' ? ++n : -1)); }, [segs]);
  const baseByConflict = useMemo(() => {
    const m = new Map<number, string[]>();
    if (!versions?.diff3) return m;
    const d3 = parse(versions.diff3).filter((s): s is Extract<Seg, { t: 'c' }> => s.t === 'c');
    conflicts.forEach((c, i) => {
      const x = d3[i];
      if (x && x.ours.join('\n') === c.ours.join('\n') && x.theirs.join('\n') === c.theirs.join('\n')) m.set(i, x.base);
    });
    return m;
  }, [versions, conflicts]);
  // live merge result; unresolved conflicts keep their markers so nothing is silently dropped from the preview
  const merged = useMemo(
    () => segs.flatMap((s) => (s.t === 'text' ? s.lines
      : s.choice ? resolved(s)
      : [`<<<<<<< ${s.oursLabel}`, ...s.ours, '=======', ...s.theirs, `>>>>>>> ${s.theirsLabel}`])).join('\n'),
    [segs]
  );
  const patch = (c: Seg, p: Partial<Extract<Seg, { t: 'c' }>>) => setSegs((prev) => prev.map((s) => (s === c ? ({ ...s, ...p } as Seg) : s)));
  const all = (choice: Choice) => setSegs((prev) => prev.map((s) => (s.t === 'c' ? { ...s, choice } : s)));

  const post = async (url: string, body: object) => {
    setBusy(true); setErr('');
    try {
      const d = await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath: repo, ...body }) })).json();
      if (d.success === false) throw new Error(d.output || d.error || 'Git command failed');
      await refreshGit();
      if (file) await reloadTabsFromDisk([joinPath(repo, file)]);
      window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
      onClose();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const apply = () => post('/api/git/resolve', { file, content: segs.flatMap((s) => (s.t === 'text' ? s.lines : resolved(s))).join('\n') });

  if (!file) return null;
  return (
    <div className="fixed inset-0 bg-black/70 z-[230] flex items-center justify-center p-6" onClick={onClose}>
      <div className="w-full max-w-5xl h-[85vh] bg-jb-panel border border-jb-border rounded-lg flex flex-col overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-4 flex items-center gap-3 shrink-0">
          <GitMerge className="w-4 h-4 text-jb-amber" />
          <span className="text-[13px] font-semibold text-white truncate">Resolve conflicts: {file}</span>
          <span className="text-[11px] text-jb-textDim">{open} of {conflicts.length} unresolved</span>
          <div className="ml-auto flex gap-1.5 text-[11px]">
            <button onClick={() => all('ours')} className="px-2 py-1 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover">Accept all ours</button>
            <button onClick={() => all('theirs')} className="px-2 py-1 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover">Accept all theirs</button>
            <button onClick={() => setShowBase((v) => !v)} className={`px-2 py-1 rounded border ${showBase ? 'bg-jb-blue text-white border-jb-blue' : 'bg-jb-bg border-jb-border hover:bg-jb-hover'}`}>3-way: Base ⟷ Result</button>
            <button onClick={onClose} className="p-1 hover:bg-jb-hover rounded"><X className="w-4 h-4" /></button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3 space-y-3 font-mono text-[12px]">
          {err && <div className="text-jb-red">{err}</div>}
          {showBase && (
            <div className="border border-jb-border rounded overflow-hidden font-sans">
              <div className="grid grid-cols-2 bg-jb-sidebar text-[11px] text-jb-textMuted px-2 py-1">
                <span>Base (common ancestor){versions && versions.base === null ? ' - none: file was added on both sides' : ''}</span>
                <span>Result (live) · ours: {versions?.oursLabel ?? '…'} · theirs: {versions?.theirsLabel ?? '…'}</span>
              </div>
              <DiffEditor
                height="320px"
                theme={MONACO_THEME}
                language={detectLanguage(file || '')}
                original={versions?.base ?? ''}
                modified={merged}
                options={{ readOnly: true, renderSideBySide: true, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false }}
              />
            </div>
          )}
          {segs.map((s, i) => s.t === 'text'
            ? (s.lines.length > 8
                ? <pre key={i} className="text-jb-textDim whitespace-pre-wrap">{[...s.lines.slice(0, 3), '…', ...s.lines.slice(-3)].join('\n')}</pre>
                : <pre key={i} className="text-jb-textDim whitespace-pre-wrap">{s.lines.join('\n')}</pre>)
            : (
              <div key={i} className={`border rounded ${s.choice ? 'border-jb-green/50' : 'border-jb-amber/60'}`}>
                {showBase && baseByConflict.get(cIdx[i]) && (
                  <div className="p-2 border-b border-jb-border bg-jb-sidebar/60">
                    <div className="text-[10.5px] text-jb-amber mb-1">base (common ancestor)</div>
                    <pre className="whitespace-pre-wrap text-jb-textDim">{baseByConflict.get(cIdx[i])!.join('\n') || '(empty)'}</pre>
                  </div>
                )}
                <div className="grid grid-cols-2 divide-x divide-jb-border">
                  <div className="p-2"><div className="text-[10.5px] text-jb-blue mb-1">{s.oursLabel} (ours)</div><pre className="whitespace-pre-wrap">{s.ours.join('\n')}</pre></div>
                  <div className="p-2"><div className="text-[10.5px] text-jb-green mb-1">{s.theirsLabel} (theirs)</div><pre className="whitespace-pre-wrap">{s.theirs.join('\n')}</pre></div>
                </div>
                <div className="flex flex-wrap gap-1.5 p-2 border-t border-jb-border bg-jb-sidebar font-sans text-[11px]">
                  {(['ours', 'theirs', 'both', 'both-rev'] as const).map((c) => (
                    <button key={c} onClick={() => patch(s, { choice: c })} className={`px-2 py-0.5 rounded border ${s.choice === c ? 'bg-jb-blue text-white border-jb-blue' : 'bg-jb-bg border-jb-border hover:bg-jb-hover'}`}>
                      {c === 'both' ? 'Both (ours first)' : c === 'both-rev' ? 'Both (theirs first)' : `Accept ${c}`}
                    </button>
                  ))}
                  <button onClick={() => patch(s, { choice: 'custom', custom: s.choice === 'custom' ? s.custom : resolved(s).join('\n') || s.ours.join('\n') })} className={`px-2 py-0.5 rounded border ${s.choice === 'custom' ? 'bg-jb-blue text-white border-jb-blue' : 'bg-jb-bg border-jb-border hover:bg-jb-hover'}`}>Edit…</button>
                </div>
                {s.choice === 'custom' && <textarea value={s.custom} onChange={(e) => patch(s, { custom: e.target.value })} rows={Math.min(14, s.custom.split('\n').length + 1)} className="w-full bg-jb-bg border-t border-jb-border p-2 text-white outline-none" />}
              </div>
            ))}
        </div>
        <div className="h-12 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-between shrink-0 text-[12px]">
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => post('/api/git/resolve', { file, side: 'ours' })} className="px-3 py-1.5 bg-jb-bg border border-jb-border rounded hover:bg-jb-hover">Use ours (whole file)</button>
            <button disabled={busy} onClick={() => post('/api/git/resolve', { file, side: 'theirs' })} className="px-3 py-1.5 bg-jb-bg border border-jb-border rounded hover:bg-jb-hover">Use theirs (whole file)</button>
            <button disabled={busy} onClick={async () => { if (await confirmDialog({ title: 'Abort Merge', message: 'Abort the current merge / cherry-pick / revert / rebase and discard its state?', okText: 'Abort', danger: true })) void post('/api/git/merge-abort', {}); }} className="px-3 py-1.5 bg-jb-bg border border-jb-border rounded hover:bg-jb-hover text-jb-red">Abort merge</button>
          </div>
          <button disabled={busy || open > 0} onClick={apply} className="px-4 py-1.5 bg-jb-blue text-white rounded font-medium disabled:opacity-40">Apply & mark resolved</button>
        </div>
      </div>
    </div>
  );
};