import React, { useState } from 'react';
import { useIDE } from '../../context/IDEContext';
import { RunConfig } from '../../types/ide';
import { mergeConfigs, saveConfigs } from '../../utils/runConfigs';
import {
  Plus,
  Trash2,
  Play,
  Copy,
  X,
  Folder,
  ChevronDown,
  Check,
  Code2,
  Terminal,
  FileCode,
  Box,
  Layers,
  Settings,
} from 'lucide-react';
import {
  JavaClassIcon,
  MavenIcon,
  DockerIcon,
  PythonFileIcon,
} from '../icons/FileIcons';

interface RunConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectConfig: (config: RunConfig) => void;
}

interface ConfigurationTemplate {
  id: string;
  name: string;
  category: string;
  defaultCommand: string;
  defaultArgs: string[];
  icon: React.ReactNode;
}

const IS_WIN = typeof navigator !== 'undefined' && /Win/i.test(navigator.userAgent);
const CONFIG_TEMPLATES: ConfigurationTemplate[] = [
  { id: 'compound', name: 'Compound', category: 'Group', defaultCommand: '', defaultArgs: [], icon: <Layers className="w-3.5 h-3.5 text-jb-amber" /> },
  { id: 'application', name: 'Application', category: 'Java', defaultCommand: 'java', defaultArgs: ['-jar'], icon: <JavaClassIcon className="w-3.5 h-3.5" /> },
  { id: 'docker', name: 'Docker', category: 'Containers', defaultCommand: 'docker', defaultArgs: ['run'], icon: <DockerIcon className="w-3.5 h-3.5" /> },
  { id: 'gradle', name: 'Gradle', category: 'Build', defaultCommand: 'gradle', defaultArgs: ['bootRun'], icon: <Box className="w-3.5 h-3.5 text-jb-green" /> },
  { id: 'jar', name: 'JAR Application', category: 'Java', defaultCommand: 'java', defaultArgs: ['-jar'], icon: <JavaClassIcon className="w-3.5 h-3.5" /> },
  { id: 'junit', name: 'JUnit', category: 'Test', defaultCommand: 'mvn', defaultArgs: ['test'], icon: <Code2 className="w-3.5 h-3.5 text-jb-red" /> },
  { id: 'maven', name: 'Maven', category: 'Build', defaultCommand: 'mvn', defaultArgs: ['spring-boot:run'], icon: <MavenIcon className="w-3.5 h-3.5" /> },
  { id: 'shell', name: 'Shell Script', category: 'Script', defaultCommand: IS_WIN ? 'powershell.exe' : 'bash', defaultArgs: IS_WIN ? ['-File'] : [], icon: <Terminal className="w-3.5 h-3.5 text-jb-text" /> },
  { id: 'python', name: 'Python', category: 'Script', defaultCommand: IS_WIN ? 'python' : 'python3', defaultArgs: ['main.py'], icon: <PythonFileIcon className="w-3.5 h-3.5" /> },
  { id: 'npm', name: 'npm', category: 'JavaScript', defaultCommand: 'npm', defaultArgs: ['run', 'dev'], icon: <FileCode className="w-3.5 h-3.5 text-jb-red" /> },
];

