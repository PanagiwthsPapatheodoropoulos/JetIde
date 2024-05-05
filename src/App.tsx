import React, { useEffect, useState } from 'react';
import { IDEProvider, useIDE } from './context/IDEContext';
import { MainToolbar } from './components/toolbar/MainToolbar';
import { ToolWindowStripe } from './components/toolwindows/ToolWindowStripe';
import { ProjectTree } from './components/toolwindows/project/ProjectTree';
import { CommitWindow } from './components/toolwindows/commit/CommitWindow';
import { StructureWindow } from './components/toolwindows/structure/StructureWindow';
import { BookmarksWindow } from './components/toolwindows/bookmarks/BookmarksWindow';
import { BuildToolsWindow } from './components/toolwindows/buildtools/BuildToolsWindow';
import { ExtensionsWindow } from './components/toolwindows/extensions/ExtensionsWindow';
import { TodoWindow } from './components/toolwindows/todo/TodoWindow';
import { navigateHistory } from './store/navStore';
import { handleKeymapEvent } from './utils/keymap';
import { ActiveBottomTab, ActiveToolWindow } from './types/ide';
import { EditorTabs } from './components/editor/EditorTabs';
import { MonacoEditor } from './components/editor/MonacoEditor';
import { BottomToolWindow } from './components/bottombar/BottomToolWindow';
import { StatusBar } from './components/statusbar/StatusBar';
const SearchEverywhereModal = React.lazy(() => import('./components/search/SearchEverywhereModal').then((m) => ({ default: m.SearchEverywhereModal })));
const FindInFilesModal = React.lazy(() => import('./components/search/FindInFilesModal').then((m) => ({ default: m.FindInFilesModal })));
const PushModal = React.lazy(() => import('./components/modals/GitDialogs').then((m) => ({ default: m.PushModal })));
const RollbackModal = React.lazy(() => import('./components/modals/RollbackModal').then((m) => ({ default: m.RollbackModal })));
const LocalHistoryModal = React.lazy(() => import('./components/modals/LocalHistoryModal').then((m) => ({ default: m.LocalHistoryModal })));
const CompareBranchesModal = React.lazy(() => import('./components/modals/CompareBranchesModal').then((m) => ({ default: m.CompareBranchesModal })));
const InteractiveRebaseModal = React.lazy(() => import('./components/modals/InteractiveRebaseModal').then((m) => ({ default: m.InteractiveRebaseModal })));
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { debugClient } from './utils/debugClient';
import { debugStore } from './store/debugStore';
import { ToastHost } from './components/common/ToastHost';
import { FirstRunCheck } from './components/modals/FirstRunCheck';
import { GitPromptDialog } from './components/modals/GitPromptDialog';
import { OpenFolderModal } from './components/modals/OpenFolderModal';
import { tabStore } from './store/tabStore';
import { DiffViewerModal } from './components/editor/DiffViewerModal';
import { TextDiffModal, CompareRequest } from './components/editor/TextDiffModal';

