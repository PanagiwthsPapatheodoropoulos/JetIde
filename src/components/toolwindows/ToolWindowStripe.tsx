import React from 'react';
import { useIDE } from '../../context/IDEContext';
import { Folder, GitCommit, ListTree, Bookmark, Terminal, Play, GitBranch, AlertCircle, Bug, Package, FlaskConical, Database, Puzzle, ListChecks } from 'lucide-react';
import { ActiveToolWindow, ActiveBottomTab } from '../../types/ide';
import { tip, useKeymapVersion } from '../../utils/keymap';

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
];

export const ToolWindowStripe: React.FC = () => {
  useKeymapVersion();
  const { activeToolWindow, setActiveToolWindow, bottomWindowOpen, setBottomWindowOpen, activeBottomTab, setActiveBottomTab, gitStatus } = useIDE();

  const clickTool = (tw: ActiveToolWindow) => setActiveToolWindow(activeToolWindow === tw ? 'none' : tw);
  const clickBottom = (tab: ActiveBottomTab) => {
    if (bottomWindowOpen && activeBottomTab === tab) setBottomWindowOpen(false);
    else { setActiveBottomTab(tab); setBottomWindowOpen(true); }
  };
  const btn = (on: boolean) => `relative w-8 h-8 rounded flex items-center justify-center transition-colors ${on ? 'bg-jb-panel text-white' : 'text-jb-textMuted hover:text-white hover:bg-jb-hover'}`;

  return (
    <aside aria-label="Tool windows" className="w-10 bg-jb-sidebar border-r border-jb-border flex flex-col justify-between items-center py-2 shrink-0 select-none z-30">
      <div className="flex flex-col gap-1 w-full items-center">
        {TOP.map(({ id, label, action, Icon }) => {
          const on = activeToolWindow === id;
          return (
            <button key={id} onClick={() => clickTool(id)} className={btn(on)} title={tip(label, action)} aria-label={label} aria-pressed={on}>
              {on && <div className="absolute left-[-4px] top-1.5 bottom-1.5 w-1 bg-jb-blue rounded-r" />}
              <Icon className="w-4 h-4" />
              {id === 'commit' && gitStatus?.hasChanges && <div className="absolute top-1.5 right-1.5 w-1.5 h-1.5 bg-jb-blue rounded-full" />}
            </button>
          );
        })}
      </div>
      <div className="flex flex-col gap-1 w-full items-center">
        {BOTTOM.map(({ id, label, action, Icon, cls }) => {
          const on = bottomWindowOpen && activeBottomTab === id;
          return (
            <button key={id} onClick={() => clickBottom(id)} className={btn(on)} title={action ? tip(label, action) : label} aria-label={label} aria-pressed={on}>
              <Icon className={`w-4 h-4 ${cls ?? ''}`} />
            </button>
          );
        })}
      </div>
    </aside>
  );
};
