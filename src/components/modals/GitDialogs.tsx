import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, GitBranch, GitCommit, X } from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { DiffViewerModal } from '../editor/DiffViewerModal';

const inputCls = 'w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1.5 text-white outline-none focus:border-jb-blue';

const Shell: React.FC<{ title: string; okLabel: string; okDisabled?: boolean; danger?: boolean; wide?: boolean; onOk: () => void; onClose: () => void; children: React.ReactNode }> =
  ({ title, okLabel, okDisabled, danger, wide, onOk, onClose, children }) => (
    <div className="fixed inset-0 bg-black/60 z-[240] flex items-center justify-center p-4" onClick={onClose}>
      <div
        className={`w-full ${wide ? 'max-w-3xl' : 'max-w-md'} bg-jb-panel border border-jb-border rounded-lg shadow-2xl text-jb-text text-[12.5px]`}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); else if (e.key === 'Enter' && !okDisabled && (e.target as HTMLElement).tagName !== 'BUTTON') onOk(); }}
      >
        <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-jb-border bg-jb-sidebar">
          <span className="font-semibold text-white">{title}</span>
          <button onClick={onClose} className="p-1 rounded hover:bg-jb-hover"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-4 space-y-3">{children}</div>
        <div className="px-4 py-2.5 border-t border-jb-border flex justify-end gap-2">
          <button onClick={onClose} className="px-3 py-1.5 rounded hover:bg-jb-hover">Cancel</button>
          <button disabled={okDisabled} onClick={onOk} className={`px-4 py-1.5 rounded text-white font-medium disabled:opacity-40 ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-jb-blue hover:bg-blue-600'}`}>{okLabel}</button>
        </div>
      </div>
    </div>
  );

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
    <Shell title={title} okLabel={okLabel} okDisabled={!sel} onOk={() => onPick(sel)} onClose={onClose}>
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
    </Shell>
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
    <Shell title="Git Reset" okLabel="Reset" danger={mode === 'hard'} okDisabled={!to.trim()} onOk={() => onOk(mode, to.trim())} onClose={onClose}>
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
    </Shell>
  );
};

export const NewTagModal: React.FC<{ onOk: (name: string, ref: string, message: string) => void; onClose: () => void }> = ({ onOk, onClose }) => {
  const [name, setName] = useState('');
  const [ref, setRef] = useState('HEAD');
  const [message, setMessage] = useState('');
  return (
    <Shell title="Create New Tag" okLabel="Create" okDisabled={!name.trim()} onOk={() => onOk(name.trim(), ref.trim() || 'HEAD', message.trim())} onClose={onClose}>
      <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Tag name (v1.0.0)" className={inputCls} />
      <input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="Tag commit (default HEAD)" className={`${inputCls} font-mono`} />
      <input value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Message (optional, makes an annotated tag)" className={inputCls} />
    </Shell>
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
    <Shell title="Pull Changes" okLabel="Pull" okDisabled={!remote || !br.trim()} onOk={() => onOk({ remote, branch: br.trim(), mode })} onClose={onClose}>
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
    </Shell>
  );
};

interface PushCommit { hash: string; shortHash: string; author: string; date: string; message: string }
interface PushFile { status: string; path: string }
interface RepoPushState {
  path: string;
  name: string;
  enabled: boolean;
  loading: boolean;
  error?: string;
  branch: string;
  remote: string;
  remotes: string[];
  targetBranch: string;
  remoteBranches: string[];
  commits: PushCommit[];
}

export interface PushTargetOption {
  repo: string;
  remote: string;
  branch: string;
  force: boolean;
  tags: '' | 'all' | 'current';
  hooks: boolean;
}

