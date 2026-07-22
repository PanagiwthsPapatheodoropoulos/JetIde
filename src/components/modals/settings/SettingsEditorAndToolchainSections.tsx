import React from 'react';
import { Folder } from 'lucide-react';
import { FontPicker } from '../FontPicker';
import { EditorOptionsForm } from '../EditorOptionsForm';
import { isNative, native } from '../../../utils/native';

interface SettingsEditorSectionProps {
  fontFamily: string;
  onFontFamilyChange: (v: string) => void;
  fontSize: string;
  onFontSizeChange: (v: string) => void;
  tabSize: string;
  onTabSizeChange: (v: string) => void;
  autoSave: string;
  onAutoSaveChange: (v: string) => void;
  autoSaveDelay: string;
  onAutoSaveDelayChange: (v: string) => void;
  formatOnSave: boolean;
  onFormatOnSaveChange: (v: boolean) => void;
  inlayHints: string;
  onInlayHintsChange: (v: string) => void;
  extraSettings: Record<string, any>;
  onExtraSettingChange: (k: string, v: any) => void;
}

export const SettingsEditorSection: React.FC<SettingsEditorSectionProps> = ({
  fontFamily,
  onFontFamilyChange,
  fontSize,
  onFontSizeChange,
  tabSize,
  onTabSizeChange,
  autoSave,
  onAutoSaveChange,
  autoSaveDelay,
  onAutoSaveDelayChange,
  formatOnSave,
  onFormatOnSaveChange,
  inlayHints,
  onInlayHintsChange,
  extraSettings,
  onExtraSettingChange,
}) => (
  <div className="space-y-4">
    <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Editor Font & Layout</h3>
    <FontPicker family={fontFamily} size={String(fontSize)} onFamily={onFontFamilyChange} onSize={onFontSizeChange} />

    <div>
      <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Tab Size</label>
      <select
        value={tabSize}
        onChange={(e) => onTabSizeChange(e.target.value)}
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
        onChange={(e) => onAutoSaveChange(e.target.value)}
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
          onChange={(e) => onAutoSaveDelayChange(e.target.value)}
          className="w-32 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white outline-none focus:border-jb-blue"
        />
      </div>
    )}

    <div className="space-y-2 pt-2 border-t border-jb-border/60">
      <label className="flex items-center gap-2 cursor-pointer text-jb-text hover:text-white text-[12.5px]">
        <input
          type="checkbox"
          checked={formatOnSave}
          onChange={(e) => onFormatOnSaveChange(e.target.checked)}
          className="rounded border-jb-border bg-jb-bg text-jb-blue focus:ring-0"
        />
        <span>Format document on save</span>
      </label>
      <div className="flex items-center justify-between text-[12.5px] text-jb-text pt-1">
        <span>Inlay Hints</span>
        <select
          value={inlayHints}
          onChange={(e) => onInlayHintsChange(e.target.value)}
          className="bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-[12px] text-white focus:outline-none focus:border-jb-blue"
        >
          <option value="offUnlessPressed">Hold Alt (On demand)</option>
          <option value="off">Off (Disabled)</option>
          <option value="on">On (Always visible)</option>
        </select>
      </div>
    </div>

    <div className="pt-4 border-t border-jb-border/60">
      <EditorOptionsForm settings={extraSettings} onChange={onExtraSettingChange} />
    </div>
  </div>
);

interface SettingsInterpretersSectionProps {
  pythonPath: string;
  onPythonPathChange: (v: string) => void;
  javaPath: string;
  onJavaPathChange: (v: string) => void;
  detectedPython: string;
  detectedJava: string;
}

export const SettingsInterpretersSection: React.FC<SettingsInterpretersSectionProps> = ({
  pythonPath,
  onPythonPathChange,
  javaPath,
  onJavaPathChange,
  detectedPython,
  detectedJava,
}) => (
  <div className="space-y-4">
    <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Language Toolchains</h3>
    <div>
      <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Python Interpreter</label>
      <div className="flex gap-2">
        <input
          type="text"
          value={pythonPath}
          placeholder={detectedPython ? `Auto: ${detectedPython}` : 'Auto-detect (project venv first)'}
          onChange={(e) => onPythonPathChange(e.target.value)}
          className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white font-mono"
        />
        <button
          onClick={async () => {
            const res = await fetch('/api/fs/pick-file');
            const data = await res.json();
            if (data.path) onPythonPathChange(data.path);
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
          placeholder={detectedJava ? `Auto: ${detectedJava}` : 'Auto-detect'}
          onChange={(e) => onJavaPathChange(e.target.value)}
          className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white font-mono"
        />
        <button
          onClick={async () => {
            let p: string | null = null;
            if (isNative) {
              p = await native.openDirectory(javaPath || undefined);
            } else {
              const res = await fetch('/api/fs/pick-folder');
              const data = await res.json();
              if (data.path) p = data.path;
            }
            if (p) onJavaPathChange(p);
          }}
          className="px-3 py-1.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-jb-text"
          title="Select JDK Folder"
        >
          <Folder className="w-4 h-4" />
        </button>
      </div>
    </div>
  </div>
);

interface SettingsGitSectionProps {
  gitPath: string;
  onGitPathChange: (v: string) => void;
  detectedGit: string;
}

export const SettingsGitSection: React.FC<SettingsGitSectionProps> = ({
  gitPath,
  onGitPathChange,
  detectedGit,
}) => (
  <div className="space-y-4">
    <h3 className="text-[14px] font-semibold text-white border-b border-jb-border pb-2">Git Executable & Settings</h3>
    <div>
      <label className="block text-[11px] text-jb-textDim uppercase font-semibold mb-1">Path to Git Executable</label>
      <div className="flex gap-2">
        <input
          type="text"
          value={gitPath}
          placeholder={detectedGit ? `Auto: ${detectedGit}` : 'Auto-detect'}
          onChange={(e) => onGitPathChange(e.target.value)}
          className="flex-1 bg-jb-bg border border-jb-border rounded px-3 py-1.5 text-white font-mono"
        />
        <button
          onClick={async () => {
            const res = await fetch('/api/fs/pick-file');
            const data = await res.json();
            if (data.path) onGitPathChange(data.path);
          }}
          className="px-3 py-1.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-jb-text"
        >
          <Folder className="w-4 h-4" />
        </button>
      </div>
    </div>
  </div>
);
