import React from 'react';
import { createPortal } from 'react-dom';
import { GitCommit } from 'lucide-react';

interface DiffGutterContextMenuProps {
  menu: { x: number; y: number };
  isBlameAnnotated: boolean;
  onToggleBlame: () => void;
  onClose: () => void;
}

export const DiffGutterContextMenu: React.FC<DiffGutterContextMenuProps> = ({
  menu,
  isBlameAnnotated,
  onToggleBlame,
  onClose,
}) =>
  createPortal(
    <div
      data-ctx-menu
      className="fixed z-[9999] bg-[#2b2d30] border border-[#43454b] rounded shadow-2xl py-1 px-1 min-w-[210px] text-[12.5px] font-sans text-jb-text select-none animate-in fade-in zoom-in-95 duration-75"
      style={{ left: menu.x, top: menu.y }}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        onClick={() => {
          onToggleBlame();
          onClose();
        }}
        className="w-full px-3 py-1.5 text-left hover:bg-[#3574f0] hover:text-white rounded flex items-center justify-between group transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <GitCommit className="w-3.5 h-3.5 text-jb-blue group-hover:text-white" />
          <span>{isBlameAnnotated ? 'Close Annotations' : 'Annotate with Git Blame'}</span>
        </div>
        {isBlameAnnotated && <span className="text-[11px] text-jb-green font-bold ml-2">✓</span>}
      </button>
    </div>,
    document.body
  );
