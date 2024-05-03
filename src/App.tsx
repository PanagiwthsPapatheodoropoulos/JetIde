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
