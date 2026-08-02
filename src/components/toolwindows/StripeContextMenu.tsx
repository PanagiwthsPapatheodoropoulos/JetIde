import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Check, ArrowRightLeft, RotateCcw, Puzzle } from 'lucide-react';
import { ExtensionViewInfo } from '../../utils/extensions';
import { effectiveCombo, useKeymapVersion } from '../../utils/keymap';

export interface StripeItemOption {
  id: string;
  label: string;
  shortcut?: string;
  icon?: React.ReactNode;
  category?: 'primary' | 'bottom' | 'secondary' | 'extension';
}

interface StripeContextMenuProps {
  x: number;
  y: number;
  onClose: () => void;
  visibleItems: Set<string>;
  onToggleItem: (id: string) => void;
  sideBarPosition: 'left' | 'right';
  onToggleSideBarPosition: () => void;
  onResetLayout: () => void;
  extensionViews?: ExtensionViewInfo[];
}

export const StripeContextMenu: React.FC<StripeContextMenuProps> = ({
  x,
  y,
  onClose,
  visibleItems,
  onToggleItem,
  sideBarPosition,
  onToggleSideBarPosition,
  onResetLayout,
  extensionViews = [],
}) => {
  useKeymapVersion();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', handleDown, true);
    window.addEventListener('keydown', handleKey, true);
    return () => {
      window.removeEventListener('mousedown', handleDown, true);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [onClose]);

  // Clamp menu to viewport
  const menuWidth = 240;
  const menuHeight = 440;
  const left = Math.min(x, window.innerWidth - menuWidth - 8);
  const top = Math.min(y, window.innerHeight - menuHeight - 8);

  const primaryItems: StripeItemOption[] = [
    { id: 'project', label: 'Explorer (Project)', shortcut: effectiveCombo('toolProject') },
    { id: 'commit', label: 'Source Control (Commit)', shortcut: effectiveCombo('toolCommit') },
    { id: 'structure', label: 'Structure', shortcut: effectiveCombo('toolStructure') },
    { id: 'bookmarks', label: 'Bookmarks', shortcut: effectiveCombo('toolBookmarks') },
    { id: 'todo', label: 'TODO', shortcut: effectiveCombo('toolTodo') },
    { id: 'buildtools', label: 'Build Tools', shortcut: effectiveCombo('toolBuild') },
    { id: 'extensions', label: 'Extensions', shortcut: effectiveCombo('toolExtensions') },
  ];

  const bottomItems: StripeItemOption[] = [
    { id: 'terminal', label: 'Terminal', shortcut: effectiveCombo('toggleTerminal') },
    { id: 'run', label: 'Run Console', shortcut: effectiveCombo('toggleRun') },
    { id: 'debug', label: 'Run and Debug', shortcut: 'Shift+F9' },
    { id: 'git', label: 'Git Log', shortcut: effectiveCombo('toggleGit') },
    { id: 'problems', label: 'Problems', shortcut: effectiveCombo('toggleProblems') },
    { id: 'tests', label: 'Test Runner', shortcut: effectiveCombo('toggleTests') },
    { id: 'database', label: 'Database Console', shortcut: effectiveCombo('toggleDatabase') },
  ];

  return createPortal(
    <div
      ref={menuRef}
      style={{ left: `${Math.max(4, left)}px`, top: `${Math.max(4, top)}px` }}
      className="fixed z-50 w-60 bg-jb-panel border border-jb-border rounded-md shadow-2xl py-1 text-xs select-none max-h-[85vh] overflow-y-auto"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="px-3 py-1 text-[10.5px] font-semibold text-jb-textMuted uppercase tracking-wider">
        Views & Tool Windows
      </div>

      {primaryItems.map((item) => {
        const checked = visibleItems.has(item.id);
        return (
          <button
            key={item.id}
            onClick={() => onToggleItem(item.id)}
            className="w-full flex items-center justify-between px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white transition-colors text-left"
          >
            <div className="flex items-center gap-2">
              <span className="w-4 flex items-center justify-center text-jb-blue">
                {checked && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
              </span>
              <span>{item.label}</span>
            </div>
            {item.shortcut && (
              <span className="text-[11px] text-jb-textMuted">{item.shortcut}</span>
            )}
          </button>
        );
      })}

      <div className="my-1 border-t border-jb-border" />

      {bottomItems.map((item) => {
        const checked = visibleItems.has(item.id);
        return (
          <button
            key={item.id}
            onClick={() => onToggleItem(item.id)}
            className="w-full flex items-center justify-between px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white transition-colors text-left"
          >
            <div className="flex items-center gap-2">
              <span className="w-4 flex items-center justify-center text-jb-blue">
                {checked && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
              </span>
              <span>{item.label}</span>
            </div>
            {item.shortcut && (
              <span className="text-[11px] text-jb-textMuted">{item.shortcut}</span>
            )}
          </button>
        );
      })}

      <button
        onClick={() => onToggleItem('ai')}
        className="w-full flex items-center justify-between px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white transition-colors text-left"
      >
        <div className="flex items-center gap-2">
          <span className="w-4 flex items-center justify-center text-jb-blue">
            {visibleItems.has('ai') && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
          </span>
          <span>AI Assistant</span>
        </div>
        <span className="text-[11px] text-jb-textMuted">Ctrl+\</span>
      </button>

      {/* Contributed Extension Views (e.g. Cline) */}
      {extensionViews.length > 0 && (
        <>
          <div className="my-1 border-t border-jb-border" />
          <div className="px-3 py-1 text-[10.5px] font-semibold text-jb-textMuted uppercase tracking-wider">
            Extensions
          </div>
          {extensionViews.map((ev) => {
            const extKey = `ext:${ev.id}`;
            const checked = !visibleItems.has(`hide:${extKey}`);
            return (
              <button
                key={ev.id}
                onClick={() => onToggleItem(`hide:${extKey}`)}
                className="w-full flex items-center justify-between px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white transition-colors text-left"
              >
                <div className="flex items-center gap-2 truncate">
                  <span className="w-4 flex items-center justify-center text-jb-blue shrink-0">
                    {checked && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                  </span>
                  {ev.icon ? (
                    <img
                      src={ev.icon}
                      alt=""
                      className="w-3.5 h-3.5 object-contain shrink-0"
                      style={{ filter: 'brightness(0) invert(0.85)' }}
                      onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; }}
                    />
                  ) : (
                    <Puzzle className="w-3.5 h-3.5 text-jb-textMuted shrink-0" />
                  )}
                  <span className="truncate">{ev.title}</span>
                </div>
              </button>
            );
          })}
        </>
      )}

      <div className="my-1 border-t border-jb-border" />

      {/* Position Toggle */}
      <button
        onClick={() => {
          onToggleSideBarPosition();
          onClose();
        }}
        className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white transition-colors text-left"
      >
        <ArrowRightLeft className="w-3.5 h-3.5 text-jb-blue ml-4" />
        <span>
          {sideBarPosition === 'left' ? 'Move Primary Side Bar Right' : 'Move Primary Side Bar Left'}
        </span>
      </button>

      {/* Reset */}
      <button
        onClick={() => {
          onResetLayout();
          onClose();
        }}
        className="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white transition-colors text-left"
      >
        <RotateCcw className="w-3.5 h-3.5 text-jb-textMuted ml-4" />
        <span>Reset Side Bar Views</span>
      </button>
    </div>,
    document.body
  );
};
