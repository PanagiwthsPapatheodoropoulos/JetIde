import React, { useState, useRef, useEffect } from 'react';
import { useIDE } from '../../context/IDEContext';
import {
  JetIDELogo,
  GitBranchIcon,
  GitPullArrowIcon,
  GitPushArrowIcon,
  RunPlayIcon,
  DebugBugIcon,
  StopSquareIcon,
  ChevronDownIcon,
  InspectionsCheckIcon
} from '../icons/JetBrainsIcons';
import { BranchPopup } from './BranchPopup';
import { ProjectSwitcherPopup } from './ProjectSwitcherPopup';
import { RunConfigModal } from '../modals/RunConfigModal';
import { SettingsModal, SectionId } from '../modals/SettingsModal';
import { getRevealLabel, revealInFileManager } from '../../utils/reveal';
import { RunConfig } from '../../types/ide';
import { Search, Settings, Minus, Square, X, User, Menu, FolderOpen, Folder, Play, FileText, ExternalLink, FileSearch, Users, Keyboard, Palette } from 'lucide-react';
import { useIsRunning } from '../../store/runStore';
import { debugClient } from '../../utils/debugClient';
import { promptDialog } from '../../utils/dialogs';
import { postJson } from '../../utils/api';
import { debugStore } from '../../store/debugStore';
import { GitMenu } from './GitMenu';
import { tip, useKeymapVersion, effectiveCombo } from '../../utils/keymap';

