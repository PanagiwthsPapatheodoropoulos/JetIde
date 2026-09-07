import React, { useState, useCallback, useMemo } from 'react';
import { GitBranchInfo, GitCommit, GitFileStatus, GitStatus, TabItem } from '../../types/ide';
import { setCurrentOp, takeCurrentOp } from '../../store/gitOpStore';
import { gitProgress } from '../../store/gitProgressStore';
import { notificationStore } from '../../store/notificationStore';
import { isAbsolute, joinPath } from '../../utils/paths';
import { buildFolderStatusMap, computeGitFileStatus, requestPush } from './helpers';

interface UseGitOperationsDeps {
  workspacePath: string;
  workspaceRef: React.MutableRefObject<string>;
  tabsRef: React.MutableRefObject<TabItem[]>;
  flash: typeof notificationStore.notify;
  getFileOps: () => {
    flushAutoSaves: (onlyIds?: string[]) => Promise<void>;
    reloadTabsFromDisk: (paths?: string[]) => Promise<void>;
    closeTabs: (ids: string[]) => Promise<void>;
    refreshTree: () => Promise<void>;
  };
}

export function useGitOperations(deps: UseGitOperationsDeps) {
  const { workspacePath, workspaceRef, tabsRef, flash, getFileOps } = deps;
  const depsRef = React.useRef(deps);
  depsRef.current = deps;

  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitBranches, setGitBranches] = useState<GitBranchInfo | null>(null);
  const [gitCommits, setGitCommits] = useState<GitCommit[]>([]);
  // Toasts live in notificationStore: the provider no longer re-renders (and re-renders every useIDE() consumer) on each toast.
  const setGitNotification = (msg: string | null) => notificationStore.show(msg);
  const notifyRepoChanged = () => window.dispatchEvent(new CustomEvent('jetide:git-refresh'));

  // Refresh Git Status, Branches & History
  //
  // PERFORMANCE: every Git endpoint spawns a `git` process. Instead of always running
  // all three queries we split the refresh into slices and let callers ask for what they
  // really need (e.g. auto-save only needs the status), and we run them in parallel
  // instead of sequentially. Refreshes are also coalesced: a refresh that is already
  // running is reused instead of stacking more git processes.
  const gitRefreshInFlight = React.useRef<{ full: boolean; promise: Promise<void> } | null>(null);

  const refreshGit = useCallback(async (options?: { statusOnly?: boolean }): Promise<void> => {
    if (!workspacePath) return;
    const full = options?.statusOnly !== true;
    const running = gitRefreshInFlight.current;
    if (running && (running.full || !full)) return running.promise;      // existing run already covers this request
    if (running) await running.promise.catch(() => {});                  // status-only run in flight, we need more

    const root = workspacePath;
    const job = (async () => {
      const enc = encodeURIComponent(root);
      try {
        const [statusData, branchData, logData] = await Promise.all([
          fetch(`/api/git/status?path=${enc}${full ? '' : '&ignored=0'}`).then(r => r.json()).catch(() => null),
          full ? fetch(`/api/git/branches?path=${enc}`).then(r => r.json()).catch(() => null) : Promise.resolve(null),
          full ? fetch(`/api/git/log?path=${enc}`).then(r => r.json()).catch(() => null) : Promise.resolve(null),
        ]);
        if (workspaceRef.current !== root) return;          // user switched project meanwhile

        if (statusData?.isGit) {
          setGitStatus(prev => {
            if (!full && prev?.isGit && prev.fileStatuses) {
              const mergedStatuses = { ...statusData.fileStatuses };
              for (const [k, v] of Object.entries(prev.fileStatuses)) {
                if (v === 'ignored' && !mergedStatuses[k]) {
                  mergedStatuses[k] = 'ignored';
                }
              }
              return { ...statusData, fileStatuses: mergedStatuses };
            }
            return statusData;
          });
        }
        else if (statusData) {
          setGitStatus({ isGit: false, branch: '', repoName: '', repoPath: root, staged: [], unstaged: [], hasChanges: false });
        }
        if (branchData) {
          setGitBranches(branchData.isGit ? branchData : { isGit: false, current: null, local: [], remote: [], recent: [] });
        }
        if (logData) setGitCommits(logData.commits || []);
      } catch (e) {
        console.error('Failed to load git status', e);
      }
    })();

    gitRefreshInFlight.current = { full, promise: job };
    try { await job; } finally {
      if (gitRefreshInFlight.current?.promise === job) gitRefreshInFlight.current = null;
    }
  }, [workspacePath]);

  const gitStatusTimer = React.useRef<any>(null);
  const debouncedRefreshGitStatus = useCallback(() => {
    if (gitStatusTimer.current) clearTimeout(gitStatusTimer.current);
    gitStatusTimer.current = setTimeout(() => {
      refreshGit({ statusOnly: true });
    }, 1500);
  }, [refreshGit]);

  const folderStatusMap = useMemo(
    () => buildFolderStatusMap(gitStatus, workspacePath),
    [gitStatus, workspacePath]
  );

  const gitStatusCache = useMemo(() => new Map<string, GitFileStatus | null>(), [gitStatus]);
  const getGitFileStatus = useCallback((targetPath: string): GitFileStatus | null => {
    const hit = gitStatusCache.get(targetPath);
    if (hit !== undefined) return hit;
    const st = computeGitFileStatus(targetPath, gitStatus, workspacePath, folderStatusMap);
    if (gitStatusCache.size > 20000) gitStatusCache.clear();
    gitStatusCache.set(targetPath, st);
    return st;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gitStatus, gitStatusCache, folderStatusMap]);

  /** Runs a git request, shows the toast and returns true on success. The body is read ONCE here; callers never touch the Response. */
  const gitRun = async (label: string, request: () => Promise<Response>, okMsg: string, opts: { repoChanged?: boolean } = {}): Promise<boolean> => {
    setGitNotification(label);
    let ok = false;
    const op = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    gitProgress.start(op);
    try {
      setCurrentOp(op);                 // the fetch wrapper reads it synchronously and sends it as X-JetIDE-Op
      const pending = request();
      takeCurrentOp();                  // a request that made no /api call must not leak its id into the next one
      const res = await pending;
      const raw = await res.text();
      let data: any;
      try { data = JSON.parse(raw); } catch { data = { success: false, output: res.ok ? raw : `HTTP ${res.status}` }; }
      const lines = String(data.output || data.error || '').trim().split('\n').map((l) => l.trim()).filter(Boolean);
      let last = lines.pop() || '';
      if (/^Hint:/.test(last) && lines.length) last = `${lines.pop()} \u2014 ${last}`;   // "<error> - Hint: <what to do>"
      ok = data.success !== false;
      flash(ok ? (last || okMsg) : `✗ ${last || 'Git command failed'}`);
      await refreshGit();
      if (opts.repoChanged) notifyRepoChanged();       // a conflicted merge / rebase also rewrites files on disk
    } catch (e: any) {
      flash(`✗ ${e.message}`);
    } finally {
      gitProgress.clear();
    }
    return ok;
  };
  const gitAction = async (...a: Parameters<typeof gitRun>): Promise<void> => { await gitRun(...a); };

  const pull = () => gitAction('Pulling...', () => fetch(`/api/git/pull?path=${encodeURIComponent(workspacePath)}`), 'Pulled', { repoChanged: true });
  const push = requestPush;
  const pushNow = (o: { repo?: string; remote?: string; branch?: string; force?: boolean; tags?: '' | 'all' | 'current' | boolean; hooks?: boolean } = {}) => {
    const q = new URLSearchParams({ path: o.repo || workspacePath });
    if (o.remote) q.set('remote', o.remote);
    if (o.branch) q.set('branch', o.branch);
    if (o.force) q.set('force', '1');
    if (o.tags) q.set('tags', o.tags === true ? 'current' : o.tags);
    if (o.hooks === false) q.set('hooks', '0');
    const name = o.repo ? (o.repo.split(/[\\/]/).filter(Boolean).pop() || '') : '';
    return gitAction(`Pushing${name ? ' ' + name : ''}...`, () => fetch(`/api/git/push?${q.toString()}`), `Pushed${name ? ' ' + name : ''}`);
  };
  const commitChanges = async (message: string, amend = false, files?: string[]): Promise<boolean> => {
    await getFileOps().flushAutoSaves();
    return gitRun('Committing...', () => fetch('/api/git/commit', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, message, amend, files: files ?? [] }),
    }), 'Committed', { repoChanged: true });
  };
  const checkoutBranch = (branch: string) =>
    gitAction(`Checking out ${branch}...`, () => fetch('/api/git/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branch }),
    }), `Switched to ${branch}`, { repoChanged: true });
  const createBranch = (branchName: string) =>
    gitAction(`Creating branch ${branchName}...`, () => fetch('/api/git/create-branch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branchName, checkout: true }),
    }), `Created & checked out ${branchName}`, { repoChanged: true });
  const deleteBranch = (branchName: string, force = false) =>
    gitAction(`Deleting branch ${branchName}...`, () => fetch('/api/git/delete-branch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branchName, force }),
    }), `Deleted ${branchName}`);
  const checkoutRemoteBranch = (remoteBranch: string) =>
    gitAction(`Checking out ${remoteBranch}...`, () => fetch('/api/git/checkout', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, branch: remoteBranch, createFromRemote: true }),
    }), `Switched to ${remoteBranch}`, { repoChanged: true });
  const mergeBranch = (targetBranch: string) =>
    gitAction(`Merging ${targetBranch}...`, () => fetch('/api/git/merge', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, targetBranch }),
    }), `Merged ${targetBranch}`, { repoChanged: true });
  const initGitRepo = () =>
    gitAction('Initializing Git repository...', () => fetch('/api/git/init', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath }),
    }), 'Git repository initialized', { repoChanged: true });
  const addToVcs = (filePaths: string | string[]) => {
    const files = Array.isArray(filePaths) ? filePaths : [filePaths];
    return gitAction(`Adding ${files.length} file(s)...`, () => fetch('/api/git/add', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, files }),
    }), `Added ${files.length} file(s) to VCS`);
  };

  const rollbackFiles = async (filePaths: string[], deleteLocalCopies = false): Promise<boolean> => {
    if (!filePaths || filePaths.length === 0) return true;
    const ops = depsRef.current.getFileOps();
    await ops.flushAutoSaves();
    const ok = await gitRun(`Rolling back ${filePaths.length} file(s)...`, () => fetch('/api/git/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoPath: workspacePath, files: filePaths, deleteLocalCopies }),
    }), `Rolled back ${filePaths.length} file(s)`, { repoChanged: true });
    const root = gitStatus?.repoPath || workspacePath;
    await ops.reloadTabsFromDisk(filePaths.map((p) => (isAbsolute(p) ? p : joinPath(root, p))));
    // tabs of files the rollback deleted (new files) would otherwise stay open and autosave would recreate them
    try {
      const m = await (await fetch('/api/fs/mtimes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: tabsRef.current.map((t) => t.path) }),
      })).json();
      const gone = tabsRef.current.filter((t) => m.mtimes?.[t.path] === null).map((t) => t.id);
      if (gone.length) ops.closeTabs(gone);
    } catch {}
    await ops.refreshTree();
    await refreshGit();
    return ok;
  };

  return {
    gitStatus,
    setGitStatus,
    gitBranches,
    setGitBranches,
    gitCommits,
    setGitCommits,
    setGitNotification,
    refreshGit,
    debouncedRefreshGitStatus,
    getGitFileStatus,
    gitAction,
    pull,
    push,
    pushNow,
    commitChanges,
    checkoutBranch,
    createBranch,
    deleteBranch,
    checkoutRemoteBranch,
    mergeBranch,
    initGitRepo,
    addToVcs,
    rollbackFiles,
  };
}
