import React, { useEffect } from 'react';
import { ActiveBottomTab, ActiveRightToolWindow, ActiveToolWindow, TabItem } from '../types/ide';
import { navigateHistory } from '../store/navStore';
import { handleKeymapEvent } from '../utils/keymap';
import { debugClient } from '../utils/debugClient';
import { debugStore } from '../store/debugStore';
import { tabStore } from '../store/tabStore';

export const getActiveSelection = (): string => {
  try {
    const editor = (window as any).__jetide_active_editor;
    if (editor && typeof editor.getModel === 'function') {
      const selection = editor.getSelection();
      const model = editor.getModel();
      if (model && selection) {
        let text = model.getValueInRange(selection)?.trim();
        if (!text) {
          const word = model.getWordAtPosition(selection.getPosition());
          if (word?.word) text = word.word;
        }
        if (text) return text;
      }
    }
  } catch {}
  return window.getSelection()?.toString()?.trim() || '';
};

interface UseAppShortcutsParams {
  activeToolWindow: ActiveToolWindow;
  setActiveToolWindow: (tw: ActiveToolWindow) => void;
  bottomWindowOpen: boolean;
  setBottomWindowOpen: (open: boolean) => void;
  activeBottomTab: ActiveBottomTab;
  setActiveBottomTab: (tab: ActiveBottomTab) => void;
  setSearchEverywhereOpen: (open: boolean) => void;
  setFindInFilesQuery: React.Dispatch<React.SetStateAction<string>>;
  setFindInFilesScope: React.Dispatch<React.SetStateAction<string | null>>;
  setFindInFilesMode: React.Dispatch<React.SetStateAction<'find' | 'replace'>>;
  setFindInFilesOpen: React.Dispatch<React.SetStateAction<boolean>>;
  executeRun: () => Promise<void> | void;
  pull: () => Promise<void> | void;
  push: () => Promise<void> | void;
  pickFolder: () => Promise<string | null>;
  pickFile: () => Promise<string | null>;
  openFile: (path: string, name: string, opts?: any) => Promise<void>;
  closeTab: (id: string) => void;
  reopenClosedTab: () => Promise<void>;
  saveFile: (id: string) => Promise<void>;
  newScratch: () => Promise<void>;
  activeTabId: string | null;
  activeTab: TabItem | null;
  tabs: TabItem[];
  workspacePath: string;
  flushAutoSaves: () => Promise<void>;
  refreshTree: () => Promise<void>;
  refreshGit: () => Promise<void>;
  stopRun: () => Promise<void>;
  openRollbackModal: (initialFiles?: string[]) => void;
  toggleRightToolWindow: (tw: ActiveRightToolWindow) => void;
}

