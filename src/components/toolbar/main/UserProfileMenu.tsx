import React from 'react';
import { Settings, User, Users, Keyboard, Palette } from 'lucide-react';
import type { SectionId } from '../../modals/SettingsModal';

interface UserProfileMenuProps {
  profileContainerRef: React.RefObject<HTMLDivElement>;
  profileMenuOpen: boolean;
  onToggleProfileMenu: () => void;
  onOpenSettingsSection: (section: SectionId) => void;
}

export const UserProfileMenu: React.FC<UserProfileMenuProps> = ({
  profileContainerRef,
  profileMenuOpen,
  onToggleProfileMenu,
  onOpenSettingsSection,
}) => (
  <div ref={profileContainerRef} className="relative">
    <button
      onClick={onToggleProfileMenu}
      className={`p-1.5 rounded hover:bg-jb-hover transition-colors ${profileMenuOpen ? 'bg-jb-hover text-white' : 'text-jb-textMuted hover:text-white'}`}
      title="User Profile & Personas"
    >
      <User className="w-3.5 h-3.5" />
    </button>

    {profileMenuOpen && (
      <div className="absolute right-0 top-full mt-1.5 w-60 bg-jb-panel border border-jb-border rounded-lg shadow-2xl py-1.5 z-50 text-[12px] animate-fade-in select-none app-region-no-drag">
        <div className="px-3 py-2 border-b border-jb-border/60 flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-full bg-jb-blue/20 text-jb-blue border border-jb-blue/40 flex items-center justify-center font-bold text-[12px]">
            J
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-white font-medium truncate">JetIDE Workspace</div>
            <div className="text-[10.5px] text-jb-textDim truncate">Active Persona: Default</div>
          </div>
        </div>

        <div className="py-1">
          <button
            onClick={() => onOpenSettingsSection('profiles')}
            className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
          >
            <Users className="w-3.5 h-3.5 text-jb-amber" />
            <span>Profiles & Persona Packs</span>
          </button>
          <button
            onClick={() => onOpenSettingsSection('keymap')}
            className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
          >
            <Keyboard className="w-3.5 h-3.5 text-jb-blue" />
            <span>Keyboard Shortcuts (Keymap)</span>
          </button>
          <button
            onClick={() => onOpenSettingsSection('appearance')}
            className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
          >
            <Palette className="w-3.5 h-3.5 text-purple-400" />
            <span>Appearance & Themes</span>
          </button>
        </div>

        <div className="border-t border-jb-border/60 pt-1 mt-1">
          <button
            onClick={() => onOpenSettingsSection('editor')}
            className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
          >
            <Settings className="w-3.5 h-3.5 text-jb-textDim" />
            <span>Settings...</span>
            <span className="ml-auto text-[10px] text-jb-textDim font-mono">Ctrl+Alt+S</span>
          </button>
        </div>
      </div>
    )}
  </div>
);
