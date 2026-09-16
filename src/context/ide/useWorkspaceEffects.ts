import React, { useEffect } from 'react';
import { GitStatus, TabItem } from '../../types/ide';
import { waitForBackend, windowId } from '../../utils/backend';
import { debugClient } from '../../utils/debugClient';
import { resetLspDiagnostics } from '../../utils/monacoLspBridge';
import { readEffectiveSettings } from '../../utils/editorSettings';
import { loadProjectSettings } from '../../utils/projectSettings';
import { isNative, native } from '../../utils/native';
import { startExtensionHost, stopExtensionHost } from '../../utils/extHostClient';
import { tabStore } from '../../store/tabStore';
import { notificationStore } from '../../store/notificationStore';
import { BOOT_FILE, bootFileConsumed, ensureGranted, grants, markBootFileConsumed, normPath } from './helpers';

interface UseWorkspaceEffectsDeps {
  workspacePath: string;
  gitStatus: GitStatus | null;
  tabsRef: React.MutableRefObject<TabItem[]>;
  autoSaveTimers: React.MutableRefObject<Map<string, any>>;
  rehydratingRef: React.MutableRefObject<boolean>;
  openFileRef: React.MutableRefObject<(path: string, name: string, options?: any) => Promise<void>>;
  reloadTabsFromDisk: (paths?: string[]) => Promise<void>;
  refreshTree: () => Promise<void>;
  refreshGit: (options?: { statusOnly?: boolean }) => Promise<void>;
  refreshRunConfigs: () => Promise<void>;
  openRollbackModal: (initialFiles?: string[]) => void;
}

