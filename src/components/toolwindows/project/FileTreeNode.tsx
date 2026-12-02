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
import { deleteNode, duplicateNode, pasteInto, renameNode, requestMove, dragState, canDropOn, setDragOver, endDrag, subscribeDragOver } from './fileActions';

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
  const [dropOver, setDropOver] = useState(false);
  const [shown, setShown] = useState(300);          // huge folders render in chunks instead of thousands of rows at once

  // highlight follows the single "hovered drop folder" kept in fileActions
  React.useEffect(() => {
    if (!node.isDir) return;
    const me = node.path.replace(/\\/g, '/').toLowerCase();
    return subscribeDragOver((p) => setDropOver(!!p && p.replace(/\\/g, '/').toLowerCase() === me));
  }, [node.path, node.isDir]);

  // after a move: open the folder the file landed in
  React.useEffect(() => {
    if (!node.isDir) return;
    const me = node.path.replace(/\\/g, '/').toLowerCase();
    const on = (e: Event) => {
      const ps: string[] = (e as CustomEvent).detail?.paths || [];
      if (ps.some((p) => p.replace(/\\/g, '/').toLowerCase() === me)) setIsOpen(true);
    };
    window.addEventListener('jetide:expand-paths', on);
    return () => window.removeEventListener('jetide:expand-paths', on);
  }, [node.path, node.isDir]);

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
    const next = !isOpen;
    setIsOpen(next);
    try {
      const set = getExpanded(workspacePath);
      if (next) set.add(node.path); else set.delete(node.path);
      localStorage.setItem(`jetide_expanded_${workspacePath}`, JSON.stringify([...set]));
    } catch {}
    if (next && (!children || children.length === 0)) {
      setIsLoading(true);
      try {
        const d = await (await fetch(`/api/fs/children?path=${encodeURIComponent(node.path)}`)).json();
        if (d.success && Array.isArray(d.children)) setChildren(d.children);
      } catch {}
      setIsLoading(false);
    }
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
    else if (e.key === 'F6' && !e.shiftKey && !mod && !e.altKey) { stop(); requestMove({ path: node.path, name: node.name, isDir: node.isDir }); }
    else if (e.key === 'ArrowRight' && node.isDir && !isOpen) { stop(); void handleClick(e as any); }
    else if (e.key === 'ArrowLeft' && node.isDir && isOpen) { stop(); void handleClick(e as any); }
    else if (e.key === 'Enter') { stop(); if (node.isDir) void handleClick(e as any); else void ideActions.openFile(node.path, node.name); }
  };

  const handleDragStart = (e: React.DragEvent) => {
    e.stopPropagation();
    dragState.src = { path: node.path, name: node.name, isDir: node.isDir };
    e.dataTransfer.setData('application/x-jetide-move', JSON.stringify(dragState.src));
    e.dataTransfer.setData('text/plain', node.path);
    e.dataTransfer.effectAllowed = 'move';
  };

  // attached to the OUTER div of a folder: the nearest folder always wins (files inside it bubble up to it)
  const handleDragOver = (e: React.DragEvent) => {
    e.stopPropagation();
    const src = dragState.src;
    if (!src || !canDropOn(src, node.path)) { setDragOver(null); return; }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOver(node.path);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const src = dragState.src;
    endDrag();
    if (src && canDropOn(src, node.path)) requestMove(src, node.path);   // opens the Move dialog prefilled with this folder
  };

  const contextDir = node.isDir ? node.path : dirname(node.path);

  return (
    <div
      onDragOver={node.isDir ? handleDragOver : undefined}
      onDrop={node.isDir ? handleDrop : undefined}
    >
      <div
        role="treeitem"
        aria-expanded={node.isDir ? isOpen : undefined}
        aria-label={node.name}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        draggable
        onDragStart={handleDragStart}
        onDragEnd={endDrag}
        tabIndex={0}
        onKeyDown={handleKeyDown}
        style={{ paddingLeft: `${level * 14 + 6}px` }}
        className={`flex items-center gap-1.5 py-[3px] pr-2 mx-1 my-[1px] cursor-pointer text-[12.5px] rounded-md group relative outline-none focus-visible:ring-1 focus-visible:ring-jb-blue/60 transition-colors ${
          dropOver
            ? 'bg-jb-blue/20 ring-1 ring-jb-blue'
            : isActive
              ? 'bg-jb-selection text-white font-medium'
              : menu
                ? 'bg-jb-hover'
                : 'hover:bg-jb-hover/80'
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
            <>
              {children.slice(0, shown).map((child) => <FileTreeNode key={child.path} node={child} level={level + 1} />)}
              {children.length > shown && (
                <button
                  onClick={(e) => { e.stopPropagation(); setShown((n) => n + 500); }}
                  style={{ paddingLeft: `${(level + 1) * 14 + 6}px` }}
                  className="w-full text-left text-[11.5px] text-jb-blue hover:underline py-0.5"
                >
                  Show {Math.min(500, children.length - shown)} more… ({children.length - shown} hidden)
                </button>
              )}
            </>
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