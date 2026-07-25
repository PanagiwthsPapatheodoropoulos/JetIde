import React from 'react';
import { Palette, Keyboard, Code, Terminal, GitBranch, Cpu, Server, Search, Users } from 'lucide-react';

export type SectionId = 'editor' | 'interpreters' | 'git' | 'lsp' | 'appearance' | 'keymap' | 'profiles' | 'terminal';

export const SETTINGS_INDEX: Array<{ id: SectionId; label: string; keywords: string }> = [
  { id: 'editor', label: 'Editor', keywords: 'font family size tab size layout indent' },
  { id: 'interpreters', label: 'SDKs & Interpreters', keywords: 'python java jdk home toolchain interpreter' },
  { id: 'git', label: 'Version Control (Git)', keywords: 'git executable vcs path' },
  { id: 'lsp', label: 'Language Servers (LSP)', keywords: 'language server restart idle sleep completion indexing diagnostics' },
  { id: 'appearance', label: 'Appearance & Theme', keywords: 'theme colour color dark light install vs code open vsx' },
  { id: 'terminal', label: 'Terminal', keywords: 'shell profile powershell cmd bash wsl default terminal' },
  { id: 'keymap', label: 'Keymap', keywords: 'shortcuts keybindings hotkeys keys' },
  { id: 'profiles', label: 'Profiles & Persona Packs', keywords: 'profile pack persona marketplace registry export import share' },
];

interface SettingsSidebarProps {
  selectedSection: SectionId;
  onSelectSection: (id: SectionId) => void;
  settingsQuery: string;
  onSettingsQueryChange: (q: string) => void;
}

export const SettingsSidebar: React.FC<SettingsSidebarProps> = ({
  selectedSection,
  onSelectSection,
  settingsQuery,
  onSettingsQueryChange,
}) => {
  const settingsHits = SETTINGS_INDEX.filter((s) =>
    `${s.label} ${s.keywords}`.toLowerCase().includes(settingsQuery.trim().toLowerCase())
  );

  return (
    <div className="w-60 border-r border-jb-border bg-jb-bg/50 p-2 space-y-1 overflow-y-auto">
      <div className="relative mb-2">
        <Search className="w-3.5 h-3.5 text-jb-textDim absolute left-2 top-2" />
        <input
          value={settingsQuery}
          onChange={(e) => onSettingsQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && settingsHits[0]) {
              onSelectSection(settingsHits[0].id);
              onSettingsQueryChange('');
            }
          }}
          placeholder="Search settings"
          className="w-full bg-jb-bg border border-jb-border rounded pl-7 pr-2 py-1.5 text-[12px] text-white outline-none focus:border-jb-blue"
        />
      </div>
      <div className={settingsQuery.trim() ? 'hidden' : 'contents'}>
        <button
          onClick={() => onSelectSection('editor')}
          className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
            selectedSection === 'editor' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
          }`}
        >
          <Code className="w-4 h-4 text-jb-blue" />
          <span>Editor</span>
        </button>

        <button
          onClick={() => onSelectSection('interpreters')}
          className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
            selectedSection === 'interpreters' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
          }`}
        >
          <Cpu className="w-4 h-4 text-jb-green" />
          <span>SDKs & Interpreters</span>
        </button>

        <button
          onClick={() => onSelectSection('git')}
          className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
            selectedSection === 'git' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
          }`}
        >
          <GitBranch className="w-4 h-4 text-jb-amber" />
          <span>Version Control (Git)</span>
        </button>

        <button
          onClick={() => onSelectSection('lsp')}
          className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
            selectedSection === 'lsp' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
          }`}
        >
          <Server className="w-4 h-4 text-emerald-400" />
          <span>Language Servers (LSP)</span>
        </button>

        <button
          onClick={() => onSelectSection('appearance')}
          className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
            selectedSection === 'appearance' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
          }`}
        >
          <Palette className="w-4 h-4 text-jb-purple" />
          <span>Appearance & Theme</span>
        </button>

        {([['terminal', 'Terminal', Terminal, 'text-jb-green'], ['keymap', 'Keymap', Keyboard, 'text-jb-blue'], ['profiles', 'Profiles & Persona Packs', Users, 'text-jb-amber']] as const).map(([id, label, Icon, color]) => (
          <button
            key={id}
            onClick={() => onSelectSection(id)}
            className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
              selectedSection === id ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
            }`}
          >
            <Icon className={`w-4 h-4 ${color}`} />
            <span>{label}</span>
          </button>
        ))}
      </div>
      {settingsQuery.trim() && (
        <div className="space-y-1">
          {settingsHits.length === 0 && <div className="px-3 py-2 text-jb-textDim text-[12px]">No matching settings</div>}
          {settingsHits.map((s) => (
            <button
              key={s.id}
              onClick={() => { onSelectSection(s.id); onSettingsQueryChange(''); }}
              className="w-full px-3 py-2 rounded text-left text-[12.5px] hover:bg-jb-hover text-jb-text"
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