export const MainToolbar: React.FC = () => {
  useKeymapVersion();
  const {
    workspacePath,
    setWorkspacePath,
    openFile,
    pickFolder,
    pickFile,
    newScratch,
    gitBranches,
    gitStatus,
    pull,
    push,
    executeRun,
    stopRun,
    setSearchEverywhereOpen,
    activeTab,
    gitNotification,
    initGitRepo,
    selectedRunConfig,
    setSelectedRunConfig,
    flushAutoSaves,
    notify,
  } = useIDE();
  const isRunning = useIsRunning();

  const [branchPopupOpen, setBranchPopupOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const [runConfigModalOpen, setRunConfigModalOpen] = useState(false);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SectionId | undefined>(undefined);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);

  const [activeConfig, setActiveConfig] = useState<RunConfig | null>(null);

  const projectContainerRef = useRef<HTMLDivElement>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);
  const profileContainerRef = useRef<HTMLDivElement>(null);

  const isGit = gitStatus?.isGit;
  const currentBranch = gitBranches?.current || gitStatus?.branch || 'main';
  const projectName = workspacePath ? (workspacePath.split(/[\\/]/).pop() || 'Project') : 'Open Project';
  const projectInitial = workspacePath ? (projectName[0] || 'P').toUpperCase() : '+';

  const effectiveRunConfig = selectedRunConfig || activeConfig;
  const activeConfigName = effectiveRunConfig?.name || (activeTab ? activeTab.name : 'Current File');

  useEffect(() => {
    const open = () => setBranchPopupOpen(true);
    window.addEventListener('jetide:open-branches', open);
    return () => window.removeEventListener('jetide:open-branches', open);
  }, []);

  useEffect(() => {
    const open = () => setRunConfigModalOpen(true);
    window.addEventListener('jetide:open-run-configs', open);
    return () => window.removeEventListener('jetide:open-run-configs', open);
  }, []);

  useEffect(() => {
    const open = (e: any) => {
      if (e?.detail?.section) setSettingsSection(e.detail.section);
      setSettingsModalOpen(true);
    };
    window.addEventListener('jetide:open-settings', open);
    return () => window.removeEventListener('jetide:open-settings', open);
  }, []);

  // Close menus on outside click
  useEffect(() => {
    if (!projectMenuOpen) return;
    const handleOutsideProject = (e: MouseEvent) => {
      if (projectContainerRef.current && !projectContainerRef.current.contains(e.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleOutsideProject);
    }, 50);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutsideProject);
    };
  }, [projectMenuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutsideMenu = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleOutsideMenu);
    }, 50);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutsideMenu);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!profileMenuOpen) return;
    const handleOutsideProfile = (e: MouseEvent) => {
      if (profileContainerRef.current && !profileContainerRef.current.contains(e.target as Node)) {
        setProfileMenuOpen(false);
      }
    };
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleOutsideProfile);
    }, 50);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutsideProfile);
    };
  }, [profileMenuOpen]);

  // UNIFIED NATIVE FOLDER PICKER
  const handlePickFolder = async () => {
    setProjectMenuOpen(false);
    setMenuOpen(false);
    await pickFolder();
  };

  // UNIFIED NATIVE FILE PICKER
  const handlePickFile = async () => {
    setProjectMenuOpen(false);
    setMenuOpen(false);
    await pickFile();
  };

  // NEW WINDOW (Electron if the preload exposes newWindow(), otherwise a second browser window with an empty workspace)
  const handleNewWindow = () => {
    setMenuOpen(false);
    const api = (window as any).electronAPI;
    if (api?.newWindow) { api.newWindow(); return; }
    window.open(window.location.href.split(/[?#]/)[0] + '?newwin=1', '_blank');
  };

  const handleConnectSsh = async () => {
    setMenuOpen(false);
    const host = (await promptDialog('SSH host (user@host, or a Host from ~/.ssh/config). Key or agent authentication is required:'))?.trim();
    if (!host) return;
    try { await postJson('/api/remote/connect', { host }); notify(`Connecting to ${host}…`); }
    catch (e: any) { notify(`✗ ${e.message}`); }
  };

  // REVEAL IN FILE MANAGER
  const handleRevealInExplorer = () => {
    setProjectMenuOpen(false);
    setMenuOpen(false);
    revealInFileManager(activeTab ? activeTab.path : workspacePath);
  };

  const handleShowLogs = () => {
    setMenuOpen(false);
    fetch('/api/env/detect')
      .then((r) => r.json())
      .then((d) => {
        if (d.env?.logFile) revealInFileManager(d.env.logFile);
      })
      .catch(() => {});
  };

  useEffect(() => {
    const onFs = () => {
      const kb = (navigator as any).keyboard;
      if (document.fullscreenElement) kb?.lock?.(['Escape'])?.catch?.(() => {});
      else kb?.unlock?.();
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // DYNAMIC WINDOW CONTROLS (Electron + Browser Fullscreen Support)
  const handleWindowControl = (action: 'minimize' | 'maximize' | 'close') => {
    const api = (window as any).electronAPI;
    if (api && typeof api[action] === 'function') {
      api[action]();
      return;
    }

    const kb = (navigator as any).keyboard;
    if (action === 'maximize') {
      if (!document.fullscreenElement) {
        // Esc now reaches the IDE (Search Everywhere, dialogs, find widget). Hold Esc to leave fullscreen.
        document.documentElement.requestFullscreen()
          .then(() => kb?.lock?.(['Escape'])?.catch?.(() => {}))
          .catch(() => {});
      } else {
        kb?.unlock?.();
        document.exitFullscreen().catch(() => {});
      }
    } else if (action === 'minimize') {
      if (document.fullscreenElement) {
        kb?.unlock?.();
        document.exitFullscreen().catch(() => {});
      }
    } else if (action === 'close') {
      window.close();
    }
  };

  return (
    <header
      className="h-10 bg-jb-titlebar text-jb-titlebarText border-b border-jb-titlebarBorder flex items-center justify-between px-2 text-[13px] select-none shrink-0 z-40 relative app-region-drag"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      onDoubleClick={(e) => {
        if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('app-region-drag') || (e.target as HTMLElement).tagName === 'HEADER') {
          handleWindowControl('maximize');
        }
      }}
    >
      {/* LEFT SECTION */}
      <div
        className="flex items-center gap-2 shrink-0 app-region-no-drag"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {/* IntelliJ Logo & Main Menu */}
        <div ref={menuContainerRef} className="relative flex items-center">
          <div className="flex items-center gap-1 cursor-pointer" onClick={() => setMenuOpen(!menuOpen)}>
            <JetIDELogo className="w-5 h-5" />
            <Menu className="w-3.5 h-3.5 text-jb-textMuted hover:text-white" />
          </div>

          {/* Main Menu Dropdown */}
          {menuOpen && (
            <div
              className="absolute top-8 left-0 bg-jb-menu border border-jb-border shadow-2xl py-1 z-50 w-72 text-[13px] rounded-lg"
            >
              <div onClick={handleNewWindow} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-b border-jb-border">
                <span>New Window</span>
              </div>
              <div onClick={handleConnectSsh} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-b border-jb-border">
                <span>Connect to SSH Host...</span>
              </div>
              <div onClick={handlePickFile} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
                <span>Open File...</span>
                <span className="text-jb-textDim text-[11px]">{effectiveCombo('openFile')}</span>
              </div>
              <div onClick={handlePickFolder} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
                <span>Open Folder...</span>
                <span className="text-jb-textDim text-[11px]">{effectiveCombo('openFolder')}</span>
              </div>
              <div onClick={() => { setMenuOpen(false); void newScratch(); }} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
                <span>New Scratch File...</span>
                <span className="text-jb-textDim text-[11px]">{effectiveCombo('newScratch')}</span>
              </div>
              <div onClick={() => { setMenuOpen(false); setSettingsModalOpen(true); }} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-t border-jb-border">
                <span>Settings...</span>
                <span className="text-jb-textDim text-[11px]">{effectiveCombo('settings')}</span>
              </div>
              <div onClick={() => { setMenuOpen(false); setRunConfigModalOpen(true); }} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
                <span>Edit Configurations...</span>
                <span className="text-jb-textDim text-[11px]">{effectiveCombo('editConfigurations')}</span>
              </div>
              <div onClick={handleRevealInExplorer} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between border-t border-jb-border">
                <span>{getRevealLabel()}</span>
              </div>
              <div onClick={handleShowLogs} className="px-3 py-1.5 hover:bg-jb-hover cursor-pointer flex justify-between">
                <span>Show Logs in Explorer</span>
              </div>
            </div>
          )}
        </div>

        {/* Project Selector Pill */}
        <div ref={projectContainerRef} className="relative">
          <button
            onClick={() => setProjectMenuOpen(!projectMenuOpen)}
            className="flex items-center gap-1.5 px-2 py-1 rounded bg-jb-sidebar hover:bg-jb-hover border border-jb-border text-white text-[12px] font-medium transition-colors"
          >
            <span className="w-4 h-4 rounded bg-[#E65100] text-white flex items-center justify-center text-[10px] font-bold">
              {projectInitial}
            </span>
            <span className="max-w-[120px] truncate">{projectName}</span>
            <ChevronDownIcon className="w-2.5 h-2.5 text-jb-textDim" />
          </button>

          {/* Project & Explorer Menu */}
          {projectMenuOpen && (
            <ProjectSwitcherPopup onClose={() => setProjectMenuOpen(false)} />
          )}
        </div>

        {/* VCS Branch Pill / Init Repo */}
        {isGit ? (
          <>
            <div className="relative">
              <button
                onClick={() => setBranchPopupOpen(!branchPopupOpen)}
                className="flex items-center gap-1.5 px-2 py-1 rounded bg-jb-sidebar hover:bg-jb-hover border border-jb-border text-jb-text text-[12px] transition-colors"
                title="Git Branches"
              >
                <GitBranchIcon className="w-3.5 h-3.5 text-jb-textMuted" />
                <span className="max-w-[140px] truncate font-medium text-white">{currentBranch}</span>
                <ChevronDownIcon className="w-2.5 h-2.5 text-jb-textDim" />
              </button>

              {branchPopupOpen && <BranchPopup onClose={() => setBranchPopupOpen(false)} />}
            </div>

            {/* Git Action Arrows */}
            <div className="flex items-center gap-0.5 bg-jb-sidebar border border-jb-border rounded px-1 py-0.5">
              <button
                onClick={pull}
                className="p-1 rounded hover:bg-jb-hover transition-colors flex items-center gap-0.5"
                title={tip(`Update Project / Pull${gitStatus?.behind ? ` (${gitStatus.behind} incoming)` : ''}`, 'pull')}
              >
                <GitPullArrowIcon className="w-3.5 h-3.5" />
                {!!gitStatus?.behind && <span className="text-[10px] font-semibold text-jb-blue">{gitStatus.behind}</span>}
              </button>

              <button
                onClick={push}
                className="p-1 rounded hover:bg-jb-hover transition-colors flex items-center gap-0.5"
                title={tip(`Push Commits${gitStatus?.ahead ? ` (${gitStatus.ahead} outgoing)` : ''}`, 'push')}
              >
                <GitPushArrowIcon className="w-3.5 h-3.5" />
                {!!gitStatus?.ahead && <span className="text-[10px] font-semibold text-jb-green">{gitStatus.ahead}</span>}
              </button>
            </div>
          </>
        ) : (
          <button
            onClick={initGitRepo}
            className="flex items-center gap-1.5 px-2 py-1 rounded bg-jb-sidebar hover:bg-jb-hover border border-dashed border-jb-border text-jb-textDim hover:text-white text-[11.5px] transition-colors"
            title="Project has no Git repository. Click to initialize Git (git init)"
          >
            <GitBranchIcon className="w-3.5 h-3.5 opacity-60" />
            <span>Enable VCS (git init)</span>
          </button>
        )}

        <GitMenu />

        {/* git / IDE notifications are shown by <ToastHost /> (bottom-left) */}
      </div>

      {/* CENTER / BREADCRUMB */}
      <div
        className="flex-1 flex justify-center items-center text-[12px] text-jb-textDim px-3 truncate min-w-0 h-full app-region-drag"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {activeTab ? (
          <span className="truncate">
            {activeTab.path.split(/[\\/]/).join(' › ')}
          </span>
        ) : null}
      </div>

      {/* RIGHT SECTION: RUN CONFIGS, DEBUG, SEARCH, SETTINGS, WINDOW CONTROLS */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Run Configuration Pill */}
        <div className="flex items-center bg-jb-sidebar border border-jb-border rounded overflow-hidden">
          <button
            onClick={() => setRunConfigModalOpen(true)}
            className="flex items-center gap-1 px-2.5 py-1 hover:bg-jb-hover text-white text-[12px] font-medium"
            title={tip('Edit Configurations', 'editConfigurations')}
          >
            <span className="max-w-[130px] truncate">{activeConfigName}</span>
            <ChevronDownIcon className="w-2.5 h-2.5 text-jb-textDim" />
          </button>

          {/* Big Green Run Play Triangle */}
          <button
            onClick={() => executeRun(effectiveRunConfig || activeTab?.path)}
            className="p-1.5 hover:bg-jb-hover transition-colors border-l border-jb-border"
            title={tip('Run', 'run')}
          >
            <RunPlayIcon className="w-3.5 h-3.5" />
          </button>

          {/* Green Debug Bug */}
          <button
            onClick={async () => {
              if (debugStore.get().status !== 'idle') { debugClient.command('stop'); return; }
              if (!activeTab) return;
              await flushAutoSaves();
              debugClient.start(activeTab.path, workspacePath);
            }}
            className="p-1.5 hover:bg-jb-hover transition-colors"
            title="Debug (Shift+F9)"
          >
            <DebugBugIcon className="w-3.5 h-3.5" />
          </button>

          {/* Red Stop Square */}
          {isRunning && (
            <button
              onClick={stopRun}
              className="p-1.5 hover:bg-jb-hover transition-colors"
              title="Stop Process (Ctrl+F2)"
            >
              <StopSquareIcon className="w-3.5 h-3.5 animate-pulse" />
            </button>
          )}
        </div>

        {/* User Profile */}
        <div ref={profileContainerRef} className="relative">
          <button
            onClick={() => setProfileMenuOpen(!profileMenuOpen)}
            className={`p-1.5 rounded hover:bg-jb-hover transition-colors ${profileMenuOpen ? 'bg-jb-hover text-white' : 'text-jb-textMuted hover:text-white'}`}
            title="User Profile & Personas"
          >
            <User className="w-3.5 h-3.5" />
          </button>

          {profileMenuOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-60 bg-jb-panel border border-jb-border rounded-lg shadow-2xl py-1.5 z-50 text-[12px] animate-fade-in select-none app-region-no-drag">
              <div className="px-3 py-2 border-b border-jb-border/60 flex items-center gap-2.5">
                <div className="w-7 h-7 rounded-full bg-jb-blue/20 text-jb-blue border border-jb-blue/40 flex items-center justify-center font-bold text-[12px]">
                  J
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-white font-medium truncate">JetIDE Workspace</div>
                  <div className="text-[10.5px] text-jb-textDim truncate">Active Persona: Default</div>
                </div>
              </div>

              <div className="py-1">
                <button
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setSettingsSection('profiles');
                    setSettingsModalOpen(true);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
                >
                  <Users className="w-3.5 h-3.5 text-jb-amber" />
                  <span>Profiles & Persona Packs</span>
                </button>
                <button
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setSettingsSection('keymap');
                    setSettingsModalOpen(true);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
                >
                  <Keyboard className="w-3.5 h-3.5 text-jb-blue" />
                  <span>Keyboard Shortcuts (Keymap)</span>
                </button>
                <button
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setSettingsSection('appearance');
                    setSettingsModalOpen(true);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
                >
                  <Palette className="w-3.5 h-3.5 text-purple-400" />
                  <span>Appearance & Themes</span>
                </button>
              </div>

              <div className="border-t border-jb-border/60 pt-1 mt-1">
                <button
                  onClick={() => {
                    setProfileMenuOpen(false);
                    setSettingsSection('editor');
                    setSettingsModalOpen(true);
                  }}
                  className="w-full text-left px-3 py-1.5 hover:bg-jb-hover text-jb-text hover:text-white flex items-center gap-2 transition-colors"
                >
                  <Settings className="w-3.5 h-3.5 text-jb-textDim" />
                  <span>Settings...</span>
                  <span className="ml-auto text-[10px] text-jb-textDim font-mono">Ctrl+Alt+S</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Search Everywhere (Double-Shift) */}
        <button
          onClick={() => setSearchEverywhereOpen(true)}
          className="p-1.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"
          title="Search Everywhere (Double Shift)"
        >
          <Search className="w-3.5 h-3.5" />
        </button>

        {/* Find in Files (Ctrl+Shift+F) */}
        <button
          onClick={() => window.dispatchEvent(new CustomEvent('jetide:open-find-in-files', { detail: { mode: 'find' } }))}
          className="p-1.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"
          title="Find in Files (Ctrl+Shift+F)"
        >
          <FileSearch className="w-3.5 h-3.5" />
        </button>

        {/* Settings (Ctrl+Alt+S) */}
        <button
          onClick={() => {
            setSettingsSection('editor');
            setSettingsModalOpen(true);
          }}
          className="p-1.5 rounded hover:bg-jb-hover text-jb-textMuted hover:text-white"
          title="Settings (Ctrl+Alt+S)"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        {/* Window Controls */}
        <div
          className="flex items-center ml-2 border-l border-jb-border pl-1 app-region-no-drag"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            onClick={() => handleWindowControl('minimize')}
            className="w-7 h-7 flex items-center justify-center hover:bg-jb-hover text-jb-textDim hover:text-white"
            title="Minimize"
          >
            <Minus className="w-3 h-3" />
          </button>
          <button
            onClick={() => handleWindowControl('maximize')}
            className="w-7 h-7 flex items-center justify-center hover:bg-jb-hover text-jb-textDim hover:text-white"
            title="Maximize / Toggle Fullscreen"
          >
            <Square className="w-2.5 h-2.5" />
          </button>
          <button
            onClick={() => handleWindowControl('close')}
            className="w-7 h-7 flex items-center justify-center hover:bg-red-600 text-jb-textDim hover:text-white"
            title="Close"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* MODALS */}
      <RunConfigModal
        isOpen={runConfigModalOpen}
        onClose={() => setRunConfigModalOpen(false)}
        onSelectConfig={(cfg) => setSelectedRunConfig(cfg)}
      />

      <SettingsModal
        isOpen={settingsModalOpen}
        onClose={() => {
          setSettingsModalOpen(false);
          setSettingsSection(undefined);
        }}
        initialSection={settingsSection}
      />
    </header>
  );
};
