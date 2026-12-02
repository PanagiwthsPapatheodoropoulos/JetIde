import React, { useState, useEffect, useRef } from 'react';
import '@xterm/xterm/css/xterm.css';
import { useIDE } from '../../context/IDEContext';
import { Trash2, Plus, X, Terminal as TermIcon, ChevronDown } from 'lucide-react';
import { waitForBackend } from '../../utils/backend';
import { readStoredSettings } from '../../utils/editorSettings';
import {
  getShellTitle,
  setShellLabels,
  TerminalShellType,
  TerminalTab,
} from './terminal/terminalUtils';
import { TerminalSession } from './terminal/TerminalSession';
import { PtyTerminalSession } from './terminal/PtyTerminalSession';

export type { TerminalShellType };
export { getShellTitle };

export const TerminalView: React.FC = () => {
  const { workspacePath, setBottomWindowOpen, setActiveBottomTab } = useIDE();

  const [shells, setShells] = useState<Array<{ id: string; label: string }>>([]);
  const shellsRef = useRef(shells);
  shellsRef.current = shells;
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('');
  const [ptyOk, setPtyOk] = useState<boolean | null>(null);
  const [busyTabs, setBusyTabs] = useState<Record<string, boolean>>({});
  useEffect(() => {
    waitForBackend().then(() => fetch('/api/env/pty')).then((r) => r.json())
      .then((d) => setPtyOk(!!d.available)).catch(() => setPtyOk(false));
  }, []);

  useEffect(() => {
    let alive = true;
    const load = () => waitForBackend().then(() => fetch('/api/env/shells')).then(r => r.json()).then(d => {
      if (!alive || !d.success || !d.shells?.length) return;
      setShellLabels(Object.fromEntries(d.shells.map((s: any) => [s.id, s.label])));
      const wanted = String(readStoredSettings().defaultTerminalProfile || '');
      const first = d.shells.find((s: any) => s.id === wanted) ?? d.shells[0];
      setShells(d.shells);
      setTabs((prev) => (prev.length ? prev : [{ id: 'term-1', name: `${first.label} (1)`, shell: first.id }]));
      setActiveTabId((cur) => cur || 'term-1');
    }).catch(() => {});
    void load();
    // profiles saved in Settings reach the backend through the same event: re-read the list once it has them
    let t: any;
    const onSettings = () => { clearTimeout(t); t = setTimeout(load, 600); };
    window.addEventListener('jetide:backend-up', load);          // backend came up / restarted later
    window.addEventListener('jetide:settings-changed', onSettings);
    return () => {
      alive = false; clearTimeout(t);
      window.removeEventListener('jetide:backend-up', load);
      window.removeEventListener('jetide:settings-changed', onSettings);
    };
  }, []);

  const [devContainerRunning, setDevContainerRunning] = useState<string | null>(null);
  useEffect(() => {
    if (!workspacePath) {
      setDevContainerRunning(null);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = (ms: number) => {
      if (!alive) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(checkDc, ms);
    };
    const checkDc = () => {
      if (!alive || document.hidden) return;
      fetch(`/api/devcontainer/status?path=${encodeURIComponent(workspacePath)}`)
        .then((r) => r.json())
        .then((d) => {
          if (!alive) return;
          if (d && d.available === false) {
            setDevContainerRunning(null);
            return; // Stop polling when no devcontainer config or Docker CLI is available
          }
          if (d?.running) {
            setDevContainerRunning(d.name || 'running');
            scheduleNext(6_000);
          } else {
            setDevContainerRunning(null);
            scheduleNext(d?.building ? 6_000 : 20_000);
          }
        })
        .catch(() => scheduleNext(20_000));
    };
    const onVis = () => {
      if (!document.hidden && alive) checkDc();
    };
    document.addEventListener('visibilitychange', onVis);
    checkDc();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [workspacePath]);

  const [shellMenuOpen, setShellMenuOpen] = useState<boolean>(false);
  const [menuCoords, setMenuCoords] = useState<{ top: number; left: number } | null>(null);
  const nextNumberRef = useRef<number>(2);

  const dropdownBtnRef = useRef<HTMLButtonElement>(null);
  const dropdownMenuRef = useRef<HTMLDivElement>(null);
  const clearHandlersRef = useRef<Map<string, () => void>>(new Map());

  const registerClearHandler = (id: string, fn: () => void) => {
    clearHandlersRef.current.set(id, fn);
  };

  const unregisterClearHandler = (id: string) => {
    clearHandlersRef.current.delete(id);
  };

  const handleCreateTab = (shellArg?: string, cwd?: string, customName?: string) => {
    const def = String(readStoredSettings().defaultTerminalProfile || '');
    const shell = shellArg || (shellsRef.current.some((s) => s.id === def) ? def : shellsRef.current[0]?.id);
    if (!shell) return;
    const newId = `term-${Date.now()}`;
    const shellTitle = getShellTitle(shell);
    const folder = cwd ? (cwd.split(/[\\/]/).pop() || cwd) : '';
    const newName = customName || (folder ? `${shellTitle} (${folder})` : `${shellTitle} (${nextNumberRef.current++})`);
    setTabs((prev) => [...prev, { id: newId, name: newName, shell, cwd }]);
    setActiveTabId(newId);
    setShellMenuOpen(false);
  };

  const handleToggleMenu = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (shellMenuOpen) {
      setShellMenuOpen(false);
    } else {
      if (dropdownBtnRef.current) {
        const rect = dropdownBtnRef.current.getBoundingClientRect();
        setMenuCoords({
          top: rect.bottom + 4,
          left: Math.max(8, rect.left),
        });
      }
      setShellMenuOpen(true);
    }
  };

  useEffect(() => {
    const handleOpenTerminal = (e: any) => {
      const { cwd, shell, name } = e.detail || {};
      setBottomWindowOpen(true);
      setActiveBottomTab('terminal');
      handleCreateTab(shell, cwd, name);
    };
    window.addEventListener('jetide:open-terminal', handleOpenTerminal);
    return () => window.removeEventListener('jetide:open-terminal', handleOpenTerminal);
  }, [setBottomWindowOpen, setActiveBottomTab]);

  // Close shell dropdown on outside click
  useEffect(() => {
    if (!shellMenuOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        dropdownMenuRef.current &&
        !dropdownMenuRef.current.contains(target) &&
        dropdownBtnRef.current &&
        !dropdownBtnRef.current.contains(target)
      ) {
        setShellMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleClickOutside);
    return () => window.removeEventListener('mousedown', handleClickOutside);
  }, [shellMenuOpen]);

  const handleCloseTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (tabs.length === 1) {
      // If closing the only tab, clear and reset it
      const handler = clearHandlersRef.current.get(id);
      if (handler) handler();
      return;
    }

    const filtered = tabs.filter((t) => t.id !== id);
    setTabs(filtered);
    if (activeTabId === id) {
      setActiveTabId(filtered[filtered.length - 1].id);
    }
  };

  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');

  const handleStartRename = (tab: TerminalTab, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingTabId(tab.id);
    setEditingName(tab.name);
  };

  const handleFinishRename = (id: string) => {
    if (editingName.trim()) {
      setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, name: editingName.trim() } : t)));
    }
    setEditingTabId(null);
  };

  const handleClearCurrent = () => {
    const handler = clearHandlersRef.current.get(activeTabId);
    if (handler) handler();
  };

  return (
    <div className="relative w-full h-full flex flex-col bg-jb-bg overflow-hidden select-none font-sans">
      {/* TERMINAL TAB STRIP */}
      <div className="h-7 bg-[#26282b] border-b border-jb-border/60 flex items-center justify-between px-2 text-[11px] text-jb-textDim shrink-0">
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar flex-1 mr-2">
          {tabs.map((tab) => {
            const isSelected = tab.id === activeTabId;
            return (
              <div
                key={tab.id}
                onClick={() => setActiveTabId(tab.id)}
                onDoubleClick={(e) => handleStartRename(tab, e)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded cursor-pointer transition-colors group ${
                  isSelected
                    ? 'bg-jb-bg text-white font-medium border border-jb-border/80 shadow-sm'
                    : 'text-jb-textMuted hover:text-white hover:bg-jb-hover/60'
                }`}
              >
                {busyTabs[tab.id] ? (
                  <span title="A command is running (Ctrl+C to stop)" className="w-3 h-3 rounded-full border-2 border-jb-green/30 border-t-jb-green animate-spin shrink-0" />
                ) : (
                  <TermIcon className="w-3 h-3 text-jb-textDim" />
                )}
                {editingTabId === tab.id ? (
                  <input
                    autoFocus
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onBlur={() => handleFinishRename(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleFinishRename(tab.id);
                      if (e.key === 'Escape') setEditingTabId(null);
                    }}
                    className="bg-[#1e1f22] text-white border border-jb-blue px-1 text-[11px] rounded outline-none w-20"
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="truncate max-w-[150px]" title="Double click to rename">
                    {tab.name}
                  </span>
                )}
                {tabs.length > 1 && (
                  <button
                    onClick={(e) => handleCloseTab(tab.id, e)}
                    className="p-0.5 rounded hover:bg-jb-hover text-jb-textDim hover:text-white opacity-0 group-hover:opacity-100 transition-opacity"
                    title="Close Terminal"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                )}
              </div>
            );
          })}

          {/* New Tab Button with Shell Dropdown */}
          <div className="relative flex items-center">
            <button
              onClick={() => handleCreateTab()}
              className="p-1 rounded-l hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors flex items-center"
              title="New Terminal Session (+)"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              ref={dropdownBtnRef}
              onClick={handleToggleMenu}
              className={`p-1 rounded-r hover:bg-jb-hover text-jb-textDim hover:text-white transition-colors -ml-0.5 ${shellMenuOpen ? 'bg-jb-hover text-white' : ''}`}
              title="Select Shell Profile"
            >
              <ChevronDown className="w-3 h-3" />
            </button>
          </div>

          {devContainerRunning && (
            <button
              onClick={() => handleCreateTab(shellsRef.current[0]?.id, workspacePath, `🐳 Container (${devContainerRunning})`)}
              className="ml-1.5 px-2 py-0.5 rounded text-[11px] bg-emerald-950/60 border border-emerald-600/40 text-emerald-300 hover:bg-emerald-900/60 flex items-center gap-1.5 transition-colors shrink-0"
              title={`Open terminal session running inside container: ${devContainerRunning}`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
              <span>Container Shell</span>
            </button>
          )}
        </div>

        {/* Action controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleClearCurrent}
            className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-jb-hover hover:text-white transition-colors"
            title="Clear Current Terminal (clear / cls / Ctrl+L)"
          >
            <Trash2 className="w-3 h-3 text-jb-textMuted" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* SESSIONS CONTAINER */}
      <div className="flex-1 w-full relative overflow-hidden">
        {ptyOk !== null && tabs.map((tab) => {
          const Session = ptyOk ? PtyTerminalSession : TerminalSession;
          return (
            <Session
              key={tab.id}
              id={tab.id}
              isActive={tab.id === activeTabId}
              workspacePath={workspacePath}
              shell={tab.shell}
              cwd={tab.cwd}
              registerClearHandler={registerClearHandler}
              unregisterClearHandler={unregisterClearHandler}
              onBusy={(tid, b) => setBusyTabs((p) => (!!p[tid] === b ? p : { ...p, [tid]: b }))}
            />
          );
        })}
      </div>

      {/* FLOATING SHELL PROFILE DROPDOWN MENU */}
      {shellMenuOpen && menuCoords && (
        <div
          ref={dropdownMenuRef}
          style={{
            position: 'fixed',
            top: `${menuCoords.top}px`,
            left: `${menuCoords.left}px`,
            zIndex: 99999,
          }}
          className="bg-[#2b2d30] border border-[#43454b] rounded shadow-2xl py-1 min-w-[210px] text-[12px] font-sans text-jb-text select-none animate-in fade-in-50 duration-100"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1 text-[10px] uppercase font-bold text-jb-textMuted tracking-wider border-b border-jb-border/60">
            Select Terminal Profile
          </div>
          {shells.map((s) => (
            <button
              key={s.id}
              onClick={() => handleCreateTab(s.id)}
              className="w-full px-3 py-1.5 text-left hover:bg-jb-selection hover:text-white flex items-center gap-2.5 transition-colors"
            >
              <span className="font-mono text-[11px] font-bold w-5 text-center text-jb-textMuted">{s.id.slice(0, 2)}</span>
              <span>{s.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