const IDEShell: React.FC = () => {
  const {
    activeToolWindow,
    setActiveToolWindow,
    bottomWindowOpen,
    setBottomWindowOpen,
    activeBottomTab,
    setActiveBottomTab,
    searchEverywhereOpen,
    setSearchEverywhereOpen,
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
    stopRun,
    pushNow,
    gitStatus,
    rollbackModalOpen,
    openRollbackModal,
  } = useIDE();

  const [pushOpen, setPushOpen] = useState(false);
  const [openFolderOpen, setOpenFolderOpen] = useState(false);
  const [diffReq, setDiffReq] = useState<{ file: string; ref: string } | null>(null);
  const [compareReq, setCompareReq] = useState<CompareRequest | null>(null);
  useEffect(() => {
    const openFolder = () => setOpenFolderOpen(true);
    const showDiff = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (typeof d?.file === 'string') setDiffReq({ file: d.file, ref: d.ref || 'HEAD' });
    };
    const showCompare = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d && typeof d.originalText === 'string' && typeof d.modifiedText === 'string') {
        setCompareReq(d);
      }
    };
    window.addEventListener('jetide:open-folder-dialog', openFolder);
    window.addEventListener('jetide:show-diff', showDiff);
    window.addEventListener('jetide:compare', showCompare);
    return () => {
      window.removeEventListener('jetide:open-folder-dialog', openFolder);
      window.removeEventListener('jetide:show-diff', showDiff);
      window.removeEventListener('jetide:compare', showCompare);
    };
  }, []);
  const [historyFile, setHistoryFile] = useState<string | null>(null);
  const [compareBranches, setCompareBranches] = useState<{ base: string; target: string } | null>(null);
  const [rebaseReq, setRebaseReq] = useState<{ onto: string; label: string } | null>(null);
  useEffect(() => {
    const open = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.onto) setRebaseReq({ onto: String(d.onto), label: String(d.label || d.onto) });
    };
    window.addEventListener('jetide:interactive-rebase', open);
    return () => window.removeEventListener('jetide:interactive-rebase', open);
  }, []);
  useEffect(() => {
    const open = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.base && d?.target) setCompareBranches({ base: String(d.base), target: String(d.target) });
    };
    window.addEventListener('jetide:compare-branches', open);
    return () => window.removeEventListener('jetide:compare-branches', open);
  }, []);
  useEffect(() => {
    const open = (e: Event) => { const f = (e as CustomEvent).detail?.file; if (typeof f === 'string' && f) setHistoryFile(f); };
    window.addEventListener('jetide:local-history', open);
    return () => window.removeEventListener('jetide:local-history', open);
  }, []);
  useEffect(() => {
    const open = () => setPushOpen(true);
    window.addEventListener('jetide:open-push', open);
    return () => window.removeEventListener('jetide:open-push', open);
  }, []);


  // Electron asks the renderer before closing a window: flush autosaves, confirm only if something is still unsaved
  const closeCtx = React.useRef({ tabs, flushAutoSaves });
  closeCtx.current = { tabs, flushAutoSaves };
  useEffect(() => {
    const api = (window as any).electronAPI;
    if (!api?.onCloseRequest) return;
    return api.onCloseRequest(async () => {
      await closeCtx.current.flushAutoSaves().catch(() => {});
      const dirty = closeCtx.current.tabs.filter((t) => !t.isReadOnly && tabStore.isModified(t.id));
      if (dirty.length && !window.confirm(
        `${dirty.length} file(s) have unsaved changes (${dirty.slice(0, 3).map((t) => t.name).join(', ')}${dirty.length > 3 ? ', …' : ''}).\n\nClose without saving?`
      )) return;
      api.confirmClose();
    });
  }, []);

  const [findInFilesOpen, setFindInFilesOpen] = useState(false);
  const [findInFilesMode, setFindInFilesMode] = useState<'find' | 'replace'>('find');
  const [findInFilesQuery, setFindInFilesQuery] = useState('');
  const [findInFilesScope, setFindInFilesScope] = useState<string | null>(null);

  const [leftDrawerWidth, setLeftDrawerWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('jetide_left_drawer_width');
      if (saved) {
        const val = parseInt(saved, 10);
        if (!isNaN(val) && val >= 140) return val;
      }
    } catch {}
    return 280;
  });

  const isLeftDraggingRef = React.useRef(false);

  const startLeftResize = (e: React.MouseEvent) => {
    e.preventDefault();
    isLeftDraggingRef.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isLeftDraggingRef.current) return;
      const minWidth = 140;
      const maxWidth = Math.floor(window.innerWidth * 0.75);
      const stripeWidth = document.querySelector('aside')?.getBoundingClientRect().width ?? 40;
      const newWidth = Math.max(minWidth, Math.min(maxWidth, moveEvent.clientX - stripeWidth));
      // NOTE: no manual window "resize" dispatch here. Monaco runs with
      // `automaticLayout: true` (ResizeObserver on the container), so dispatching a
      // resize event on every mousemove only forced extra layout work.
      setLeftDrawerWidth(newWidth);
    };

    const handleMouseUp = () => {
      isLeftDraggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      setLeftDrawerWidth((w) => {
        try {
          localStorage.setItem('jetide_left_drawer_width', String(w));
        } catch {}
        return w;
      });
      window.dispatchEvent(new Event('resize'));
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  useEffect(() => {
    const handleOpenFindInFiles = (e: any) => {
      setFindInFilesMode(e.detail?.mode || 'find');
      if (typeof e.detail?.query === 'string') {
        setFindInFilesQuery(e.detail.query);
      }
      setFindInFilesScope(typeof e.detail?.scope === 'string' ? e.detail.scope : null);
      setFindInFilesOpen(true);
    };
    window.addEventListener('jetide:open-find-in-files', handleOpenFindInFiles);
    window.addEventListener('jetide:find-in-files', handleOpenFindInFiles);
    return () => {
      window.removeEventListener('jetide:open-find-in-files', handleOpenFindInFiles);
      window.removeEventListener('jetide:find-in-files', handleOpenFindInFiles);
    };
  }, []);

  const getActiveSelection = (): string => {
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
    stopRun
  ]);

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-jb-bg text-jb-text font-sans">
      {/* 1. TOP MAIN TOOLBAR */}
      <MainToolbar />

      {/* 2. MAIN WORKSPACE ROW */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left Tool Window Stripe */}
        <ToolWindowStripe />

        {/* Left Drawer Panels with Resizer */}
        {activeToolWindow !== 'none' && (
          <div
            className="relative flex shrink-0 h-full overflow-hidden"
            style={{ width: `${leftDrawerWidth}px` }}
          >
            <div className="w-full h-full overflow-hidden">
              {activeToolWindow === 'project' && <ProjectTree />}
              {activeToolWindow === 'commit' && <CommitWindow />}
              {activeToolWindow === 'structure' && <StructureWindow />}
              {activeToolWindow === 'bookmarks' && <BookmarksWindow />}
              {activeToolWindow === 'buildtools' && <BuildToolsWindow />}
              {activeToolWindow === 'extensions' && <ExtensionsWindow />}
              {activeToolWindow === 'todo' && <TodoWindow />}
            </div>

            {/* Vertical Drag Resizer Handle */}
            <div
              onMouseDown={startLeftResize}
              className="absolute top-0 right-0 w-1.5 h-full cursor-col-resize hover:bg-jb-blue/80 active:bg-jb-blue z-40 transition-colors shrink-0 select-none"
              title="Drag to resize panel"
            />
          </div>
        )}

        {/* Center Editor Area & Bottom Tool Window */}
        <div className="flex-1 flex flex-col overflow-hidden bg-jb-bg">
          {/* Tabs Bar */}
          <EditorTabs />

          {/* Monaco Editor Container */}
          <div className="flex-1 overflow-hidden relative">
            <ErrorBoundary>
              <MonacoEditor />
            </ErrorBoundary>
          </div>

          {/* Bottom Tool Window (Terminal, Run, Git, Problems) */}
          <ErrorBoundary>
            <BottomToolWindow />
          </ErrorBoundary>
        </div>
      </div>

      {/* 3. BOTTOM STATUS BAR */}
      <StatusBar />
      <ToastHost />
      <FirstRunCheck />
      <GitPromptDialog />
      <OpenFolderModal isOpen={openFolderOpen} onClose={() => setOpenFolderOpen(false)} />
      <DiffViewerModal isOpen={!!diffReq} onClose={() => setDiffReq(null)} filePath={diffReq?.file ?? null} refName={diffReq?.ref ?? 'HEAD'} />
      <TextDiffModal isOpen={!!compareReq} onClose={() => setCompareReq(null)} request={compareReq} />

      {/* 4. SEARCH EVERYWHERE MODAL (Double-Shift) */}
      <React.Suspense fallback={null}>
        {searchEverywhereOpen && <SearchEverywhereModal />}

        {pushOpen && (
          <PushModal
            repo={workspacePath}
            onClose={() => setPushOpen(false)}
            onPush={(list) => { setPushOpen(false); void (async () => { for (const o of list) await pushNow(o); })(); }}
          />
        )}

        {/* 5. FIND / REPLACE IN FILES MODAL (Ctrl+Shift+F / Ctrl+Shift+R) */}
        {findInFilesOpen && (
          <FindInFilesModal
            isOpen
            onClose={() => setFindInFilesOpen(false)}
            initialMode={findInFilesMode}
            initialQuery={findInFilesQuery}
            initialScope={findInFilesScope}
          />
        )}

        {historyFile && <LocalHistoryModal file={historyFile} onClose={() => setHistoryFile(null)} />}
        {compareBranches && <CompareBranchesModal base={compareBranches.base} target={compareBranches.target} onClose={() => setCompareBranches(null)} />}
        {rebaseReq && <InteractiveRebaseModal repo={gitStatus?.repoPath || workspacePath} onto={rebaseReq.onto} label={rebaseReq.label} onClose={() => setRebaseReq(null)} />}

        {/* 6. ROLLBACK CHANGES MODAL (Ctrl+Alt+Z) */}
        {rollbackModalOpen && <RollbackModal />}
      </React.Suspense>
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <ErrorBoundary>
      <IDEProvider>
        <IDEShell />
      </IDEProvider>
    </ErrorBoundary>
  );
};

export default App;
