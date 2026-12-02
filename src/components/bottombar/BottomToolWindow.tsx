import React, { useState, useEffect } from 'react';
import { ensureGranted } from '../../context/IDEContext';
import { useIDESelect, ideStore } from '../../store/ideStore';
import { useIsRunning } from '../../store/runStore';
import { TerminalView } from './TerminalView';
import { RunConsoleView } from './RunConsoleView';
import { GitLogView } from './GitLogView';
import { ProblemsView } from './ProblemsView';
import { DebugView } from './DebugView';
import { TestRunnerView } from './TestRunnerView';
import { DatabaseView } from './DatabaseView';
import { LogcatView } from './LogcatView';
import { DevicesView } from './DevicesView';
import { useAndroid, useAndroidRelevant } from '../../store/androidStore';
import { useDebugStatus } from '../../store/debugStore';
import { Minus, Square, X, ChevronUp, ChevronDown } from 'lucide-react';
import { ActiveBottomTab } from '../../types/ide';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { getIdeMarkers, subscribeDiagnostics } from '../../utils/diagnostics';
import { getCachedLspDiagnostics } from '../../utils/monacoLspBridge';
import { useLayoutState, setActiveBottomTab, setBottomWindowOpen } from '../../store/layoutStore';

const normFile = (p: string) => (p || '').replace(/\\/g, '/').replace(/^file:\/+/i, '').replace(/^\/(?=[a-zA-Z]:)/, '').toLowerCase();

