import React from 'react';
import { GitCompare, ExternalLink } from 'lucide-react';
import { GitFileStatus } from '../../../types/ide';
import { getFileIcon } from '../../icons/FileIcons';

// Helper to filter out internal metadata directories like .jetide and .git
export const isExcludedInternal = (p: string) => {
  const norm = p.replace(/\\/g, '/').toLowerCase();
  return norm === '.jetide' || norm.startsWith('.jetide/') || norm === '.git' || norm.startsWith('.git/');
};

export const getStatusKind = (
  file: string,
  isUnv: boolean,
  fileStatuses?: Record<string, GitFileStatus>
): GitFileStatus => {
  if (isUnv) return 'untracked';
  const normFwd = file.replace(/\\/g, '/');
  const normBack = file.replace(/\//g, '\\');
  return fileStatuses?.[normFwd] ?? fileStatuses?.[normBack] ?? fileStatuses?.[file] ?? 'modified';
};

export const getFileTextColor = (
  file: string,
  isUnv: boolean,
  fileStatuses?: Record<string, GitFileStatus>
) => {
  const st = getStatusKind(file, isUnv, fileStatuses);
  if (st === 'deleted') return 'text-jb-vcsDeleted/90 line-through decoration-jb-vcsDeleted/60';
  if (st === 'added') return 'text-jb-vcsAdded';
  if (st === 'untracked') return 'text-jb-vcsNew';
  return 'text-jb-vcsModified';
};

interface CommitFileRowProps {
  file: string;
  isUnv: boolean;
  isChecked: boolean;
  isFocused: boolean;
  fileStatuses?: Record<string, GitFileStatus>;
  onSelectAndToggle: (file: string) => void;
  onToggleCheckbox: (file: string) => void;
  onOpenDiff: (file: string) => void;
  onOpenFile?: (file: string) => void;
  onContextMenu: (e: React.MouseEvent, file: string, isUnversioned: boolean) => void;
}

export const CommitFileRow: React.FC<CommitFileRowProps> = ({
  file,
  isUnv,
  isChecked,
  isFocused,
  fileStatuses,
  onSelectAndToggle,
  onToggleCheckbox,
  onOpenDiff,
  onOpenFile,
  onContextMenu,
}) => {
  const trimmedFile = file.replace(/[\\/]+$/, '');          // untracked folders come back as "dir/"
  const fileName = trimmedFile.split(/[\\/]/).pop() || file;
  const dirPart = trimmedFile.includes('/') || trimmedFile.includes('\\')
    ? trimmedFile.substring(0, Math.max(trimmedFile.lastIndexOf('/'), trimmedFile.lastIndexOf('\\')))
    : '';
  const statusKind = getStatusKind(file, isUnv, fileStatuses);
  const isDeleted = statusKind === 'deleted';
  const statusTag = statusKind === 'deleted' ? 'D' : statusKind === 'added' ? 'A' : statusKind === 'untracked' ? 'U' : 'M';
  const statusTagCls = statusKind === 'deleted'
    ? 'text-jb-vcsDeleted bg-jb-vcsDeleted/10'
    : statusKind === 'added' || statusKind === 'untracked'
      ? 'text-jb-vcsNew bg-jb-vcsNew/10'
      : 'text-jb-vcsModified bg-jb-vcsModified/10';

  return (
    <div
      onClick={() => onSelectAndToggle(file)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onOpenDiff(file);
      }}
      onContextMenu={(e) => onContextMenu(e, file, isUnv)}
      className={`group flex items-center justify-between py-1 px-2 rounded-md cursor-pointer text-[12px] transition-colors ${
        isFocused ? 'bg-jb-selection/85 ring-1 ring-inset ring-jb-activeBorder/40' : 'hover:bg-jb-hover/80'
      }`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <input
          type="checkbox"
          checked={isChecked}
          onChange={() => onToggleCheckbox(file)}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Select ${fileName}`}
          className="jb-checkbox shrink-0"
        />
        <span className="shrink-0 w-4 h-4 flex items-center justify-center">{getFileIcon(fileName)}</span>
        <span className={`truncate font-medium ${getFileTextColor(file, isUnv, fileStatuses)}`}>
          {fileName}
        </span>
        {dirPart && (
          <span className="truncate text-[11px] text-jb-textDim/75">
            {dirPart}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1 shrink-0 ml-1.5">
        <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition-opacity">
          {!isDeleted && onOpenFile && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenFile(file);
              }}
              className="p-1 hover:bg-jb-panel rounded text-jb-textDim hover:text-white"
              title="Open File (F4)"
            >
              <ExternalLink className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDiff(file);
            }}
            className="p-1 hover:bg-jb-panel rounded text-jb-textDim hover:text-jb-blue"
            title="Show Diff (Ctrl+D)"
          >
            <GitCompare className="w-3 h-3" />
          </button>
        </div>
        <span className={`text-[9.5px] font-mono font-semibold w-4 h-4 rounded flex items-center justify-center ${statusTagCls}`}>
          {statusTag}
        </span>
      </div>
    </div>
  );
};
