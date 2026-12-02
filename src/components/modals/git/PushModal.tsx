import React, { useEffect, useRef, useState } from 'react';
import { Folder, GitBranch, GitCommit, X } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { isAbsolute, joinPath } from '../../../utils/paths';
import { DiffViewerModal } from '../../editor/DiffViewerModal';
import {
  ForcePushConfirmDialog,
  PushAffectedFilesPane,
  PushFile,
} from './PushAffectedFilesPane';

interface PushCommit { hash: string; shortHash: string; author: string; date: string; message: string }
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
  const { openFile } = useIDE();
  const [repos, setRepos] = useState<RepoPushState[]>([]);
  const [selectedRepoPath, setSelectedRepoPath] = useState<string>(repo);
  const [selectedHash, setSelectedHash] = useState<string>('');
  const [files, setFiles] = useState<PushFile[]>([]);
  const [diffFile, setDiffFile] = useState<{ path: string; hash: string; repo: string; root?: boolean } | null>(null);

  // Global options
  const [force, setForce] = useState(false);
  const [tags, setTags] = useState<'' | 'all' | 'current'>('');
  const [runHooks, setRunHooks] = useState(true);
  const [showForceConfirm, setShowForceConfirm] = useState(false);

  // Escape listener
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (diffFile) return; // diff modal handles its own escape
        if (showForceConfirm) {
          setShowForceConfirm(false);
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onClose, diffFile, showForceConfirm]);

  // 1. Discover repositories
  useEffect(() => {
    let alive = true;
    fetch(`/api/git/repos?path=${encodeURIComponent(repo)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        const rawList = Array.isArray(d.repos) && d.repos.length > 0 ? d.repos : [repo];
        const list: string[] = rawList.map((x: any) => (typeof x === 'string' ? x : x?.path) || repo);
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

  // 2. Load push-preview for each repo (exactly once per repo)
  const startedRef = useRef(new Set<string>());
  useEffect(() => {
    repos.forEach((r) => {
      if (!r.loading || startedRef.current.has(r.path)) return;
      startedRef.current.add(r.path);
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

  const [commitParent, setCommitParent] = useState<string | null | undefined>(undefined);

  // 3. Load commit details for selected commit
  useEffect(() => {
    if (!activeRepo || !selectedHash) {
      setFiles([]);
      setCommitParent(undefined);
      return;
    }
    let alive = true;
    fetch(`/api/git/commit-details?path=${encodeURIComponent(activeRepo.path)}&hash=${encodeURIComponent(selectedHash)}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        setFiles(d.files || []);
        setCommitParent(d.parent ?? null);
      })
      .catch(() => {
        if (!alive) return;
        setFiles([]);
        setCommitParent(undefined);
      });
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

  return (
    <>
      <div className="fixed inset-0 jb-modal-backdrop z-[240] flex items-center justify-center p-4 font-sans select-none" onClick={onClose}>
        <div
          className="w-full max-w-5xl h-[620px] jb-modal-card modal-card flex flex-col text-jb-text text-[12px] overflow-hidden"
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

            <PushAffectedFilesPane
              files={files}
              selectedHash={selectedHash}
              activeRepoPath={activeRepo?.path}
              onOpenDiff={(f) => setDiffFile({ ...f, root: commitParent === null })}
              onOpenFile={(relPath) => {
                if (!activeRepo?.path) return;
                const full = isAbsolute(relPath) ? relPath : joinPath(activeRepo.path, relPath);
                const name = relPath.split(/[\\/]/).pop() || relPath;
                void openFile(full, name);
                onClose();
              }}
            />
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
                className="px-3.5 py-1.5 jb-btn-secondary text-[12px]"
              >
                Cancel
              </button>
              <button
                disabled={!anyRepoSelected || anyInvalid || (totalCommitsToPush === 0 && !enabledRepos.some((r) => r.remote && !r.remoteBranches.includes(`${r.remote}/${r.targetBranch}`)))}
                onClick={handlePush}
                className={`px-4 py-1.5 rounded-md text-white font-medium transition-all disabled:opacity-40 shadow-sm ${
                  force ? 'bg-amber-600 hover:bg-amber-500 border border-white/15' : 'jb-btn-primary'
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
        <ForcePushConfirmDialog
          onCancel={() => setShowForceConfirm(false)}
          onConfirm={() => {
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
        />
      )}

      {/* Diff viewer modal on double click */}
      {diffFile && (
        <DiffViewerModal
          isOpen={true}
          filePath={diffFile.path}
          fileList={files.map((f) => f.path)}
          onNavigateFile={(next) => setDiffFile((prev) => (prev ? { ...prev, path: next } : null))}
          repoPath={diffFile.repo}
          refName={diffFile.root ? '4b825dc642cb6eb9a060e54bf8d69288fbee4904' : `${diffFile.hash}^`}
          rightRef={diffFile.hash}
          onClose={() => setDiffFile(null)}
        />
      )}
    </>
  );
};
