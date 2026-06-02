import React from 'react';
import { JetIDELogo } from '../../icons/JetBrainsIcons';
import { effectiveCombo } from '../../../utils/keymap';

interface EmptyProjectSplashProps {
  workspacePath: string;
  onOpenSearchEverywhere: () => void;
}

export const EmptyProjectSplash: React.FC<EmptyProjectSplashProps> = ({
  workspacePath,
  onOpenSearchEverywhere,
}) => {
  const projectName = workspacePath.split(/[\\/]/).pop() || 'Project';
  const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <kbd className="text-white font-mono text-[11px] bg-jb-sidebar px-2 py-0.5 rounded border border-jb-border w-fit">{children}</kbd>
  );
  const rows: Array<[string, string]> = [
    ['Search Everywhere', 'Double Shift'],
    ['Find in Files', effectiveCombo('findInFiles') || '—'],
    ['Run Code', effectiveCombo('run') || '—'],
    ['Project Tree', effectiveCombo('toolProject') || '—'],
    ['Commit Window', effectiveCombo('toolCommit') || '—'],
    ['Terminal', effectiveCombo('toggleTerminal') || '—'],
  ];

  return (
    <div className="flex-1 w-full h-full bg-jb-bg flex flex-col items-center justify-center select-none text-jb-textDim font-sans p-6">
      <div className="flex flex-col items-center max-w-md w-full">
        <JetIDELogo className="w-16 h-16 opacity-20 mb-6 grayscale hover:grayscale-0 transition-all cursor-pointer" />
        <div className="text-[14px] font-medium text-jb-textMuted mb-6 flex items-center gap-2">
          <span className="text-white font-semibold">{projectName}</span>
          <span className="text-jb-textDim">&bull;</span>
          <span>JetIDE Universal</span>
        </div>
        <div className="w-full bg-jb-panel/50 border border-jb-border/60 rounded-lg p-5 shadow-lg backdrop-blur-sm">
          <div className="grid grid-cols-[140px_auto] gap-x-4 gap-y-2.5 text-[12px] items-center">
            {rows.map(([label, keys]) => (
              <React.Fragment key={label}>
                <span className="text-right text-jb-textDim">{label}</span>
                <Kbd>{keys}</Kbd>
              </React.Fragment>
            ))}
          </div>
        </div>
        <div className="mt-6 text-[12px] text-jb-textDim text-center">
          Open a file from the{' '}
          <span className="text-jb-blue font-medium cursor-pointer hover:underline" onClick={onOpenSearchEverywhere}>
            Project View
          </span>{' '}
          or press <Kbd>Double Shift</Kbd>
        </div>
      </div>
    </div>
  );
};
