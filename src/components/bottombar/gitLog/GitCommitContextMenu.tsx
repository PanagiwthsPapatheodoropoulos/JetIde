import React from 'react';
import { promptDialog, confirmDialog, alertDialog } from '../../../utils/dialogs';
import { GitCommit } from '../../../types/ide';

interface GitCommitContextMenuProps {
  ctx: { x: number; y: number; hash: string };
  commits: GitCommit[];
  gitPost: (label: string, url: string, body: object, ok: string) => Promise<void>;
  onClose: () => void;
}

export const GitCommitContextMenu: React.FC<GitCommitContextMenuProps> = ({
  ctx,
  commits,
  gitPost,
  onClose,
}) => {
  const c = commits.find((x) => x.hash === ctx.hash);
  const merge = (c?.parents?.length ?? 0) > 1;
  const fire = (name: string, detail: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));
  const item = 'w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white';

  return (
    <div data-ctx-menu className="fixed z-[400] w-56 bg-jb-menu border border-jb-border rounded shadow-2xl py-1 text-[12px]" style={{ left: ctx.x, top: ctx.y }}>
      <button className={item} onClick={() => { onClose(); void gitPost('Cherry-picking…', '/api/git/cherry-pick', { hash: ctx.hash, mainline: merge }, 'Cherry-picked ' + ctx.hash.slice(0, 7)); }}>Cherry-Pick</button>
      <button className={item} onClick={() => { onClose(); void gitPost('Reverting…', '/api/git/cherry-pick', { hash: ctx.hash, action: 'revert', mainline: merge }, 'Reverted ' + ctx.hash.slice(0, 7)); }}>Revert Commit</button>
      <div className="my-1 border-t border-jb-border/60" />
      <button className={item} onClick={() => { onClose(); void gitPost('Checking out…', '/api/git/checkout', { branch: ctx.hash }, 'Checked out ' + ctx.hash.slice(0, 7)); }}>Checkout Revision</button>
      <div className="my-1 border-t border-jb-border/60" />
      <button className={item} onClick={async () => {
        const h = ctx.hash; onClose();
        const n = (await promptDialog('New branch name:'))?.trim();
        if (n) void gitPost('Creating branch…', '/api/git/create-branch', { branchName: n, from: h, checkout: true }, `Created ${n} at ${h.slice(0, 7)}`);
      }}>New Branch from Here…</button>
      <button className={item} onClick={async () => {
        const h = ctx.hash; onClose();
        const n = (await promptDialog('Tag name:'))?.trim();
        if (n) void gitPost('Tagging…', '/api/git/tag', { name: n, ref: h }, `Tagged ${h.slice(0, 7)} as ${n}`);
      }}>New Tag Here…</button>
      <button className={item} onClick={async () => {
        const h = ctx.hash; onClose();
        const m = (await promptDialog('Reset current branch to this commit. Mode: soft, mixed, hard or keep', 'mixed'))?.trim().toLowerCase();
        if (!m) return;
        if (!['soft', 'mixed', 'hard', 'keep'].includes(m)) { await alertDialog({ title: 'Invalid Reset Mode', message: 'Mode must be soft, mixed, hard or keep', icon: 'warning' }); return; }
        if (m === 'hard') {
          const ok = await confirmDialog({
            title: 'Hard Reset',
            message: `Discard ALL local changes and move the branch to ${h.slice(0, 7)}? This cannot be undone.`,
            okText: 'Reset',
            danger: true,
          });
          if (!ok) return;
        }
        void gitPost('Resetting…', '/api/git/reset', { mode: m, to: h }, `Reset (${m}) to ${h.slice(0, 7)}`);
      }}>Reset Current Branch to Here…</button>
      <button className={`${item} disabled:opacity-40 disabled:hover:bg-transparent`} disabled={!(c?.parents?.length)} title={c?.parents?.length ? undefined : 'The root commit has no parent to rebase onto'}
        onClick={() => { onClose(); fire('jetide:interactive-rebase', { onto: `${ctx.hash}^`, label: ctx.hash.slice(0, 7) }); }}>Interactively Rebase from Here…</button>
      <div className="my-1 border-t border-jb-border/60" />
      <button className={item} onClick={() => { void navigator.clipboard.writeText(ctx.hash); onClose(); }}>Copy Revision Number</button>
    </div>
  );
};
