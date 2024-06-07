import React, { useState } from 'react';
import { FileItem } from '../../../types/ide';
import { getFileIcon } from '../../icons/FileIcons';
import { NewJavaClassModal } from '../../modals/NewJavaClassModal';
import { NewPackageModal } from '../../modals/NewPackageModal';
import { ChevronRight, ChevronDown } from 'lucide-react';
import { fileClipboard } from '../../../store/clipboardStore';
import { dirname } from '../../../utils/paths';
import { useIDESelect, ideActions } from '../../../store/ideStore';
import { getExpanded } from './expandedCache';
import { ProjectContextMenu } from './ProjectContextMenu';
import { deleteNode, duplicateNode, pasteInto, renameNode } from './fileActions';

interface FileTreeNodeProps { node: FileItem; level: number }

const FileTreeNodeImpl: React.FC<FileTreeNodeProps> = ({ node, level }) => {
  const workspacePath = useIDESelect((s) => s.workspacePath);
  const isActive = useIDESelect((s) => s.activeTab?.path === node.path);
  const gitStatus = useIDESelect((s) => s.getGitFileStatus(node.path));
  const [isOpen, setIsOpen] = useState(() => getExpanded(workspacePath).has(node.path));
  const [children, setChildren] = useState<FileItem[] | undefined>(node.children);
  const [isLoading, setIsLoading] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [javaModalOpen, setJavaModalOpen] = useState(false);
  const [packageModalOpen, setPackageModalOpen] = useState(false);

  React.useEffect(() => {
    if (node.children !== undefined) { setChildren(node.children); return; }
    // Lazy folder: re-read it instead of leaving it empty/stale after a refresh
    if (!node.isDir || !isOpen) return;
    let cancelled = false;
    fetch(`/api/fs/children?path=${encodeURIComponent(node.path)}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled && d.success && Array.isArray(d.children)) setChildren(d.children); })
      .catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node]);

  const textColor = () => {
    if (isActive) return 'text-white font-medium';
    if (node.isDir) {
      if (gitStatus === 'conflicted') return 'text-amber-400 font-medium';
      if (gitStatus === 'modified') return 'text-[#79B8FF] font-medium';
      if (gitStatus === 'untracked' || gitStatus === 'added') return 'text-[#73C991] font-medium';
      return 'text-jb-text hover:text-white';
    }
    if (gitStatus === 'untracked') return 'text-[#73C991] font-medium';
    if (gitStatus === 'added') return 'text-[#73C991] font-medium';
    if (gitStatus === 'modified') return 'text-[#4FC1FF] font-medium';
    if (gitStatus === 'deleted') return 'text-[#E05555] line-through opacity-80';
    if (gitStatus === 'conflicted') return 'text-amber-400 font-semibold';
    if (gitStatus === 'ignored') return 'text-[#7D818A]/60';
    return 'text-jb-text hover:text-white';
  };

  const gitBadge = () => {
    if (!gitStatus || gitStatus === 'ignored') return null;

    if (node.isDir) {
      if (gitStatus === 'conflicted') {
        return (
          <span
            className="ml-auto text-[9.5px] font-mono font-bold text-amber-400 px-1 rounded bg-amber-400/10 shrink-0 select-none"
            title="Contains conflicts"
          >
            !
          </span>
        );
      }
      if (gitStatus === 'modified') {
        return (
          <span
            className="ml-auto text-[9.5px] font-mono font-bold text-[#4FC1FF] px-1 rounded bg-[#4FC1FF]/10 shrink-0 select-none"
            title="Contains modified files"
          >
            M
          </span>
        );
      }
      if (gitStatus === 'untracked' || gitStatus === 'added') {
        return (
          <span
            className="ml-auto text-[9.5px] font-mono font-bold text-[#73C991] px-1 rounded bg-[#73C991]/10 shrink-0 select-none"
            title="Contains untracked files"
          >
            U
          </span>
        );
      }
      return null;
    }

    switch (gitStatus) {
      case 'modified':
        return (
          <span
            className="ml-auto text-[10px] font-mono font-bold text-[#4FC1FF] px-1 rounded bg-[#4FC1FF]/10 shrink-0 select-none"
            title="Modified"
          >
            M
          </span>
        );
      case 'untracked':
        return (
          <span
            className="ml-auto text-[10px] font-mono font-bold text-[#73C991] px-1 rounded bg-[#73C991]/10 shrink-0 select-none"
            title="Untracked"
          >
            U
          </span>
        );
      case 'added':
        return (
          <span
            className="ml-auto text-[10px] font-mono font-bold text-[#73C991] px-1 rounded bg-[#73C991]/10 shrink-0 select-none"
            title="Added"
          >
            A
          </span>
        );
      case 'deleted':
        return (
          <span
            className="ml-auto text-[10px] font-mono font-bold text-[#E05555] px-1 rounded bg-[#E05555]/10 shrink-0 select-none"
            title="Deleted"
          >
            D
          </span>
        );
      case 'conflicted':
        return (
          <span
            className="ml-auto text-[10px] font-mono font-bold text-amber-400 px-1 rounded bg-amber-400/10 shrink-0 select-none"
            title="Conflicted"
          >
            !
          </span>
        );
      default:
        return null;
    }
  };

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!node.isDir) { void ideActions.openFile(node.path, node.name); return; }
    if (!isOpen) {
      setIsLoading(true);
      try {
        const d = await (await fetch(`/api/fs/children?path=${encodeURIComponent(node.path)}`)).json();
        if (d.success && Array.isArray(d.children)) setChildren(d.children);
      } catch {}
      setIsLoading(false);
    }
    setIsOpen((prev) => {
      const next = !prev;
      try {
        const set = getExpanded(workspacePath);
        if (next) set.add(node.path); else set.delete(node.path);
        localStorage.setItem(`jetide_expanded_${workspacePath}`, JSON.stringify([...set]));
      } catch {}
      return next;
    });
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();                                   // the blank-area handler of the tree must not also fire
    window.dispatchEvent(new CustomEvent('jetide:close-context-menus'));
    setMenu({ x: e.clientX, y: e.clientY });
  };

  const handleKeyDown = async (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const stop = () => { e.stopPropagation(); e.preventDefault(); };
    if (e.key === 'Delete') { stop(); await deleteNode(node); }
    else if (mod && e.shiftKey && e.key === 'F10') { stop(); if (!node.isDir) void ideActions.executeRun(node.path); }
    else if (mod && !e.shiftKey && !e.altKey && k === 'd') { stop(); await duplicateNode(node); }
    else if (mod && !e.shiftKey && !e.altKey && (k === 'c' || k === 'x')) { stop(); fileClipboard.set({ paths: [node.path], mode: k === 'x' ? 'cut' : 'copy' }); }
    else if (mod && !e.shiftKey && !e.altKey && k === 'v') { stop(); await pasteInto(node.isDir ? node.path : dirname(node.path)); }
    else if (e.key === 'F2' || (e.shiftKey && e.key === 'F6')) { stop(); await renameNode(node); }
    else if (e.key === 'Enter') { e.stopPropagation(); if (!node.isDir) void ideActions.openFile(node.path, node.name); }
  };

  const contextDir = node.isDir ? node.path : dirname(node.path);

  return (
    <div>
      <div
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        style={{ paddingLeft: `${level * 14 + 6}px` }}
        className={`flex items-center gap-1.5 py-0.5 pr-2 cursor-pointer text-[12.5px] rounded-sm group relative outline-none focus:ring-1 focus:ring-jb-blue/40 ${
          isActive ? 'bg-[#2e436e] text-white font-medium' : menu ? 'bg-jb-hover' : 'hover:bg-jb-hover'
        }`}
      >
        {node.isDir ? (
          <span className="w-3.5 h-3.5 flex items-center justify-center text-jb-textDim group-hover:text-jb-text shrink-0">
            {isOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          </span>
        ) : <span className="w-3.5 h-3.5 shrink-0" />}
        <span className="shrink-0 flex items-center justify-center">
          {getFileIcon(node.name, node.isDir, isOpen, node.javaKind, node.path)}
        </span>
        <span className={`truncate flex-1 min-w-0 ${textColor()}`}>{node.name}</span>
        {gitBadge()}
      </div>

      {node.isDir && isOpen && (
        <div>
          {isLoading ? (
            <div style={{ paddingLeft: `${(level + 1) * 14 + 6}px` }} className="text-[11px] text-jb-textDim py-0.5 animate-pulse">Loading...</div>
          ) : children && children.length > 0 ? (
            children.map((child) => <FileTreeNode key={child.path} node={child} level={level + 1} />)
          ) : null}
        </div>
      )}

      {menu && (
        <ProjectContextMenu
          target={{ path: node.path, name: node.name, isDir: node.isDir }}
          x={menu.x} y={menu.y}
          onClose={() => setMenu(null)}
          onNewJava={() => setJavaModalOpen(true)}
          onNewPackage={() => setPackageModalOpen(true)}
        />
      )}
      {javaModalOpen && <NewJavaClassModal isOpen targetDir={contextDir} onClose={() => setJavaModalOpen(false)} />}
      {packageModalOpen && <NewPackageModal isOpen targetDir={contextDir} onClose={() => setPackageModalOpen(false)} />}
    </div>
  );
};
export const FileTreeNode = React.memo(FileTreeNodeImpl);