import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { useIDE } from '../../context/IDEContext';
import { Settings, X } from 'lucide-react';
import { ThemeSettings } from './ThemeSettings';
import { KeymapSettings } from './KeymapSettings';
import { ProfilesSettings } from './ProfilesSettings';
import { readStoredSettings } from '../../utils/editorSettings';
import { TerminalProfilesSettings } from './TerminalProfilesSettings';
import { SettingsSidebar, type SectionId } from './settings/SettingsSidebar';
import { SettingsLspSection } from './settings/SettingsLspSection';
import {
  SettingsEditorSection,
  SettingsGitSection,
  SettingsInterpretersSection,
} from './settings/SettingsEditorAndToolchainSections';

export type { SectionId };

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
  const [inlayHints, setInlayHints] = useState<string>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('jetide_settings') || '{}').inlayHints;
      if (v === false || v === 'off') return 'off';
      if (v === true || v === 'on') return 'on';
      return 'offUnlessPressed';
    } catch { return 'offUnlessPressed'; }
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
        if (parsed.inlayHints !== undefined) {
          const v = parsed.inlayHints;
          setInlayHints(v === false || v === 'off' ? 'off' : v === true || v === 'on' ? 'on' : 'offUnlessPressed');
        }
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
      // IDEContext listens to this event and pushes the COMPLETE settings object (incl. mavenHome / cmakePath /
      // cCompilerPath / formatters / terminalProfiles). A second partial POST here used to wipe those on the backend.
      window.dispatchEvent(new CustomEvent('jetide:settings-changed'));
    } catch {}
    onClose();
  };

  if (!isOpen) return null;

  return createPortal(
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
          <SettingsSidebar
            selectedSection={selectedSection}
            onSelectSection={setSelectedSection}
            settingsQuery={settingsQuery}
            onSettingsQueryChange={setSettingsQuery}
          />

          {/* RIGHT SETTINGS PANEL */}
          <div className="flex-1 p-5 overflow-y-auto space-y-5">
            {selectedSection === 'editor' && (
              <SettingsEditorSection
                fontFamily={fontFamily}
                onFontFamilyChange={setFontFamily}
                fontSize={String(fontSize)}
                onFontSizeChange={setFontSize}
                tabSize={tabSize}
                onTabSizeChange={setTabSize}
                autoSave={autoSave}
                onAutoSaveChange={setAutoSave}
                autoSaveDelay={autoSaveDelay}
                onAutoSaveDelayChange={setAutoSaveDelay}
                formatOnSave={formatOnSave}
                onFormatOnSaveChange={setFormatOnSave}
                inlayHints={inlayHints}
                onInlayHintsChange={setInlayHints}
                extraSettings={extraSettings}
                onExtraSettingChange={(k, v) => setExtraSettings((p) => ({ ...p, [k]: v }))}
              />
            )}

            {selectedSection === 'interpreters' && (
              <SettingsInterpretersSection
                pythonPath={pythonPath}
                onPythonPathChange={setPythonPath}
                javaPath={javaPath}
                onJavaPathChange={setJavaPath}
                detectedPython={detected.python}
                detectedJava={detected.java}
              />
            )}

            {selectedSection === 'git' && (
              <SettingsGitSection
                gitPath={gitPath}
                onGitPathChange={setGitPath}
                detectedGit={detected.git}
              />
            )}

            {selectedSection === 'terminal' && (
              <TerminalProfilesSettings settings={extraSettings} onChange={(k, v) => setExtraSettings((p) => ({ ...p, [k]: v }))} />
            )}
            {selectedSection === 'appearance' && <ThemeSettings />}
            {selectedSection === 'keymap' && <KeymapSettings />}
            {selectedSection === 'profiles' && <ProfilesSettings />}

            {selectedSection === 'lsp' && (
              <SettingsLspSection
                lspServers={lspServers}
                isLoadingLsp={isLoadingLsp}
                onRetryLsp={retryLsp}
                lspIdle={lspIdle}
                onLspIdleChange={setLspIdle}
              />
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
    </div>,
    document.body
  );
};