const BottomToolWindowImpl: React.FC = () => {
  const { bottomWindowOpen, activeBottomTab } = useLayoutState();
  const workspacePath = useIDESelect((s) => s.workspacePath);
  const tabCount = useIDESelect((s) => s.tabs.length);
  const isRunning = useIsRunning();
  const debugStatus = useDebugStatus();
  const mobileRelevant = useAndroidRelevant();
  const androidState = useAndroid();
  const [problemCount, setProblemCount] = useState(0);
  const [dbCount, setDbCount] = useState(0);

  // Detect databases as soon as a project is opened (warms the server cache too), so the tab shows what was found.
  useEffect(() => {
    if (!workspacePath) { setDbCount(0); return; }
    let cancelled = false;
    const probe = () => {
      ensureGranted(workspacePath)
        .then(() => fetch(`/api/dev/db/detect?path=${encodeURIComponent(workspacePath)}`))
        .then((r) => r.json())
        .then((d) => { if (!cancelled && d?.success && Array.isArray(d.connections)) setDbCount(d.connections.length); })
        .catch(() => {});
    };
    probe();
    window.addEventListener('jetide:backend-up', probe);
    return () => { cancelled = true; window.removeEventListener('jetide:backend-up', probe); };
  }, [workspacePath]);

  useEffect(() => {
    const update = () => {
      let n = getIdeMarkers().filter((m) => m.severity >= 4).length;
      const open = new Set((ideStore.get()?.tabs || []).map((t) => normFile(t.path)));
      const ws = normFile(workspacePath).replace(/\/+$/, '');
      for (const { filePath, diagnostics } of getCachedLspDiagnostics()) {   // same rule as the Problems list
        const k = normFile(filePath);
        if (open.has(k) || (ws && !k.startsWith(ws + '/'))) continue;
        n += diagnostics.filter((d: any) => d.severity === 1 || d.severity === 2).length;
      }
      setProblemCount(n);
    };
    update();
    return subscribeDiagnostics(update);
  }, [workspacePath, tabCount]);

  // debugClient.start() fires this: reveal the Debug tab when a session begins
  useEffect(() => {
    const show = () => {
      setActiveBottomTab('debug');
      setBottomWindowOpen(true);
    };
    window.addEventListener('jetide:show-debug', show);
    return () => window.removeEventListener('jetide:show-debug', show);
  }, []);

  // "Run Tests" from the project tree: reveal the Tests tab, TestRunnerView picks the request up
  useEffect(() => {
    const run = (e: Event) => {
      (window as any).__jetide_pending_tests = (e as CustomEvent).detail;
      setActiveBottomTab('tests');
      setBottomWindowOpen(true);
      setTimeout(() => window.dispatchEvent(new Event('jetide:run-tests-now')), 80);
    };
    window.addEventListener('jetide:run-tests', run);
    return () => window.removeEventListener('jetide:run-tests', run);
  }, []);

  const [isExpanded, setIsExpanded] = useState(false);
  const [height, setHeight] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('jetide_bottom_height');
      if (saved) {
        const val = parseInt(saved, 10);
        if (!isNaN(val) && val >= 60) return val;
      }
    } catch {}
    return 260;
  });

  const isDraggingRef = React.useRef(false);

  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';

    const handleMouseMove = (moveEvent: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const maxHeight = Math.floor(window.innerHeight * 0.92);
      const minHeight = 60;
      const newHeight = Math.max(minHeight, Math.min(maxHeight, window.innerHeight - moveEvent.clientY - (document.querySelector('footer')?.getBoundingClientRect().height ?? 24)));
      // Monaco's automaticLayout handles the container resize itself - no manual
      // window resize dispatch on every mousemove (that caused extra layout passes).
      setHeight(newHeight);
    };

    const handleMouseUp = () => {
      isDraggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      setHeight((h) => {
        try {
          localStorage.setItem('jetide_bottom_height', String(h));
        } catch {}
        return h;
      });
      window.dispatchEvent(new Event('resize'));
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const toggleMaximize = () => {
    setIsExpanded((prev) => !prev);
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 50);
  };

  const bottomTabs: Array<{ id: ActiveBottomTab; label: string; badge?: string; info?: boolean; hasDot?: boolean }> = [
    { id: 'terminal', label: 'Terminal' },
    { id: 'run', label: 'Run', hasDot: isRunning },
    { id: 'debug', label: 'Debug', hasDot: debugStatus !== 'idle' },
    { id: 'git', label: 'Git' },
    { id: 'problems', label: 'Problems', badge: problemCount > 0 ? String(problemCount) : undefined },
    { id: 'tests', label: 'Tests' },
    { id: 'database', label: 'Database', badge: dbCount > 0 ? String(dbCount) : undefined, info: true },
    ...(mobileRelevant
      ? [
        { id: 'logcat' as ActiveBottomTab, label: 'Logcat' },
        { id: 'devices' as ActiveBottomTab, label: 'Devices', hasDot: androidState.devices.some((d) => d.state === 'device') },
      ]
      : []),
  ];

  return (
    <div
      style={{
        display: bottomWindowOpen ? 'flex' : 'none',
        height: isExpanded ? '85vh' : `${height}px`,
      }}
      className="border-t border-jb-border bg-jb-bg flex-col z-20 shrink-0 relative"
    >
      {/* TOP RESIZER DRAG HANDLE */}
      <div
        onMouseDown={startResize}
        onDoubleClick={toggleMaximize}
        className="h-1.5 w-full cursor-row-resize hover:bg-jb-blue/80 active:bg-jb-blue z-40 transition-colors shrink-0 select-none absolute top-0 left-0"
        title="Drag to resize / Double click to maximize"
      />

      {/* TABS HEADER */}
      <div className="h-8 bg-jb-sidebar border-b border-jb-border flex items-center justify-between px-2 select-none shrink-0 mt-0.5">
        <div className="flex items-center h-full">
          {bottomTabs.map((tab) => {
            const isActive = activeBottomTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveBottomTab(tab.id)}
                className={`h-full px-3 text-[12px] flex items-center gap-1.5 border-r border-jb-border transition-colors relative ${
                  isActive
                    ? 'bg-jb-bg text-white font-medium'
                    : 'text-jb-textMuted hover:bg-jb-hover hover:text-jb-text'
                }`}
              >
                {isActive && (
                  <div className="absolute top-0 left-0 right-0 h-[2px] bg-jb-blue" />
                )}
                <span>{tab.label}</span>
                {tab.badge && (
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-semibold tabular-nums leading-none ${tab.info ? 'bg-jb-blue/20 text-jb-blue' : 'bg-jb-red/20 text-jb-red'}`}>
                    {tab.badge}
                  </span>
                )}
                {tab.hasDot && (
                  <span
                    className={`w-2 h-2 rounded-full ${
                      tab.id === 'debug' && debugStatus === 'stopped'
                        ? 'bg-jb-amber'
                        : 'bg-jb-green animate-pulse'
                    }`}
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* RIGHT CONTROLS: EXPAND, CLOSE */}
        <div className="flex items-center gap-1 text-jb-textDim">
          <button
            onClick={toggleMaximize}
            className="p-1 hover:bg-jb-hover hover:text-white rounded"
            title={isExpanded ? 'Restore' : 'Maximize'}
          >
            {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          </button>
          <button
            onClick={() => setBottomWindowOpen(false)}
            className="p-1 hover:bg-jb-hover hover:text-white rounded"
            title="Close Tool Window"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* ACTIVE CONTENT */}
      <div className="flex-1 overflow-hidden relative">
        <div className={activeBottomTab === 'terminal' ? 'h-full' : 'hidden'}>
          <ErrorBoundary><TerminalView key={workspacePath} /></ErrorBoundary>
        </div>
        {activeBottomTab === 'run' && <RunConsoleView />}
        {activeBottomTab === 'debug' && <DebugView />}
        {activeBottomTab === 'git' && <GitLogView />}
        {activeBottomTab === 'problems' && <ProblemsView />}
        {activeBottomTab === 'tests' && <ErrorBoundary><TestRunnerView /></ErrorBoundary>}
        {activeBottomTab === 'database' && <ErrorBoundary><DatabaseView /></ErrorBoundary>}
        {activeBottomTab === 'logcat' && <ErrorBoundary><LogcatView /></ErrorBoundary>}
        {activeBottomTab === 'devices' && <ErrorBoundary><DevicesView /></ErrorBoundary>}
      </div>
    </div>
  );
};
export const BottomToolWindow = React.memo(BottomToolWindowImpl);
