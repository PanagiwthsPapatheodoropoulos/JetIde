import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { promptDialog, confirmDialog } from '../../utils/dialogs';
import { cloneRepository } from '../../utils/gitActions';
import { webBase, pullRequestUrl, fileUrl, pickRemote, Remote, WebBase } from '../../utils/gitHost';
import { cursorStore } from '../../store/tabStore';
import { DiffViewerModal } from '../editor/DiffViewerModal';
import { ManageRemotesModal } from '../modals/ManageRemotesModal';
import { BranchPickerModal, NewTagModal, PullModal, ResetHeadModal } from '../modals/GitDialogs';
import { useKeymapVersion, effectiveCombo } from '../../utils/keymap';

type Item = 'sep' | { label: string; shortcut?: string; disabled?: boolean; run?: () => unknown; sub?: Item[] };
type DialogKind = null | 'merge' | 'rebase' | 'compare' | 'tag' | 'reset' | 'pull' | 'remotes';
const enc = encodeURIComponent;
const post = (url: string, body: object) =>
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const GitMenu: React.FC = () => {
  useKeymapVersion();
  const {
    workspacePath, gitStatus, gitBranches, activeTab, pull, push, createBranch, mergeBranch, addToVcs, openRollbackModal,
    runGit, notify, setActiveToolWindow, setActiveBottomTab, setBottomWindowOpen, setWorkspacePath,
  } = useIDE();
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<number | null>(null);
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const isGit = !!gitStatus?.isGit;
  const repo = gitStatus?.repoPath || workspacePath;
  const branch = gitStatus?.branch || gitBranches?.current || 'HEAD';

  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('jetide:open-git-menu', show);
    return () => window.removeEventListener('jetide:open-git-menu', show);
  }, []);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) { setOpen(false); setSub(null); } };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setSub(null); } };
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  }, [open]);

  const git = (label: string, url: string, body: object, ok: string, repoChanged = true) =>
    runGit(label, () => post(url, { repoPath: repo, ...body }), ok, { repoChanged });

  // ---- patch helpers ----
  const fetchPatch = async (): Promise<string> => {
    const d = await (await fetch(`/api/git/patch?path=${enc(repo)}`)).json();
    if (!d.success) throw new Error((d.output || 'Could not create patch').trim());
    if (!String(d.patch).trim()) throw new Error('No uncommitted changes to put in a patch');
    return d.patch as string;
  };
  const applyPatch = (patch: string) =>
    runGit('Applying patch…', () => post('/api/git/apply-patch', { repoPath: repo, patch }), 'Patch applied', { repoChanged: true });
  const trying = (fn: () => Promise<void>) => async () => { try { await fn(); } catch (e: any) { notify(`✗ ${e.message}`); } };

  // ---- GitHub helpers ----
  const withRemote = async (fn: (w: WebBase) => void) => {
    try {
      const d = await (await fetch(`/api/git/remotes?path=${enc(repo)}`)).json();
      const remote = pickRemote((d.remotes || []) as Remote[]);
      const w = remote ? webBase(remote.fetchUrl) : null;
      if (!w) { notify('✗ No web-hosted remote found (Git ▸ Manage Remotes…)'); return; }
      fn(w);
    } catch (e: any) { notify(`✗ ${e.message}`); }
  };
  const openUrl = (url: string) => void post('/api/env/open-url', { url });
  const relFile = (): string | null => {
    if (!activeTab) return null;
    const r = repo.replace(/\\/g, '/').replace(/\/+$/, '');
    const f = activeTab.path.replace(/\\/g, '/');
    return f.toLowerCase().startsWith(r.toLowerCase() + '/') ? f.slice(r.length + 1) : null;
  };

  const noGit = !isGit;
  const op = gitStatus?.operation ?? null;
  const items: Item[] = [
    { label: 'Commit…', shortcut: effectiveCombo('commit'), disabled: noGit, run: () => setActiveToolWindow('commit') },
    { label: 'Push…', shortcut: effectiveCombo('push'), disabled: noGit, run: () => push() },
    { label: 'Update Project…', shortcut: effectiveCombo('pull'), disabled: noGit, run: () => pull() },
    { label: 'Pull…', disabled: noGit, run: () => setDialog('pull') },
    { label: 'Fetch', disabled: noGit, run: () => runGit('Fetching…', () => fetch(`/api/git/fetch?path=${enc(repo)}`), 'Fetched all remotes') },
    'sep',
    { label: 'Merge…', disabled: noGit, run: () => setDialog('merge') },
    { label: 'Rebase…', disabled: noGit, run: () => setDialog('rebase') },
    { label: 'Compare with Branch…', disabled: noGit, run: () => setDialog('compare') },
    // shown whenever git itself says an operation is in progress (not only while files are still conflicted)
    ...((op === 'rebase' ? [
      { label: 'Continue Rebase', run: () => git('Continuing rebase…', '/api/git/rebase', { action: 'continue' }, 'Rebase continued') },
      { label: 'Skip This Commit', run: () => git('Skipping…', '/api/git/rebase', { action: 'skip' }, 'Commit skipped') },
      { label: 'Abort Rebase', run: () => git('Aborting rebase…', '/api/git/rebase', { action: 'abort' }, 'Rebase aborted') },
    ] : op === 'cherry-pick' || op === 'revert' ? [
      { label: `Continue ${op === 'revert' ? 'Revert' : 'Cherry-pick'}`, run: () => git('Continuing…', '/api/git/cherry-pick', { action: 'continue' }, 'Continued') },
      { label: `Abort ${op === 'revert' ? 'Revert' : 'Cherry-pick'}`, run: () => git('Aborting…', '/api/git/cherry-pick', { action: 'abort' }, 'Aborted') },
    ] : op === 'merge' ? [
      { label: 'Abort Merge', run: () => git('Aborting merge…', '/api/git/merge-abort', {}, 'Merge aborted') },
    ] : []) as Item[]),
    'sep',
    { label: 'Branches…', shortcut: effectiveCombo('branches'), disabled: noGit, run: () => window.dispatchEvent(new CustomEvent('jetide:open-branches')) },
    { label: 'New Branch…', disabled: noGit, run: async () => { const n = await promptDialog('New branch name:'); if (n?.trim()) await createBranch(n.trim()); } },
    { label: 'Rename Current Branch…', disabled: noGit, run: async () => {
        const n = (await promptDialog('Rename branch to:', branch))?.trim();
        if (n && n !== branch) await git('Renaming branch…', '/api/git/rename-branch', { oldName: branch, newName: n }, `Renamed to ${n}`);
      } },
    { label: 'New Tag…', disabled: noGit, run: () => setDialog('tag') },
    { label: 'Reset HEAD…', disabled: noGit, run: () => setDialog('reset') },
    'sep',
    { label: 'Show Git Log', disabled: noGit, run: () => { window.dispatchEvent(new CustomEvent('jetide:git-history', { detail: { file: null } })); setActiveBottomTab('git'); setBottomWindowOpen(true); } },
    {
      label: 'Patch', disabled: noGit, sub: [
        { label: 'Create Patch…', run: trying(async () => {
            const patch = await fetchPatch();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(new Blob([patch], { type: 'text/x-patch' }));
            a.download = `${(repo.split(/[\\/]/).pop() || 'changes')}-${new Date().toISOString().slice(0, 10)}.patch`;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 5000);
          }) },
        { label: 'Copy Patch to Clipboard', run: trying(async () => { await navigator.clipboard.writeText(await fetchPatch()); notify('Patch copied to clipboard'); }) },
        'sep',
        { label: 'Apply Patch from Clipboard…', run: trying(async () => { const t = await navigator.clipboard.readText(); if (!t.trim()) throw new Error('Clipboard is empty'); await applyPatch(t); }) },
        { label: 'Apply Patch from File…', run: () => fileInput.current?.click() },
      ],
    },
    {
      label: 'Uncommitted Changes', disabled: noGit, sub: [
        { label: 'Stash Changes…', run: async () => { const m = await promptDialog('Stash message (optional):'); if (m !== null) await git('Stashing…', '/api/git/stash/push', { message: m, includeUntracked: true }, 'Changes stashed'); } },
        { label: 'Unstash Latest (Pop)', run: () => git('Unstashing…', '/api/git/stash/pop', { index: 0 }, 'Stash applied') },
        'sep',
        { label: 'Rollback…', run: () => openRollbackModal() },
      ],
    },
    {
      label: 'Current File', disabled: noGit || !activeTab, sub: [
        { label: 'Show Diff', run: () => setDiffFile(activeTab!.path) },
        { label: 'Local History…', run: () => window.dispatchEvent(new CustomEvent('jetide:local-history', { detail: { file: activeTab!.path } })) },
        { label: 'Show History', run: () => { const f = activeTab!.path; setActiveBottomTab('git'); setBottomWindowOpen(true); setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:git-history', { detail: { file: f } })), 150); } },
        { label: 'Annotate with Git Blame', run: () => window.dispatchEvent(new CustomEvent('jetide:toggle-annotate')) },
        'sep',
        { label: 'Rollback…', run: () => openRollbackModal([activeTab!.path]) },
      ],
    },
    'sep',
    {
      label: 'GitHub', disabled: noGit, sub: [
        { label: 'Open on Remote', run: () => withRemote((w) => openUrl(w.base)) },
        { label: 'Open Current File on Remote', disabled: !activeTab, run: () => withRemote((w) => { const rel = relFile(); if (rel) openUrl(fileUrl(w, branch, rel, cursorStore.get().line)); else notify('✗ File is outside the repository'); }) },
        { label: 'Copy Link to Current File', disabled: !activeTab, run: () => withRemote((w) => { const rel = relFile(); if (rel) { void navigator.clipboard.writeText(fileUrl(w, branch, rel, cursorStore.get().line)); notify('Link copied'); } }) },
        'sep',
        { label: 'Create Pull Request…', run: () => withRemote((w) => openUrl(pullRequestUrl(w, branch))) },
      ],
    },
    { label: 'Manage Remotes…', disabled: noGit, run: () => setDialog('remotes') },
    { label: 'Clone…', run: () => cloneRepository(setWorkspacePath) },
  ];

  const renderItems = (list: Item[], nested = false): React.ReactNode =>
    list.map((it, i) =>
      it === 'sep' ? (
        <div key={`s${i}`} className="my-1 border-t border-jb-border/70" />
      ) : (
        <div key={it.label} className="relative" onMouseEnter={() => { if (!nested) setSub(it.sub ? i : null); }}>
          <button
            disabled={it.disabled}
            onClick={() => { if (it.sub) return; setOpen(false); setSub(null); void it.run?.(); }}
            className="w-full px-3 py-1.5 text-left flex items-center justify-between hover:bg-jb-selection hover:text-white disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-inherit"
          >
            <span>{it.label}</span>
            {it.sub ? <ChevronRight className="w-3 h-3 text-jb-textDim" /> : it.shortcut && <span className="text-[11px] text-jb-textDim ml-4">{it.shortcut}</span>}
          </button>
          {it.sub && sub === i && !it.disabled && (
            <div className="absolute left-full top-0 -mt-1 w-64 bg-jb-menu border border-jb-border rounded shadow-2xl py-1 z-[130]">
              {renderItems(it.sub, true)}
            </div>
          )}
        </div>
      )
    );

  const close = () => setDialog(null);
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} className={`px-2.5 py-1 rounded-md text-[12px] font-medium border border-jb-border hover:bg-jb-hover transition-colors ${open ? 'bg-jb-hover text-white' : 'bg-jb-sidebar'}`}>
        Git
      </button>
      {open && <div className="absolute top-8 left-0 w-72 bg-jb-menu border border-jb-border rounded shadow-2xl py-1 z-[120] text-[12.5px] select-none">{renderItems(items)}</div>}

      <input ref={fileInput} type="file" hidden accept=".patch,.diff,.txt" onChange={(e) => {
        const f = e.target.files?.[0]; e.target.value = '';
        if (f) void f.text().then(applyPatch);
      }} />

      {dialog === 'merge' && (
        <BranchPickerModal title={`Merge into '${gitBranches?.current ?? branch}'`} okLabel="Merge" local={gitBranches?.local ?? []} remote={gitBranches?.remote ?? []} current={gitBranches?.current ?? null}
          onPick={(b) => { close(); void mergeBranch(b); }} onClose={close} />
      )}
      {dialog === 'rebase' && (
        <BranchPickerModal title={`Rebase '${gitBranches?.current ?? branch}' onto`} okLabel="Rebase" local={gitBranches?.local ?? []} remote={gitBranches?.remote ?? []} current={gitBranches?.current ?? null}
          onPick={(b) => { close(); void git('Rebasing…', '/api/git/rebase', { onto: b }, `Rebased onto ${b}`); }} onClose={close} />
      )}
      {dialog === 'compare' && (
        <BranchPickerModal title={`Compare '${gitBranches?.current ?? branch}' with`} okLabel="Compare" local={gitBranches?.local ?? []} remote={gitBranches?.remote ?? []} current={gitBranches?.current ?? null}
          onPick={(b) => { close(); window.dispatchEvent(new CustomEvent('jetide:compare-branches', { detail: { base: gitBranches?.current ?? branch, target: b } })); }} onClose={close} />
      )}
      {dialog === 'tag' && <NewTagModal onClose={close} onOk={(name, r, message) => { close(); void git('Tagging…', '/api/git/tag', { name, ref: r, message }, `Created tag ${name}`, false); }} />}
      {dialog === 'reset' && (
        <ResetHeadModal onClose={close} onOk={async (mode, to) => {
          if (mode === 'hard') {
            const ok = await confirmDialog({
              title: 'Hard Reset',
              message: `Discard ALL local changes and move HEAD to ${to}? This cannot be undone.`,
              okText: 'Reset',
              danger: true,
            });
            if (!ok) return;
          }
          close();
          void git('Resetting…', '/api/git/reset', { mode, to }, `Reset (${mode}) to ${to}`);
        }} />
      )}
      {dialog === 'pull' && (
        <PullModal repo={repo} branch={gitBranches?.current ?? branch} onClose={close} onOk={({ remote, branch: b, mode }) => {
          close();
          void runGit('Pulling…', () => fetch(`/api/git/pull?path=${enc(repo)}&remote=${enc(remote)}&branch=${enc(b)}&mode=${enc(mode)}`), 'Pulled', { repoChanged: true });
        }} />
      )}
      {dialog === 'remotes' && <ManageRemotesModal repo={repo} onClose={close} />}
      <DiffViewerModal isOpen={!!diffFile} onClose={() => setDiffFile(null)} filePath={diffFile} refName="HEAD" />
    </div>
  );
};