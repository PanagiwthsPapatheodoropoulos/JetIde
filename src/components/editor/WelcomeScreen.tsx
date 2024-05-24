import React from 'react';
import { useIDE } from '../../context/IDEContext';
import { JetIDELogo } from '../icons/JetBrainsIcons';
import { FolderOpen, FilePlus, Search, Terminal, GitBranch, Settings, Play } from 'lucide-react';
import { effectiveCombo, useKeymapVersion } from '../../utils/keymap';

export const WelcomeScreen: React.FC = () => {
  useKeymapVersion();
  const { setWorkspacePath, setSearchEverywhereOpen, setActiveBottomTab, setBottomWindowOpen, executeRun, pickFolder } = useIDE();
  const [recentProjects, setRecentProjects] = React.useState<Array<{ name: string; path: string; desc: string }>>([]);
  const [loadingRecents, setLoadingRecents] = React.useState(true);

  React.useEffect(() => {
    const fetchRecents = async () => {
      try {
        const res = await fetch('/api/fs/recent-projects');
        const data = await res.json();
        if (data.success && Array.isArray(data.projects)) {
          const storedRaw = localStorage.getItem('jetide_recent_paths');
          const storedPaths: string[] = storedRaw ? JSON.parse(storedRaw) : [];

          const list = [...data.projects];
          for (const sp of [...storedPaths].reverse()) {
            const existingIdx = list.findIndex(p => p.path.toLowerCase() === sp.toLowerCase());
            if (existingIdx !== -1) {
              const item = list.splice(existingIdx, 1)[0];
              list.unshift(item);
            } else {
              const folderName = sp.split(/[\\/]/).pop() || sp;
              list.unshift({
                name: folderName,
                path: sp,
                desc: 'Recent Workspace',
              });
            }
          }

          setRecentProjects(list.slice(0, 7));
        }
      } catch (e) {
        console.error('Failed to load dynamic recents', e);
      } finally {
        setLoadingRecents(false);
      }
    };

    fetchRecents();
  }, []);

  const handlePickFolder = async () => {
    await pickFolder();
  };

  return (
    <div className="flex-1 h-full w-full bg-jb-bg flex flex-col items-center justify-start md:justify-center p-6 md:p-8 select-none font-sans overflow-y-auto min-h-0">
      {/* BRANDING */}
      <div className="flex flex-col items-center mb-6 shrink-0 text-center">
        <JetIDELogo className="w-12 h-12 md:w-14 md:h-14 mb-2.5" />
        <h1 className="text-[20px] md:text-[22px] font-bold text-white tracking-wide">JetIDE</h1>
        <p className="text-[12px] md:text-[13px] text-jb-textDim mt-1 max-w-md">One IDE to Rule Them All • High-Performance Multi-Language Intelligence</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-4xl w-full min-w-0">
        {/* LEFT: QUICK ACTIONS */}
        <div className="bg-jb-panel border border-jb-border rounded-lg p-4 md:p-5 space-y-2.5 shadow-xl min-w-0">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-jb-textDim mb-2.5">Quick Actions</h3>

          <button
            onClick={handlePickFolder}
            className="w-full px-3 py-2.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded-md flex items-center gap-3 text-left group transition-colors min-w-0"
          >
            <div className="w-8 h-8 rounded bg-jb-blue/20 text-jb-blue flex items-center justify-center shrink-0">
              <FolderOpen className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-medium text-white text-[13px] group-hover:text-jb-blue truncate">Open Project in Explorer...</div>
              <div className="text-[11px] text-jb-textDim truncate">Browse and select any workspace directory</div>
            </div>
          </button>

          <button
            onClick={() => setSearchEverywhereOpen(true)}
            className="w-full px-3 py-2.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded-md flex items-center gap-3 text-left group transition-colors min-w-0"
          >
            <div className="w-8 h-8 rounded bg-jb-amber/20 text-jb-amber flex items-center justify-center shrink-0">
              <Search className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-medium text-white text-[13px] group-hover:text-jb-amber truncate">Search Everywhere</div>
              <div className="text-[11px] text-jb-textDim truncate">Double <kbd className="px-1 py-0.5 bg-jb-bg rounded border border-jb-border text-white text-[10px]">Shift</kbd> to search files, symbols, actions</div>
            </div>
          </button>

          <button
            onClick={() => { setActiveBottomTab('terminal'); setBottomWindowOpen(true); }}
            className="w-full px-3 py-2.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded-md flex items-center gap-3 text-left group transition-colors min-w-0"
          >
            <div className="w-8 h-8 rounded bg-jb-green/20 text-jb-green flex items-center justify-center shrink-0">
              <Terminal className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-medium text-white text-[13px] group-hover:text-jb-green truncate">Open Terminal</div>
              <div className="text-[11px] text-jb-textDim truncate">Integrated terminal, your default shell (<kbd className="text-[10px] text-white">{effectiveCombo('toggleTerminal')}</kbd>)</div>
            </div>
          </button>

          <button
            onClick={() => executeRun()}
            className="w-full px-3 py-2.5 bg-jb-sidebar hover:bg-jb-hover border border-jb-border rounded-md flex items-center gap-3 text-left group transition-colors min-w-0"
          >
            <div className="w-8 h-8 rounded bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
              <Play className="w-4 h-4 fill-emerald-400" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-medium text-white text-[13px] group-hover:text-emerald-400 truncate">Run Current Project</div>
              <div className="text-[11px] text-jb-textDim truncate">Auto-detects and runs toolchain (<kbd className="text-[10px] text-white">{effectiveCombo('run')}</kbd>)</div>
            </div>
          </button>
        </div>

        {/* RIGHT: RECENT WORKSPACES & SHORTCUTS */}
        <div className="flex flex-col gap-4 min-w-0">
          <div className="bg-jb-panel border border-jb-border rounded-lg p-4 md:p-5 shadow-xl flex-1 min-w-0 flex flex-col">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-jb-textDim mb-2.5">Recent Projects</h3>
            <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
              {loadingRecents ? (
                <div className="p-4 text-center text-jb-textDim text-[12px]">Scanning desktop projects...</div>
              ) : recentProjects.length === 0 ? (
                <div className="p-4 text-center text-jb-textDim text-[12px]">No desktop projects found</div>
              ) : (
                recentProjects.map((p) => (
                  <div
                    key={p.path}
                    onClick={() => setWorkspacePath(p.path)}
                    className="p-2.5 rounded hover:bg-jb-hover cursor-pointer border border-jb-border/30 group transition-colors min-w-0"
                  >
                    <div className="font-medium text-white text-[12.5px] group-hover:text-jb-blue flex items-center justify-between gap-2 min-w-0">
                      <span className="truncate">{p.name}</span>
                      <span className="text-[10.5px] text-jb-textDim font-mono shrink-0">{p.desc}</span>
                    </div>
                    <div className="text-[11px] text-jb-textDim truncate font-mono mt-0.5">{p.path}</div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="bg-jb-panel border border-jb-border rounded-lg p-3.5 md:p-4 shadow-xl min-w-0">
            <h4 className="text-[10.5px] font-semibold uppercase tracking-wider text-jb-textDim mb-2">Essential Keybindings</h4>
            <div className="grid grid-cols-2 gap-y-1 gap-x-2 text-[11px] text-jb-textDim">
              <div><kbd className="text-white">{effectiveCombo('run')}</kbd> Run Code</div>
              <div><kbd className="text-white">Ctrl+Alt+L</kbd> Reformat</div>
              <div><kbd className="text-white">{effectiveCombo('toolProject')}</kbd> Project Tree</div>
              <div><kbd className="text-white">{effectiveCombo('toolCommit')}</kbd> Commit Window</div>
              <div><kbd className="text-white">{effectiveCombo('pull')}</kbd> Git Pull</div>
              <div><kbd className="text-white">{effectiveCombo('push')}</kbd> Git Push</div>
            </div>
          </div>
        </div>
      </div>
      <Attribution />
    </div>
  );
};

const Attribution: React.FC = () => (
  <p className="mt-5 max-w-3xl text-center text-[10.5px] leading-relaxed text-jb-textDim/80 shrink-0">
    JetIDE is an independent project. It is not affiliated with, endorsed by or sponsored by JetBrains s.r.o.
    JetBrains, IntelliJ IDEA and other JetBrains product names are trademarks of their respective owner and are used here
    only to describe familiar keyboard conventions. Built with Monaco Editor (MIT), xterm.js (MIT), Lucide (ISC),
    ripgrep (MIT/Unlicense) and the JetBrains Mono font (SIL OFL 1.1). Language servers and extensions keep their own licences.
  </p>
);
