import React, { useState } from 'react';
import { useIDE } from '../../context/IDEContext';
import { Settings, Folder, Check, X, Palette, Keyboard, Code, Terminal, GitBranch, Cpu, Server, RefreshCw, CheckCircle2, AlertCircle, Search, Users } from 'lucide-react';
import { LSP_STATUS_UI } from '../../utils/lspStatus';
import { ThemeSettings } from './ThemeSettings';
import { KeymapSettings } from './KeymapSettings';
import { ProfilesSettings } from './ProfilesSettings';
import { FontPicker } from './FontPicker';
import { readStoredSettings } from '../../utils/editorSettings';
import { EditorOptionsForm } from './EditorOptionsForm';

export type SectionId = 'editor' | 'interpreters' | 'git' | 'lsp' | 'appearance' | 'keymap' | 'profiles';
const SETTINGS_INDEX: Array<{ id: SectionId; label: string; keywords: string }> = [
  { id: 'editor', label: 'Editor', keywords: 'font family size tab size layout indent' },
  { id: 'interpreters', label: 'SDKs & Interpreters', keywords: 'python java jdk home toolchain interpreter' },
  { id: 'git', label: 'Version Control (Git)', keywords: 'git executable vcs path' },
  { id: 'lsp', label: 'Language Servers (LSP)', keywords: 'language server restart idle sleep completion indexing diagnostics' },
  { id: 'appearance', label: 'Appearance & Theme', keywords: 'theme colour color dark light install vs code open vsx' },
  { id: 'keymap', label: 'Keymap', keywords: 'shortcuts keybindings hotkeys keys' },
  { id: 'profiles', label: 'Profiles & Persona Packs', keywords: 'profile pack persona marketplace registry export import share' },
];

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialSection?: SectionId;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ isOpen, onClose, initialSection }) => {
  const { workspacePath } = useIDE();
  const [selectedSection, setSelectedSection] = useState<SectionId>(initialSection || 'editor');

  React.useEffect(() => {
    if (isOpen && initialSection) {
      setSelectedSection(initialSection);
    }
  }, [isOpen, initialSection]);
  const [settingsQuery, setSettingsQuery] = useState('');
  const settingsHits = SETTINGS_INDEX.filter((s) => `${s.label} ${s.keywords}`.toLowerCase().includes(settingsQuery.trim().toLowerCase()));
  const [lspServers, setLspServers] = useState<any[]>([]);
  const [isLoadingLsp, setIsLoadingLsp] = useState(false);

  const [fontSize, setFontSize] = useState(() => {
    try {
      const saved = localStorage.getItem('jetide_settings');
      if (saved) return JSON.parse(saved).fontSize || '13.5';
    } catch {}
    return '13.5';
  });

  const [tabSize, setTabSize] = useState(() => {
    try {
      const saved = localStorage.getItem('jetide_settings');
      if (saved) return JSON.parse(saved).tabSize || '4';
    } catch {}
    return '4';
  });

  const [autoSave, setAutoSave] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('jetide_settings');
      if (saved) return JSON.parse(saved).autoSave || 'afterDelay';
    } catch {}
    return 'afterDelay';
  });

  const [autoSaveDelay, setAutoSaveDelay] = useState<string>(() => {
    try {
      const saved = localStorage.getItem('jetide_settings');
      if (saved) return String(JSON.parse(saved).autoSaveDelay || 800);
    } catch {}
    return '800';
  });

  const [fontFamily, setFontFamily] = useState(() => {
    try { return JSON.parse(localStorage.getItem('jetide_settings') || '{}').fontFamily || "'JetBrains Mono', Consolas, monospace"; } catch { return "'JetBrains Mono', Consolas, monospace"; }
  });
  const [formatOnSave, setFormatOnSave] = useState(() => {
    try { return Boolean(JSON.parse(localStorage.getItem('jetide_settings') || '{}').formatOnSave); } catch { return false; }
  });
  const [inlayHints, setInlayHints] = useState(() => {
    try { return Boolean(JSON.parse(localStorage.getItem('jetide_settings') || '{}').inlayHints ?? true); } catch { return true; }
  });
  const [pythonPath, setPythonPath] = useState('');
  const [javaPath, setJavaPath] = useState('');
  const [gitPath, setGitPath] = useState('');
  const [lspIdle, setLspIdle] = useState('10');
  const [detected, setDetected] = useState({ python: '', java: '', git: '' });
  const [extraSettings, setExtraSettings] = useState<Record<string, any>>(() => readStoredSettings());

  // Load dynamically detected environment on open
  React.useEffect(() => {
    if (!isOpen) return;

    try {
      const saved = localStorage.getItem('jetide_settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        setExtraSettings(parsed);
        if (parsed.fontSize) setFontSize(String(parsed.fontSize));
        if (parsed.tabSize) setTabSize(String(parsed.tabSize));
        if (parsed.autoSave) setAutoSave(parsed.autoSave);
        if (parsed.autoSaveDelay !== undefined) setAutoSaveDelay(String(parsed.autoSaveDelay));
        if (parsed.fontFamily) setFontFamily(parsed.fontFamily);
        if (parsed.formatOnSave !== undefined) setFormatOnSave(Boolean(parsed.formatOnSave));
        if (parsed.inlayHints !== undefined) setInlayHints(Boolean(parsed.inlayHints));
        if (parsed.pythonPath) setPythonPath(parsed.pythonPath);
        if (parsed.javaPath) setJavaPath(parsed.javaPath);
        if (parsed.gitPath) setGitPath(parsed.gitPath);
        if (parsed.lspIdleMinutes !== undefined) setLspIdle(String(parsed.lspIdleMinutes));
        // no early return: detection below only fills the fields that are still empty
      }
    } catch {}

    fetch('/api/env/detect')
      .then(res => res.json())
      .then(data => {
        if (data.success && data.env) {
          // shown as placeholders only: an empty field means "auto-detect", never a saved override
          setDetected({ python: data.env.python || 'python', java: data.env.java || '', git: data.env.git || 'git' });
        }
      })
      .catch(() => {});
  }, [isOpen]);

  const fetchLspStatus = () => {
    setIsLoadingLsp(true);
    fetch(`/api/lsp/status?workspacePath=${encodeURIComponent(workspacePath || '')}`)
      .then(res => res.json())
      .then(data => {
        if (data.success && Array.isArray(data.servers)) {
          setLspServers(data.servers);
        }
      })
      .catch(() => {})
      .finally(() => setIsLoadingLsp(false));
  };

  React.useEffect(() => {
    if (!isOpen || selectedSection !== 'lsp') return;

    fetchLspStatus();

    const onUpdate = () => fetchLspStatus();
    window.addEventListener('lsp-status-update', onUpdate);
    return () => window.removeEventListener('lsp-status-update', onUpdate);
  }, [isOpen, selectedSection, workspacePath]);

  // Adopt server-pushed LSP status while the panel is open (no polling needed).
  React.useEffect(() => {
    if (!isOpen || selectedSection !== 'lsp') return;
    const onPush = (e: Event) => {
      const servers = (e as CustomEvent).detail;
      if (Array.isArray(servers) && servers.length) setLspServers(servers);
    };
    window.addEventListener('lsp-status-push', onPush);
    return () => window.removeEventListener('lsp-status-push', onPush);
  }, [isOpen, selectedSection]);

  const retryLsp = (restart = false, clean = false) => {
    fetch(restart ? '/api/lsp/restart' : '/api/lsp/warmup-workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspacePath, clean, eager: true }),
    }).finally(() => setTimeout(fetchLspStatus, 400));
  };

  const handleApply = () => {
    try {
      const prev = readStoredSettings();
      const clampedFontSize = Math.max(8, Math.min(36, Number(fontSize) || 13.5));
      const clampedTabSize = Math.max(1, Math.min(8, parseInt(String(tabSize), 10) || 4));
      const clampedDelay = Math.max(100, Math.min(60000, parseInt(String(autoSaveDelay), 10) || 800));
      const parsedIdle = parseInt(String(lspIdle), 10);
      const clampedLspIdle = Number.isNaN(parsedIdle) ? 10 : Math.max(0, parsedIdle);

      const updated: Record<string, any> = {
        ...prev,
        ...extraSettings,
        fontSize: String(clampedFontSize),
        fontFamily: fontFamily.trim() || "'JetBrains Mono', Consolas, monospace",
        tabSize: String(clampedTabSize),
        autoSave,
        autoSaveDelay: clampedDelay,
        formatOnSave,
        inlayHints,
        pythonPath: pythonPath.trim(),
        javaPath: javaPath.trim(),
        gitPath: gitPath.trim(),
        lspIdleMinutes: String(clampedLspIdle),
      };
      localStorage.setItem('jetide_settings', JSON.stringify(updated));
      // Notify all Monaco editor instances to apply the new settings immediately
      window.dispatchEvent(new CustomEvent('jetide:settings-changed'));
      fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pythonPath: updated.pythonPath,
          javaPath: updated.javaPath,
          gitPath: updated.gitPath,
          lspIdleMinutes: clampedLspIdle,
          excludedFolders: updated.excludedFolders,
        }),
      }).catch(() => {});
    } catch {}
    onClose();
  };


  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[260] select-none text-[13px] font-sans">
      <div className="w-[840px] h-[560px] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden">
        {/* HEADER */}
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-jb-blue" />
            <span className="font-semibold text-white text-[14px]">Settings</span>
          </div>
          <button onClick={onClose} className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* BODY */}
        <div className="flex-1 flex overflow-hidden">
          {/* CATEGORIES SIDEBAR */}
          <div className="w-60 border-r border-jb-border bg-jb-bg/50 p-2 space-y-1 overflow-y-auto">
            <div className="relative mb-2">
              <Search className="w-3.5 h-3.5 text-jb-textDim absolute left-2 top-2" />
              <input
                value={settingsQuery}
                onChange={(e) => setSettingsQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && settingsHits[0]) { setSelectedSection(settingsHits[0].id); setSettingsQuery(''); } }}
                placeholder="Search settings"
                className="w-full bg-jb-bg border border-jb-border rounded pl-7 pr-2 py-1.5 text-[12px] text-white outline-none focus:border-jb-blue"
              />
            </div>
            <div className={settingsQuery.trim() ? 'hidden' : 'contents'}>
            <button
              onClick={() => setSelectedSection('editor')}
              className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
                selectedSection === 'editor' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
              }`}
            >
              <Code className="w-4 h-4 text-jb-blue" />
              <span>Editor</span>
            </button>

            <button
              onClick={() => setSelectedSection('interpreters')}
              className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
                selectedSection === 'interpreters' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
              }`}
            >
              <Cpu className="w-4 h-4 text-jb-green" />
              <span>SDKs & Interpreters</span>
            </button>

            <button
              onClick={() => setSelectedSection('git')}
              className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
                selectedSection === 'git' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
              }`}
            >
              <GitBranch className="w-4 h-4 text-jb-amber" />
              <span>Version Control (Git)</span>
            </button>

            <button
              onClick={() => setSelectedSection('lsp')}
              className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
                selectedSection === 'lsp' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
              }`}
            >
              <Server className="w-4 h-4 text-emerald-400" />
              <span>Language Servers (LSP)</span>
            </button>

            <button
              onClick={() => setSelectedSection('appearance')}
              className={`w-full px-3 py-2 rounded flex items-center gap-2.5 text-left text-[12.5px] ${
                selectedSection === 'appearance' ? 'bg-jb-active text-white font-medium' : 'hover:bg-jb-hover text-jb-text'
              }`}
            >
              <Palette className="w-4 h-4 text-jb-purple" />
              <span>Appearance & Theme</span>
            </button>

            {([['keymap', 'Keymap', Keyboard, 'text-jb-blue'], ['profiles', 'Profiles & Persona Packs', Users, 'text-jb-amber']] as const).map(([id, label, Icon, color]) => (
              <button
                key={id}
                onClick={() => setSelectedSection(id)}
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
                    onClick={() => { setSelectedSection(s.id); setSettingsQuery(''); }}
                    className="w-full px-3 py-2 rounded text-left text-[12.5px] hover:bg-jb-hover text-jb-text"
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* RIGHT SETTINGS PANEL */}
          <div className="flex-1 p-5 overflow-y-auto space-y-5">
            {selectedSection === 'editor' && (
              <div className="space-y-4">
                <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Editor Font & Layout</h3>
                <FontPicker family={fontFamily} size={String(fontSize)} onFamily={setFontFamily} onSize={setFontSize} />

                <div>
                  <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Tab Size</label>
                  <select
                    value={tabSize}
                    onChange={(e) => setTabSize(e.target.value)}
                    className="bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white outline-none focus:border-jb-blue"
                  >
                    <option value="2">2 spaces</option>
                    <option value="4">4 spaces (default)</option>
                    <option value="8">8 spaces</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Auto Save</label>
                  <select
                    value={autoSave}
                    onChange={(e) => setAutoSave(e.target.value)}
                    className="bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white outline-none focus:border-jb-blue"
                  >
                    <option value="afterDelay">After Delay</option>
                    <option value="onFocusLoss">On Focus Loss</option>
                    <option value="off">Off (Manual save with Ctrl+S)</option>
                  </select>
                </div>

                {autoSave === 'afterDelay' && (
                  <div>
                    <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Auto Save Delay (ms)</label>
                    <input
                      type="number"
                      min={100}
                      max={10000}
                      step={100}
                      value={autoSaveDelay}
                      onChange={(e) => setAutoSaveDelay(e.target.value)}
                      className="w-32 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white outline-none focus:border-jb-blue"
                    />
                  </div>
                )}

                <div className="space-y-2 pt-2 border-t border-jb-border/60">
                  <label className="flex items-center gap-2 cursor-pointer text-jb-text hover:text-white text-[12.5px]">
                    <input
                      type="checkbox"
                      checked={formatOnSave}
                      onChange={(e) => setFormatOnSave(e.target.checked)}
                      className="rounded border-jb-border bg-jb-bg text-jb-blue focus:ring-0"
                    />
                    <span>Format document on save</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-jb-text hover:text-white text-[12.5px]">
                    <input
                      type="checkbox"
                      checked={inlayHints}
                      onChange={(e) => setInlayHints(e.target.checked)}
                      className="rounded border-jb-border bg-jb-bg text-jb-blue focus:ring-0"
                    />
                    <span>Show inlay hints (parameter names, type hints)</span>
                  </label>
                </div>

                <div className="pt-4 border-t border-jb-border/60">
                  <EditorOptionsForm
                    settings={extraSettings}
                    onChange={(k, v) => setExtraSettings((p) => ({ ...p, [k]: v }))}
                  />
                </div>
              </div>
            )}

            {selectedSection === 'interpreters' && (
              <div className="space-y-4">
                <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Language Toolchains</h3>
                <div>
                  <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Python Interpreter</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={pythonPath}
                      placeholder={detected.python ? `Auto: ${detected.python}` : 'Auto-detect (project venv first)'}
                      onChange={(e) => setPythonPath(e.target.value)}
                      className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white font-mono"
                    />
                    <button
                      onClick={async () => {
                        const res = await fetch('/api/fs/pick-file');
                        const data = await res.json();
                        if (data.path) setPythonPath(data.path);
                      }}
                      className="px-3 py-1.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-jb-text"
                      title="Select python.exe"
                    >
                      <Folder className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Java JDK Home</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={javaPath}
                      placeholder={detected.java ? `Auto: ${detected.java}` : 'Auto-detect'}
                      onChange={(e) => setJavaPath(e.target.value)}
                      className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white font-mono"
                    />
                    <button
                      onClick={async () => {
                        let p: string | null = null;
                        if ((window as any).electronAPI?.openDirectory) {
                          p = await (window as any).electronAPI.openDirectory(javaPath || undefined);
                        } else {
                          const res = await fetch('/api/fs/pick-folder');
                          const data = await res.json();
                          if (data.path) p = data.path;
                        }
                        if (p) setJavaPath(p);
                      }}
                      className="px-3 py-1.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-jb-text"
                      title="Select JDK Folder"
                    >
                      <Folder className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {selectedSection === 'git' && (
              <div className="space-y-4">
                <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Git Executable & Settings</h3>
                <div>
                  <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Path to Git Executable</label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={gitPath}
                      placeholder={detected.git ? `Auto: ${detected.git}` : 'Auto-detect'}
                      onChange={(e) => setGitPath(e.target.value)}
                      className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white font-mono"
                    />
                    <button
                      onClick={async () => {
                        const res = await fetch('/api/fs/pick-file');
                        const data = await res.json();
                        if (data.path) setGitPath(data.path);
                      }}
                      className="px-3 py-1.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-jb-text"
                    >
                      <Folder className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>
            )}

            {selectedSection === 'appearance' && <ThemeSettings />}
            {selectedSection === 'keymap' && <KeymapSettings />}
            {selectedSection === 'profiles' && <ProfilesSettings />}

            {selectedSection === 'lsp' && (
              <div className="space-y-4">
                <div className="flex items-center justify-between border-b border-jb-border pb-2">
                  <div>
                    <h3 className="text-[14px] font-semibold text-white">Language Servers (LSP) Engine</h3>
                    <p className="text-[11.5px] text-jb-textDim mt-0.5">
                      Dynamic background language servers provide real library autocompletions, compiler diagnostics, and imports.
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {([['Refresh', false, false], ['Restart', true, false], ['Clean restart', true, true]] as const).map(([label, restart, clean]) => (
                      <button
                        key={label}
                        onClick={() => retryLsp(restart, clean)}
                        disabled={isLoadingLsp}
                        title={clean ? 'Restart and wipe the JDT.LS cache (use when Java stays broken)' : undefined}
                        className="flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] bg-jb-bg hover:bg-jb-hover border border-jb-border rounded text-jb-text hover:text-white transition-colors"
                      >
                        {label === 'Refresh' && <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLsp ? 'animate-spin text-jb-blue' : ''}`} />}
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="border border-jb-border rounded-lg overflow-hidden bg-jb-bg/40">
                  <table className="w-full text-left text-[12px]">
                    <thead className="bg-jb-sidebar border-b border-jb-border text-jb-textDim text-[11px] uppercase font-semibold">
                      <tr>
                        <th className="px-3 py-2">Language</th>
                        <th className="px-3 py-2">Server Engine</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-jb-border/60 font-mono text-[11.5px]">
                      {lspServers.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="px-4 py-6 text-center text-jb-textDim font-sans">
                            {isLoadingLsp ? 'Scanning installed language servers...' : 'No server information available.'}
                          </td>
                        </tr>
                      ) : (
                        lspServers.map((s) => (
                          <tr key={s.language} className="hover:bg-jb-hover/40 transition-colors">
                            <td className="px-3 py-2.5 font-sans font-medium text-white capitalize">{s.language}</td>
                            <td className="px-3 py-2.5 text-jb-text font-sans">{s.serverName}</td>
                            <td className="px-3 py-2.5">
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] ${LSP_STATUS_UI[s.status as keyof typeof LSP_STATUS_UI]?.badge ?? ''}`}>
                                <span className={`w-1.5 h-1.5 rounded-full ${LSP_STATUS_UI[s.status as keyof typeof LSP_STATUS_UI]?.dot ?? ''}`} />
                                {LSP_STATUS_UI[s.status as keyof typeof LSP_STATUS_UI]?.label ?? s.status}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-jb-textDim text-[11px] truncate max-w-[220px]" title={s.path || s.details || ''}>
                              {s.status === 'failed'
                                ? (s.details || 'Server failed')
                                : (s.details || s.path || (s.status === 'not_installed' ? 'Universal regex fallback active' : ''))}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                <div className="flex items-center gap-3 text-[12px]">
                  <label className="text-jb-textDim">Put idle language servers to sleep after</label>
                  <input type="number" min={0} value={lspIdle} onChange={(e) => setLspIdle(e.target.value)}
                    className="w-16 bg-jb-bg border border-jb-border rounded px-2 py-1 text-white outline-none focus:border-jb-blue" />
                  <span className="text-jb-textDim">minutes (0 = never). Java / Rust / C# / C++ wait 6× longer and never sleep while one of their files is open; TypeScript / Python / Go wait 2×. They wake on the next edit or window focus.</span>
                </div>

                <div className="p-3 bg-jb-bg/60 border border-jb-border rounded-lg text-[11.5px] text-jb-textDim space-y-1">
                  <div className="font-semibold text-white">How Language Servers Work:</div>
                  <p>
                    Installed servers run as lightweight background processes and automatically index dependencies from <code className="text-jb-blue">pom.xml</code>, <code className="text-jb-blue">package.json</code>, <code className="text-jb-blue">Cargo.toml</code>, and <code className="text-jb-blue">go.mod</code>.
                  </p>
                  <p>
                    If a server is not installed, JetIDE automatically uses its built-in universal symbol engine so your workflow is never interrupted.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* FOOTER */}
        <div className="h-12 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-end gap-2">
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-jb-bg hover:bg-jb-hover border border-jb-border text-jb-text rounded"
          >
            Cancel
          </button>
          <button
            onClick={handleApply}
            className="px-4 py-1.5 bg-jb-blue hover:bg-blue-600 text-white font-medium rounded"
          >
            Apply & Close
          </button>
        </div>
      </div>
    </div>
  );
};