export const PushModal: React.FC<{
  repo: string;
  onPush: (targets: PushTargetOption[]) => void;
  onClose: () => void;
}> = ({ repo, onPush, onClose }) => {
  const [repos, setRepos] = useState<RepoPushState[]>([]);
  const [selectedRepoPath, setSelectedRepoPath] = useState<string>(repo);
  const [selectedHash, setSelectedHash] = useState<string>('');
  const [files, setFiles] = useState<PushFile[]>([]);
  const [diffFile, setDiffFile] = useState<{ path: string; hash: string; repo: string } | null>(null);

  // Global options
  const [force, setForce] = useState(false);
  const [tags, setTags] = useState<'' | 'all' | 'current'>('');
  const [runHooks, setRunHooks] = useState(true);
  const [showForceConfirm, setShowForceConfirm] = useState(false);

  // 1. Discover repositories
  useEffect(() => {
    let alive = true;
    fetch(`/api/git/repos?path=${encodeURIComponent(repo)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        const list: string[] = d.repos && d.repos.length > 0 ? d.repos : [repo];
        const initial: RepoPushState[] = list.map((p) => ({
          path: p,
          name: p.split(/[\\/]/).filter(Boolean).pop() || p,
          enabled: true,
          loading: true,
          branch: '',
          remote: '',
          remotes: [],
          targetBranch: '',
          remoteBranches: [],
          commits: [],
        }));
        setRepos(initial);
        setSelectedRepoPath(initial[0]?.path || repo);
      })
      .catch(() => {
        if (!alive) return;
        setRepos([{
          path: repo,
          name: repo.split(/[\\/]/).filter(Boolean).pop() || repo,
          enabled: true,
          loading: true,
          branch: '',
          remote: '',
          remotes: [],
          targetBranch: '',
          remoteBranches: [],
          commits: [],
        }]);
      });
    return () => { alive = false; };
  }, [repo]);

  // 2. Load push-preview for each repo
  useEffect(() => {
    repos.forEach((r) => {
      if (!r.loading) return;
      let alive = true;
      fetch(`/api/git/push-preview?path=${encodeURIComponent(r.path)}`)
        .then((res) => res.json())
        .then((d) => {
          if (!alive) return;
          setRepos((prev) => prev.map((it) => {
            if (it.path !== r.path) return it;
            if (!d.success) return { ...it, loading: false, error: d.output || 'Failed to preview' };
            const isNew = d.remote && !d.remoteBranches.includes(`${d.remote}/${d.targetBranch}`);
            return {
              ...it,
              loading: false,
              branch: d.branch,
              remote: d.remote,
              remotes: d.remotes || [],
              targetBranch: d.targetBranch,
              remoteBranches: d.remoteBranches || [],
              commits: d.commits || [],
              // Don't push empty repos by default unless it's the only repo
              enabled: (d.commits && d.commits.length > 0) || isNew || repos.length === 1,
            };
          }));
        })
        .catch((e) => {
          if (!alive) return;
          setRepos((prev) => prev.map((it) => (it.path === r.path ? { ...it, loading: false, error: e.message } : it)));
        });
      return () => { alive = false; };
    });
  }, [repos.map((r) => `${r.path}:${r.loading}`).join(';')]);

  const activeRepo = repos.find((r) => r.path === selectedRepoPath) || repos[0];

  // Auto-select first commit of active repo
  useEffect(() => {
    if (activeRepo && activeRepo.commits.length > 0) {
      if (!activeRepo.commits.some((c) => c.hash === selectedHash)) {
        setSelectedHash(activeRepo.commits[0].hash);
      }
    } else {
      setSelectedHash('');
    }
  }, [activeRepo?.path, activeRepo?.commits]);

  // 3. Load commit details for selected commit
  useEffect(() => {
    if (!activeRepo || !selectedHash) {
      setFiles([]);
      return;
    }
    let alive = true;
    fetch(`/api/git/commit-details?path=${encodeURIComponent(activeRepo.path)}&hash=${encodeURIComponent(selectedHash)}`)
      .then((r) => r.json())
      .then((d) => alive && setFiles(d.files || []))
      .catch(() => alive && setFiles([]));
    return () => { alive = false; };
  }, [activeRepo?.path, selectedHash]);

  const updateActiveRepo = (patch: Partial<RepoPushState>) => {
    if (!activeRepo) return;
    setRepos((prev) => prev.map((r) => (r.path === activeRepo.path ? { ...r, ...patch } : r)));
  };

  const enabledRepos = repos.filter((r) => r.enabled);
  const totalCommitsToPush = enabledRepos.reduce((acc, r) => acc + (r.commits?.length || 0), 0);
  const anyRepoSelected = enabledRepos.length > 0;
  const anyInvalid = enabledRepos.some((r) => !r.remote || !(r.targetBranch || r.branch)?.trim());

  const handlePush = () => {
    if (force && !showForceConfirm) {
      setShowForceConfirm(true);
      return;
    }
    const targets: PushTargetOption[] = enabledRepos.map((r) => ({
      repo: r.path,
      remote: r.remote,
      branch: (r.targetBranch || r.branch || 'HEAD').trim(),
      force,
      tags,
      hooks: runHooks,
    }));
    onPush(targets);
  };

  const statusCls = (s: string) => (s === 'A' ? 'text-jb-green' : s === 'D' ? 'text-jb-red' : 'text-jb-blue');

  return (
    <>
      <div className="fixed inset-0 bg-black/60 z-[240] flex items-center justify-center p-4 font-sans select-none" onClick={onClose}>
        <div
          className="w-full max-w-5xl h-[620px] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col text-jb-text text-[12px] overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-jb-border bg-jb-sidebar shrink-0">
            <div className="flex items-center gap-2">
              <span className="font-semibold text-white text-[13px]">Push Commits</span>
              {repos.length > 1 && (
                <span className="text-[11px] text-jb-textDim">
                  ({enabledRepos.length} of {repos.length} repositories selected)
                </span>
              )}
            </div>
            <button onClick={onClose} className="p-1 rounded hover:bg-jb-hover text-jb-textDim hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body: Left = Repo / Branch / Commits tree, Right = Commit file list */}
          <div className="flex-1 flex overflow-hidden">
            {/* Left pane: Branches & commits */}
            <div className="flex-1 flex flex-col border-r border-jb-border bg-jb-bg/50">
              {/* Target branch selector / switcher */}
              {activeRepo && (
                <div className="p-3 border-b border-jb-border bg-jb-panel/60 flex items-center gap-2 shrink-0 flex-wrap">
                  <span className="text-white font-medium text-[11.5px] truncate max-w-[160px]" title={activeRepo.path}>
                    {activeRepo.name}:
                  </span>
                  <div className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-jb-bg border border-jb-border font-mono text-[11px] text-white">
                    <GitBranch className="w-3 h-3 text-jb-blue shrink-0" />
                    <span>{activeRepo.branch || 'HEAD'}</span>
                  </div>
                  <span className="text-jb-textDim">→</span>
                  {activeRepo.remotes.length > 1 ? (
                    <select
                      value={activeRepo.remote}
                      onChange={(e) => updateActiveRepo({ remote: e.target.value })}
                      className="bg-jb-bg border border-jb-border rounded px-2 py-0.5 text-white text-[11.5px] outline-none focus:border-jb-blue cursor-pointer"
                    >
                      {activeRepo.remotes.map((rem) => (
                        <option key={rem} value={rem}>{rem}</option>
                      ))}
                    </select>
                  ) : (
                    <span className="px-2 py-0.5 rounded bg-jb-bg border border-jb-border text-jb-text font-mono text-[11px]">
                      {activeRepo.remote || 'origin'}
                    </span>
                  )}
                  <span className="text-jb-textDim">:</span>
                  {/* Target branch locked to chosen branch (IntelliJ style, non-editable) */}
                  <div
                    className="flex items-center gap-1.5 px-2.5 py-0.5 rounded bg-jb-bg border border-jb-border font-mono text-[11px] text-white select-all shadow-sm"
                    title={`Pushes to ${activeRepo.targetBranch || activeRepo.branch || 'HEAD'}`}
                  >
                    <GitBranch className="w-3 h-3 text-jb-green shrink-0" />
                    <span className="font-medium">{activeRepo.targetBranch || activeRepo.branch || 'HEAD'}</span>
                  </div>
                  {activeRepo.remote && !activeRepo.remoteBranches.includes(`${activeRepo.remote}/${activeRepo.targetBranch || activeRepo.branch}`) && (
                    <span className="px-1.5 py-0.5 rounded bg-jb-green/20 text-jb-green text-[10.5px] font-semibold border border-jb-green/30">
                      New branch
                    </span>
                  )}
                </div>
              )}

              {/* Commits / Repos tree */}
              <div className="flex-1 overflow-y-auto divide-y divide-jb-border/30 p-2 space-y-2">
                {repos.map((r) => {
                  const isSelectedRepo = r.path === activeRepo?.path;
                  const targetBranch = r.targetBranch || r.branch || 'HEAD';
                  const isNewBranch = r.remote && !r.remoteBranches.includes(`${r.remote}/${targetBranch}`);
                  return (
                    <div key={r.path} className="rounded border border-jb-border/60 bg-jb-panel/40 overflow-hidden">
                      {/* Repo bar (with checkbox for multi-repo) */}
                      <div
                        onClick={() => setSelectedRepoPath(r.path)}
                        className={`flex items-center gap-2 px-2.5 py-1.5 cursor-pointer select-none transition-colors ${
                          isSelectedRepo ? 'bg-jb-hover/80 text-white' : 'hover:bg-jb-hover/40 text-jb-text'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={r.enabled}
                          onChange={(e) => {
                            e.stopPropagation();
                            setRepos((prev) => prev.map((it) => (it.path === r.path ? { ...it, enabled: e.target.checked } : it)));
                          }}
                          className="accent-jb-blue rounded"
                        />
                        <Folder className="w-3.5 h-3.5 text-jb-blue shrink-0" />
                        <span className="font-semibold text-[11.5px]">{r.name}</span>
                        <span className="text-[11px] text-jb-textDim font-mono">
                          {r.branch} → {r.remote}/{targetBranch}
                        </span>
                        <span className="ml-auto text-[11px] text-jb-textDim">
                          {r.loading ? 'loading…' : r.commits.length === 0 ? (isNewBranch ? 'new branch' : 'up to date') : `${r.commits.length} commit${r.commits.length === 1 ? '' : 's'}`}
                        </span>
                      </div>

                      {/* Commits list */}
                      {r.enabled && r.commits.length > 0 && (
                        <div className="divide-y divide-jb-border/20 bg-jb-bg/40">
                          {r.commits.map((c) => {
                            const isCommitActive = isSelectedRepo && selectedHash === c.hash;
                            return (
                              <div
                                key={c.hash}
                                onClick={() => {
                                  setSelectedRepoPath(r.path);
                                  setSelectedHash(c.hash);
                                }}
                                className={`flex items-start gap-2 px-3 py-1.5 cursor-pointer text-[11.5px] transition-colors ${
                                  isCommitActive
                                    ? 'bg-jb-selection text-white font-medium'
                                    : 'hover:bg-jb-hover/50 text-jb-text'
                                }`}
                              >
                                <GitCommit className="w-3.5 h-3.5 mt-0.5 text-jb-textDim shrink-0" />
                                <div className="flex-1 min-w-0">
                                  <div className="truncate">{c.message}</div>
                                  <div className="text-[10.5px] text-jb-textDim/70 truncate font-mono">
                                    {c.shortHash} · {c.author} · {c.date}
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {r.enabled && !r.loading && r.commits.length === 0 && (
                        <div className="px-4 py-2 text-[11px] text-jb-textDim italic">
                          {isNewBranch ? 'No unpushed commits. Branch will be created on remote.' : 'Nothing to push.'}
                        </div>
                      )}

                      {r.error && (
                        <div className="px-3 py-1.5 text-[11px] text-jb-red bg-red-950/20">
                          {r.error}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Right pane: Affected files of the selected commit */}
            <div className="w-[380px] shrink-0 flex flex-col bg-jb-panel">
              <div className="px-3 py-2 border-b border-jb-border bg-jb-sidebar/70 flex items-center justify-between text-[11px] text-jb-textDim font-medium shrink-0">
                <span>Affected Files ({files.length})</span>
                <span className="text-[10.5px] text-jb-textDim/70">Double-click for diff</span>
              </div>
              <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
                {files.length === 0 ? (
                  <div className="p-4 text-center text-jb-textDim text-[11.5px]">
                    {selectedHash ? 'No file changes recorded for this commit' : 'Select a commit to view its files'}
                  </div>
                ) : (
                  files.map((f, i) => {
                    const fileName = f.path.split(/[\\/]/).pop() || f.path;
                    return (
                      <div
                        key={i}
                        onDoubleClick={() => {
                          if (activeRepo && selectedHash) {
                            setDiffFile({ path: f.path, hash: selectedHash, repo: activeRepo.path });
                          }
                        }}
                        className="flex items-center gap-2 px-2 py-1 rounded hover:bg-jb-hover cursor-pointer group text-[11.5px]"
                        title={`${f.path} (double click to open diff)`}
                      >
                        <span className={`font-mono font-bold text-[11px] w-3 text-center shrink-0 ${statusCls(f.status)}`}>
                          {f.status}
                        </span>
                        <span className="w-3.5 h-3.5 shrink-0 flex items-center justify-center">
                          {getFileIcon(fileName)}
                        </span>
                        <span className="truncate flex-1 text-jb-text group-hover:text-white font-mono text-[11px]">
                          {f.path}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Footer toolbar: options + push buttons */}
          <div className="px-4 py-2.5 border-t border-jb-border bg-jb-sidebar flex items-center justify-between gap-4 shrink-0 text-[11.5px]">
            <div className="flex items-center gap-4 text-jb-textDim">
              {/* Push tags option */}
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-white">
                <input
                  type="checkbox"
                  className="accent-jb-blue rounded"
                  checked={tags !== ''}
                  onChange={(e) => setTags(e.target.checked ? 'current' : '')}
                />
                <span>Push tags</span>
              </label>

              {tags !== '' && (
                <select
                  value={tags}
                  onChange={(e) => setTags(e.target.value as any)}
                  className="bg-jb-bg border border-jb-border rounded px-1.5 py-0.5 text-white text-[11px] outline-none"
                >
                  <option value="current">Current branch only</option>
                  <option value="all">All tags (--tags)</option>
                </select>
              )}

              {/* Run Git Hooks checkbox */}
              <label className="flex items-center gap-1.5 cursor-pointer hover:text-white">
                <input
                  type="checkbox"
                  className="accent-jb-blue rounded"
                  checked={runHooks}
                  onChange={(e) => setRunHooks(e.target.checked)}
                />
                <span>Run Git hooks</span>
              </label>

              {/* Force push checkbox */}
              <label className="flex items-center gap-1.5 cursor-pointer text-jb-amber/90 hover:text-jb-amber">
                <input
                  type="checkbox"
                  className="accent-jb-amber rounded"
                  checked={force}
                  onChange={(e) => {
                    setForce(e.target.checked);
                    if (!e.target.checked) setShowForceConfirm(false);
                  }}
                />
                <span>Force push</span>
              </label>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={onClose}
                className="px-3 py-1.5 rounded hover:bg-jb-hover text-jb-text hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                disabled={!anyRepoSelected || anyInvalid || (totalCommitsToPush === 0 && !enabledRepos.some((r) => r.remote && !r.remoteBranches.includes(`${r.remote}/${r.targetBranch}`)))}
                onClick={handlePush}
                className={`px-4 py-1.5 rounded text-white font-medium transition-colors disabled:opacity-40 ${
                  force ? 'bg-amber-600 hover:bg-amber-700' : 'bg-jb-blue hover:bg-blue-600'
                }`}
              >
                {force ? 'Force Push…' : totalCommitsToPush > 0 ? `Push (${totalCommitsToPush})` : 'Push'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Force push warning confirmation dialog */}
      {showForceConfirm && (
        <div className="fixed inset-0 bg-black/75 z-[250] flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-jb-panel border border-amber-600/70 rounded-lg p-4 shadow-2xl text-[12px] space-y-3 animate-fade-in">
            <div className="text-amber-400 font-bold text-[13px] flex items-center gap-2">
              <span>⚠</span> Confirm Force Push
            </div>
            <p className="text-jb-text leading-relaxed">
              Force pushing will overwrite the remote branch commit history with your local branch.
              Any commits on the remote that do not exist locally will be lost for other collaborators.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-jb-border">
              <button onClick={() => setShowForceConfirm(false)} className="px-3 py-1 rounded hover:bg-jb-hover text-jb-text">
                Cancel
              </button>
              <button
                onClick={() => {
                  setShowForceConfirm(false);
                  const targets: PushTargetOption[] = enabledRepos.map((r) => ({
                    repo: r.path,
                    remote: r.remote,
                    branch: (r.targetBranch || r.branch || 'HEAD').trim(),
                    force: true,
                    tags,
                    hooks: runHooks,
                  }));
                  onPush(targets);
                }}
                className="px-3 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold"
              >
                Proceed with Force Push
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Diff viewer modal on double click */}
      {diffFile && (
        <DiffViewerModal
          isOpen={true}
          filePath={diffFile.path}
          repoPath={diffFile.repo}
          refName={`${diffFile.hash}^`}
          rightRef={diffFile.hash}
          onClose={() => setDiffFile(null)}
        />
      )}
    </>
  );
};