export const RunConfigModal: React.FC<RunConfigModalProps> = ({ isOpen, onClose, onSelectConfig }) => {
  const { workspacePath, executeRun } = useIDE();

  const [configs, setConfigs] = useState<RunConfig[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [addMenuOpen, setAddMenuOpen] = useState(false);

  // Same merged list the toolbar uses (saved + detected)
  React.useEffect(() => {
    if (!isOpen || !workspacePath) return;
    let alive = true;
    (async () => {
      let detected: RunConfig[] = [];
      try {
        const res = await fetch(`/api/run/configs?path=${encodeURIComponent(workspacePath)}`);
        const data = await res.json();
        if (data.success && Array.isArray(data.configs)) detected = data.configs;
      } catch {}
      if (alive) setConfigs(mergeConfigs(workspacePath, detected));
    })();
    return () => { alive = false; };
  }, [isOpen, workspacePath]);

  if (!isOpen) return null;

  const current: RunConfig = configs[selectedIndex] || configs[0] || {
    name: 'Unnamed', command: '', args: [], cwd: workspacePath,
  };

  const saveConfigsToStorage = (newConfigs: RunConfig[]) => {
    setConfigs(newConfigs);
    saveConfigs(workspacePath, newConfigs);
  };

  const updateCurrent = (fields: Partial<RunConfig>) => {
    const updated = configs.map((c, i) => (i === selectedIndex ? { ...c, ...fields } : c));
    saveConfigsToStorage(updated);
  };

  const handleCreateFromTemplate = (template: ConfigurationTemplate) => {
    const newCfg: RunConfig = {
      ...(template.id === 'compound' ? { compound: [] as string[] } : {}),
      name: `${template.name} (${configs.length + 1})`,
      command: template.defaultCommand,
      args: [...template.defaultArgs],
      cwd: workspacePath,
    };
    const updated = [...configs, newCfg];
    saveConfigsToStorage(updated);
    setSelectedIndex(configs.length);
    setAddMenuOpen(false);
  };

  const handleDelete = (index: number) => {
    if (configs.length <= 1) return;
    const updated = configs.filter((_, i) => i !== index);
    saveConfigsToStorage(updated);
    setSelectedIndex(Math.max(0, index - 1));
  };

  const handleDuplicate = () => {
    const copy: RunConfig = {
      ...current,
      name: `${current.name} (Copy)`,
      args: [...current.args],
    };
    const updated = [...configs, copy];
    saveConfigsToStorage(updated);
    setSelectedIndex(configs.length);
  };

  const handleRunNow = () => {
    onSelectConfig(current);
    onClose();
    executeRun(current);
  };

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[250] select-none text-[12.5px] font-sans"
      onClick={() => setAddMenuOpen(false)}
    >
      <div
        className="w-[840px] h-[580px] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden text-jb-text"
        onClick={(e) => e.stopPropagation()}
      >
        {/* HEADER */}
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-3.5 flex items-center justify-between">
          <span className="font-semibold text-white text-[13.5px]">Run/Debug Configurations</span>
          <button
            onClick={onClose}
            className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* BODY */}
        <div className="flex-1 flex overflow-hidden">
          {/* LEFT CONFIGURATIONS LIST (matching Image 2) */}
          <div className="w-64 border-r border-jb-border bg-jb-bg/60 flex flex-col relative">
            {/* Top Toolbar: +, -, Copy */}
            <div className="h-9 px-2 border-b border-jb-border flex items-center gap-1 bg-jb-sidebar text-jb-textDim">
              <div className="relative">
                <button
                  onClick={() => setAddMenuOpen(!addMenuOpen)}
                  className="p-1 hover:bg-jb-hover hover:text-white rounded text-jb-green"
                  title="Add New Configuration"
                >
                  <Plus className="w-4 h-4" />
                </button>

                {/* Add New Configuration Menu (Screenshot 2) */}
                {addMenuOpen && (
                  <div className="absolute top-8 left-0 w-52 bg-jb-panel border border-jb-border rounded-md shadow-2xl py-1 z-50 text-[12px] max-h-72 overflow-y-auto font-sans">
                    <div className="px-3 py-1 text-[11px] text-jb-textDim font-semibold uppercase tracking-wider border-b border-jb-border">
                      Add New Configuration
                    </div>
                    {CONFIG_TEMPLATES.map((tmpl) => (
                      <button
                        key={tmpl.id}
                        onClick={() => handleCreateFromTemplate(tmpl)}
                        className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
                      >
                        {tmpl.icon}
                        <span>{tmpl.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                onClick={() => handleDelete(selectedIndex)}
                disabled={configs.length <= 1}
                className="p-1 hover:bg-jb-hover hover:text-jb-red disabled:opacity-30 rounded"
                title="Remove Configuration"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>

              <button
                onClick={handleDuplicate}
                className="p-1 hover:bg-jb-hover hover:text-white rounded"
                title="Copy Configuration"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* List of Configs */}
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {configs.map((c, i) => (
                <div
                  key={i}
                  onClick={() => setSelectedIndex(i)}
                  className={`px-2.5 py-1.5 rounded cursor-pointer flex items-center gap-2 text-[12px] ${
                    i === selectedIndex
                      ? 'bg-[#2E436E] text-white font-medium border border-[#3574F0]'
                      : 'hover:bg-jb-hover text-jb-text'
                  }`}
                >
                  <JavaClassIcon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{c.name}</span>
                  {c.compound && <span className="ml-auto shrink-0 rounded bg-jb-amber/20 px-1.5 text-[10px] text-jb-amber">compound</span>}
                </div>
              ))}
            </div>
          </div>

          {/* RIGHT CONFIGURATION DETAILS (Exact replica of Image 2) */}
          <div className="flex-1 p-5 overflow-y-auto space-y-5 bg-jb-panel text-[12.5px]">
            {/* Top row: Name */}
            <div className="flex items-center gap-4">
              <div className="flex-1 flex items-center gap-2">
                <label className="text-jb-textMuted w-16 text-right shrink-0">Name:</label>
                <input
                  type="text"
                  value={current.name}
                  onChange={(e) => updateCurrent({ name: e.target.value })}
                  className="flex-1 bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-white outline-none focus:border-jb-blue"
                />
              </div>
            </div>

            {/* Compound: pick the configurations that start together */}
            {current.compound && (
              <div className="space-y-3 pt-1 border-t border-jb-border/60">
                <div className="text-white font-semibold text-[13px]">Run these configurations together</div>
                <p className="text-[11.5px] text-jb-textDim">Run starts every ticked configuration in parallel; Stop ends all of them. Keep configuration names unique.</p>
                <div className="border border-jb-border rounded divide-y divide-jb-border/50 max-h-64 overflow-y-auto">
                  {configs.filter((c, i) => i !== selectedIndex && !c.compound).map((c) => {
                    const on = current.compound!.includes(c.name);
                    return (
                      <label key={c.name} className="flex items-center gap-2 px-3 py-1.5 cursor-pointer hover:bg-jb-hover">
                        <input type="checkbox" className="accent-jb-blue" checked={on}
                          onChange={() => updateCurrent({ compound: on ? current.compound!.filter((n) => n !== c.name) : [...current.compound!, c.name] })} />
                        <span className="truncate flex-1">{c.name}</span>
                        <span className="text-[10.5px] text-jb-textDim font-mono truncate max-w-[200px]">{c.command} {c.args.join(' ')}</span>
                      </label>
                    );
                  })}
                  {configs.filter((c, i) => i !== selectedIndex && !c.compound).length === 0 && <div className="p-3 text-jb-textDim">Add other configurations first (+).</div>}
                </div>
              </div>
            )}

            {/* Section: Build and run */}
            <div className={`space-y-3 pt-1 border-t border-jb-border/60 ${current.compound ? 'hidden' : ''}`}>
              <div className="flex items-center justify-between">
                <span className="text-white font-semibold text-[13px]">Build and run</span>
              </div>

              {current.command === 'java' && (
                <div className="flex items-center gap-2">
                  <label className="text-jb-textMuted w-16 text-right shrink-0">Main class:</label>
                  <input
                    type="text"
                    value={current.mainClass ?? ''}
                    onChange={(e) => updateCurrent({ mainClass: e.target.value })}
                    placeholder="e.g. com.example.Application"
                    className="flex-1 bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-white font-mono outline-none focus:border-jb-blue"
                  />
                </div>
              )}
              <div className="flex items-center gap-2">
                <label className="text-jb-textMuted w-16 text-right shrink-0">Arguments:</label>
                <input
                  type="text"
                  value={current.programArgs ?? ''}
                  onChange={(e) => updateCurrent({ programArgs: e.target.value })}
                  placeholder="Program arguments"
                  className="flex-1 bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-white outline-none focus:border-jb-blue font-mono text-[12px]"
                />
              </div>

              {/* Working directory */}
              <div className="flex items-center gap-2">
                <label className="text-jb-textMuted w-16 text-right shrink-0">Working dir:</label>
                <div className="flex-1 flex gap-1.5">
                  <input
                    type="text"
                    value={current.cwd}
                    onChange={(e) => updateCurrent({ cwd: e.target.value })}
                    className="flex-1 bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-white outline-none focus:border-jb-blue font-mono text-[12px]"
                  />
                  <button
                    onClick={async () => {
                      let p: string | null = null;
                      if ((window as any).electronAPI?.openDirectory) {
                        p = await (window as any).electronAPI.openDirectory(current.cwd || undefined);
                      } else {
                        const res = await fetch('/api/fs/pick-folder');
                        const data = await res.json();
                        if (data.path) p = data.path;
                      }
                      if (p) updateCurrent({ cwd: p });
                    }}
                    className="px-2.5 py-1 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded text-jb-text"
                    title="Browse Working Directory"
                  >
                    <Folder className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <label className="text-jb-textMuted w-16 text-right shrink-0">Env vars:</label>
                <input
                  type="text"
                  value={current.envVars ?? ''}
                  onChange={(e) => updateCurrent({ envVars: e.target.value })}
                  placeholder="VAR=value; VAR1=value1"
                  className="flex-1 bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-white outline-none focus:border-jb-blue font-mono text-[11.5px]"
                />
              </div>
            </div>
          </div>
        </div>

        {/* FOOTER */}
        <div className="h-12 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-between">
          <button
            onClick={handleRunNow}
            className="px-4 py-1.5 bg-[#3574F0] hover:bg-blue-600 text-white font-medium rounded flex items-center gap-2 text-[12.5px] transition-colors"
          >
            <Play className="w-3.5 h-3.5 fill-white" />
            <span>Run</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-3.5 py-1.5 bg-jb-bg hover:bg-jb-hover border border-jb-border text-jb-text rounded text-[12px]"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                onSelectConfig(current);
                onClose();
              }}
              className="px-4 py-1.5 bg-[#2E436E] hover:bg-[#385285] text-white font-medium border border-[#3574F0] rounded text-[12px]"
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};