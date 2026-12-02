import React, { useEffect, useState } from 'react';
import { IDEProvider, useIDE } from './context/IDEContext';
import { MainToolbar } from './components/toolbar/MainToolbar';
import { ToolWindowStripe } from './components/toolwindows/ToolWindowStripe';
import { RightToolWindowStripe } from './components/toolwindows/RightToolWindowStripe';
import { ProjectTree } from './components/toolwindows/project/ProjectTree';
import { EditorTabs } from './components/editor/EditorTabs';
import { BottomToolWindow } from './components/bottombar/BottomToolWindow';
import { StatusBar } from './components/statusbar/StatusBar';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { ToastHost } from './components/common/ToastHost';
import { FirstRunCheck } from './components/modals/FirstRunCheck';
import { GitPromptDialog } from './components/modals/GitPromptDialog';
import { OpenFolderModal } from './components/modals/OpenFolderModal';
import { tabStore } from './store/tabStore';
import type { CompareRequest } from './components/editor/TextDiffModal';
import { lazyWithRetry } from './app/lazyWithRetry';
import { useLeftDrawerResize, useRightDrawerResize } from './app/useLeftDrawerResize';
import { useAppShortcuts } from './app/useAppShortcuts';
import { isNative, native } from './utils/native';

const AiChatView = lazyWithRetry(() => import('./components/bottombar/AiChatView').then((m) => ({ default: m.AiChatView })));

const CommitWindow = lazyWithRetry(() => import('./components/toolwindows/commit/CommitWindow').then((m) => ({ default: m.CommitWindow })));
const StructureWindow = lazyWithRetry(() => import('./components/toolwindows/structure/StructureWindow').then((m) => ({ default: m.StructureWindow })));
const BookmarksWindow = lazyWithRetry(() => import('./components/toolwindows/bookmarks/BookmarksWindow').then((m) => ({ default: m.BookmarksWindow })));
const BuildToolsWindow = lazyWithRetry(() => import('./components/toolwindows/buildtools/BuildToolsWindow').then((m) => ({ default: m.BuildToolsWindow })));
const ExtensionsWindow = lazyWithRetry(() => import('./components/toolwindows/extensions/ExtensionsWindow').then((m) => ({ default: m.ExtensionsWindow })));
const TodoWindow = lazyWithRetry(() => import('./components/toolwindows/todo/TodoWindow').then((m) => ({ default: m.TodoWindow })));
const MonacoEditor = lazyWithRetry(() => import('./monacoSetup').then(() => import('./components/editor/MonacoEditor')).then((m) => ({ default: m.MonacoEditor })));
const DiffViewerModal = lazyWithRetry(() => import('./components/editor/DiffViewerModal').then((m) => ({ default: m.DiffViewerModal })));
const TextDiffModal = lazyWithRetry(() => import('./components/editor/TextDiffModal').then((m) => ({ default: m.TextDiffModal })));

const SearchEverywhereModal = lazyWithRetry(() => import('./components/search/SearchEverywhereModal').then((m) => ({ default: m.SearchEverywhereModal })));
const FindInFilesModal = lazyWithRetry(() => import('./components/search/FindInFilesModal').then((m) => ({ default: m.FindInFilesModal })));
const PushModal = lazyWithRetry(() => import('./components/modals/GitDialogs').then((m) => ({ default: m.PushModal })));
const RollbackModal = lazyWithRetry(() => import('./components/modals/RollbackModal').then((m) => ({ default: m.RollbackModal })));
const LocalHistoryModal = lazyWithRetry(() => import('./components/modals/LocalHistoryModal').then((m) => ({ default: m.LocalHistoryModal })));
const CompareBranchesModal = lazyWithRetry(() => import('./components/modals/CompareBranchesModal').then((m) => ({ default: m.CompareBranchesModal })));
const InteractiveRebaseModal = lazyWithRetry(() => import('./components/modals/InteractiveRebaseModal').then((m) => ({ default: m.InteractiveRebaseModal })));

