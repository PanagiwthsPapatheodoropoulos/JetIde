import React, { useState, useEffect } from 'react';
import { useIDE } from '../../context/IDEContext';
import { getFileIcon } from '../icons/FileIcons';
import { InspectionsCheckIcon, SplitRightIcon } from '../icons/JetBrainsIcons';
import { X, ChevronDown, AlertCircle, AlertTriangle, CheckCircle2, GitCompare, Copy, ExternalLink, MinusCircle, Play, PanelBottom, LayoutGrid, Lock } from 'lucide-react';
import { TAB_DRAG_MIME } from '../../types/ide';
import { DiffViewerModal } from './DiffViewerModal';
import { subscribeDiagnostics, countBufferProblems, countMarkersForFile } from '../../utils/diagnostics';
import { getRevealLabel } from '../../utils/reveal';
import { requestMove } from '../toolwindows/project/fileActions';
import { useModifiedIds, useDebouncedTabContent } from '../../store/tabStore';
import { useIsRunning } from '../../store/runStore';

export const EditorTabs: React.FC = () => {
  const {
    tabs,
    activeTabId,
    closeTab,
    closeTabs,
    openFile,
    activeTab,
    isSplit,
    splitLayout,
    openSplit,
    closeSplitView,
    setSplitTabId,
    saveFile,
    workspacePath,
    setActiveBottomTab,
    setBottomWindowOpen,
    getGitFileStatus,
    executeRun,
  } = useIDE();
  const isRunning = useIsRunning();

  const modifiedIds = useModifiedIds();
  const activeContent = useDebouncedTabContent(activeTab?.id, 300);
  const [markerRevision, setMarkerRevision] = useState(0);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; tabId: string; tabPath: string } | null>(null);
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  // Event driven diagnostics: Monaco pushes marker updates, we never poll (was 1s interval).
  useEffect(() => subscribeDiagnostics(() => setMarkerRevision(r => (r + 1) % 1000000)), []);

  const { errorCount, warningCount } = React.useMemo(() => {
    if (!activeTab) return { errorCount: 0, warningCount: 0 };

    const fromMarkers = countMarkersForFile(activeTab.path, activeTab.name);
    const fromBuffer = countBufferProblems(activeContent, activeTab.language);
    return {
      errorCount: Math.max(fromMarkers.errors, fromBuffer.errors),
      warningCount: fromMarkers.warnings + fromBuffer.warnings,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeContent, activeTab?.language, tabs.length, markerRevision]);

  // Context menu dismissal
  useEffect(() => {
    const handleClick = () => { setContextMenu(null); setMoreOpen(false); };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    const down = (e: MouseEvent) => { if (!(e.target as HTMLElement)?.closest?.('[data-ctx-menu]')) setContextMenu(null); };
    window.addEventListener('click', handleClick);
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('click', handleClick);
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  useEffect(() => {
    document.querySelector('[data-active-tab="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  const closeOthers = (targetId: string) => closeTabs(tabs.filter(t => t.id !== targetId).map(t => t.id));
  const closeAll = () => closeTabs(tabs.map(t => t.id));

  const toggleLayout = (layout: 'right' | 'down' | 'quad') => {
    if (isSplit && splitLayout === layout) closeSplitView();
    else openSplit(layout);
  };

  /** Moves a tab into its own window (Electron: native window you can drag to another monitor; browser: popup window). */
  const detachTab = async (tabId: string) => {
    const t = tabs.find((x) => x.id === tabId);
    if (!t) return;
    if (!t.isReadOnly && modifiedIds.has(t.id)) await saveFile(t.id);      // the new window reads the file from disk
    try {
      localStorage.setItem('jetide_pending_ws', workspacePath || '');   // consumed (and removed) by IDEProvider, never synced
      localStorage.setItem('jb_pending_file', t.path);
    } catch {}
    window.open(`${window.location.origin}/?newwin=1`, '_blank', 'popup=yes,width=1280,height=800');
    closeTab(t.id);
  };

  const handleOpenProblems = () => {
    setActiveBottomTab('problems');
    setBottomWindowOpen(true);
  };

  if (tabs.length === 0) return null;

  return (
    <div className="h-9 bg-jb-sidebar border-b border-jb-border flex items-center justify-between select-none shrink-0 overflow-hidden relative">
      {/* TABS LIST */}
      <div role="tablist" aria-label="Open files" className="flex items-center h-full overflow-x-auto overflow-y-hidden no-scrollbar">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTabId;
          const gitStatus = getGitFileStatus(tab.path);
          let tabTextColor = isActive ? 'text-white font-medium' : 'text-jb-textMuted hover:text-jb-text';
          if (!isActive) {
            if (gitStatus === 'untracked') tabTextColor = 'text-jb-vcsUntracked hover:opacity-80';
            else if (gitStatus === 'modified') tabTextColor = 'text-jb-vcsModified hover:opacity-80';
            else if (gitStatus === 'added') tabTextColor = 'text-jb-vcsAdded hover:opacity-80';
            else if (gitStatus === 'ignored') tabTextColor = 'text-jb-vcsIgnored hover:opacity-80';
          }

          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              data-active-tab={isActive}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(TAB_DRAG_MIME, tab.path);
                e.dataTransfer.setData('text/plain', tab.path);
                e.dataTransfer.effectAllowed = 'copyMove';
                setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:tab-drag', { detail: { active: true } })), 0);   // after the drag started: DOM changes inside dragstart cancel it
              }}
              onDragEnd={(e) => {
                window.dispatchEvent(new CustomEvent('jetide:tab-drag', { detail: { active: false } }));
                const sx = e.screenX, sy = e.screenY;
                const outside = !(sx === 0 && sy === 0) &&
                  (sx < window.screenX || sy < window.screenY || sx > window.screenX + window.outerWidth || sy > window.screenY + window.outerHeight);
                if (e.dataTransfer.dropEffect === 'none' && outside) void detachTab(tab.id);   // dropped outside the window = detach
              }}
              onClick={() => openFile(tab.path, tab.name)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openFile(tab.path, tab.name); }
                else if (e.key === 'Delete') { e.preventDefault(); closeTab(tab.id); }
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                  closeTab(tab.id);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                const x = Math.min(e.clientX, window.innerWidth - 220);
                const y = Math.min(e.clientY, window.innerHeight - 250);
                setContextMenu({ x, y, tabId: tab.id, tabPath: tab.path });
              }}
              className={`h-full flex items-center gap-2 px-3 border-r border-jb-border text-[12.5px] cursor-pointer group transition-colors relative outline-none focus-visible:ring-1 focus-visible:ring-jb-blue ${
                isActive
                  ? 'bg-jb-tabActive text-jb-tabActiveText font-medium'
                  : 'bg-jb-tabInactive text-jb-tabInactiveText hover:bg-jb-hover'
              }`}
            >
              {/* Active Tab Top Indicator */}
              {isActive && (
                <div className="absolute top-0 left-0 right-0 h-[2px] bg-jb-tabActiveBorder" />
              )}

              {/* File Icon */}
              <span className="shrink-0">{getFileIcon(tab.name, false, false, tab.javaKind)}</span>

              {/* Tab Name with Git Status Color */}
              <span className={`truncate max-w-[150px] ${tabTextColor}`}>{tab.name}</span>

              {/* Read-Only Lock Icon */}
              {(tab.isReadOnly || tab.isDecompiled) && (
                <span title="Read-only file" className="text-jb-textDim/80 shrink-0 select-none flex items-center">
                  <Lock className="w-3 h-3" />
                </span>
              )}

              {/* Modified Indicator Dot / Close Button */}
              <div className="flex items-center ml-1 relative w-4 h-4 justify-center shrink-0">
                {modifiedIds.has(tab.id) && (
                  <span className="w-1.5 h-1.5 rounded-full bg-jb-blue group-hover:hidden" />
                )}
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  aria-label={`Close ${tab.name}`}
                  className={`w-4 h-4 rounded flex items-center justify-center text-jb-textDim hover:text-white hover:bg-jb-hover transition-all ${
                    modifiedIds.has(tab.id)
                      ? 'hidden group-hover:flex'
                      : isActive
                        ? 'opacity-70 hover:opacity-100'
                        : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                  }`}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* RIGHT CONTROLS: DYNAMIC INSPECTIONS WIDGET, SPLIT RIGHT, OVERFLOW */}
      <div className="flex items-center gap-1.5 px-3 text-jb-textDim shrink-0">
        {/* Dynamic JetBrains Inspections Widget */}
        <button
          onClick={handleOpenProblems}
          className="flex items-center gap-1.5 px-2 py-0.5 rounded hover:bg-jb-hover transition-colors cursor-pointer text-[11px]"
          title={
            errorCount > 0 || warningCount > 0
              ? `${errorCount} error${errorCount !== 1 ? 's' : ''}, ${warningCount} warning${warningCount !== 1 ? 's' : ''} in ${activeTab?.name || 'file'}. Click to view in Problems.`
              : `Inspections: No errors or warnings in ${activeTab?.name || 'file'}.`
          }
        >
          {errorCount > 0 ? (
            <span className="flex items-center gap-1 text-jb-red font-semibold bg-jb-red/15 px-1.5 py-0.5 rounded">
              <AlertCircle className="w-3.5 h-3.5 text-jb-red" />
              <span>{errorCount}</span>
            </span>
          ) : null}

          {warningCount > 0 ? (
            <span className="flex items-center gap-1 text-jb-amber font-semibold bg-jb-amber/15 px-1.5 py-0.5 rounded">
              <AlertTriangle className="w-3.5 h-3.5 text-jb-amber" />
              <span>{warningCount}</span>
            </span>
          ) : null}

          {errorCount === 0 && warningCount === 0 ? (
            <span className="flex items-center gap-1 text-jb-green">
              <CheckCircle2 className="w-3.5 h-3.5 text-jb-green" />
              <span className="text-[10px] text-jb-textMuted hidden sm:inline">No problems</span>
            </span>
          ) : null}
        </button>

        {/* One click Quick Run (runs the active file / selected run configuration) */}
        <button
          onClick={() => executeRun(activeTab?.path)}
          disabled={isRunning}
          className={`p-1.5 rounded transition-colors ${
            isRunning
              ? 'text-jb-green bg-jb-green/10 cursor-not-allowed'
              : 'hover:text-white hover:bg-jb-hover text-jb-green'
          }`}
          title={activeTab ? `Run '${activeTab.name}' (Shift+F10)` : 'Run current configuration (Shift+F10)'}
        >
          <Play className="w-3.5 h-3.5 fill-current" />
        </button>

        {([
          ['right', 'Split Right', <SplitRightIcon key="r" className="w-3.5 h-3.5" />],
          ['down', 'Split Down', <PanelBottom key="d" className="w-3.5 h-3.5" />],
          ['quad', 'Split into 4 Panes', <LayoutGrid key="q" className="w-3.5 h-3.5" />],
        ] as const).map(([layout, label, icon]) => {
          const on = isSplit && splitLayout === layout;
          return (
            <button
              key={layout}
              onClick={() => toggleLayout(layout)}
              className={`p-1.5 rounded transition-colors ${on ? 'bg-jb-blue/20 text-jb-blue border border-jb-blue/40' : 'hover:text-white hover:bg-jb-hover text-jb-textDim'}`}
              title={on ? 'Close Split View' : label}
            >
              {icon}
            </button>
          );
        })}

        <button
          onClick={(e) => { e.stopPropagation(); setMoreOpen((o) => !o); }}
          className={`p-1 hover:text-white hover:bg-jb-hover rounded transition-colors ${moreOpen ? 'bg-jb-hover text-white' : ''}`}
          title={`All tabs (${tabs.length})`}
        >
          <ChevronDown className="w-3 h-3" />
        </button>
        {moreOpen && (
          <div
            className="fixed top-9 right-2 w-64 max-h-80 overflow-y-auto jb-menu-panel py-1 z-[300] text-[12px]"
            onClick={(e) => e.stopPropagation()}
          >
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => { openFile(t.path, t.name); setMoreOpen(false); }}
                className={`w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2 ${t.id === activeTabId ? 'text-white font-medium' : 'text-jb-text'}`}
              >
                <span className="shrink-0">{getFileIcon(t.name)}</span>
                <span className="truncate">{t.name}</span>
                {modifiedIds.has(t.id) && <span className="w-1.5 h-1.5 rounded-full bg-jb-blue ml-auto shrink-0" />}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* TAB CONTEXT MENU */}
      {contextMenu && (
        <div
          data-ctx-menu
          className="fixed jb-menu-panel py-1 min-w-[200px] z-[300] text-[12px] text-jb-text select-none"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              closeTab(contextMenu.tabId);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between"
          >
            <span>Close</span>
            <span className="text-[10px] text-jb-textDim ml-3">Ctrl+F4</span>
          </button>

          <button
            onClick={() => {
              closeOthers(contextMenu.tabId);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between"
          >
            <span>Close Others</span>
          </button>

          <button
            onClick={() => {
              closeAll();
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between"
          >
            <span>Close All</span>
          </button>

          <div className="h-px bg-jb-border/60 my-1" />

          <button
            onClick={() => { openSplit('right'); setSplitTabId(contextMenu.tabId); setContextMenu(null); }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between"
          >
            <span>Split Right</span>
          </button>
          <button
            onClick={() => { openSplit('down'); setSplitTabId(contextMenu.tabId); setContextMenu(null); }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between"
          >
            <span>Split Down</span>
          </button>
          <button
            onClick={() => { const id = contextMenu.tabId; setContextMenu(null); void detachTab(id); }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between"
          >
            <span>Move to New Window</span>
          </button>

          <div className="h-px bg-jb-border/60 my-1" />

          <button
            onClick={() => {
              const t = tabs.find((x) => x.id === contextMenu.tabId);
              if (t) requestMove({ path: t.path, name: t.name, isDir: false });
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center justify-between"
          >
            <span>Move…</span>
            <span className="text-[10px] text-jb-textDim ml-3">F6</span>
          </button>

          <button
            onClick={() => {
              setDiffFile(contextMenu.tabPath);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2"
          >
            <GitCompare className="w-3.5 h-3.5 text-jb-blue" />
            <span>Compare with HEAD</span>
          </button>

          <button
            onClick={() => {
              window.dispatchEvent(new CustomEvent('jetide:local-history', { detail: { file: contextMenu.tabPath } }));
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2"
          >
            <span className="w-3.5 text-center text-jb-textDim">⟲</span>
            <span>Local History…</span>
          </button>

          <button
            onClick={() => {
              navigator.clipboard.writeText(contextMenu.tabPath);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2"
          >
            <Copy className="w-3.5 h-3.5 text-jb-textDim" />
            <span>Copy Path</span>
          </button>

          <button
            onClick={async () => {
              await fetch(`/api/fs/reveal?path=${encodeURIComponent(contextMenu.tabPath)}`);
              setContextMenu(null);
            }}
            className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2"
          >
            <ExternalLink className="w-3.5 h-3.5 text-jb-textDim" />
            <span>{getRevealLabel()}</span>
          </button>
        </div>
      )}

      {/* DIFF MODAL */}
      <DiffViewerModal
        isOpen={!!diffFile}
        onClose={() => setDiffFile(null)}
        filePath={diffFile}
        refName="HEAD"
      />
    </div>
  );
};
