import React, { useState, useEffect, useMemo } from 'react';
import { useIDE } from '../../context/IDEContext';
import { SpringInitializrForm, SpringOptions } from './SpringInitializrForm';
import { FolderPlus, Folder, X, Sparkles, ArrowRight } from 'lucide-react';
import {
  TemplateItem,
  TemplateOption,
  TemplateOptionChoice,
  TemplateOptionsForm,
} from './newProject/TemplateOptionsForm';

export type { TemplateOptionChoice, TemplateOption };

interface NewProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTemplateId?: string;
}

export const NewProjectModal: React.FC<NewProjectModalProps> = ({
  isOpen,
  onClose,
  initialTemplateId,
}) => {
  const { setWorkspacePath, openFile, pickFolder, workspacePath } = useIDE();

  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>('cpp-cmake');
  const [category, setCategory] = useState<string>('All');
  const [projectName, setProjectName] = useState('my-app');
  const [parentDir, setParentDir] = useState('');
  const [initGit, setInitGit] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [spring, setSpring] = useState<SpringOptions | null>(null);
  const [templateOptions, setTemplateOptions] = useState<Record<string, any>>({});

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    fetch('/api/project/templates')
      .then((r) => r.json())
      .then((d) => {
        if (d.success && Array.isArray(d.templates)) {
          setTemplates(d.templates);
          if (initialTemplateId && d.templates.some((t: any) => t.id === initialTemplateId)) {
            setSelectedId(initialTemplateId);
          } else if (d.templates.length > 0 && !d.templates.some((t: any) => t.id === selectedId)) {
            setSelectedId(d.templates[0].id);
          }
        }
      })
      .catch(() => {});

    // Default location to Desktop or current workspace's parent
    if (!parentDir) {
      if (workspacePath) {
        const parent = workspacePath.replace(/[\\/][^\\/]+$/, '');
        setParentDir(parent || workspacePath);
      } else {
        // the real Desktop of whoever runs the backend (no hardcoded user / OS)
        fetch('/api/env/detect').then((r) => r.json()).then((d) => {
          if (d?.success && d.env?.desktop) setParentDir((cur) => cur || d.env.desktop);
        }).catch(() => {});
      }
    }
  }, [isOpen, initialTemplateId, workspacePath]);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    templates.forEach((t) => set.add(t.category));
    return Array.from(set);
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    if (category === 'All') return templates;
    return templates.filter((t) => t.category === category);
  }, [templates, category]);

  const selectedTemplate = useMemo(() => {
    return templates.find((t) => t.id === selectedId) || templates[0];
  }, [templates, selectedId]);

  useEffect(() => {
    if (!selectedTemplate?.optionsSchema) {
      setTemplateOptions({});
      return;
    }
    const init: Record<string, any> = {};
    for (const opt of selectedTemplate.optionsSchema) {
      init[opt.id] = opt.default;
    }
    setTemplateOptions(init);
  }, [selectedTemplate?.id, templates]);

  const isSpring = selectedTemplate?.remote === 'spring-initializr';
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  const pathSep = parentDir.includes('\\') ? '\\' : '/';

  const handleBrowse = async () => {
    try {
      const chosen = await pickFolder();
      if (chosen) setParentDir(chosen);
    } catch {}
  };

  const handleCreate = async () => {
    if (!selectedTemplate) return;
    const name = projectName.trim();
    if (!name) {
      setError('Project name is required.');
      return;
    }
    if (/^\.+$/.test(name)) {
      setError('Project name cannot be "." or "..".');
      return;
    }
    const resolvedOptions = Object.fromEntries(
      Object.entries(templateOptions).map(([k, v]) => [k, typeof v === 'string' ? v.split('${projectName}').join(name) : v])
    );
    if (!parentDir.trim()) {
      setError('Target folder is required.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      if (isSpring && !spring) throw new Error('Spring Initializr options are still loading.');
      const res = await fetch(isSpring ? '/api/project/spring/create' : '/api/project/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(isSpring
          ? { projectName: name, parentDir: parentDir.trim(), initGit, options: spring }
          : { templateId: selectedTemplate.id, projectName: name, parentDir: parentDir.trim(), initGit, options: resolvedOptions }),
      });

      const data = await res.json();
      if (data.success && data.projectPath) {
        onClose();
        // Switch workspace and open entry file
        await setWorkspacePath(data.projectPath);
        if (data.entryFile) {
          const fileName = data.entryFile.split(/[\\/]/).pop() || 'main';
          setTimeout(() => {
            void openFile(data.entryFile, fileName);
          }, 400);
        }
      } else {
        setError(data.error || 'Failed to create project.');
      }
    } catch (e: any) {
      setError(e?.message || 'Network error occurred while creating project.');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 bg-black/75 backdrop-blur-[2px] flex items-center justify-center z-[250] select-none font-sans p-4"
      onClick={() => { if (!loading) onClose(); }}
    >
      <div
        className="w-[980px] max-w-[96vw] max-h-[90vh] bg-jb-panel border border-jb-border rounded-xl shadow-2xl flex flex-col overflow-hidden animate-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-3.5 border-b border-jb-border/80 bg-jb-sidebar/60">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-jb-blue/20 border border-jb-blue/40 flex items-center justify-center text-jb-blue">
              <FolderPlus className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-white font-semibold text-[15px] leading-tight flex items-center gap-2">
                New Project Wizard
                <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-jb-blue/15 text-jb-blue border border-jb-blue/30 font-medium">
                  All Languages & Frameworks
                </span>
              </h2>
              <p className="text-jb-textDim text-[11.5px] mt-0.5">
                Generate production-ready projects with preconfigured build systems, toolchains, and LSP configurations.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-jb-textDim hover:text-white p-1 rounded-md hover:bg-jb-hover/80 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex flex-1 min-h-[460px] max-h-[620px] overflow-hidden">
          {/* Categories Sidebar */}
          <div className="w-[170px] border-r border-jb-border/70 bg-jb-bg/40 p-2.5 flex flex-col gap-1 overflow-y-auto shrink-0">
            <div className="text-[10px] font-mono uppercase tracking-wider text-jb-textDim px-2.5 py-1 font-semibold">
              Ecosystem
            </div>
            {categories.map((cat) => {
              const isSel = category === cat;
              return (
                <button
                  key={cat}
                  onClick={() => {
                    setCategory(cat);
                    const first = templates.find((t) => cat === 'All' || t.category === cat);
                    if (first && !(cat === 'All' || selectedTemplate?.category === cat)) setSelectedId(first.id);
                  }}
                  className={`w-full text-left px-3 py-2 rounded-md text-[12px] font-medium transition-colors flex items-center justify-between ${
                    isSel
                      ? 'bg-jb-blue/20 text-white font-semibold border border-jb-blue/40 shadow-sm'
                      : 'text-jb-textDim hover:text-jb-text hover:bg-jb-hover/50'
                  }`}
                >
                  <span>{cat}</span>
                  {isSel && <div className="w-1.5 h-1.5 rounded-full bg-jb-blue" />}
                </button>
              );
            })}
          </div>

          {/* Templates Selector */}
          <div className="w-[320px] p-3 overflow-y-auto space-y-2 border-r border-jb-border/70 shrink-0 bg-jb-bg/20">
            <div className="text-[11px] font-mono text-jb-textDim uppercase tracking-wider mb-2 font-semibold flex items-center justify-between">
              <span>Architectures</span>
              <span className="text-[10px] text-jb-textDim/80 lowercase">{filteredTemplates.length} available</span>
            </div>

            <div className="space-y-1.5">
              {filteredTemplates.map((t) => {
                const isSelected = selectedId === t.id;
                return (
                  <div
                    key={t.id}
                    onClick={() => setSelectedId(t.id)}
                    className={`p-2.5 rounded-lg border cursor-pointer transition-all flex items-start gap-2.5 ${
                      isSelected
                        ? 'border-jb-blue bg-jb-blue/15 shadow-sm'
                        : 'border-jb-border/70 bg-jb-panel/80 hover:border-jb-border hover:bg-jb-sidebar/40'
                    }`}
                  >
                    <div
                      className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 font-mono text-[10px] font-bold ${
                        isSelected
                          ? 'bg-jb-blue text-white shadow-sm'
                          : 'bg-jb-sidebar border border-jb-border/80 text-jb-textDim'
                      }`}
                    >
                      {t.language.slice(0, 3).toUpperCase()}
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-1">
                        <span className={`text-[12.5px] font-medium truncate ${isSelected ? 'text-white' : 'text-jb-text'}`}>
                          {t.name}
                        </span>
                      </div>
                      <p className="text-[11px] text-jb-textDim mt-0.5 leading-snug line-clamp-1">
                        {t.description}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Configuration & Options Panel */}
          <div className="flex-1 p-4 bg-jb-sidebar/20 flex flex-col justify-between overflow-y-auto space-y-3">
            <div className="space-y-3">
              {/* Top row: Name & Location */}
              <div className="p-3 rounded-lg border border-jb-border/70 bg-jb-bg/40 space-y-2.5">
                <div className="text-[11px] font-mono text-jb-textDim uppercase tracking-wider font-semibold">
                  Project Location
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[11.5px] font-medium text-jb-text flex items-center justify-between">
                      <span>Project Name</span>
                      <span className="text-[10px] text-jb-textDim font-mono">Folder</span>
                    </label>
                    <input
                      type="text"
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value.replace(/[^a-zA-Z0-9_\-.]/g, ''))}
                      placeholder="my-project"
                      className="w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1.5 text-[12px] text-white focus:outline-none focus:border-jb-blue font-mono"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11.5px] font-medium text-jb-text flex items-center justify-between">
                      <span>Directory</span>
                      <button
                        onClick={handleBrowse}
                        className="text-[11px] text-jb-blue hover:underline flex items-center gap-1"
                      >
                        <Folder className="w-3 h-3" />
                        Browse
                      </button>
                    </label>
                    <input
                      type="text"
                      value={parentDir}
                      onChange={(e) => setParentDir(e.target.value)}
                      placeholder="C:\Users\..."
                      className="w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1.5 text-[11.5px] text-jb-text focus:outline-none focus:border-jb-blue font-mono truncate"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1 border-t border-jb-border/40 text-[10.5px] text-jb-textDim font-mono">
                  <div className="truncate flex-1 pr-2">
                    Path: <span className="text-jb-text">{parentDir ? `${parentDir}${pathSep}${projectName}` : projectName}</span>
                  </div>
                  <label className="flex items-center gap-1.5 cursor-pointer text-[11.5px] text-jb-text hover:text-white shrink-0">
                    <input
                      type="checkbox"
                      checked={initGit}
                      onChange={(e) => setInitGit(e.target.checked)}
                      className="rounded border-jb-border bg-jb-bg text-jb-blue focus:ring-0"
                    />
                    <span>Git init</span>
                  </label>
                </div>
              </div>

              {/* Template Configuration Menu (Prominently displayed for all templates!) */}
              {isSpring && (
                <div className="animate-fade-in">
                  <SpringInitializrForm value={spring} onChange={setSpring} />
                </div>
              )}

              {!isSpring && selectedTemplate && (
                <TemplateOptionsForm
                  selectedTemplate={selectedTemplate}
                  projectName={projectName}
                  templateOptions={templateOptions}
                  onChangeOption={(id, value) => setTemplateOptions((prev) => ({ ...prev, [id]: value }))}
                />
              )}

              {/* Selected summary */}
              {selectedTemplate && (
                <div className="p-2.5 rounded-md bg-jb-bg/60 border border-jb-border/60 flex items-center justify-between text-[11px]">
                  <div className="flex items-center gap-1.5 text-white font-medium">
                    <Sparkles className="w-3.5 h-3.5 text-jb-blue" />
                    <span>{selectedTemplate.name}</span>
                  </div>
                  {selectedTemplate.entryFile && (
                    <div className="text-[10.5px] text-jb-textDim font-mono">
                      Entry: <span className="text-jb-text">{selectedTemplate.entryFile}</span>
                    </div>
                  )}
                </div>
              )}

              {error && (
                <div className="p-2.5 rounded-md bg-red-500/15 border border-red-500/40 text-red-300 text-[11.5px] leading-tight">
                  {error}
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="pt-2 border-t border-jb-border/60 flex items-center gap-2 shrink-0">
              <button
                onClick={onClose}
                disabled={loading}
                className="px-4 py-2 rounded-md border border-jb-border hover:bg-jb-hover/80 text-[12px] font-medium text-jb-textDim hover:text-white transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleCreate}
                disabled={loading}
                className="flex-1 px-4 py-2 rounded-md bg-jb-blue hover:bg-jb-blueHover text-white text-[12px] font-semibold flex items-center justify-center gap-1.5 shadow-md transition-all disabled:opacity-50"
              >
                {loading ? (
                  <span>Generating…</span>
                ) : (
                  <>
                    <span>Create Project</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