const IDEShell: React.FC = () => {
  const {
    activeToolWindow,
    setActiveToolWindow,
    bottomWindowOpen,
    setBottomWindowOpen,
    activeBottomTab,
    setActiveBottomTab,
    activeRightToolWindow,
    setActiveRightToolWindow,
    toggleRightToolWindow,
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
    refreshTree,
    refreshGit,
    stopRun,
    pushNow,
    gitStatus,
    rollbackModalOpen,
    openRollbackModal,
  } = useIDE();

  const [pushOpen, setPushOpen] = useState(false);
  useEffect(() => {
    sessionStorage.removeItem('jetide_chunk_reloaded');
  }, []);
  const [openFolderOpen, setOpenFolderOpen] = useState(false);
  const [openFolderMode, setOpenFolderMode] = useState<'folder' | 'file'>('folder');
  const [diffReq, setDiffReq] = useState<{ file: string; ref: string } | null>(null);
  const [compareReq, setCompareReq] = useState<CompareRequest | null>(null);
  useEffect(() => {
    const openFolder = (e: Event) => {
      const m = (e as CustomEvent)?.detail?.mode;
      setOpenFolderMode(m === 'file' ? 'file' : 'folder');
      setOpenFolderOpen(true);
    };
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

  // Tauri shell asks the renderer before closing a window: flush autosaves, confirm only if something is still unsaved
  const closeCtx = React.useRef({ tabs, flushAutoSaves });
  closeCtx.current = { tabs, flushAutoSaves };
  useEffect(() => {
    if (!isNative) return;
    return native.onCloseRequest(async () => {
      await closeCtx.current.flushAutoSaves().catch(() => {});
      const dirty = closeCtx.current.tabs.filter((t) => !t.isReadOnly && tabStore.isModified(t.id));
      if (dirty.length && !window.confirm(
        `${dirty.length} file(s) have unsaved changes (${dirty.slice(0, 3).map((t) => t.name).join(', ')}${dirty.length > 3 ? ', …' : ''}).\n\nClose without saving?`
      )) return;
      native.confirmClose();
    });
  }, []);

  const [findInFilesOpen, setFindInFilesOpen] = useState(false);
  const [findInFilesMode, setFindInFilesMode] = useState<'find' | 'replace'>('find');
  const [findInFilesQuery, setFindInFilesQuery] = useState('');
  const [findInFilesScope, setFindInFilesScope] = useState<string | null>(null);

  const { leftDrawerWidth, startLeftResize } = useLeftDrawerResize();
  const { rightDrawerWidth, startRightResize } = useRightDrawerResize();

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

  useAppShortcuts({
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
  });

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
              <React.Suspense fallback={null}>
                {activeToolWindow === 'project' && <ProjectTree />}
                {activeToolWindow === 'commit' && <CommitWindow />}
                {activeToolWindow === 'structure' && <StructureWindow />}
                {activeToolWindow === 'bookmarks' && <BookmarksWindow />}
                {activeToolWindow === 'buildtools' && <BuildToolsWindow />}
                {activeToolWindow === 'extensions' && <ExtensionsWindow />}
                {activeToolWindow === 'todo' && <TodoWindow />}
              </React.Suspense>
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
              <React.Suspense fallback={<div className="w-full h-full bg-jb-bg" />}>
                <MonacoEditor />
              </React.Suspense>
            </ErrorBoundary>
          </div>

          {/* Bottom Tool Window (Terminal, Run, Git, Problems) */}
          <ErrorBoundary>
            <BottomToolWindow />
          </ErrorBoundary>
        </div>

        {/* Right AI Assistant Drawer with Left-Edge Resizer */}
        {activeRightToolWindow === 'ai' && (
          <div
            className="relative flex shrink-0 h-full overflow-hidden border-l border-jb-border"
            style={{ width: `${rightDrawerWidth}px` }}
          >
            <div
              onMouseDown={startRightResize}
              className="absolute top-0 left-0 w-1.5 h-full cursor-col-resize hover:bg-jb-blue/80 active:bg-jb-blue z-40 transition-colors shrink-0 select-none"
              title="Drag to resize AI panel"
            />
            <div className="w-full h-full overflow-hidden">
              <ErrorBoundary>
                <React.Suspense fallback={<div className="w-full h-full bg-jb-bg" />}>
                  <AiChatView isRightPanel onCollapse={() => setActiveRightToolWindow('none')} />
                </React.Suspense>
              </ErrorBoundary>
            </div>
          </div>
        )}

        {/* Right Tool Window Stripe */}
        <RightToolWindowStripe />
      </div>

      {/* 3. BOTTOM STATUS BAR */}
      <StatusBar />
      <ToastHost />
      <FirstRunCheck />
      <GitPromptDialog />
      {openFolderOpen && <OpenFolderModal isOpen mode={openFolderMode} onClose={() => setOpenFolderOpen(false)} />}

      {/* 4. SEARCH EVERYWHERE MODAL (Double-Shift) */}
      <React.Suspense fallback={null}>
        {diffReq && <DiffViewerModal isOpen onClose={() => setDiffReq(null)} filePath={diffReq.file} refName={diffReq.ref || 'HEAD'} />}
        {compareReq && <TextDiffModal isOpen onClose={() => setCompareReq(null)} request={compareReq} />}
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
