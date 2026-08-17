import React, { useState, useEffect } from 'react';
import { useIDESelect, ideActions } from '../../../store/ideStore';
import { FileTreeNode } from './FileTreeNode';
import { clearExpandedCache } from './expandedCache';
import { NewJavaClassModal } from '../../modals/NewJavaClassModal';
import { NewPackageModal } from '../../modals/NewPackageModal';
import { ProjectContextMenu } from './ProjectContextMenu';
import { dragState, canDropOn, requestMove, setDragOver, endDrag, subscribeDragOver } from './fileActions';
import { getRevealLabel, revealInFileManager } from '../../../utils/reveal';
import { postJson } from '../../../utils/api';
import { alertDialog } from '../../../utils/dialogs';
import { joinPath, basename } from '../../../utils/paths';
import { JavaClassIcon, PackageFolderIcon } from '../../icons/FileIcons';
import {
  Settings,
  RefreshCw,
  ChevronDown,
  FilePlus,
  FolderPlus,
  MoreHorizontal,
  FolderOpen,
  ChevronsDownUp,
  FileText,
  Folder,
  ExternalLink,
} from 'lucide-react';

const ProjectTreeImpl: React.FC = () => {
  const workspaceTree = useIDESelect((s) => s.workspaceTree);
  const workspacePath = useIDESelect((s) => s.workspacePath);
  const refreshTree = ideActions.refreshTree;
  const pickFolder = ideActions.pickFolder;
  const [newModalOpen, setNewModalOpen] = useState<'file' | 'folder' | null>(null);
  const [newName, setNewName] = useState('');
  const [collapseVersion, setCollapseVersion] = useState(0);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [rootMenu, setRootMenu] = useState<{ x: number; y: number } | null>(null);
  const openRootMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    window.dispatchEvent(new CustomEvent('jetide:close-context-menus'));
    setRootMenu({ x: e.clientX, y: e.clientY });
  };

  const [javaModalOpen, setJavaModalOpen] = useState(false);
  const [packageModalOpen, setPackageModalOpen] = useState(false);
  const [rootDrop, setRootDrop] = useState(false);

  useEffect(() => subscribeDragOver((p) => setRootDrop(!!p && p === workspacePath)), [workspacePath]);

  const onRootDragOver = (e: React.DragEvent) => {
    const src = dragState.src;
    if (!src || !workspacePath || !canDropOn(src, workspacePath)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(workspacePath);
  };
  const onRootDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(null);
  };
  const onRootDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const src = dragState.src;
    endDrag();
    if (src && workspacePath && canDropOn(src, workspacePath)) requestMove(src, workspacePath);
  };

  useEffect(() => {
    if (!newMenuOpen) return;
    const handleDismiss = () => setNewMenuOpen(false);
    window.addEventListener('click', handleDismiss);
    return () => window.removeEventListener('click', handleDismiss);
  }, [newMenuOpen]);

  const projectName = basename(workspacePath) || 'Project';

  const handleCollapseAll = () => {
    try {
      localStorage.removeItem(`jetide_expanded_${workspacePath}`);
    } catch {}
    clearExpandedCache(workspacePath);
    setCollapseVersion((v) => v + 1);
  };

  const handleCreate = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!newName.trim()) return;

    const targetPath = joinPath(workspacePath, newName.trim());
    try {
      await postJson('/api/fs/create', { targetPath, isDir: newModalOpen === 'folder' });
    } catch (err: any) {
      await alertDialog({ title: 'Creation Failed', message: `Could not create '${newName.trim()}': ${err.message}`, icon: 'danger' });
      return;                                  // keep the dialog open so the name can be fixed
    }

    setNewName('');
    setNewModalOpen(null);
    await refreshTree();
  };

  const handleOpenFolder = async () => {
    await pickFolder();
  };

  const handleReveal = () => {
    revealInFileManager(workspacePath);
  };

  return (
    <div className="w-full bg-jb-panel border-r border-jb-border flex flex-col h-full select-none text-[13px] overflow-hidden">
      {/* TOOLBAR HEADER */}
      <div className="h-9 px-3 border-b border-jb-border flex items-center justify-between bg-jb-sidebar text-jb-text">
        <span className="font-semibold text-[12px] uppercase tracking-wider text-jb-textMuted">Project</span>
        <div className="flex items-center gap-1 text-jb-textDim relative">
          <button
            onClick={handleCollapseAll}
            className="p-1 hover:text-white hover:bg-jb-hover rounded"
            title="Collapse All Folders"
          >
            <ChevronsDownUp className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleOpenFolder}
            className="p-1 hover:text-white hover:bg-jb-hover rounded"
            title="Open Another Folder..."
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>

          {/* New > Menu Button */}
          <div className="relative">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setNewMenuOpen((v) => !v);
              }}
              className="p-1 hover:text-white hover:bg-jb-hover rounded text-jb-blue"
              title="New..."
            >
              <FilePlus className="w-3.5 h-3.5" />
            </button>

            {newMenuOpen && (
              <div
                className="absolute top-7 right-0 w-52 bg-jb-panel border border-jb-border rounded-md shadow-2xl py-1 z-50 text-[12px] font-sans"
                onClick={() => setNewMenuOpen(false)}
              >
                <button
                  onClick={() => setJavaModalOpen(true)}
                  className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
                >
                  <JavaClassIcon className="w-4 h-4" />
                  <span className="text-white">Java Class / Enum...</span>
                </button>
                <button
                  onClick={() => setPackageModalOpen(true)}
                  className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
                >
                  <PackageFolderIcon className="w-4 h-4" />
                  <span>Package...</span>
                </button>
                <div className="my-1 border-t border-jb-border" />
                <button
                  onClick={() => setNewModalOpen('file')}
                  className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
                >
                  <FileText className="w-3.5 h-3.5 text-jb-textMuted" />
                  <span>File...</span>
                </button>
                <button
                  onClick={() => setNewModalOpen('folder')}
                  className="w-full px-3 py-1.5 text-left hover:bg-jb-hover hover:text-white flex items-center gap-2"
                >
                  <Folder className="w-3.5 h-3.5 text-jb-textMuted" />
                  <span>Directory...</span>
                </button>
              </div>
            )}
          </div>

          <button
            onClick={refreshTree}
            className="p-1 hover:text-white hover:bg-jb-hover rounded"
            title="Refresh"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleReveal}
            className="p-1 hover:text-white hover:bg-jb-hover rounded"
            title={getRevealLabel()}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* ROOT DIRECTORY HEADER (matching Image 1) */}
      <div
        onContextMenu={openRootMenu}
        className="px-2 py-1.5 border-b border-jb-border/50 text-[11px] text-jb-textDim flex items-center gap-1 truncate bg-jb-bg/40 cursor-default"
      >
        <ChevronDown className="w-3 h-3 text-jb-textMuted shrink-0" />
        <span className="font-semibold text-jb-text truncate">{projectName}</span>
        <span className="text-jb-textDim truncate">{workspacePath}</span>
      </div>

      {/* TREE LIST */}
      <div
        className={`flex-1 overflow-y-auto py-1 flex flex-col ${rootDrop ? 'bg-jb-blue/10 ring-1 ring-inset ring-jb-blue' : ''}`}
        onContextMenu={openRootMenu}
        onDragOver={onRootDragOver}
        onDragLeave={onRootDragLeave}
        onDrop={onRootDrop}
      >
        <div className="shrink-0">
          {workspaceTree.map((node) => (
            <FileTreeNode key={`${node.path}-${collapseVersion}`} node={node} level={0} />
          ))}
        </div>
        {/* always-available blank area: right-click here => New / Paste / Find in Files on the project root */}
        <div className="flex-1 min-h-[120px]" onContextMenu={openRootMenu}>
          {workspaceTree.length === 0 && <div className="p-4 text-[12px] text-jb-textDim">Empty project. Right-click here to create a file.</div>}
        </div>
      </div>

      {rootMenu && workspacePath && (
        <ProjectContextMenu
          target={{ path: workspacePath, name: projectName, isDir: true, isRoot: true }}
          x={rootMenu.x} y={rootMenu.y}
          onClose={() => setRootMenu(null)}
          onNewJava={() => setJavaModalOpen(true)}
          onNewPackage={() => setPackageModalOpen(true)}
        />
      )}

      {/* Basic File/Folder Modal */}
      {newModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-[110]">
          <form
            onSubmit={handleCreate}
            className="bg-jb-panel border border-jb-border rounded p-4 w-80 shadow-2xl"
          >
            <h4 className="text-[13px] font-semibold text-white mb-2">
              New {newModalOpen === 'file' ? 'File' : 'Directory'}
            </h4>
            <input
              type="text"
              placeholder={newModalOpen === 'file' ? 'FileName.java / script.py' : 'directory_name'}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setNewModalOpen(null); }}
              autoFocus
              className="w-full px-2.5 py-1.5 bg-jb-bg border border-jb-border rounded text-white text-[12px] outline-none focus:border-jb-blue mb-3"
            />
            <div className="flex justify-end gap-2 text-[12px]">
              <button
                type="button"
                onClick={() => setNewModalOpen(null)}
                className="px-3 py-1 text-jb-textDim hover:bg-jb-hover rounded"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-3 py-1 bg-jb-blue hover:bg-blue-600 text-white rounded font-medium"
              >
                OK
              </button>
            </div>
          </form>
        </div>
      )}

      {/* New Java Class Modal */}
      <NewJavaClassModal
        isOpen={javaModalOpen}
        targetDir={workspacePath}
        onClose={() => setJavaModalOpen(false)}
      />

      {/* New Package Modal */}
      <NewPackageModal
        isOpen={packageModalOpen}
        targetDir={workspacePath}
        onClose={() => setPackageModalOpen(false)}
      />
    </div>
  );
};
export const ProjectTree = React.memo(ProjectTreeImpl);