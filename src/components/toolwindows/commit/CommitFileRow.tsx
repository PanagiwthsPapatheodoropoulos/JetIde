import React from 'react';
import { CheckSquare, Square, GitCompare } from 'lucide-react';
import { GitFileStatus } from '../../../types/ide';
import { getFileIcon } from '../../icons/FileIcons';

// Helper to filter out internal metadata directories like .jetide and .git
export const isExcludedInternal = (p: string) => {
  const norm = p.replace(/\\/g, '/').toLowerCase();
  return norm === '.jetide' || norm.startsWith('.jetide/') || norm === '.git' || norm.startsWith('.git/');
};

export const getFileTextColor = (
  file: string,
  isUnv: boolean,
  fileStatuses?: Record<string, GitFileStatus>
) => {
  if (isUnv) return 'text-jb-vcsNew'; // Untracked/new
  // Try multiple key formats that the backend may store under
  const normFwd = file.replace(/\\/g, '/');
  const normBack = file.replace(/\//g, '\\');
  const st = fileStatuses?.[normFwd] ?? fileStatuses?.[normBack] ?? fileStatuses?.[file];
  if (st === 'deleted') return 'text-jb-vcsDeleted line-through';
  if (st === 'added') return 'text-jb-vcsAdded';
  if (st === 'untracked') return 'text-jb-vcsNew';
  return 'text-jb-vcsModified'; // Modified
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
  onContextMenu,
}) => {
  const trimmedFile = file.replace(/[\\/]+$/, '');          // untracked folders come back as "dir/"
  const fileName = trimmedFile.split(/[\\/]/).pop() || file;
  const dirPart = trimmedFile.includes('/') || trimmedFile.includes('\\')
    ? trimmedFile.substring(0, Math.max(trimmedFile.lastIndexOf('/'), trimmedFile.lastIndexOf('\\')))
    : '';

  return (
    <div
      onClick={() => onSelectAndToggle(file)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onOpenDiff(file);
      }}
      onContextMenu={(e) => onContextMenu(e, file, isUnv)}
      className={`group flex items-center justify-between py-1 px-2.5 rounded cursor-pointer text-[12px] transition-colors ${
        isFocused ? 'bg-jb-selection' : 'hover:bg-jb-hover'
      }`}
    >
      <div className="flex items-center gap-1.5 min-w-0 flex-1">
        <div
          onClick={(e) => {
            e.stopPropagation();
            onToggleCheckbox(file);
          }}
          className="shrink-0 cursor-pointer"
        >
          {isChecked ? (
            <CheckSquare className="w-3.5 h-3.5 text-jb-blue" />
          ) : (
            <Square className="w-3.5 h-3.5 text-jb-textDim" />
          )}
        </div>
        <span className="shrink-0">{getFileIcon(fileName)}</span>
        <span className={`truncate font-medium ${getFileTextColor(file, isUnv, fileStatuses)}`}>
          {fileName}
        </span>
        {dirPart && (
          <span className="truncate text-[11px] text-jb-textDim/80 ml-1">
            ({dirPart})
          </span>
        )}
      </div>

      <button
        onClick={(e) => {
          e.stopPropagation();
          onOpenDiff(file);
        }}
        className="opacity-0 group-hover:opacity-100 p-1 hover:bg-jb-panel rounded text-jb-textDim hover:text-white transition-opacity shrink-0"
        title="Show Diff (Ctrl+D)"
      >
        <GitCompare className="w-3.5 h-3.5 text-jb-blue" />
      </button>
    </div>
  );
};
