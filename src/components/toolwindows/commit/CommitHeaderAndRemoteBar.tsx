import React from 'react';
import { RefreshCw, ExternalLink, GitBranch, Settings, Globe } from 'lucide-react';
import { GitStatus } from '../../../types/ide';
import { GitHostDetails } from '../../../utils/gitHost';
import { GitHostIcon } from '../../icons/GitHostIcons';
import { StashMenu } from './StashMenu';

interface CommitHeaderAndRemoteBarProps {
  gitStatus: GitStatus | null;
  repoList: Array<{ path: string; name: string; rel: string }>;
  remoteHostDetails: GitHostDetails | null;
  allRemotesCount: number;
  onRefresh: () => void;
  onOpenRemoteWeb: (url: string) => void;
  onOpenManageRemotes: () => void;
}

export const CommitHeaderAndRemoteBar: React.FC<CommitHeaderAndRemoteBarProps> = ({
  gitStatus,
  repoList,
  remoteHostDetails,
  allRemotesCount,
  onRefresh,
  onOpenRemoteWeb,
  onOpenManageRemotes,
}) => (
  <>
    {/* HEADER */}
    <div className="h-9 px-3 border-b border-jb-border flex items-center justify-between bg-jb-sidebar text-jb-text shrink-0 gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <span className="font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted shrink-0">Commit</span>
        {gitStatus?.isGit && (
          <div
            className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-jb-bg/90 border border-jb-border/70 text-[11px] font-mono text-jb-text hover:border-jb-border max-w-[210px] truncate transition-colors shadow-sm cursor-default"
            title={`${gitStatus.repoName || 'Repo'}: ${gitStatus.branch || 'HEAD'}${gitStatus.upstream ? `\nTracking: ${gitStatus.upstream}` : ''}${gitStatus.repoPath ? `\nPath: ${gitStatus.repoPath}` : ''}${repoList.length > 1 ? `\n(${repoList.length} repositories in workspace)` : ''}`}
          >
            <GitBranch className="w-3 h-3 text-jb-blue shrink-0" />
            <span className="font-semibold text-jb-textDim shrink-0 truncate max-w-[85px]">{gitStatus.repoName || 'repo'}:</span>
            <span className="text-white truncate font-medium">{gitStatus.branch || 'HEAD'}</span>
            {(Boolean(gitStatus.ahead) || Boolean(gitStatus.behind)) && (
              <span className="flex items-center gap-0.5 text-[10px] text-jb-textDim font-sans shrink-0 ml-0.5">
                {(gitStatus.ahead ?? 0) > 0 && <span className="text-jb-green font-semibold">↑{gitStatus.ahead}</span>}
                {(gitStatus.behind ?? 0) > 0 && <span className="text-jb-blue font-semibold">↓{gitStatus.behind}</span>}
              </span>
            )}
          </div>
        )}
        {repoList.length > 1 && (
          <span
            className="px-1.5 py-0.2 rounded bg-jb-hover/80 text-[10px] text-jb-textDim font-sans shrink-0"
            title={`Repositories in workspace:\n${repoList.map((r) => `• ${r.name} (${r.rel || '.'})`).join('\n')}`}
          >
            +{repoList.length - 1} repos
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <StashMenu />
        <button onClick={onRefresh} className="p-1 text-jb-textDim hover:text-white rounded" title="Refresh Git Status">
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    {/* REMOTE HOST STATUS BAR */}
    {gitStatus?.isGit && (
      <div className="px-3 py-1.5 border-b border-jb-border/80 bg-jb-sidebar/50 flex items-center justify-between text-[11px] gap-2 shrink-0 select-none">
        {remoteHostDetails ? (
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span
              className="flex items-center justify-center w-4 h-4 shrink-0"
              title={`${remoteHostDetails.serviceName} repository`}
            >
              <GitHostIcon service={remoteHostDetails.service} size={14} />
            </span>
            <div className="flex items-center gap-1 min-w-0 truncate">
              <span className="font-semibold text-white/95 shrink-0">
                {remoteHostDetails.serviceName}
              </span>
              <span className="text-jb-textDim shrink-0">/</span>
              <span
                className="font-mono text-jb-text truncate hover:text-white transition-colors cursor-pointer"
                title={`Open repository in browser:\n${remoteHostDetails.webUrl}`}
                onClick={() => onOpenRemoteWeb(remoteHostDetails.webUrl)}
              >
                {remoteHostDetails.repoSlug}
              </span>
            </div>
            <span
              className="px-1 py-0.2 text-[9.5px] font-mono rounded bg-jb-bg border border-jb-border/70 text-jb-textDim shrink-0"
              title={`Remote name: ${remoteHostDetails.remoteName}`}
            >
              {remoteHostDetails.remoteName}
            </span>
            {allRemotesCount > 1 && (
              <span
                onClick={onOpenManageRemotes}
                className="px-1 py-0.2 text-[9.5px] rounded bg-jb-hover/80 text-jb-textDim shrink-0 cursor-pointer hover:text-white hover:bg-jb-hover"
                title={`Click to view all ${allRemotesCount} configured remotes`}
              >
                +{allRemotesCount - 1}
              </span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 min-w-0 text-jb-textDim flex-1">
            <Globe className="w-3.5 h-3.5 shrink-0 text-jb-textDim/70" />
            <span className="truncate">No remote connected</span>
            <button
              type="button"
              onClick={onOpenManageRemotes}
              className="text-jb-blue hover:underline ml-1 shrink-0 font-medium cursor-pointer"
            >
              + Add remote
            </button>
          </div>
        )}

        <div className="flex items-center gap-1 shrink-0">
          {remoteHostDetails && (
            <button
              type="button"
              onClick={() => onOpenRemoteWeb(remoteHostDetails.webUrl)}
              className="p-1 rounded text-jb-textDim hover:text-white hover:bg-jb-hover transition-colors"
              title={`Open ${remoteHostDetails.serviceName} in browser:\n${remoteHostDetails.webUrl}`}
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenManageRemotes}
            className="p-1 rounded text-jb-textDim hover:text-white hover:bg-jb-hover transition-colors"
            title="Manage Git Remotes…"
          >
            <Settings className="w-3 h-3" />
          </button>
        </div>
      </div>
    )}
  </>
);