export function useAppShortcuts(p: UseAppShortcutsParams): void {
  const {
    activeToolWindow,
    setActiveToolWindow,
    bottomWindowOpen,
    setBottomWindowOpen,
    activeBottomTab,
    setActiveBottomTab,
    setSearchEverywhereOpen,
    setFindInFilesQuery,
    setFindInFilesScope,
    setFindInFilesMode,
    setFindInFilesOpen,
    executeRun,
    pull,
    push,
    pickFolder,
    pickFile,
    openFile,
    closeTab,
    reopenClosedTab,
    saveFile,
    newScratch,
    activeTabId,
    activeTab,
    tabs,
    workspacePath,
    flushAutoSaves,
    refreshTree,
    refreshGit,
    stopRun,
    openRollbackModal,
    toggleRightToolWindow,
  } = p;

  // Shortcuts forwarded by the editor (Monaco swallows Ctrl+K / Ctrl+Shift+K before the window sees them)
  useEffect(() => {
    const onShortcut = (e: Event) => {
      switch ((e as CustomEvent).detail) {
        case 'commit': setActiveToolWindow('commit'); break;
        case 'push': void push(); break;
        case 'branches': window.dispatchEvent(new CustomEvent('jetide:open-branches')); break;
        case 'git-menu': window.dispatchEvent(new CustomEvent('jetide:open-git-menu')); break;
      }
    };
    window.addEventListener('jetide:shortcut', onShortcut);
    return () => window.removeEventListener('jetide:shortcut', onShortcut);
  }, [push, setActiveToolWindow]);

  // One table for every keymap action: used by the key handler, Search Everywhere and the keymap editor
  const toggleBottom = (tab: ActiveBottomTab) => {
    if (bottomWindowOpen && activeBottomTab === tab) setBottomWindowOpen(false);
    else { setActiveBottomTab(tab); setBottomWindowOpen(true); }
  };
  const toggleTool = (tw: ActiveToolWindow) => setActiveToolWindow(activeToolWindow === tw ? 'none' : tw);
  const fire = (name: string) => () => { window.dispatchEvent(new CustomEvent(name)); };
  const openFind = (mode: 'find' | 'replace') => () => {
    const sel = getActiveSelection();
    if (sel) setFindInFilesQuery(sel);
    setFindInFilesScope(null);
    setFindInFilesMode(mode);
    setFindInFilesOpen(true);
  };
  const openSearch = () => setSearchEverywhereOpen(true);
  const runRef = React.useRef<Record<string, () => void>>({});
  runRef.current = {
    searchEverywhere: openSearch, actionSearch: openSearch, goToFile: openSearch,
    symbolSearch: () => { (window as any).__jetide_search_mode = 'symbols'; openSearch(); },
    recentFiles: () => { (window as any).__jetide_search_mode = 'recent'; openSearch(); },
    gotoLine: fire('jetide:goto-line'),
    findInFiles: openFind('find'), replaceInFiles: openFind('replace'),
    openFile: () => { void pickFile(); }, openFolder: () => { void pickFolder(); },
    viewLogs: () => {
      fetch('/api/env/detect')
        .then((r) => r.json())
        .then((d) => { if (d.env?.logFile) void openFile(d.env.logFile, 'backend.log', { isReadOnly: true, decompiledBanner: 'JetIDE backend log (read-only)' }); })
        .catch(() => {});
    },
    saveAll: () => {
      void (async () => {
        await flushAutoSaves();
        for (const t of tabs) if (!t.isReadOnly && tabStore.isModified(t.id)) await saveFile(t.id);
      })();
    },
    closeTab: () => { if (activeTabId) closeTab(activeTabId); },
    reopenTab: () => { void reopenClosedTab(); },
    newScratch: () => { void newScratch(); },
    settings: fire('jetide:open-settings'),
    reloadWindow: () => { void flushAutoSaves().finally(() => window.location.reload()); },
    refreshWorkspace: () => { void Promise.all([refreshTree(), refreshGit()]); },
    run: () => { void executeRun(); },
    editConfigurations: fire('jetide:open-run-configs'),
    toolProject: () => toggleTool('project'), toolBookmarks: () => toggleTool('bookmarks'),
    toolStructure: () => toggleTool('structure'), toolBuild: () => toggleTool('buildtools'),
    toolExtensions: () => toggleTool('extensions'),
    toolTodo: () => toggleTool('todo'),
    navBack: () => { void navigateHistory(-1, openFile); },
    navForward: () => { void navigateHistory(1, openFile); },
    toolCommit: () => toggleTool('commit'),
    toggleDatabase: () => toggleBottom('database'), toggleRun: () => toggleBottom('run'),
    toggleTests: () => toggleBottom('tests'), toggleProblems: () => toggleBottom('problems'),
    toggleGit: () => toggleBottom('git'), toggleTerminal: () => toggleBottom('terminal'),
    commit: () => setActiveToolWindow('commit'), rollback: () => openRollbackModal(), push: () => { void push(); }, pull: () => { void pull(); },
    branches: fire('jetide:open-branches'), gitMenu: fire('jetide:open-git-menu'),
    toggleAi: () => toggleRightToolWindow('ai'),
  };
  useEffect(() => {
    const on = (e: Event) => runRef.current[(e as CustomEvent).detail]?.();
    window.addEventListener('jetide:run-action', on);
    return () => window.removeEventListener('jetide:run-action', on);
  }, []);

  // mouse "back" / "forward" buttons walk the navigation history (like the browser / JetBrains IDEs)
  useEffect(() => {
    const swallow = (e: MouseEvent) => { if (e.button === 3 || e.button === 4) e.preventDefault(); };
    const up = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      runRef.current[e.button === 3 ? 'navBack' : 'navForward']?.();
    };
    window.addEventListener('mousedown', swallow);
    window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousedown', swallow); window.removeEventListener('mouseup', up); };
  }, []);

  // Global JetBrains Keybindings Listener
  useEffect(() => {
    let lastShiftRelease = 0;
    let shiftDownTime = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Inside the terminal, plain Ctrl+<key> belongs to the shell (Ctrl+R, Ctrl+P...). Alt and Ctrl+Shift still work.
      if ((e.target as HTMLElement)?.closest?.('.xterm') && !e.altKey && !(e.ctrlKey && e.shiftKey)) return;

      // Record initial shift down timestamp, ignoring OS key repeats
      if (e.key === 'Shift') {
        if (e.repeat || shiftDownTime > 0) return;
        shiftDownTime = Date.now();
        return;
      }

      // Any other key cancels shift double-tap detection
      shiftDownTime = 0;
      lastShiftRelease = 0;

      // User-configurable shortcuts (Settings > Keymap); the hardcoded handlers below stay as the fallback
      if (handleKeymapEvent(e, runRef.current)) return;

      // Ctrl+F while focus is outside the editor (tree, tabs, status bar): open the editor's find widget
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyF') {
        const t = e.target as HTMLElement;
        if (t?.closest?.('.monaco-editor') || ['INPUT', 'TEXTAREA'].includes(t?.tagName)) return;
        const ed = (window as any).__jetide_active_editor;
        if (ed?.getModel?.()) { e.preventDefault(); ed.focus(); ed.getAction('actions.find')?.run(); }
        return;
      }

      // Ctrl+Alt+S (Settings)
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === 'KeyS') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('jetide:open-settings'));
        return;
      }

      // Ctrl+\ (Toggle Right AI Assistant Panel)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'Backslash') {
        e.preventDefault();
        toggleRightToolWindow('ai');
        return;
      }

      // Ctrl+G (Go to Line)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'KeyG') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('jetide:goto-line'));
        return;
      }

      // Ctrl+O (Open File)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'KeyO') {
        e.preventDefault();
        pickFile();
        return;
      }

      // Ctrl+Shift+O (Open Folder / Project)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyO') {
        e.preventDefault();
        pickFolder();
        return;
      }

      // Ctrl+P or Ctrl+Shift+P (Quick Open / Command Palette)
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyP') {
        e.preventDefault();
        setSearchEverywhereOpen(true);
        return;
      }

      // Ctrl+Shift+A (Find Action / Search Everywhere)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyA') {
        e.preventDefault();
        setSearchEverywhereOpen(true);
        return;
      }

      // Ctrl+Shift+F (Find in Files)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyF') {
        e.preventDefault();
        const sel = getActiveSelection();
        if (sel) setFindInFilesQuery(sel);
        setFindInFilesScope(null);
        setFindInFilesMode('find');
        setFindInFilesOpen(true);
        return;
      }

      // Ctrl+Shift+R (Replace in Files)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyR') {
        e.preventDefault();
        const sel = getActiveSelection();
        if (sel) setFindInFilesQuery(sel);
        setFindInFilesScope(null);
        setFindInFilesMode('replace');
        setFindInFilesOpen(true);
        return;
      }

      // Ctrl+F4 (Close active tab)
      if ((e.ctrlKey || e.metaKey) && e.code === 'F4' && activeTabId) {
        e.preventDefault();
        closeTab(activeTabId);
        return;
      }

      // Ctrl+Shift+N (Go to file)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyN') {
        e.preventDefault();
        setSearchEverywhereOpen(true);
        return;
      }

      // Ctrl+F2: stop the debug session if there is one, otherwise the run process
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.code === 'F2') {
        e.preventDefault();
        if (debugStore.get().status !== 'idle') debugClient.command('stop'); else void stopRun();
        return;
      }

      // Debugger: F9 resume, F8 step over, F7 step into, Shift+F8 step out, Shift+F9 debug current file
      if (!e.ctrlKey && !e.metaKey && !e.altKey) {
        const debugging = debugStore.get().status !== 'idle';
        const cmd =
          e.code === 'F9' && !e.shiftKey ? 'continue' :
          e.code === 'F8' && !e.shiftKey ? 'next' :
          e.code === 'F7' && !e.shiftKey ? 'stepIn' :
          e.code === 'F8' && e.shiftKey ? 'stepOut' : null;
        if (cmd && debugging) { e.preventDefault(); debugClient.command(cmd as any); return; }
        if (e.code === 'F9' && e.shiftKey) {
          e.preventDefault();
          if (activeTab && !debugging) void flushAutoSaves().then(() => debugClient.start(activeTab.path, workspacePath));
          return;
        }
      }

      // Shift+F10 (Run)
      if (e.shiftKey && e.code === 'F10') {
        e.preventDefault();
        executeRun();
        return;
      }

      // Alt+1 (Toggle Project)
      if (e.altKey && e.code === 'Digit1') {
        e.preventDefault();
        setActiveToolWindow(activeToolWindow === 'project' ? 'none' : 'project');
        return;
      }

      // Alt+0 (Toggle Commit)
      if (e.altKey && e.code === 'Digit0') {
        e.preventDefault();
        setActiveToolWindow(activeToolWindow === 'commit' ? 'none' : 'commit');
        return;
      }

      // Alt+7 (Structure) / Alt+2 (Bookmarks)
      if (e.altKey && (e.code === 'Digit7' || e.code === 'Digit2')) {
        e.preventDefault();
        const tw = e.code === 'Digit7' ? 'structure' : 'bookmarks';
        setActiveToolWindow(activeToolWindow === tw ? 'none' : tw);
        return;
      }

      // Alt+6 (Problems)
      if (e.altKey && e.code === 'Digit6') {
        e.preventDefault();
        if (bottomWindowOpen && activeBottomTab === 'problems') {
          setBottomWindowOpen(false);
        } else {
          setActiveBottomTab('problems');
          setBottomWindowOpen(true);
        }
        return;
      }

      // Alt+F12 (Toggle Terminal)
      if (e.altKey && e.code === 'F12') {
        e.preventDefault();
        if (bottomWindowOpen && activeBottomTab === 'terminal') {
          setBottomWindowOpen(false);
        } else {
          setActiveBottomTab('terminal');
          setBottomWindowOpen(true);
        }
        return;
      }

      // Alt+4 (Toggle Run Console)
      if (e.altKey && e.code === 'Digit4') {
        e.preventDefault();
        if (bottomWindowOpen && activeBottomTab === 'run') {
          setBottomWindowOpen(false);
        } else {
          setActiveBottomTab('run');
          setBottomWindowOpen(true);
        }
        return;
      }

      // Alt+9 (Toggle Git Log)
      if (e.altKey && e.code === 'Digit9') {
        e.preventDefault();
        if (bottomWindowOpen && activeBottomTab === 'git') {
          setBottomWindowOpen(false);
        } else {
          setActiveBottomTab('git');
          setBottomWindowOpen(true);
        }
        return;
      }

      // Ctrl+K (Commit), Ctrl+Alt+Z (Rollback), Ctrl+Shift+` (Branches), Alt+` (VCS operations = Git menu)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === 'KeyK') {
        e.preventDefault();
        setActiveToolWindow('commit');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === 'KeyZ') {
        e.preventDefault();
        openRollbackModal();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'Backquote') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('jetide:open-branches'));
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'Backquote') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('jetide:open-git-menu'));
        return;
      }

      // Ctrl+T (Update Project / Pull)
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyT') {
        e.preventDefault();
        pull();
        return;
      }

      // Ctrl+Shift+K (Push)
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'KeyK') {
        e.preventDefault();
        push();
        return;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        const now = Date.now();
        const pressDuration = now - shiftDownTime;
        // Only count quick distinct taps (< 250ms press duration)
        if (shiftDownTime > 0 && pressDuration < 250) {
          if (now - lastShiftRelease < 350) {
            setSearchEverywhereOpen(true);
            lastShiftRelease = 0;
          } else {
            lastShiftRelease = now;
          }
        } else {
          lastShiftRelease = 0;
        }
        shiftDownTime = 0;
      }
    };

    const handleBlur = () => { shiftDownTime = 0; lastShiftRelease = 0; };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [
    activeToolWindow,
    bottomWindowOpen,
    activeBottomTab,
    setActiveToolWindow,
    setBottomWindowOpen,
    setActiveBottomTab,
    setSearchEverywhereOpen,
    executeRun,
    pull,
    push,
    pickFile,
    pickFolder,
    closeTab,
    activeTabId,
    activeTab?.path,
    workspacePath,
    flushAutoSaves,
    stopRun,
    toggleRightToolWindow,
  ]);
}
