import React, { useState } from 'react';
import { useIDE } from '../../context/IDEContext';
import { RunConfig } from '../../types/ide';
import { mergeConfigs, saveConfigs } from '../../utils/runConfigs';
import { Plus, Trash2, Play, Copy, X } from 'lucide-react';
import { isNative, native } from '../../utils/native';
import {
  iconFor,
  migrateLegacyConfig,
  Template,
  TEMPLATES,
  typeKey,
  uid,
} from './runConfig/migrateLegacy';
import { Check, EditorProps, Section } from './runConfig/sharedFields';
import {
  AndroidEditor,
  CompoundEditor,
  DockerEditor,
  GenericEditor,
  GradleEditor,
  JavaEditor,
  MavenEditor,
  NpmEditor,
  PythonEditor,
  ShellEditor,
} from './runConfig/TypeEditors';
import { BeforeLaunchEditor, EnvTable } from './runConfig/EnvAndBeforeLaunch';

export { migrateLegacyConfig };

interface RunConfigModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectConfig: (config: RunConfig) => void;
}

// ----------------------------------------------------------------------------- the dialog
export const RunConfigModal: React.FC<RunConfigModalProps> = ({ isOpen, onClose, onSelectConfig }) => {
  const { workspacePath, executeRun } = useIDE();

  const [configs, setConfigs] = useState<RunConfig[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [addMenuOpen, setAddMenuOpen] = useState(false);

  // Same merged list the toolbar uses (saved + detected), auto-migrating any legacy configurations dynamically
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
      if (alive) {
        const merged = mergeConfigs(workspacePath, detected);
        setConfigs(merged.map((c) => migrateLegacyConfig(c, workspacePath)));
      }
    })();
    return () => { alive = false; };
  }, [isOpen, workspacePath]);

  if (!isOpen) return null;

  const current: RunConfig = configs[selectedIndex] || configs[0] || { name: 'Unnamed', command: '', args: [], cwd: workspacePath };
  const others = configs.filter((_, i) => i !== selectedIndex);
  const dupName = configs.some((c, i) => i !== selectedIndex && c.name === current.name);

  const saveConfigsToStorage = (next: RunConfig[]) => {
    setConfigs(next);
    saveConfigs(workspacePath, next);
  };
  const updateCurrent = (fields: Partial<RunConfig>) => saveConfigsToStorage(configs.map((c, i) => (i === selectedIndex ? { ...c, ...fields } : c)));

  /** Renaming keeps compound members and "Run Another Configuration" tasks pointing at the right configuration. */
  const rename = (newName: string) => {
    const old = current.name;
    saveConfigsToStorage(configs.map((c, i) => {
      if (i === selectedIndex) return { ...c, name: newName };
      const patched: RunConfig = { ...c };
      if (c.compound) patched.compound = c.compound.map((n) => (n === old ? newName : n));
      if (c.beforeLaunch) patched.beforeLaunch = c.beforeLaunch.map((t) => (t.kind === 'config' && t.configName === old ? { ...t, configName: newName } : t));
      return patched;
    }));
  };

  const uniqueName = (base: string) => {
    let n = base, i = 2;
    while (configs.some((c) => c.name === n)) n = `${base} ${i++}`;
    return n;
  };

  const pickDir = async (start?: string): Promise<string | null> => {
    if (isNative) return (await native.openDirectory(start)) || null;
    try { const d = await (await fetch('/api/fs/pick-folder')).json(); return d.path || null; } catch { return null; }
  };
  const pickFile = async (): Promise<string | null> => {
    if (isNative) return (await native.openFile(workspacePath)) || null;
    try { const d = await (await fetch('/api/fs/pick-file')).json(); return d.path || null; } catch { return null; }
  };

  const handleCreateFromTemplate = (t: Template) => {
    const cfg: RunConfig = { name: uniqueName(t.name), command: '', args: [], cwd: workspacePath, beforeLaunch: [], ...t.make() } as RunConfig;
    saveConfigsToStorage([...configs, cfg]);
    setSelectedIndex(configs.length);
    setAddMenuOpen(false);
  };

  const handleDelete = (index: number) => {
    if (configs.length <= 1) return;
    saveConfigsToStorage(configs.filter((_, i) => i !== index));
    setSelectedIndex(Math.max(0, index - 1));
  };

  const handleDuplicate = () => {
    const copy: RunConfig = {
      ...current,
      name: uniqueName(`${current.name} (Copy)`),
      args: [...current.args],
      env: current.env ? { ...current.env } : undefined,
      compound: current.compound ? [...current.compound] : undefined,
      beforeLaunch: current.beforeLaunch?.map((t) => ({ ...t, id: uid() })),
    };
    saveConfigsToStorage([...configs, copy]);
    setSelectedIndex(configs.length);
  };

  const handleRunNow = () => {
    onSelectConfig(current);
    onClose();
    executeRun(current);
  };

  const tk = typeKey(current);
  const ep: EditorProps = { cfg: current, set: updateCurrent, pickDir, pickFile };

  return (
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-[250] select-none text-[12.5px] font-sans"
      onClick={() => setAddMenuOpen(false)}
    >
      <div className="w-[920px] max-w-[96vw] h-[640px] max-h-[94vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl flex flex-col overflow-hidden text-jb-text" onClick={(e) => e.stopPropagation()}>
        <div className="h-10 bg-jb-sidebar border-b border-jb-border px-3.5 flex items-center justify-between shrink-0">
          <span className="font-semibold text-white text-[13.5px]">Run/Debug Configurations</span>
          <button onClick={onClose} className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white transition-colors"><X className="w-4 h-4" /></button>
        </div>

        <div className="flex-1 flex overflow-hidden">
          {/* LEFT: list */}
          <div className="w-64 border-r border-jb-border bg-jb-bg/60 flex flex-col relative shrink-0">
            <div className="h-9 px-2 border-b border-jb-border flex items-center gap-1 bg-jb-sidebar text-jb-textDim">
              <div className="relative">
                <button onClick={() => setAddMenuOpen(!addMenuOpen)} className="p-1 hover:bg-jb-hover hover:text-white rounded text-jb-green" title="Add New Configuration"><Plus className="w-4 h-4" /></button>
                {addMenuOpen && (
                  <div className="absolute top-8 left-0 w-52 bg-jb-panel border border-jb-border rounded-md shadow-2xl py-1 z-50 text-[12px] max-h-72 overflow-y-auto">
                    <div className="px-3 py-1 text-[11px] text-jb-textDim font-semibold uppercase tracking-wider border-b border-jb-border">Add New Configuration</div>
                    {TEMPLATES.map((t) => (
                      <button key={t.id} onClick={() => handleCreateFromTemplate(t)} className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2">{t.icon}<span>{t.name}</span></button>
                    ))}
                  </div>
                )}
              </div>
              <button onClick={() => handleDelete(selectedIndex)} disabled={configs.length <= 1} className="p-1 hover:bg-jb-hover hover:text-jb-red disabled:opacity-30 rounded" title="Remove Configuration"><Trash2 className="w-3.5 h-3.5" /></button>
              <button onClick={handleDuplicate} className="p-1 hover:bg-jb-hover hover:text-white rounded" title="Copy Configuration"><Copy className="w-3.5 h-3.5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
              {configs.map((c, i) => (
                <div
                  key={i}
                  onClick={() => setSelectedIndex(i)}
                  className={`px-2.5 py-1.5 rounded cursor-pointer flex items-center gap-2 text-[12px] ${i === selectedIndex ? 'bg-[#2E436E] text-white font-medium border border-[#3574F0]' : 'hover:bg-jb-hover text-jb-text'}`}
                >
                  {iconFor(c)}
                  <span className="truncate">{c.name}</span>
                  {c.shared && <span className="ml-auto shrink-0 rounded bg-jb-blue/20 px-1.5 text-[9.5px] text-jb-blue" title="Stored in .jetide/runConfigurations.json">shared</span>}
                  {c.compound && !c.shared && <span className="ml-auto shrink-0 rounded bg-jb-amber/20 px-1.5 text-[10px] text-jb-amber">compound</span>}
                </div>
              ))}
            </div>
          </div>

          {/* RIGHT: editors */}
          <div className="flex-1 p-5 overflow-y-auto space-y-4 bg-jb-panel">
            <div className="flex items-center gap-3">
              <div className="flex-1 flex items-center gap-2">
                <label className="text-jb-textMuted w-14 text-right shrink-0">Name:</label>
                <input type="text" value={current.name} onChange={(e) => rename(e.target.value)} className="flex-1 bg-jb-bg border border-jb-border rounded px-2.5 py-1 text-white outline-none focus:border-jb-blue" />
              </div>
              <Check
                label="Store as project file" checked={current.shared === true} onChange={(v) => updateCurrent({ shared: v })}
                title="On: saved in .jetide/runConfigurations.json (commit it to share with the team). Off: private to this browser."
              />
            </div>
            {current.shared && ((current.env && Object.keys(current.env).length > 0) || (current.envVars && current.envVars.trim())) && (
              <div className="flex items-start gap-2 p-2 bg-amber-500/10 border border-amber-500/30 rounded text-[11.5px] text-amber-300">
                <span className="font-bold text-amber-400">⚠ Warning:</span>
                <span>This configuration is saved as a shared project file (.jetide/runConfigurations.json). Be careful not to commit sensitive environment variables or secrets to version control.</span>
              </div>
            )}
            {dupName && <div className="text-[11.5px] text-amber-400 pl-16">Another configuration has this name: compound / before-launch references use names, keep them unique.</div>}

            <Section title={tk === 'compound' ? 'Run these configurations' : 'Build and run'}>
              {tk === 'compound' && <CompoundEditor cfg={current} set={updateCurrent} others={others} />}
              {tk === 'maven' && <MavenEditor {...ep} />}
              {tk === 'gradle' && <GradleEditor {...ep} />}
              {tk === 'npm' && <NpmEditor {...ep} ws={workspacePath} />}
              {tk === 'docker' && <DockerEditor {...ep} />}
              {tk === 'shell' && <ShellEditor {...ep} />}
              {tk === 'java' && <JavaEditor {...ep} ws={workspacePath} />}
              {tk === 'python' && <PythonEditor {...ep} />}
              {tk === 'android' && <AndroidEditor {...ep} ws={workspacePath} />}
              {tk === 'generic' && <GenericEditor key={selectedIndex} {...ep} argsKey={selectedIndex} update={updateCurrent} />}
            </Section>

            {tk !== 'compound' && (
              <Section title="Environment variables" hint="expanded: ${workspaceFolder}, ${env:NAME}">
                <EnvTable key={selectedIndex} env={current.env ?? {}} legacy={current.envVars} onChange={(env) => updateCurrent({ env, envVars: '' })} />
              </Section>
            )}

            <Section title="Before launch" hint="runs in order; the console shows a banner for each step">
              <BeforeLaunchEditor tasks={current.beforeLaunch ?? []} others={others.map((c) => c.name)} onChange={(beforeLaunch) => updateCurrent({ beforeLaunch })} />
            </Section>

            <Section title="Options">
              <div className="space-y-1.5">
                <div className="flex items-center gap-3">
                  <Check
                    label="Single instance only" checked={!!current.singleInstance}
                    onChange={(v) => updateCurrent({ singleInstance: v ? 'restart' : undefined })}
                  />
                  {current.singleInstance && (
                    <select value={current.singleInstance} onChange={(e) => updateCurrent({ singleInstance: e.target.value as 'restart' | 'abort' })} className="bg-jb-bg border border-jb-border rounded px-2 py-0.5 text-white outline-none text-[12px]">
                      <option value="restart">If already running: restart it</option>
                      <option value="abort">If already running: do not start</option>
                    </select>
                  )}
                </div>
                <Check
                  label="Allow parallel run" checked={!!current.allowParallel} onChange={(v) => updateCurrent({ allowParallel: v })}
                  title="Do not stop the other running configurations when this one starts (the console keeps all output)"
                />
              </div>
            </Section>
          </div>
        </div>

        <div className="h-12 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-between shrink-0">
          <button onClick={handleRunNow} className="px-4 py-1.5 bg-[#3574F0] hover:bg-blue-600 text-white font-medium rounded flex items-center gap-2 text-[12.5px] transition-colors">
            <Play className="w-3.5 h-3.5 fill-white" /><span>Run</span>
          </button>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="px-3.5 py-1.5 bg-jb-bg hover:bg-jb-hover border border-jb-border text-jb-text rounded text-[12px]">Cancel</button>
            <button onClick={() => { onSelectConfig(current); onClose(); }} className="px-4 py-1.5 bg-[#2E436E] hover:bg-[#385285] text-white font-medium border border-[#3574F0] rounded text-[12px]">Apply</button>
          </div>
        </div>
      </div>
    </div>
  );
};
