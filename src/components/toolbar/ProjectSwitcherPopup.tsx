import React, { useState, useEffect, useRef } from 'react';
import { useIDE } from '../../context/IDEContext';
import { Plus, FolderOpen, GitBranch, Folder, X } from 'lucide-react';
import { promptDialog } from '../../utils/dialogs';
import { joinPath } from '../../utils/paths';
import { postJson } from '../../utils/api';

interface ProjectItem {
  name: string;
  path: string;
  desc?: string;
  mtime?: number;
}

interface ProjectSwitcherPopupProps {
  onClose: () => void;
}

// Generate consistent JetBrains badge color from project name
function getProjectBadgeColor(name: string): string {
  const colors = [
    '#E65100', // Orange (IntelliJ default)
    '#2E7D32', // Green
    '#1565C0', // Blue
    '#6A1B9A', // Purple
    '#C2185B', // Pink
    '#00838F', // Cyan
    '#4E342E', // Brown
    '#37474F', // Blue grey
    '#D84315', // Deep orange
    '#558B2F', // Light green
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return colors[Math.abs(hash) % colors.length];
}

// Generate 1 or 2 letter monogram like IntelliJ New UI (e.g. wealthos -> W, edu-feed -> EF)
function getProjectMonogram(name: string): string {
  if (!name) return 'P';
  const parts = name.split(/[-_.]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.slice(0, 1).toUpperCase();
}

export const ProjectSwitcherPopup: React.FC<ProjectSwitcherPopupProps> = ({ onClose }) => {
  const { workspacePath, setWorkspacePath, pickFolder } = useIDE();
  const [recentProjects, setRecentProjects] = useState<ProjectItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [home, setHome] = useState('');
  const popupRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/api/env/detect')
      .then((r) => r.json())
      .then((d) => setHome(d?.env?.home || ''))
      .catch(() => {});
  }, []);

  const formatPathWithTilde = (p: string) =>
    home && p.toLowerCase().startsWith(home.toLowerCase()) ? '~' + p.slice(home.length) : p;

  const currentProjectName = workspacePath ? (workspacePath.split(/[\\/]/).pop() || 'Project') : '';

  useEffect(() => {
    const loadProjects = async () => {
      try {
        const res = await fetch('/api/fs/recent-projects');
        const data = await res.json();
        if (data.success && Array.isArray(data.projects)) {
          setRecentProjects(data.projects);
        }
      } catch (e) {
        console.error('Failed to load recent projects', e);
      } finally {
        setIsLoading(false);
      }
    };
    loadProjects();
  }, []);

  const handleOpenFolder = async () => {
    onClose();
    await pickFolder();
  };

  const handleNewProject = async () => {
    onClose();
    const name = await promptDialog('Enter new project name:');
    if (!name?.trim()) return;
    if (/[\\/:*?"<>|]/.test(name) || name.trim() === '.' || name.trim() === '..') { alert('Project names cannot contain \\ / : * ? " < > |'); return; }
    try {
      const env = await (await fetch('/api/env/detect')).json().catch(() => ({}));
      const parentDir = await promptDialog('Create the project in:', env?.env?.desktop || env?.env?.home || '');
      if (!parentDir?.trim()) return;
      const data = await postJson<{ path: string }>('/api/fs/create-project', { parentDir: parentDir.trim(), name: name.trim() });
      if (data.path) setWorkspacePath(data.path);
    } catch (e: any) {
      alert(`Failed to create project: ${e.message}`);
    }
  };

  const handleGetFromVCS = async () => {
    onClose();
    const repoUrl = await promptDialog('Enter Git repository URL (https://github.com/user/repo.git):');
    if (!repoUrl?.trim()) return;
    try {
      const env = await (await fetch('/api/env/detect')).json().catch(() => ({}));
      const res = await fetch('/api/git/clone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: repoUrl.trim(), parentDir: env?.env?.desktop || env?.env?.home }),
      });
      const data = await res.json();
      if (data.success && data.path) setWorkspacePath(data.path);
      else alert(data.error || 'Git clone failed');
    } catch (e: any) {
      alert(`Git Clone failed: ${e.message}`);
    }
  };


  const handleSelectProject = (projectPath: string) => {
    onClose();
    setWorkspacePath(projectPath);
  };

  // Close on outside click (deferred to prevent opening click from immediately triggering)
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (popupRef.current && !popupRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleOutside);
    }, 50);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [onClose]);

  return (
    <div
      ref={popupRef}
      className="absolute top-9 left-0 w-80 bg-jb-panel border border-jb-border rounded-lg shadow-2xl z-[120] py-1 text-[12.5px] font-sans select-none animate-in fade-in zoom-in-95 duration-75 text-jb-text overflow-hidden"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Top Actions: New Project, Open, Get from Version Control (Exact replica of Image 3) */}
      <div className="py-1">
        <button
          onClick={handleNewProject}
          className="w-full px-3.5 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2.5"
        >
          <Plus className="w-4 h-4 text-jb-textMuted" />
          <span>New Project...</span>
        </button>

        <button
          onClick={handleOpenFolder}
          className="w-full px-3.5 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2.5"
        >
          <FolderOpen className="w-4 h-4 text-jb-textMuted" />
          <span>Open...</span>
        </button>

        <button
          onClick={handleGetFromVCS}
          className="w-full px-3.5 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2.5"
        >
          <GitBranch className="w-4 h-4 text-jb-textMuted" />
          <span>Get from Version Control...</span>
        </button>
      </div>

      <div className="border-t border-jb-border/70 my-1" />

      {/* Open Projects Section */}
      {workspacePath && (
        <div className="py-1">
          <div className="px-3.5 py-1 text-[10.5px] text-jb-textDim font-semibold uppercase tracking-wider">
            Open Projects
          </div>
          <div
            onClick={() => onClose()}
            className="px-3.5 py-2 bg-[#26344E] hover:bg-[#2E436E] cursor-pointer flex items-center gap-3 border-l-2 border-jb-blue"
          >
            <span
              style={{ backgroundColor: getProjectBadgeColor(currentProjectName) }}
              className="w-5 h-5 rounded text-white flex items-center justify-center text-[10px] font-bold shrink-0 shadow-sm"
            >
              {getProjectMonogram(currentProjectName)}
            </span>
            <div className="flex-1 min-w-0">
              <div className="text-white font-medium truncate">{currentProjectName}</div>
              <div className="text-[11px] text-jb-textDim truncate font-mono">
                {formatPathWithTilde(workspacePath)}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="border-t border-jb-border/70 my-1" />

      {/* Recent Projects Section */}
      <div className="py-1">
        <div className="px-3.5 py-1 text-[10.5px] text-jb-textDim font-semibold uppercase tracking-wider">
          Recent Projects
        </div>

        <div className="max-h-72 overflow-y-auto space-y-0.5">
          {isLoading ? (
            <div className="px-4 py-3 text-center text-jb-textDim text-[11px] animate-pulse">
              Loading projects...
            </div>
          ) : recentProjects.length > 0 ? (
            recentProjects
              .filter((p) => p.path.toLowerCase() !== workspacePath.toLowerCase())
              .slice(0, 15)
              .map((p) => (
                <div
                  key={p.path}
                  onClick={() => handleSelectProject(p.path)}
                  className="px-3.5 py-1.5 hover:bg-jb-hover cursor-pointer flex items-center gap-3 group transition-colors"
                >
                  <span
                    style={{ backgroundColor: getProjectBadgeColor(p.name) }}
                    className="w-5 h-5 rounded text-white flex items-center justify-center text-[10px] font-bold shrink-0 shadow-sm"
                  >
                    {getProjectMonogram(p.name)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-jb-text group-hover:text-white truncate">{p.name}</div>
                    <div className="text-[10.5px] text-jb-textDim truncate font-mono">
                      {formatPathWithTilde(p.path)}
                    </div>
                  </div>
                </div>
              ))
          ) : (
            <div className="px-3.5 py-2 text-jb-textDim text-[11px]">No recent projects found</div>
          )}
        </div>
      </div>
    </div>
  );
};