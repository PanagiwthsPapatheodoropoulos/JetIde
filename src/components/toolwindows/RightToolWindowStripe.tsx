import React, { useState } from 'react';
import { Sparkles, Bot } from 'lucide-react';
import { useLayoutState, toggleRightToolWindow, toggleStripeItem, toggleSideBarPosition, resetStripeLayout } from '../../store/layoutStore';
import { useExtensionViews } from '../../utils/extensions';
import { StripeContextMenu } from './StripeContextMenu';

export const RightToolWindowStripe: React.FC = () => {
  const { activeRightToolWindow, visibleStripeItems, sideBarPosition } = useLayoutState();
  const extensionViews = useExtensionViews();
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const isAiOn = activeRightToolWindow === 'ai';

  const btn = (on: boolean) =>
    `relative w-8 h-8 rounded-md flex items-center justify-center transition-all ${
      on
        ? 'bg-jb-panel text-jb-blue ring-1 ring-inset ring-jb-borderLight/60 shadow-sm'
        : 'text-jb-textMuted hover:text-white hover:bg-jb-hover/80'
    }`;

  return (
    <>
      <aside
        aria-label="Right tool windows"
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
        className="w-10 bg-jb-sidebar border-l border-jb-border flex flex-col justify-between items-center py-2 shrink-0 select-none z-30"
      >
        <div className="flex flex-col gap-1 w-full items-center">
          {/* AI Assistant Button */}
          {visibleStripeItems.has('ai') && (
            <button
              onClick={() => toggleRightToolWindow('ai')}
              className={btn(isAiOn)}
              title="AI Assistant (Ctrl+\)"
              aria-label="AI Assistant"
              aria-pressed={isAiOn}
            >
              {isAiOn && (
                <div className="absolute right-0 top-1.5 bottom-1.5 w-0.5 bg-jb-blue rounded-l" />
              )}
              <div className="relative">
                <Bot className="w-4 h-4" />
                <Sparkles className="w-2.5 h-2.5 absolute -top-1.5 -right-1.5 text-jb-blue fill-jb-blue/40" />
              </div>
            </button>
          )}
        </div>

        <div className="flex flex-col gap-1 w-full items-center" />
      </aside>

      {contextMenu && (
        <StripeContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => setContextMenu(null)}
          visibleItems={visibleStripeItems}
          onToggleItem={toggleStripeItem}
          sideBarPosition={sideBarPosition}
          onToggleSideBarPosition={toggleSideBarPosition}
          onResetLayout={resetStripeLayout}
          extensionViews={extensionViews}
        />
      )}
    </>
  );
};
