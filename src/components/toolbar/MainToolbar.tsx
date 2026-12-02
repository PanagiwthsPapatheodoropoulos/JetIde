import React, { useState, useRef, useEffect } from 'react';
import { useIDE } from '../../context/IDEContext';
import {
  GitBranchIcon,
  GitPullArrowIcon,
  GitPushArrowIcon,
  ChevronDownIcon,
} from '../icons/JetBrainsIcons';
import { BranchPopup } from './BranchPopup';
import { ProjectSwitcherPopup } from './ProjectSwitcherPopup';
import { RunConfigModal } from '../modals/RunConfigModal';
import { SettingsModal, SectionId } from '../modals/SettingsModal';
import { revealInFileManager } from '../../utils/reveal';
import { RunConfig } from '../../types/ide';
import { Search, Settings, Minus, Square, X, FileSearch } from 'lucide-react';
import { useIsRunning } from '../../store/runStore';
import { debugClient } from '../../utils/debugClient';
import { promptDialog } from '../../utils/dialogs';
import { postJson } from '../../utils/api';
import { debugStore } from '../../store/debugStore';
import { GitMenu } from './GitMenu';
import { tip, useKeymapVersion } from '../../utils/keymap';
import { isNative, native } from '../../utils/native';
import { MainMenuDropdown } from './main/MainMenuDropdown';
import { RunDebugControlPill } from './main/RunDebugControlPill';
import { DeviceSelectorPill } from './main/DeviceSelectorPill';
import { UserProfileMenu } from './main/UserProfileMenu';

const NO_DRAG = 'button, a, input, select, textarea, [role="button"], .app-region-no-drag';
const isDragSurface = (e: React.MouseEvent<HTMLElement>) =>
  e.currentTarget.contains(e.target as Node) && !(e.target as HTMLElement | null)?.closest?.(NO_DRAG);

