import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useIDE } from '../../context/IDEContext';
import { GitBranchIcon } from '../icons/JetBrainsIcons';
import { Bell, CheckCircle2, AlertCircle, AlertTriangle, RefreshCw, ChevronUp } from 'lucide-react';
import { subscribeDiagnostics, countBufferProblems, countMarkersForFile } from '../../utils/diagnostics';
import { BranchPopup } from '../toolbar/BranchPopup';
import { LspServerInfo, LSP_BUSY, LSP_STATUS_UI } from '../../utils/lspStatus';
import { tabStore, useDebouncedTabContent, useCursorPosition } from '../../store/tabStore';

import { useIsRunning, useRunConfig } from '../../store/runStore';
import { PythonInterpreterSwitcher } from './PythonInterpreterSwitcher';
import { DevContainerPill } from './DevContainerPill';
import { notificationStore, useNotificationState } from '../../store/notificationStore';
import { EncodingSwitcher } from './EncodingSwitcher';

import { serverKeyOf, getLanguageModes } from '../../utils/lspLanguages';

export const StatusBar: React.FC = () => {
  const {
    gitStatus,
    gitBranches,
    activeTab,
    tabs,
    setActiveBottomTab,
    setBottomWindowOpen,
    setTabLanguage,
    workspacePath,
  } = useIDE();
  const { history: notifications } = useNotificationState();
  const clearNotifications = notificationStore.clearHistory;
  const [notifOpen, setNotifOpen] = useState(false);
  useEffect(() => {
    if (!notifOpen) return;
    const close = () => setNotifOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [notifOpen]);

  const isRunning = useIsRunning();
  const runConfig = useRunConfig();

  const cursorPosition = useCursorPosition();
  const activeContent = useDebouncedTabContent(activeTab?.id, 300);
  // Marker revisions are pushed by Monaco's own `onDidChangeMarkers` event - no polling.
  const [markerRevision, setMarkerRevision] = useState(0);
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false);
  const [branchPopupOpen, setBranchPopupOpen] = useState(false);
  const languageMenuRef = useRef<HTMLDivElement>(null);

  // LSP Server Status
  const [lspServers, setLspServers] = useState<LspServerInfo[]>([]);
  const [lspMenuOpen, setLspMenuOpen] = useState(false);
  const lspMenuRef = useRef<HTMLDivElement>(null);
  const lastPushRef = useRef(0);

  // Shows "fallback" when the offline regex/table engine (not a real language server) answered recently.
  const [fallbackLang, setFallbackLang] = useState<string | null>(null);
  useEffect(() => {
    let t: any;
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      clearTimeout(t);
      setFallbackLang(d.source === 'lsp' ? null : d.lang);
      t = setTimeout(() => setFallbackLang(null), 15000);
    };
    window.addEventListener('jetide:engine', on);
    return () => { clearTimeout(t); window.removeEventListener('jetide:engine', on); };
  }, []);

  const fetchLspStatus = useCallback(async () => {
    try {
      const res = await fetch(`/api/lsp/status?workspacePath=${encodeURIComponent(workspacePath || '')}`);
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.servers)) {
          setLspServers(data.servers);
        }
      }
    } catch {}
  }, [workspacePath]);

  const lspBusy = useMemo(
    () => lspServers.some((s) => ['starting', 'indexing', 'installing'].includes(s.status)),
    [lspServers]
  );

  const busy = lspServers.some((s) => LSP_BUSY.includes(s.status));

  useEffect(() => {
    fetchLspStatus();
    // the WebSocket pushes every change: this poll is only a safety net for a dead socket
    const id = setInterval(() => {
      if (!document.hidden && Date.now() - lastPushRef.current > 45_000) fetchLspStatus();
    }, 30_000);
    const onChange = () => { if (Date.now() - lastPushRef.current > 1500) fetchLspStatus(); };
    window.addEventListener('lsp-status-update', onChange);
    return () => {
      clearInterval(id);
      window.removeEventListener('lsp-status-update', onChange);
    };
  }, [fetchLspStatus]);

  useEffect(() => {
    if (!lspMenuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (lspMenuRef.current && !lspMenuRef.current.contains(e.target as Node)) {
        setLspMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLspMenuOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [lspMenuOpen]);

  const activeLspServer = useMemo(() => {
    if (!activeTab?.language) return null;
    const normalizedLang = serverKeyOf(activeTab.language);
    return lspServers.find(s => s.language === normalizedLang) || null;
  }, [activeTab?.language, lspServers]);

  useEffect(() => subscribeDiagnostics(() => setMarkerRevision(r => (r + 1) % 1000000)), []);

  // server-pushed language-server status: instant updates, no waiting for the next poll
  useEffect(() => {
    const onPush = (e: Event) => {
      lastPushRef.current = Date.now();
      const servers = (e as CustomEvent).detail;
      if (Array.isArray(servers) && servers.length) setLspServers(servers);
    };
    window.addEventListener('lsp-status-push', onPush);
    return () => window.removeEventListener('lsp-status-push', onPush);
  }, []);

  useEffect(() => {
    if (!languageMenuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      if (languageMenuRef.current && !languageMenuRef.current.contains(e.target as Node)) {
        setLanguageMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLanguageMenuOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [languageMenuOpen]);

  // Recomputes only when a buffer changes or Monaco pushes new markers (event driven).
  const diagnostics = useMemo(() => {
    if (!activeTab) return { errors: 0, warnings: 0 };
    const fromMarkers = countMarkersForFile(activeTab.path, activeTab.name);
    const fromBuffer = countBufferProblems(activeContent, activeTab.language);
    return {
      errors: Math.max(fromMarkers.errors, fromBuffer.errors),
      warnings: fromMarkers.warnings + fromBuffer.warnings,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.id, activeContent, activeTab?.language, tabs.length, markerRevision]);

  const isGit = gitStatus?.isGit;
  const currentBranch = isGit ? (gitBranches?.current || gitStatus?.branch || 'main') : 'No VCS';

  const lineEnding = useMemo(() => (activeContent.includes('\r\n') ? 'CRLF' : 'LF'), [activeContent]);
  const indent = useMemo(() => {
    const fallback = (() => {
      try { return Number(JSON.parse(localStorage.getItem('jetide_settings') || '{}').tabSize) || 4; } catch { return 4; }
    })();
    const text = activeContent;
    if (!text) return `${fallback} spaces`;
    let tabLines = 0;
    const widths = new Map<number, number>();
    let prev = 0;
    for (const l of text.split('\n', 500)) {
      if (!l.trim()) continue;
      if (l[0] === '\t') { tabLines++; continue; }
      const w = (l.match(/^ +/)?.[0].length) || 0;
      const diff = Math.abs(w - prev);
      if (diff >= 2 && diff <= 8) widths.set(diff, (widths.get(diff) || 0) + 1);
      prev = w;
    }
    const spaceVotes = [...widths.values()].reduce((a, b) => a + b, 0);
    if (tabLines > spaceVotes) return 'Tabs';
    const best = [...widths.entries()].sort((a, b) => b[1] - a[1])[0];
    return `${best ? best[0] : fallback} spaces`;
  }, [activeContent]);

  const handleInspectionClick = () => {
    setActiveBottomTab('problems');
    setBottomWindowOpen(true);
  };

  // JetBrains: click the line/column widget (or Ctrl+G) to jump to a line.
  const handleGoToLine = () => {
    window.dispatchEvent(new CustomEvent('jetide:goto-line'));
  };

  // Toggle CRLF <-> LF for the active buffer (keeps the undo stack, marks the tab modified).
  const handleToggleLineEnding = () => {
    if (!activeTab) return;
    const toLF = tabStore.getContent(activeTab.id).includes('\r\n');
    window.dispatchEvent(new CustomEvent('jetide:set-content', { detail: { tabId: activeTab.id, eol: toLF ? 'LF' : 'CRLF' } }));
  };

  return (
    <footer className="h-6 bg-jb-statusbar border-t border-jb-statusbarBorder flex items-center justify-between px-3 text-[11.5px] text-jb-statusbarText select-none shrink-0 font-sans z-30">
      {/* LEFT STATUS: GIT & RUNNER */}
      <div className="flex items-center gap-3">
        {isGit ? (
          <div className="relative">
            <div
              onClick={() => setBranchPopupOpen(prev => !prev)}
              className="flex items-center gap-1.5 hover:text-white cursor-pointer transition-colors"
              title="Click to Switch / Manage Git Branches"
            >
              <GitBranchIcon className="w-3 h-3 text-jb-textMuted" />
              <span className="font-medium text-jb-text">{currentBranch}</span>
              {gitStatus?.operation && <span className="ml-1 px-1 rounded bg-jb-amber/20 text-jb-amber uppercase text-[10px] font-semibold" title="Finish or abort it from the Git menu">{gitStatus.operation}</span>}
            </div>
            {branchPopupOpen && (
              <BranchPopup onClose={() => setBranchPopupOpen(false)} position="bottom" />
            )}
          </div>
        ) : (
          <span className="text-[11px] text-jb-textDim/60">No VCS</span>
        )}

        {isRunning && (
          <div className="flex items-center gap-1 text-jb-green font-medium">
            <RefreshCw className="w-3 h-3 animate-spin" />
            <span>Running {runConfig?.name || 'task'}...</span>
          </div>
        )}

        <DevContainerPill />
      </div>

      {/* RIGHT STATUS: LANGUAGE, ENCODING, EOL, INDENT, POSITION, INSPECTION */}
      <div className="flex items-center gap-4">
        {activeTab && (
          <>
            {activeTab.language === 'python' && <PythonInterpreterSwitcher />}

            {/* Language Mode switcher (JetBrains language mode) */}
            <div className="relative" ref={languageMenuRef}>
              <span
                onClick={() => setLanguageMenuOpen(o => !o)}
                className="hover:text-white cursor-pointer uppercase flex items-center gap-0.5"
                title="Change language mode"
              >
                {activeTab.language}
                <ChevronUp className="w-2.5 h-2.5 opacity-70" />
              </span>
              {languageMenuOpen && (
                <div className="absolute bottom-5 right-0 w-40 max-h-64 overflow-y-auto bg-jb-menu border border-jb-border/80 shadow-2xl rounded py-1 z-[300] text-[12px]">
                  {getLanguageModes().map(lang => (
                    <button
                      key={lang}
                      onClick={() => {
                        setTabLanguage(activeTab.id, lang);
                        setLanguageMenuOpen(false);
                      }}
                      className={`w-full px-3 py-1 text-left hover:bg-jb-selection hover:text-white ${
                        lang === activeTab.language ? 'text-jb-blue font-medium' : 'text-jb-text'
                      }`}
                    >
                      {lang}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <EncodingSwitcher />
            <span
              onClick={handleToggleLineEnding}
              className="hover:text-white cursor-pointer"
              title="Change line separator (CRLF / LF)"
            >
              {lineEnding}
            </span>
            <span className="hover:text-white cursor-pointer" title="Indentation">{indent}</span>
            <span
              onClick={handleGoToLine}
              className="hover:text-white cursor-pointer font-mono"
              title="Go to line (Ctrl+G)"
            >
              Ln {cursorPosition.line}, Col {cursorPosition.col}
            </span>
          </>
        )}

        {/* JetBrains Dynamic LSP Status Widget */}
        <div className="relative" ref={lspMenuRef}>
          <div
            onClick={() => setLspMenuOpen(o => !o)}
            className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-jb-panel/80 hover:text-white cursor-pointer transition-colors"
            title={
              activeLspServer
                ? `${activeLspServer.serverName}: ${LSP_STATUS_UI[activeLspServer.status].label}${activeLspServer.details ? ` — ${activeLspServer.details}` : ''}`
                : activeTab ? `LSP: fallback engine for ${activeTab.language}` : 'LSP Language Servers'
            }
          >
            {(() => {
              const ui = LSP_STATUS_UI[activeLspServer?.status ?? 'not_installed'];
              return (
                <span className="flex items-center gap-1 font-medium">
                  <span className={`w-2 h-2 rounded-full ${ui.dot}`} />
                  <span>
                    LSP{activeLspServer && LSP_BUSY.includes(activeLspServer.status) ? ` · ${ui.label}` : ''}
                    {fallbackLang && activeTab?.language === fallbackLang ? ' · fallback' : ''}
                  </span>
                </span>
              );
            })()}
          </div>

          {lspMenuOpen && (
            <div className="absolute bottom-6 right-0 w-80 bg-jb-menu border border-jb-border/80 shadow-2xl rounded py-2 px-3 z-[300] text-[12px]">
              <div className="flex items-center justify-between border-b border-jb-border/60 pb-1.5 mb-2">
                <span className="font-semibold text-white">Language Servers (LSP)</span>
                <button
                  onClick={(e) => { e.stopPropagation(); fetchLspStatus(); }}
                  className="text-jb-textDim hover:text-white p-1 rounded transition-colors"
                  title="Refresh LSP Status"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
              </div>
              <div className="space-y-1 max-h-72 overflow-y-auto">
                {lspServers.map((srv) => (
                  <div key={srv.language} className="flex items-center justify-between py-1 px-1.5 rounded hover:bg-jb-selection/30 transition-colors">
                    <div className="flex items-center gap-2 min-w-0 pr-2">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${LSP_STATUS_UI[srv.status].dot}`} />
                      <div className="flex flex-col min-w-0">
                        <span className={`font-medium truncate ${srv.status === 'running' ? 'text-white' : 'text-jb-text'}`}>
                          {srv.serverName}
                        </span>
                        {srv.details && (
                          <span className="text-[10.5px] text-jb-textDim truncate">{srv.details}</span>
                        )}
                      </div>
                    </div>
                    <span className={`text-[10px] uppercase font-semibold px-1.5 py-0.5 rounded shrink-0 ${LSP_STATUS_UI[srv.status].badge}`}>
                      {LSP_STATUS_UI[srv.status].label}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* JetBrains Dynamic Inspection Status Widget */}
        <div
          onClick={handleInspectionClick}
          className="flex items-center gap-1.5 px-1.5 py-0.5 rounded hover:bg-jb-panel/80 hover:text-white cursor-pointer transition-colors"
          title={`File Inspection: ${diagnostics.errors} error(s), ${diagnostics.warnings} warning(s). Click to open Problems.`}
        >
          {diagnostics.errors > 0 ? (
            <div className="flex items-center gap-1 text-jb-red font-medium">
              <AlertCircle className="w-3.5 h-3.5 text-jb-red" />
              <span>{diagnostics.errors}</span>
            </div>
          ) : diagnostics.warnings > 0 ? (
            <div className="flex items-center gap-1 text-jb-amber font-medium">
              <AlertTriangle className="w-3.5 h-3.5 text-jb-amber" />
              <span>{diagnostics.warnings}</span>
            </div>
          ) : (
            <div className="flex items-center gap-1 text-jb-green">
              <CheckCircle2 className="w-3.5 h-3.5 text-jb-green" />
            </div>
          )}
        </div>

        <div className="relative" onMouseDown={(e) => e.stopPropagation()}>
          <button onClick={() => setNotifOpen((o) => !o)} className="hover:text-white transition-colors relative" title="Notifications">
            <Bell className="w-3 h-3" />
            {notifications.length > 0 && <span className="absolute -top-1 -right-1 w-1.5 h-1.5 rounded-full bg-jb-blue" />}
          </button>
          {notifOpen && (
            <div className="absolute bottom-6 right-0 w-80 max-h-72 overflow-y-auto bg-jb-menu border border-jb-border/80 shadow-2xl rounded py-1 z-[300] text-[12px]">
              <div className="flex items-center justify-between px-3 py-1 border-b border-jb-border/60">
                <span className="font-semibold text-white">Notifications</span>
                <button onClick={clearNotifications} className="text-jb-textDim hover:text-white text-[11px]">Clear</button>
              </div>
              {notifications.length === 0 && <div className="px-3 py-3 text-jb-textDim">No notifications</div>}
              {notifications.map((n) => (
                <div key={n.id} className="px-3 py-1.5 border-b border-jb-border/30">
                  <div className="text-jb-text break-words">{n.msg}</div>
                  <div className="text-[10px] text-jb-textDim">{new Date(n.time).toLocaleTimeString()}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </footer>
  );
};
