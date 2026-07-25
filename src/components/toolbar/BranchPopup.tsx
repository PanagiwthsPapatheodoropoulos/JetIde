import React, { useState, useRef, useEffect } from 'react';
import { useIDE } from '../../context/IDEContext';
import { GitBranchIcon, GitPushArrowIcon } from '../icons/JetBrainsIcons';
import { Search, Plus, Star, ChevronRight, Check, X, GitMerge, GitCompare, Trash2 } from 'lucide-react';
import { effectiveCombo } from '../../utils/keymap';
import { promptDialog, confirmDialog } from '../../utils/dialogs';

interface BranchPopupProps {
  onClose: () => void;
  position?: 'top' | 'bottom';
}

export const BranchPopup: React.FC<BranchPopupProps> = ({ onClose, position = 'top' }) => {
  const { gitBranches, checkoutBranch, checkoutRemoteBranch, createBranch, deleteBranch, mergeBranch, push, gitStatus, workspacePath, runGit } = useIDE();
  const repo = gitStatus?.repoPath || workspacePath;
  const gitPost = (label: string, url: string, body: object, ok: string) =>
    runGit(label, () => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repoPath: repo, ...body }) }), ok, { repoChanged: true });
  const [searchTerm, setSearchTerm] = useState('');
  const [newBranchModalOpen, setNewBranchModalOpen] = useState(false);
  const [newBranchName, setNewBranchName] = useState('');
  const [selectedBranch, setSelectedBranch] = useState<string | null>(null);
  const [contextMenuPos, setContextMenuPos] = useState<{ x: number; y: number } | null>(null);

  const popupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (popupRef.current && !popupRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose]);

  const currentBranch = gitBranches?.current || '';
  const localBranches = (gitBranches?.local || []).filter(b =>
    b.toLowerCase().includes(searchTerm.toLowerCase())
  );
  const remoteBranches = (gitBranches?.remote || []).filter(b =>
    b.toLowerCase().includes(searchTerm.toLowerCase())
  );
  const recentBranches = (gitBranches?.recent || []).filter(b =>
    b.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    const slug = newBranchName.trim().replace(/\s+/g, '-');
    if (slug) {
      await createBranch(slug);
      setNewBranchName('');
      setNewBranchModalOpen(false);
      onClose();
    }
  };

  const handleBranchClick = (branch: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedBranch(branch);
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setContextMenuPos({ x: rect.right + 2, y: rect.top });
  };

  // anchored to the button's own wrapper (`relative`), not to a magic offset
  const positionClasses = position === 'bottom'
    ? 'absolute bottom-full left-0 mb-1'
    : 'absolute top-full left-0 mt-1';

  return (
    <div
      ref={popupRef}
      className={`${positionClasses} w-80 bg-jb-panel border border-jb-border rounded shadow-2xl z-50 text-[13px] select-none flex flex-col font-sans`}
      style={{ backgroundColor: 'rgb(var(--jb-panel))' }}
    >
      {/* Search Input */}
      <div className="p-2 border-b border-jb-border flex items-center gap-2 bg-jb-sidebar">
        <Search className="w-4 h-4 text-jb-textDim" />
        <input
          type="text"
          placeholder="Search branches..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          autoFocus
          className="bg-transparent border-none outline-none text-jb-text text-[13px] flex-1 placeholder:text-jb-textDim"
        />
        <button onClick={onClose} className="hover:text-jb-red text-jb-textDim">
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Action Buttons */}
      <div className="py-1 border-b border-jb-border">
        <button
          onClick={() => { push(); onClose(); }}
          className="w-full px-3 py-1.5 flex items-center justify-between text-left hover:bg-jb-hover hover:text-white group"
        >
          <span className="flex items-center gap-2">
            <GitPushArrowIcon className="w-3.5 h-3.5 text-jb-blue" />
            <span>Push...</span>
          </span>
          <span className="text-[11px] text-jb-textDim group-hover:text-jb-textMuted">{effectiveCombo('push')}</span>
        </button>

        <button
          onClick={() => setNewBranchModalOpen(true)}
          className="w-full px-3 py-1.5 flex items-center justify-between text-left hover:bg-jb-hover hover:text-white group"
        >
          <span className="flex items-center gap-2">
            <Plus className="w-3.5 h-3.5 text-jb-green" />
            <span>New Branch...</span>
          </span>
        </button>
      </div>

      {/* Branches List */}
      <div className="max-h-80 overflow-y-auto py-1">
        {/* Recent Section (Dynamic from git reflog) */}
        {recentBranches.length > 0 && (
          <>
            <div className="px-3 py-1 text-[11px] font-semibold text-jb-textDim uppercase tracking-wider">
              Recent
            </div>
            {recentBranches.map((rb) => (
              <div
                key={rb}
                onClick={() => { checkoutBranch(rb); onClose(); }}
                className="px-3 py-1.5 flex items-center justify-between hover:bg-jb-hover cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Star className="w-3 h-3 text-amber-400 fill-amber-400" />
                  <span>{rb}</span>
                </div>
                <span className="text-[11px] text-jb-textDim">
                  {(gitBranches?.remote || []).find((r) => r.endsWith('/' + rb)) ?? ''}
                </span>
              </div>
            ))}
          </>
        )}

        {/* Local Branches */}
        <div className="px-3 pt-2 pb-1 text-[11px] font-semibold text-jb-textDim uppercase tracking-wider flex items-center justify-between">
          <span>Local</span>
          <span className="text-[10px] text-jb-textMuted">{localBranches.length}</span>
        </div>
        {localBranches.length === 0 ? (
          <div className="px-3 py-2 text-jb-textDim text-[12px]">No local branches yet. Create one with "New Branch...".</div>
        ) : (
          localBranches.map((branch) => {
          const isCurrent = branch === currentBranch;
          return (
            <div
              key={branch}
              onClick={(e) => handleBranchClick(branch, e)}
              className={`px-3 py-1.5 flex items-center justify-between cursor-pointer group ${
                isCurrent ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'
              }`}
            >
              <div className="flex items-center gap-2 truncate">
                {isCurrent ? (
                  <Check className="w-3.5 h-3.5 text-jb-blue shrink-0" />
                ) : (
                  <GitBranchIcon className="w-3.5 h-3.5 text-jb-textDim shrink-0" />
                )}
                <span className="truncate font-medium">{branch}</span>
              </div>
              <div className="flex items-center gap-1">
                <ChevronRight className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
              </div>
            </div>
            );
          }))}

        {/* Remote Branches */}
        <div className="px-3 pt-2 pb-1 text-[11px] font-semibold text-jb-textDim uppercase tracking-wider flex items-center justify-between">
          <span>Remote</span>
          <span className="text-[10px] text-jb-textMuted">{remoteBranches.length}</span>
        </div>
        {remoteBranches.map((branch) => (
          <div
            key={branch}
            onClick={(e) => handleBranchClick(branch, e)}
            className="px-3 py-1.5 flex items-center justify-between cursor-pointer hover:bg-jb-hover group text-jb-textMuted hover:text-white"
          >
            <div className="flex items-center gap-2 truncate">
              <GitBranchIcon className="w-3.5 h-3.5 text-jb-textDim shrink-0" />
              <span className="truncate">{branch}</span>
            </div>
            <ChevronRight className="w-3.5 h-3.5 text-jb-textDim group-hover:text-white" />
          </div>
        ))}
      </div>

      {/* Submenu Context Popup on Branch Click */}
      {selectedBranch && contextMenuPos && (() => {
        const isRemote = (gitBranches?.remote || []).includes(selectedBranch);
        return (
        <div
          className="fixed bg-jb-panel border border-jb-border rounded shadow-2xl py-1 z-[60] w-52 text-[13px]"
          style={{ left: Math.min(contextMenuPos.x, window.innerWidth - 220), top: contextMenuPos.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1 text-[11px] text-jb-textDim border-b border-jb-border truncate font-semibold">
            {selectedBranch}
          </div>
          <button
            onClick={() => {
              // Remote refs are checked out as a local tracking branch (never detached HEAD)
              if (isRemote) checkoutRemoteBranch(selectedBranch);
              else checkoutBranch(selectedBranch);
              setSelectedBranch(null);
              onClose();
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
          >
            <Check className="w-3.5 h-3.5 text-jb-blue" />
            <span>{isRemote ? 'Checkout as Local Branch' : 'Checkout'}</span>
          </button>
          <button
            onClick={() => { mergeBranch(selectedBranch); setSelectedBranch(null); onClose(); }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
          >
            <GitMerge className="w-3.5 h-3.5 text-jb-amber" />
            <span>Merge into '{currentBranch}'</span>
          </button>
          {selectedBranch !== currentBranch && (
            <>
              <button
                onClick={() => {
                  const b = selectedBranch;
                  setSelectedBranch(null); onClose();
                  window.dispatchEvent(new CustomEvent('jetide:compare-branches', { detail: { base: currentBranch, target: b } }));
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
              >
                <GitCompare className="w-3.5 h-3.5 text-jb-blue" />
                <span>Compare with '{currentBranch}'</span>
              </button>
              <button
                onClick={async () => {
                  const b = selectedBranch;
                  setSelectedBranch(null); onClose();
                  const ok = await confirmDialog({
                    title: 'Rebase Branch',
                    message: `Rebase '${currentBranch}' onto '${b}'?\n\nThis rewrites the commits of '${currentBranch}' (a later push needs "Force push"). Local changes are stashed and restored automatically.`,
                    okText: 'Rebase',
                  });
                  if (!ok) return;
                  void gitPost(`Rebasing onto ${b}…`, '/api/git/rebase', { onto: b }, `Rebased onto ${b}`);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
              >
                <GitMerge className="w-3.5 h-3.5 text-jb-purple" />
                <span>Rebase '{currentBranch}' onto '{selectedBranch}'</span>
              </button>
            </>
          )}
          {!isRemote && (
            <button
              onClick={async () => {
                const b = selectedBranch;
                setSelectedBranch(null); onClose();
                const n = (await promptDialog(`Rename branch '${b}' to:`, b))?.trim();
                if (n && n !== b) void gitPost('Renaming branch…', '/api/git/rename-branch', { oldName: b, newName: n }, `Renamed ${b} to ${n}`);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
            >
              <GitBranchIcon className="w-3.5 h-3.5 text-jb-textDim" />
              <span>Rename…</span>
            </button>
          )}
          {!isRemote && selectedBranch !== currentBranch && (
            <>
              <button
                onClick={() => { deleteBranch(selectedBranch); setSelectedBranch(null); onClose(); }}
                className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-jb-red flex items-center gap-2"
              >
                <Trash2 className="w-3.5 h-3.5 text-jb-red" />
                <span>Delete</span>
              </button>
              <button
                onClick={async () => {
                  const b = selectedBranch;
                  setSelectedBranch(null); onClose();
                  const ok = await confirmDialog({
                    title: 'Force Delete Branch',
                    message: `Delete '${b}' even if it is not fully merged? Unmerged commits can be lost.`,
                    okText: 'Force Delete',
                    danger: true,
                  });
                  if (ok) void deleteBranch(b, true);
                }}
                className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-jb-red flex items-center gap-2 text-jb-textDim"
                title="Deletes the branch even if it is not fully merged"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Force Delete</span>
              </button>
            </>
          )}
          <button
            onClick={() => { setSelectedBranch(null); }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-jb-text flex items-center gap-2 text-jb-textDim"
          >
            <X className="w-3.5 h-3.5" />
            <span>Cancel</span>
          </button>
        </div>
        );
      })()}

      {/* Modal for + New Branch */}
      {newBranchModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[70]">
          <form
            onSubmit={handleCreateBranch}
            className="bg-jb-panel border border-jb-border rounded-lg p-4 w-96 shadow-2xl"
          >
            <h3 className="text-[14px] font-semibold mb-3 text-white flex items-center gap-2">
              <GitBranchIcon className="w-4 h-4 text-jb-green" />
              <span>Create New Branch</span>
            </h3>
            <input
              type="text"
              placeholder="Branch name (e.g. feature/auth)"
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  setNewBranchModalOpen(false);
                }
              }}
              autoFocus
              className="w-full px-3 py-1.5 bg-jb-bg border border-jb-border rounded text-white text-[13px] outline-none focus:border-jb-blue mb-4"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewBranchModalOpen(false)}
                className="px-3 py-1 bg-jb-sidebar hover:bg-jb-hover rounded text-jb-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1 bg-jb-blue hover:bg-blue-600 rounded text-white font-medium"
              >
                Create & Checkout
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
