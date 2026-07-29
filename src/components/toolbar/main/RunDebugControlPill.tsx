import React from 'react';
import {
  RunPlayIcon,
  DebugBugIcon,
  StopSquareIcon,
  ChevronDownIcon,
} from '../../icons/JetBrainsIcons';
import { tip } from '../../../utils/keymap';

interface RunDebugControlPillProps {
  activeConfigName: string;
  isRunning: boolean;
  onOpenRunConfigs: () => void;
  onRun: () => void;
  onDebug: () => void;
  onStop: () => void;
}

export const RunDebugControlPill: React.FC<RunDebugControlPillProps> = ({
  activeConfigName,
  isRunning,
  onOpenRunConfigs,
  onRun,
  onDebug,
  onStop,
}) => (
  <div className="flex items-center bg-jb-sidebar border border-jb-border rounded overflow-hidden">
    <button
      onClick={onOpenRunConfigs}
      className="flex items-center gap-1 px-2.5 py-1 hover:bg-jb-hover text-white text-[12px] font-medium"
      title={tip('Edit Configurations', 'editConfigurations')}
    >
      <span className="max-w-[130px] truncate">{activeConfigName}</span>
      <ChevronDownIcon className="w-2.5 h-2.5 text-jb-textDim" />
    </button>

    {/* Big Green Run Play Triangle */}
    <button
      onClick={onRun}
      className="p-1.5 hover:bg-jb-hover transition-colors border-l border-jb-border"
      title={tip('Run', 'run')}
    >
      <RunPlayIcon className="w-3.5 h-3.5" />
    </button>

    {/* Green Debug Bug */}
    <button
      onClick={onDebug}
      className="p-1.5 hover:bg-jb-hover transition-colors"
      title="Debug (Shift+F9)"
    >
      <DebugBugIcon className="w-3.5 h-3.5" />
    </button>

    {/* Red Stop Square */}
    {isRunning && (
      <button
        onClick={onStop}
        className="p-1.5 hover:bg-jb-hover transition-colors"
        title="Stop Process (Ctrl+F2)"
      >
        <StopSquareIcon className="w-3.5 h-3.5 animate-pulse" />
      </button>
    )}
  </div>
);
