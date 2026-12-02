import React, { useState } from 'react';
import { useIDESelect } from '../../store/ideStore';
import { Folder, GitCommit, ListTree, Bookmark, Terminal, Play, GitBranch, AlertCircle, Bug, Package, FlaskConical, Database, Puzzle, ListChecks, Smartphone, ScrollText } from 'lucide-react';
import { useAndroidRelevant } from '../../store/androidStore'; 
import { ActiveToolWindow, ActiveBottomTab } from '../../types/ide';
import { tip, useKeymapVersion } from '../../utils/keymap';
import { useLayoutState, toggleToolWindow, toggleBottomTab, toggleStripeItem, toggleSideBarPosition, resetStripeLayout } from '../../store/layoutStore';
import { useExtensionViews } from '../../utils/extensions';
import { StripeContextMenu } from './StripeContextMenu';

type Ico = React.ComponentType<{ className?: string }>;
const TOP: Array<{ id: ActiveToolWindow; label: string; action: string; Icon: Ico }> = [
  { id: 'project', label: 'Project', action: 'toolProject', Icon: Folder },
  { id: 'commit', label: 'Commit', action: 'toolCommit', Icon: GitCommit },
  { id: 'structure', label: 'Structure', action: 'toolStructure', Icon: ListTree },
  { id: 'bookmarks', label: 'Bookmarks', action: 'toolBookmarks', Icon: Bookmark },
  { id: 'todo', label: 'TODO', action: 'toolTodo', Icon: ListChecks },
  { id: 'buildtools', label: 'Build Tools', action: 'toolBuild', Icon: Package },
  { id: 'extensions', label: 'Extensions', action: 'toolExtensions', Icon: Puzzle },
];
const BOTTOM: Array<{ id: ActiveBottomTab; label: string; action?: string; Icon: Ico; cls?: string }> = [
  { id: 'terminal', label: 'Terminal', action: 'toggleTerminal', Icon: Terminal },
  { id: 'run', label: 'Run Console', action: 'toggleRun', Icon: Play, cls: 'text-jb-green' },
  { id: 'debug', label: 'Debug (Shift+F9)', Icon: Bug, cls: 'text-jb-green' },
  { id: 'git', label: 'Git Log', action: 'toggleGit', Icon: GitBranch },
  { id: 'problems', label: 'Problems', action: 'toggleProblems', Icon: AlertCircle },
  { id: 'tests', label: 'Test Runner', action: 'toggleTests', Icon: FlaskConical },
  { id: 'database', label: 'Database Console', action: 'toggleDatabase', Icon: Database },
  { id: 'logcat', label: 'Logcat', Icon: ScrollText },
  { id: 'devices', label: 'Device Manager', Icon: Smartphone },
];
const MOBILE_TABS = new Set<string>(['logcat', 'devices']);

const ToolWindowStripeImpl: React.FC = () => {
  useKeymapVersion();
  const { activeToolWindow, bottomWindowOpen, activeBottomTab, visibleStripeItems, sideBarPosition } = useLayoutState();
  const gitStatus = useIDESelect((s) => s.gitStatus);
  const extensionViews = useExtensionViews();
  const mobileRelevant = useAndroidRelevant();
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  const clickTool = (tw: ActiveToolWindow) => toggleToolWindow(tw);
  const clickBottom = (tab: ActiveBottomTab) => toggleBottomTab(tab);
  const btn = (on: boolean) => `relative w-8 h-8 rounded-md flex items-center justify-center transition-all ${on ? 'bg-jb-panel text-white ring-1 ring-inset ring-jb-borderLight/60 shadow-sm' : 'text-jb-textMuted hover:text-white hover:bg-jb-hover/80'}`;

  return (
    <>
      <aside
        aria-label="Tool windows"
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY });
        }}
        className="w-10 bg-jb-sidebar border-r border-jb-border flex flex-col justify-between items-center py-2 shrink-0 select-none z-30"
      >
        <div className="flex flex-col gap-1 w-full items-center">
          {TOP.filter(({ id }) => visibleStripeItems.has(id)).map(({ id, label, action, Icon }) => {
            const on = activeToolWindow === id;
            return (
              <button key={id} onClick={() => clickTool(id)} className={btn(on)} title={tip(label, action)} aria-label={label} aria-pressed={on}>
                {on && <div className="absolute left-[-4px] top-1.5 bottom-1.5 w-1 bg-jb-blue rounded-r" />}
                <Icon className="w-4 h-4" />
                {id === 'commit' && gitStatus?.hasChanges && <div className="absolute top-1.5 right-1.5 w-1.5 h-1.5 bg-jb-blue rounded-full" />}
              </button>
            );
          })}

          {/* Installed Contributed Extension Views (e.g. Cline) */}
          {extensionViews.map((ev) => {
            const extKey = `ext:${ev.id}` as ActiveToolWindow;
            if (visibleStripeItems.has(`hide:ext:${ev.id}`)) return null;
            const on = activeToolWindow === extKey;
            return (
              <button
                key={ev.id}
                onClick={() => clickTool(extKey)}
                className={btn(on)}
                title={ev.title}
                aria-label={ev.title}
                aria-pressed={on}
              >
                {on && <div className="absolute left-[-4px] top-1.5 bottom-1.5 w-1 bg-jb-blue rounded-r" />}
                {ev.icon ? (
                  <img
                    src={ev.icon}
                    alt=""
                    className="w-4 h-4 object-contain transition-[filter]"
                    style={{ filter: on ? 'brightness(0) invert(1)' : 'brightness(0) invert(0.85)' }}
                    onError={(e) => { (e.currentTarget as HTMLElement).style.display = 'none'; }}
                  />
                ) : (
                  <Puzzle className="w-4 h-4 text-jb-blue" />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-1 w-full items-center">
          {BOTTOM.filter(({ id }) => visibleStripeItems.has(id) && (!MOBILE_TABS.has(id) || mobileRelevant)).map(({ id, label, action, Icon, cls }) => {
            const on = bottomWindowOpen && activeBottomTab === id;
            return (
              <button key={id} onClick={() => clickBottom(id)} className={btn(on)} title={action ? tip(label, action) : label} aria-label={label} aria-pressed={on}>
                <Icon className={`w-4 h-4 ${cls ?? ''}`} />
              </button>
            );
          })}
        </div>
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
export const ToolWindowStripe = React.memo(ToolWindowStripeImpl);
