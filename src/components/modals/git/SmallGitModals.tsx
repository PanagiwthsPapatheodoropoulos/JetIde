import React, { useEffect, useMemo, useState } from 'react';
import { GitDialogShell, inputCls } from './GitDialogShell';

export const BranchPickerModal: React.FC<{
  title: string; okLabel: string; local: string[]; remote: string[]; current: string | null;
  onPick: (branch: string) => void; onClose: () => void;
}> = ({ title, okLabel, local, remote, current, onPick, onClose }) => {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState('');
  const list = useMemo(
    () => [...local.filter((b) => b !== current), ...remote].filter((b) => b.toLowerCase().includes(q.toLowerCase())),
    [local, remote, current, q]
  );
  return (
    <GitDialogShell title={title} okLabel={okLabel} okDisabled={!sel} onOk={() => onPick(sel)} onClose={onClose}>
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter branches…" className={inputCls} />
      <div className="max-h-60 overflow-y-auto border border-jb-border rounded divide-y divide-jb-border/40">
        {list.length === 0 && <div className="p-3 text-jb-textDim">No branches</div>}
        {list.map((b) => (
          <div key={b} onClick={() => setSel(b)} onDoubleClick={() => onPick(b)}
            className={`px-3 py-1.5 cursor-pointer ${sel === b ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'} ${remote.includes(b) ? 'text-jb-textMuted' : ''}`}>
            {b}
          </div>
        ))}
      </div>
    </GitDialogShell>
  );
};

const RESET_MODES: Array<[string, string, string]> = [
  ['soft', 'Soft', 'Move HEAD only. Index and working tree stay as they are.'],
  ['mixed', 'Mixed', 'Move HEAD and reset the index. Working tree is kept.'],
  ['hard', 'Hard', 'Move HEAD and DISCARD all index and working tree changes.'],
  ['keep', 'Keep', 'Like hard, but aborts if a local change would be overwritten.'],
];

export const ResetHeadModal: React.FC<{ onOk: (mode: string, to: string) => void; onClose: () => void }> = ({ onOk, onClose }) => {
  const [mode, setMode] = useState('mixed');
  const [to, setTo] = useState('HEAD');
  return (
    <GitDialogShell title="Git Reset" okLabel="Reset" danger={mode === 'hard'} okDisabled={!to.trim()} onOk={() => onOk(mode, to.trim())} onClose={onClose}>
      <label className="block text-[11px] uppercase text-jb-textMuted">Reset to (commit, branch, tag, HEAD~1…)</label>
      <input autoFocus value={to} onChange={(e) => setTo(e.target.value)} className={`${inputCls} font-mono`} />
      <div className="space-y-1.5">
        {RESET_MODES.map(([id, label, desc]) => (
          <label key={id} className="flex items-start gap-2 cursor-pointer">
            <input type="radio" checked={mode === id} onChange={() => setMode(id)} className="mt-0.5 accent-jb-blue" />
            <span><span className="text-white">{label}</span> <span className="text-jb-textDim">{desc}</span></span>
          </label>
        ))}
      </div>
    </GitDialogShell>
  );
};

export const NewTagModal: React.FC<{ onOk: (name: string, ref: string, message: string) => void; onClose: () => void }> = ({ onOk, onClose }) => {
  const [name, setName] = useState('');
  const [ref, setRef] = useState('HEAD');
  const [message, setMessage] = useState('');
  return (
    <GitDialogShell title="Create New Tag" okLabel="Create" okDisabled={!name.trim()} onOk={() => onOk(name.trim(), ref.trim() || 'HEAD', message.trim())} onClose={onClose}>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Tag name (v1.0.0)" className={inputCls} />
      <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Tag commit (default HEAD)" className={`${inputCls} font-mono`} />
      <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Message (optional, makes an annotated tag)" className={inputCls} />
    </GitDialogShell>
  );
};

export const PullModal: React.FC<{
  repo: string; branch: string; onOk: (o: { remote: string; branch: string; mode: string }) => void; onClose: () => void;
}> = ({ repo, branch, onOk, onClose }) => {
  const [remotes, setRemotes] = useState<string[]>([]);
  const [remote, setRemote] = useState('');
  const [br, setBr] = useState(branch);
  const [mode, setMode] = useState('');
  useEffect(() => {
    fetch(`/api/git/remotes?path=${encodeURIComponent(repo)}`).then((r) => r.json()).then((d) => {
      const names: string[] = (d.remotes || []).map((x: any) => x.name);
      setRemotes(names);
      setRemote(names.includes('origin') ? 'origin' : names[0] || '');
    }).catch(() => {});
  }, [repo]);
  return (
    <GitDialogShell title="Pull Changes" okLabel="Pull" okDisabled={!remote || !br.trim()} onOk={() => onOk({ remote, branch: br.trim(), mode })} onClose={onClose}>
      <div className="flex gap-2">
        <select value={remote} onChange={(e) => setRemote(e.target.value)} className="bg-jb-bg border border-jb-border rounded px-2 py-1.5 text-white">
          {remotes.map((r) => <option key={r}>{r}</option>)}
        </select>
        <input autoFocus value={br} onChange={(e) => setBr(e.target.value)} className={`${inputCls} font-mono`} />
      </div>
      <select value={mode} onChange={(e) => setMode(e.target.value)} className="w-full bg-jb-bg border border-jb-border rounded px-2 py-1.5 text-white">
        <option value="">Default (from git config)</option>
        <option value="merge">Merge</option>
        <option value="rebase">Rebase</option>
        <option value="ff-only">Fast-forward only</option>
      </select>
    </GitDialogShell>
  );
};
