import React, { useState, useEffect, useCallback } from 'react';
import { ActiveRunState, RunConfig, TabItem } from '../../types/ide';
import { runStore } from '../../store/runStore';
import { backoff, whenVisible } from '../../utils/backoff';
import { adoptFileConfigs, mergeConfigs, readSelectedName, saveSelectedName } from '../../utils/runConfigs';
import { layoutStore } from '../../store/layoutStore';
import { ensureRunTrust } from './helpers';
import { androidClient } from '../../store/androidStore';

interface UseRunnerConnectionDeps {
  workspacePath: string;
  workspaceRef: React.MutableRefObject<string>;
  getActiveTab: () => TabItem | null;
  flushAutoSaves: (onlyIds?: string[]) => Promise<void>;
  setGitNotification: (msg: string | null) => void;
}

export function useRunnerConnection(deps: UseRunnerConnectionDeps) {
  const { workspacePath, workspaceRef, setGitNotification } = deps;
  const depsRef = React.useRef(deps);
  depsRef.current = deps;

  const [availableRunConfigs, setAvailableRunConfigs] = useState<RunConfig[]>([]);
  const [selectedRunConfig, setSelectedRunConfig] = useState<RunConfig | null>(null);
  const setRunState = runStore.set;

  // Refresh Run Configurations
  const refreshRunConfigs = useCallback(async () => {
    if (!workspacePath) {
      setAvailableRunConfigs([]);
      setSelectedRunConfig(null);
      return;
    }
    try {
      const res = await fetch(`/api/run/configs?path=${encodeURIComponent(workspacePath)}`);
      const data = await res.json();
      if (workspaceRef.current !== workspacePath) return;
      if (data.success && Array.isArray(data.configs)) {
        if (Array.isArray(data.saved) && data.saved.length) adoptFileConfigs(workspacePath, data.saved as RunConfig[]);
        const list = mergeConfigs(workspacePath, data.configs as RunConfig[]);   // saved + detected: the same list the modal edits
        setAvailableRunConfigs(list);
        setSelectedRunConfig(prev => {
          const want = prev?.name || readSelectedName(workspacePath);
          return list.find((c) => c.name === want) ?? list[0] ?? null;          // fresh object, not a stale copy
        });
      }
    } catch (e) {
      console.error('Failed to load run configs', e);
    }
  }, [workspacePath]);

  // The Run/Debug Configurations dialog saved something: reload the list; remember the selected configuration
  useEffect(() => {
    let t: any;
    const on = () => { clearTimeout(t); t = setTimeout(() => void refreshRunConfigs(), 300); };
    window.addEventListener('jetide:run-configs-changed', on);
    return () => { clearTimeout(t); window.removeEventListener('jetide:run-configs-changed', on); };
  }, [refreshRunConfigs]);

  useEffect(() => {
    if (workspacePath && selectedRunConfig) saveSelectedName(workspacePath, selectedRunConfig.name);
  }, [workspacePath, selectedRunConfig]);

  // Setup WebSocket connection for runner output
  useEffect(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/ws/runner`;
    const MAX_CHUNKS = 4000;
    let ws: WebSocket | null = null;
    let retry: any = null;
    let flushTimer: any = null;
    let disposed = false;
    let attempt = 0;
    let queue: ActiveRunState['output'] = [];

    const flush = () => {
      flushTimer = null;
      if (!queue.length) return;
      const batch = queue;
      queue = [];
      setRunState(prev => ({ ...prev, output: [...prev.output, ...batch].slice(-MAX_CHUNKS) }));
    };
    const enqueue = (e: ActiveRunState['output'][number]) => {
      queue.push(e);
      if (!flushTimer) flushTimer = setTimeout(flush, 150);
    };

    const connect = async () => {
      if (disposed) return;
      await whenVisible();
      if (disposed) return;
      ws = new WebSocket(wsUrl);
      ws.onopen = () => { attempt = 0; };
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'start') {
            flush();
            const line = `> ${msg.command} ${(msg.args || []).join(' ')}\n`;
            const head = msg.banner ? `${msg.banner}\n` : '';        // "▶ Before launch (1/2): ..." / "▶ Starting 'X'"
            setRunState(prev => ({
              ...prev, isRunning: true, exitCode: null, duration: null,
              config: msg.append && prev.config ? prev.config : { name: msg.name, command: msg.command, args: msg.args, cwd: msg.cwd || '' },
              output: msg.append ? [...prev.output, { type: 'system', text: `\n${head}[${msg.name}] ${line}` }] : [{ type: 'system', text: head + line }],
            }));
            layoutStore.setActiveBottomTab('run');
            layoutStore.setBottomWindowOpen(true);
          } else if (msg.type === 'state') {
            if (!msg.running) setRunState(prev => (prev.isRunning ? { ...prev, isRunning: false } : prev));   // backend restarted: nothing runs any more
          } else if (msg.type === 'banner') {
            enqueue({ type: 'system', text: String(msg.text || '') });
            layoutStore.setActiveBottomTab('run');
            layoutStore.setBottomWindowOpen(true);
          } else if (msg.type === 'stdout' || msg.type === 'stderr') {
            enqueue({ type: msg.type, text: msg.data });
          } else if (msg.type === 'exit') {
            flush();
            setRunState(prev => ({
              ...prev, isRunning: (msg.remaining ?? 0) > 0 || !!msg.more, exitCode: msg.code, duration: msg.duration,
              output: [...prev.output, { type: 'system', text: `\n${msg.name ? `[${msg.name}] ` : ''}Process finished with exit code ${msg.code}${msg.duration ? ` in ${msg.duration}s` : ''}\n` }],
            }));
          }
        } catch {}
      };
      ws.onclose = () => { if (!disposed) retry = setTimeout(connect, backoff(attempt++)); };
      ws.onerror = () => ws?.close();
    };
    connect();

    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      if (flushTimer) clearTimeout(flushTimer);
      ws?.close();
    };
  }, []);

  // Universal Run Execution
  const executeRun = async (targetFilePathOrConfig?: string | RunConfig) => {
    await depsRef.current.flushAutoSaves();            // the process reads the file from disk: write pending edits first

    // typed configurations (maven / shell / java ...) and compounds have no `command` of their own
    const isCfg = (c: unknown): c is RunConfig => !!c && typeof c === 'object' && !!((c as RunConfig).command || (c as RunConfig).type || (c as RunConfig).compound);
    let cfg: RunConfig | null = isCfg(targetFilePathOrConfig) ? targetFilePathOrConfig
      : targetFilePathOrConfig === undefined && selectedRunConfig ? selectedRunConfig : null;
    if (cfg && !(await ensureRunTrust(cfg, availableRunConfigs, workspacePath))) return;

    // Android / Flutter / React Native configurations run on the device chosen in the toolbar
    const deviceSerial = androidClient.selectedOnline();
    if (cfg?.type === 'android') {
      if (!deviceSerial) {
        setGitNotification('Select a device or start an emulator first (device selector in the toolbar)');
        setTimeout(() => setGitNotification(null), 4000);
        return;
      }
      cfg = { ...cfg, deviceSerial };
    }

    const activeTab = depsRef.current.getActiveTab();
    let payload: any;
    if (cfg) payload = { config: cfg, cwd: cfg.cwd || workspacePath };
    else if (typeof targetFilePathOrConfig === 'string') payload = { filePath: targetFilePathOrConfig, cwd: workspacePath };
    else if (activeTab?.path) payload = { filePath: activeTab.path, cwd: workspacePath };
    else {
      setGitNotification('No run configuration or active file to run');
      setTimeout(() => setGitNotification(null), 3000);
      return;
    }
    // the backend runs Before-launch tasks / compound members itself and needs the others by name
    payload.workspace = workspacePath;
    payload.library = deviceSerial
      ? availableRunConfigs.map((c) => (c.type === 'android' ? { ...c, deviceSerial } : c))   // compound members / before-launch tasks
      : availableRunConfigs;

    try {
      await fetch('/api/run/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch (e: any) {
      console.error('Run execution error', e);
    }
  };

  // Stop Run
  const stopRun = async () => {
    try {
      await fetch('/api/run/stop', { method: 'POST' });
    } catch (e) {
      console.error('Failed to stop run', e);
    }
  };

  const clearRunOutput = () => {
    setRunState(prev => ({ ...prev, output: [] }));
  };

  return {
    availableRunConfigs,
    setAvailableRunConfigs,
    selectedRunConfig,
    setSelectedRunConfig,
    refreshRunConfigs,
    executeRun,
    stopRun,
    clearRunOutput,
  };
}
