import React from 'react';
import { Menu } from 'lucide-react';
import { JetIDELogo } from '../../icons/JetBrainsIcons';
import { getRevealLabel } from '../../../utils/reveal';
import { effectiveCombo } from '../../../utils/keymap';

interface MainMenuDropdownProps {
  menuContainerRef: React.RefObject<HTMLDivElement>;
  menuOpen: boolean;
  onToggleMenu: () => void;
  onNewWindow: () => void;
  onConnectSsh: () => void;
  onPickFile: () => void;
  onPickFolder: () => void;
  onNewScratch: () => void;
  onOpenSettings: () => void;
  onOpenRunConfigs: () => void;
  onRevealInExplorer: () => void;
  onShowLogs: () => void;
}

export const MainMenuDropdown: React.FC<MainMenuDropdownProps> = ({
  menuContainerRef,
  menuOpen,
  onToggleMenu,
  onNewWindow,
  onConnectSsh,
  onPickFile,
  onPickFolder,
  onNewScratch,
  onOpenSettings,
  onOpenRunConfigs,
  onRevealInExplorer,
  onShowLogs,
}) => (
  <div ref={menuContainerRef} className="relative flex items-center">
    <button
      type="button"
      onClick={onToggleMenu}
      className="flex items-center gap-2 px-2 py-1 -ml-1 rounded-md hover:bg-jb-sidebar/90 border border-transparent hover:border-jb-border/70 text-jb-textMuted hover:text-white transition-colors cursor-pointer mr-0.5"
      title="Main Menu"
      aria-label="Main Menu"
    >
      <JetIDELogo className="w-5 h-5 shrink-0" />
      <Menu className="w-3.5 h-3.5 shrink-0" />
    </button>

    {/* Main Menu Dropdown */}
    {menuOpen && (
      <div
        className="absolute top-9 left-0 bg-jb-menu border border-jb-border shadow-2xl py-1 z-50 w-72 text-[13px] rounded-lg"
      >
        <div onClick={onNewWindow} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-b border-jb-border">
          <span>New Window</span>
        </div>
        <div onClick={onConnectSsh} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-b border-jb-border">
          <span>Connect to SSH Host...</span>
        </div>
        <div onClick={onPickFile} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
          <span>Open File...</span>
          <span className="text-jb-textDim text-[11px]">{effectiveCombo('openFile')}</span>
        </div>
        <div onClick={onPickFolder} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
          <span>Open Folder...</span>
          <span className="text-jb-textDim text-[11px]">{effectiveCombo('openFolder')}</span>
        </div>
        <div onClick={onNewScratch} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
          <span>New Scratch File...</span>
          <span className="text-jb-textDim text-[11px]">{effectiveCombo('newScratch')}</span>
        </div>
        <div onClick={onOpenSettings} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-t border-jb-border">
          <span>Settings...</span>
          <span className="text-jb-textDim text-[11px]">{effectiveCombo('settings')}</span>
        </div>
        <div onClick={onOpenRunConfigs} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
          <span>Edit Configurations...</span>
          <span className="text-jb-textDim text-[11px]">{effectiveCombo('editConfigurations')}</span>
        </div>
        <div onClick={onRevealInExplorer} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-t border-jb-border">
          <span>{getRevealLabel()}</span>
        </div>
        <div onClick={onShowLogs} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
          <span>Show Logs in Explorer</span>
        </div>
      </div>
    )}
  </div>
);