export function useWorkspaceEffects(deps: UseWorkspaceEffectsDeps) {
  const {
    workspacePath,
    gitStatus,
    tabsRef,
    autoSaveTimers,
    rehydratingRef,
    openFileRef,
    refreshTree,
    refreshGit,
    refreshRunConfigs,
    openRollbackModal,
  } = deps;
  const depsRef = React.useRef(deps);
  depsRef.current = deps;
  const flash = notificationStore.notify;

  useEffect(() => {
    const handleOpen = (e: any) => {
      openRollbackModal(e.detail?.files);
    };
    window.addEventListener('jetide:open-rollback', handleOpen);
    return () => window.removeEventListener('jetide:open-rollback', handleOpen);
  }, []);

  useEffect(() => {
    let sent = '';
    const pushSettings = (force = false) => {
      try {
        // executable paths come from USER settings only; a project file may never choose which binary runs
        const s = JSON.parse(localStorage.getItem('jetide_settings') || '{}');
        const formatters = Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith('formatter.')));
        const body = JSON.stringify({
          pythonPath: s.pythonPath, javaPath: s.javaPath, gitPath: s.gitPath, lspIdleMinutes: s.lspIdleMinutes,
          mavenHome: s.mavenHome, cmakePath: s.cmakePath, cCompilerPath: s.cCompilerPath, formatters,
          terminalProfiles: s.terminalProfiles,
          excludedFolders: readEffectiveSettings().excludedFolders,
        });
        if (!force && body === sent) return;                  // font / tab-size edits must not reset the backend's JDK / LSP caches
        sent = body;
        fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).catch(() => {});
      } catch {}
    };
    const onUp = () => pushSettings(true);                    // a restarted backend has forgotten them
    const onChanged = () => pushSettings(false);              // Settings dialog, profiles, persona packs
    waitForBackend().then((up) => { if (up) pushSettings(true); });
    window.addEventListener('jetide:backend-up', onUp);
    window.addEventListener('jetide:settings-changed', onChanged);
    return () => {
      window.removeEventListener('jetide:backend-up', onUp);
      window.removeEventListener('jetide:settings-changed', onChanged);
    };
  }, []);

  // breakpoints are persisted per workspace (they were saved but never loaded before)
  useEffect(() => { debugClient.loadBreakpoints(workspacePath); }, [workspacePath]);

  // Diagnostics and project settings belong to ONE workspace: drop the previous project's problems the moment it changes
  useEffect(() => {
    resetLspDiagnostics(workspacePath);
    let cancelled = false;
    const reload = () => { if (!cancelled) void loadProjectSettings(workspacePath); };
    if (!workspacePath) reload();
    else void waitForBackend().then(async (up) => {
      if (!up || cancelled) return;
      await ensureGranted(workspacePath);
      reload();
    });
    const onFs = (e: Event) => {
      const ch = (e as CustomEvent).detail?.changes;
      if (Array.isArray(ch) && ch.some((c: any) => /[\\/]\.(jetide|vscode)[\\/]settings\.json$/i.test(String(c?.path)))) reload();
    };
    window.addEventListener('jetide:fs-change', onFs);
    window.addEventListener('jetide:backend-up', reload);
    return () => {
      cancelled = true;
      window.removeEventListener('jetide:fs-change', onFs);
      window.removeEventListener('jetide:backend-up', reload);
    };
  }, [workspacePath]);

  // Update document title and Windows taskbar tooltip with project name
  useEffect(() => {
    const projectName = workspacePath ? workspacePath.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '' : '';
    const title = projectName ? `JetIDE — ${projectName}` : 'JetIDE';
    document.title = title;
    if (isNative) native.setTitle(title);   // the webview title does not drive the OS window title
  }, [workspacePath]);

  useEffect(() => {
    let cancelled = false;
    waitForBackend().then(async (up) => {
      if (cancelled || !up) return;
      if (workspacePath) {          // git / fs endpoints only work inside folders the user opened: register this one first
        await ensureGranted(workspacePath);
        if (cancelled) return;
      }
      refreshTree();
      refreshGit();
      refreshRunConfigs();
    });
    return () => { cancelled = true; };
  }, [workspacePath, refreshTree, refreshGit, refreshRunConfigs]);

  // Extension host: per-extension Node processes, started only for trusted extensions
  useEffect(() => {
    if (!workspacePath) return;
    let off = false;
    waitForBackend().then(async (up) => {
      if (!up || off) return;
      await ensureGranted(workspacePath);
      if (!off) void startExtensionHost(workspacePath);
    });
    return () => { off = true; stopExtensionHost(); };
  }, [workspacePath]);

  // Boot every language server this workspace needs BEFORE the first keystroke (no cold start)
  useEffect(() => {
    if (!workspacePath) return;
    let cancelled = false;
    const kick = (attempt = 0) => {
      fetch('/api/lsp/warmup-workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspacePath }),
      })
        .then(() => { window.dispatchEvent(new CustomEvent('lsp-status-update')); })
        .catch(() => { if (!cancelled && attempt < 6) setTimeout(() => kick(attempt + 1), 1500 * (attempt + 1)); });
    };
    waitForBackend().then((up) => { if (up && !cancelled) kick(); });
    return () => { cancelled = true; };
  }, [workspacePath]);

  // Backend restarted / recovered: servers are gone, so boot them again instead of leaving a cold editor.
  useEffect(() => {
    if (!workspacePath) return;
    const onUp = () => {
      grants.clear();
      void ensureGranted(workspacePath).then(() => {
        void refreshTree();
        void refreshGit();
        void refreshRunConfigs();
      });
      fetch('/api/lsp/warmup-workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspacePath }),
      }).then(() => window.dispatchEvent(new CustomEvent('lsp-status-update'))).catch(() => {});
    };
    window.addEventListener('jetide:backend-up', onUp);
    return () => window.removeEventListener('jetide:backend-up', onUp);
  }, [workspacePath, refreshTree, refreshGit, refreshRunConfigs]);

  // ---------------------------------------------------------------------------
  // EVENT-DRIVEN GIT SYNC - zero background polling, zero idle CPU
  //   * window focus : resync when the user comes back from a terminal/Git tool
  //                    (exactly what IntelliJ & VS Code do)
  //   * terminal exit: a shell command may have touched files (git, npm, mvn, ...)
  //   Both are single-shot status refreshes; history/branches refresh on demand.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!workspacePath) return;

    // Debounced: a burst of terminal commands used to trigger N full reloads of every open tab.
    let focusTimer: any = null;
    let blurredAt = 0;
    const handleBlur = () => { blurredAt = Date.now(); };
    const handleFocus = () => {
      if (blurredAt && Date.now() - blurredAt < 1500) return;   // brief dialog/menu focus bounce: skip full workspace resync
      clearTimeout(focusTimer);
      focusTimer = setTimeout(() => {
        refreshGit({ statusOnly: true });
        refreshTree();
        fetch('/api/lsp/workspace-changed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspacePath }),
        }).catch(() => {});
        // never touch dirty tabs: autosave would clobber the new disk content
        const clean = tabsRef.current
          .filter(t => !tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id))
          .map(t => t.path);
        if (clean.length) void depsRef.current.reloadTabsFromDisk(clean);
      }, 450);   // also picks up files changed outside the IDE
    };

    let repoTimer: any = null;
    const handleExternalRepoChange = () => {
      clearTimeout(repoTimer);
      repoTimer = setTimeout(() => {
        refreshGit({ statusOnly: true });
        refreshTree();
        // tell the language servers that manifests / lockfiles / disk-owned buffers may have changed (npm install, git pull, mvn ...)
        fetch('/api/lsp/workspace-changed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ workspacePath }),
        }).catch(() => {});
        // never touch dirty tabs: autosave would clobber the new disk content
        const clean = tabsRef.current
          .filter(t => !tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id))
          .map(t => t.path);
        if (clean.length) void depsRef.current.reloadTabsFromDisk(clean);
      }, 400);
    };

    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('jetide:git-refresh', handleExternalRepoChange as EventListener);
    return () => {
      clearTimeout(focusTimer);
      clearTimeout(repoTimer);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('jetide:git-refresh', handleExternalRepoChange as EventListener);
    };
  }, [workspacePath, refreshGit, refreshTree]);

  // Global cross-file navigation / definition jumps (terminal links, debugger stack, gutter nav)
  useEffect(() => {
    const handleOpenDef = async (e: Event) => {
      const { filePath, line, column } = (e as CustomEvent).detail || {};
      if (!filePath) return;
      const fileName = filePath.split(/[\\/]/).pop() || filePath;
      await openFileRef.current(filePath, fileName);
      setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { filePath, line: line || 1, column: column || 1 } })), 80);
      setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { filePath, line: line || 1, column: column || 1 } })), 250);
    };
    window.addEventListener('jetide:open-definition', handleOpenDef);
    return () => window.removeEventListener('jetide:open-definition', handleOpenDef);
  }, []);

  // Detached window: open the file that was dragged out of the other window (after the saved tabs were restored)
  useEffect(() => {
    if (!BOOT_FILE || bootFileConsumed || !workspacePath) return;
    markBootFileConsumed();
    void (async () => {
      await waitForBackend();
      await ensureGranted(workspacePath);
      for (let i = 0; i < 50 && rehydratingRef.current; i++) await new Promise((r) => setTimeout(r, 100));
      await openFileRef.current(BOOT_FILE, BOOT_FILE.split(/[\\/]/).pop() || BOOT_FILE);
    })();
  }, [workspacePath]);

  // Listen for file open requests from Electron / Tauri (e.g. user double-clicked a file in Windows Explorer or used "Open with...")
  useEffect(() => {
    if (isNative) {
      const unsub = native.onOpenFile(async (data) => {
        if (data?.filePath) {
          const fn = data.name || data.filePath.split(/[\\/]/).pop() || data.filePath;
          await openFileRef.current(data.filePath, fn);
        }
      });
      return unsub;
    }
  }, []);

  // This window tells the backend which project it shows (language servers of other windows survive a project switch)
  useEffect(() => {
    const send = () => {
      fetch('/api/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ windowId: windowId(), workspace: workspacePath }),
      }).catch(() => {});
    };
    send();
    const id = setInterval(send, 20_000);                       // the backend forgets windows silent for 30 s
    window.addEventListener('jetide:backend-up', send);
    return () => { clearInterval(id); window.removeEventListener('jetide:backend-up', send); };
  }, [workspacePath]);

  // Backend messages that used to be dropped on the floor
  useEffect(() => {
    const onNotice = (e: Event) => {
      const n = (e as CustomEvent).detail?.notice;
      if (n?.message) flash(`${n.level === 'error' ? '✗ ' : ''}${n.message}`, n.level === 'error' ? 10_000 : 6000);
    };
    window.addEventListener('jetide:notice', onNotice);
    return () => window.removeEventListener('jetide:notice', onNotice);
  }, []);

  // The workspace watcher: refresh the tree / git status and reload CLEAN open tabs that changed on disk
  useEffect(() => {
    if (!workspacePath) return;
    let t: any;
    const root = normPath(workspacePath).replace(/\/+$/, '') + '/';
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail || {};
      const changes: Array<{ path: string; type: number }> = Array.isArray(d.changes) ? d.changes : [];
      if (changes.some((c) => c.path.endsWith('.gitignore'))) {
        void refreshTree();
        void refreshGit();
        return;
      }
      const mine = changes.filter((c) => (normPath(c.path) + '/').startsWith(root));
      if (!mine.length && !d.repo) return;                      // another window's project
      clearTimeout(t);
      t = setTimeout(() => {
        void refreshTree();
        void refreshGit({ statusOnly: true });
        const changed = new Set(mine.filter((c) => c.type !== 3).map((c) => normPath(c.path)));
        const clean = tabsRef.current
          .filter((tb) => changed.has(normPath(tb.path)) && !tabStore.isModified(tb.id) && !autoSaveTimers.current.has(tb.id))
          .map((tb) => tb.path);
        if (clean.length) void depsRef.current.reloadTabsFromDisk(clean);
      }, 400);
    };
    window.addEventListener('jetide:fs-change', on);
    return () => { clearTimeout(t); window.removeEventListener('jetide:fs-change', on); };
  }, [workspacePath, refreshTree, refreshGit]);

  // Background fetch every 5 minutes so the ahead/behind badges stay true. Never prompts for credentials.
  const hasUpstream = !!gitStatus?.upstream;
  useEffect(() => {
    if (!workspacePath || !gitStatus?.isGit || !hasUpstream) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      fetch(`/api/git/fetch?path=${encodeURIComponent(workspacePath)}&background=1`)
        .then(() => refreshGit({ statusOnly: true }))
        .catch(() => {});
    }, 5 * 60_000);
    return () => clearInterval(id);
  }, [workspacePath, gitStatus?.isGit, hasUpstream, refreshGit]);

  // Closing the window with unsaved edits (browser only: native shell close is handled by on_window_event)
  useEffect(() => {
    if (isNative) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      if (tabsRef.current.some((t) => !t.isReadOnly && tabStore.isModified(t.id))) { e.preventDefault(); e.returnValue = ''; }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);
}