export const MainToolbar: React.FC = () => {
  useKeymapVersion();
  const {
    workspacePath,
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

  const [activeConfig] = useState<RunConfig | null>(null);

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

  useEffect(() => {
    if (!menuOpen && !projectMenuOpen && !profileMenuOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setProjectMenuOpen(false);
        setProfileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [menuOpen, projectMenuOpen, profileMenuOpen]);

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
    if (isNative) { native.newWindow('?newwin=1'); return; }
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
    if (isNative) {
      native[action]();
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
    <>
    <header
      className="h-10 bg-jb-titlebar text-jb-titlebarText border-b border-jb-titlebarBorder flex items-center justify-between pl-3.5 pr-0 text-[13px] select-none shrink-0 z-40 relative app-region-drag"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      onMouseDown={(e) => {
        // Tauri has no CSS app-region: start a native drag (a double click is left to onDoubleClick)
        if (isNative && e.button === 0 && e.detail === 1 && isDragSurface(e)) native.startDrag();
      }}
      onDoubleClick={(e) => {
        if (isDragSurface(e)) handleWindowControl('maximize');
      }}
    >
      {/* LEFT SECTION */}
      <div
        className="flex items-center gap-3 shrink-0 app-region-no-drag"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        <MainMenuDropdown
          menuContainerRef={menuContainerRef}
          menuOpen={menuOpen}
          onToggleMenu={() => setMenuOpen(!menuOpen)}
          onNewWindow={handleNewWindow}
          onConnectSsh={handleConnectSsh}
          onPickFile={handlePickFile}
          onPickFolder={handlePickFolder}
          onNewScratch={() => { setMenuOpen(false); void newScratch(); }}
          onOpenSettings={() => { setMenuOpen(false); setSettingsModalOpen(true); }}
          onOpenRunConfigs={() => { setMenuOpen(false); setRunConfigModalOpen(true); }}
          onRevealInExplorer={handleRevealInExplorer}
          onShowLogs={handleShowLogs}
        />

        {/* Project Selector Pill */}
        <div ref={projectContainerRef} className="relative">
          <button
            onClick={() => setProjectMenuOpen(!projectMenuOpen)}
            className="jb-pill flex items-center gap-2 px-2.5 py-1 hover:bg-jb-hover hover:border-jb-borderLight text-white text-[12px] font-medium transition-colors"
          >
            <span className="w-4 h-4 rounded bg-gradient-to-br from-[#F97316] to-[#C2410C] text-white flex items-center justify-center text-[10px] font-bold shrink-0 shadow-sm">
              {projectInitial}
            </span>
            <span className="max-w-[130px] truncate">{projectName}</span>
            <ChevronDownIcon className="w-2.5 h-2.5 text-jb-textDim shrink-0" />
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
                className="jb-pill flex items-center gap-2 px-2.5 py-1 hover:bg-jb-hover hover:border-jb-borderLight text-jb-text text-[12px] transition-colors"
                title="Git Branches"
              >
                <GitBranchIcon className="w-3.5 h-3.5 text-jb-textMuted shrink-0" />
                <span className="max-w-[140px] truncate font-medium text-white">{currentBranch}</span>
                <ChevronDownIcon className="w-2.5 h-2.5 text-jb-textDim shrink-0" />
              </button>

              {branchPopupOpen && <BranchPopup onClose={() => setBranchPopupOpen(false)} />}
            </div>

            {/* Git Action Arrows */}
            <div className="jb-pill flex items-center gap-0.5 px-1 py-0.5">
              <button
                onClick={pull}
                className="p-1 rounded hover:bg-jb-hover transition-colors flex items-center gap-1 tabular-nums"
                title={tip(`Update Project / Pull${gitStatus?.behind ? ` (${gitStatus.behind} incoming)` : ''}`, 'pull')}
              >
                <GitPullArrowIcon className="w-3.5 h-3.5" />
                {!!gitStatus?.behind && <span className="text-[10px] font-semibold text-jb-blue">{gitStatus.behind}</span>}
              </button>

              <button
                onClick={push}
                className="p-1 rounded hover:bg-jb-hover transition-colors flex items-center gap-1 tabular-nums"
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
            className="flex items-center gap-2 px-2.5 py-1 rounded-md bg-jb-sidebar hover:bg-jb-hover border border-dashed border-jb-border text-jb-textDim hover:text-white text-[11.5px] transition-colors"
            title="Project has no Git repository. Click to initialize Git (git init)"
          >
            <GitBranchIcon className="w-3.5 h-3.5 opacity-60 shrink-0" />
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
      <div className="h-full flex items-center gap-1.5 shrink-0">
        <DeviceSelectorPill />
        <RunDebugControlPill
          activeConfigName={activeConfigName}
          isRunning={isRunning}
          onOpenRunConfigs={() => setRunConfigModalOpen(true)}
          onRun={() => executeRun(effectiveRunConfig || activeTab?.path)}
          onDebug={async () => {
            if (debugStore.get().status !== 'idle') { debugClient.command('stop'); return; }
            if (!activeTab) return;
            await flushAutoSaves();
            debugClient.start(activeTab.path, workspacePath);
          }}
          onStop={stopRun}
        />

        <UserProfileMenu
          profileContainerRef={profileContainerRef}
          profileMenuOpen={profileMenuOpen}
          onToggleProfileMenu={() => setProfileMenuOpen(!profileMenuOpen)}
          onOpenSettingsSection={(section) => {
            setProfileMenuOpen(false);
            setSettingsSection(section);
            setSettingsModalOpen(true);
          }}
        />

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
          className="h-full flex items-center ml-1.5 border-l border-jb-border app-region-no-drag"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          <button
            onClick={() => handleWindowControl('minimize')}
            className="w-[46px] h-full flex items-center justify-center hover:bg-jb-hover text-jb-textMuted hover:text-white transition-colors"
            title="Minimize"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => handleWindowControl('maximize')}
            className="w-[46px] h-full flex items-center justify-center hover:bg-jb-hover text-jb-textMuted hover:text-white transition-colors"
            title="Maximize / Toggle Fullscreen"
          >
            <Square className="w-3 h-3" />
          </button>
          <button
            onClick={() => handleWindowControl('close')}
            className="w-[46px] h-full flex items-center justify-center hover:bg-[#c42b1c] active:bg-[#b22719] text-jb-textMuted hover:text-white transition-colors"
            title="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>

      {/* MODALS (outside <header> so portal synthetic events never bubble into titlebar drag/maximize) */}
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
    </>
  );
};
