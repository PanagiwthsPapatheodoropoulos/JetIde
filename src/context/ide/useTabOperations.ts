import React, { useEffect } from 'react';
import { TabItem } from '../../types/ide';
import { detectLanguage, javaKindOfText } from '../../utils/language';
import { waitForBackend } from '../../utils/backend';
import { tabStore } from '../../store/tabStore';
import { knownMtime, noteMtime, safeWrite } from '../../utils/safeWrite';
import { debugClient } from '../../utils/debugClient';
import { pushRecentFile } from '../../utils/recentFiles';
import { recordNav } from '../../store/navStore';
import { notificationStore } from '../../store/notificationStore';
import { confirmDialog } from '../../utils/dialogs';
import { classifyFile, ensureGranted, IMAGE_EXT, PDF_EXT, normPath, readAutoSave } from './helpers';

interface UseTabOperationsDeps {
  workspacePath: string;
  workspaceRef: React.MutableRefObject<string>;
  tabs: TabItem[];
  setTabs: React.Dispatch<React.SetStateAction<TabItem[]>>;
  tabsRef: React.MutableRefObject<TabItem[]>;
  activeTabId: string | null;
  setActiveTabId: React.Dispatch<React.SetStateAction<string | null>>;
  autoSaveTimers: React.MutableRefObject<Map<string, any>>;
  conflictTabs: React.MutableRefObject<Set<string>>;
  rehydratingRef: React.MutableRefObject<boolean>;
  splitTabId: string | null;
  setSplitTabIdState: React.Dispatch<React.SetStateAction<string | null>>;
  setIsSplit: React.Dispatch<React.SetStateAction<boolean>>;
  setExtraSplitTabIds: React.Dispatch<React.SetStateAction<Array<string | null>>>;
  refreshTree: () => Promise<void>;
  getGitOps: () => {
    refreshGit: (options?: { statusOnly?: boolean }) => Promise<void>;
    debouncedRefreshGitStatus: () => void;
    setGitNotification: (msg: string | null) => void;
  };
}

export function useTabOperations(deps: UseTabOperationsDeps) {
  const {
    workspacePath,
    workspaceRef,
    tabs,
    setTabs,
    tabsRef,
    activeTabId,
    setActiveTabId,
    autoSaveTimers,
    conflictTabs,
    rehydratingRef,
    setSplitTabIdState,
    setIsSplit,
    setExtraSplitTabIds,
  } = deps;
  const depsRef = React.useRef(deps);
  depsRef.current = deps;
  const flash = notificationStore.notify;

  const rehydrateSeq = React.useRef(0);
  const closedTabsRef = React.useRef<string[]>([]);
  const latestOpenTargetRef = React.useRef<string | null>(null);
  const pendingFileReadsRef = React.useRef<Map<string, Promise<any>>>(new Map());

  // Rehydrate tabs from localStorage when workspace changes or on mount
  useEffect(() => {
    if (!workspacePath) {
      setTabs([]);
      setActiveTabId(null);
      return;
    }

    const storageKey = `jetide_tabs_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;
    const activeKey = `jetide_active_tab_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;

    const seq = ++rehydrateSeq.current;
    rehydratingRef.current = false;
    try {
      const savedTabsRaw = localStorage.getItem(storageKey);
      const savedActive = localStorage.getItem(activeKey);
      if (savedTabsRaw) {
        const savedList: Array<{ path: string; name: string }> = JSON.parse(savedTabsRaw);
        if (Array.isArray(savedList) && savedList.length > 0) {
          rehydratingRef.current = true;
          (async () => {
            await waitForBackend();
            await ensureGranted(workspacePath);
            return Promise.all(
              savedList.map(async item => {
                if (IMAGE_EXT.test(item.path) || IMAGE_EXT.test(item.name)) {
                  return { id: item.path, path: item.path, name: item.name, language: 'image', isReadOnly: true, isImage: true } as TabItem;
                }
                if (PDF_EXT.test(item.path) || PDF_EXT.test(item.name)) {
                  return { id: item.path, path: item.path, name: item.name, language: 'pdf', isReadOnly: true, isPdf: true } as TabItem;
                }
                try {
                  const res = await fetch(`/api/fs/read?path=${encodeURIComponent(item.path)}`);
                  const data = await res.json();
                  if (data.success) {
                    tabStore.setContent(item.path, data.content, false);
                    noteMtime(item.path, data.mtimeMs);
                    return { id: item.path, path: item.path, name: item.name, language: detectLanguage(item.name), encoding: data.encoding, bom: data.bom, ...classifyFile(item.path) } as TabItem;
                  }
                } catch {}
                return null;
              })
            );
          })().then(loaded => {
            if (seq === rehydrateSeq.current) rehydratingRef.current = false;
            const valid = loaded.filter(Boolean) as TabItem[];
            if (workspaceRef.current !== workspacePath) { tabStore.remove(valid.map((t) => t.id)); return; }   // user already switched to another project
            if (valid.length > 0) {
              setTabs(valid);
              if (savedActive && valid.some(t => t.id === savedActive)) {
                setActiveTabId(savedActive);
              } else {
                setActiveTabId(valid[0].id);
              }
            }
          });
        }
      }
    } catch {}
  }, [workspacePath]);

  // Persist open tabs only when the set/names of tabs change (not on every keystroke)
  const tabsKey = tabs.map(t => `${t.path}\u0000${t.name}`).join('\u0001');
  useEffect(() => {
    if (!workspacePath) return;
    const storageKey = `jetide_tabs_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;
    const activeKey = `jetide_active_tab_${workspacePath.replace(/\\/g, '/').toLowerCase()}`;
    if (rehydratingRef.current && tabs.length === 0) return;      // don't overwrite the saved list with [] mid-restore
    const listToSave = tabs.map(t => ({ path: t.path, name: t.name }));
    localStorage.setItem(storageKey, JSON.stringify(listToSave));
    localStorage.setItem(activeKey, activeTabId || '');
  }, [tabsKey, activeTabId, workspacePath]);

  // Open File (Normalized path to prevent duplicate tabs)
  const openFile = async (
    filePath: string,
    name: string,
    options?: { isReadOnly?: boolean; isDecompiled?: boolean; decompiledBanner?: string }
  ) => {
    const targetNorm = normPath(filePath);
    latestOpenTargetRef.current = targetNorm;
    pushRecentFile(workspaceRef.current, filePath, name);
    recordNav(filePath, name, 1);
    const existing = tabsRef.current.find(t => normPath(t.path) === targetNorm);
    if (existing) {
      setActiveTabId(existing.id);
      return;
    }

    if (/\.class$/i.test(filePath)) {
      try {
        const r = await (await fetch(`/api/java/decompile?path=${encodeURIComponent(filePath)}&workspace=${encodeURIComponent(workspaceRef.current)}`)).json();
        if (r.success && r.filePath) {
          await openFile(r.filePath, r.name, { isDecompiled: true, decompiledBanner: `Decompiled with CFR from ${name}` });
        } else {
          const { setGitNotification } = depsRef.current.getGitOps();
          setGitNotification(`Cannot decompile ${name}: ${r.error || 'unknown error'}`);
          setTimeout(() => setGitNotification(null), 5000);
        }
      } catch (e) { console.error('Decompile failed', e); }
      return;
    }

    const isImg = IMAGE_EXT.test(filePath) || IMAGE_EXT.test(name);
    if (isImg) {
      const newTab: TabItem = {
        id: filePath,
        path: filePath,
        name,
        language: 'image',
        isReadOnly: true,
        isImage: true,
      };
      setTabs(prev => {
        if (prev.some(t => normPath(t.path) === targetNorm)) return prev;
        return [...prev, newTab];
      });
      if (latestOpenTargetRef.current === targetNorm) {
        setActiveTabId(newTab.id);
      }
      return;
    }

    const isPdfDoc = PDF_EXT.test(filePath) || PDF_EXT.test(name);
    if (isPdfDoc) {
      const newTab: TabItem = {
        id: filePath,
        path: filePath,
        name,
        language: 'pdf',
        isReadOnly: true,
        isPdf: true,
      };
      setTabs(prev => {
        if (prev.some(t => normPath(t.path) === targetNorm)) return prev;
        return [...prev, newTab];
      });
      if (latestOpenTargetRef.current === targetNorm) {
        setActiveTabId(newTab.id);
      }
      return;
    }

    try {
      let readPromise = pendingFileReadsRef.current.get(targetNorm);
      if (!readPromise) {
        readPromise = fetch(`/api/fs/read?path=${encodeURIComponent(filePath)}`)
          .then((r) => r.json())
          .finally(() => { pendingFileReadsRef.current.delete(targetNorm); });
        pendingFileReadsRef.current.set(targetNorm, readPromise);
      }
      const data = await readPromise;
      if (!data.success) {
        const { setGitNotification } = depsRef.current.getGitOps();
        setGitNotification(`Cannot open ${name}: ${data.error || 'unreadable file'}`);
        setTimeout(() => setGitNotification(null), 4000);
        return;
      }
      const content: string = data.content;
      noteMtime(filePath, data.mtimeMs);

      const { isDecompiled: isDecomp, isReadOnly, decompiledBanner } = classifyFile(filePath, options);

      tabStore.setContent(filePath, content, false);
      const newTab: TabItem = {
        id: filePath,
        path: filePath,
        name,
        language: detectLanguage(name),
        isReadOnly,
        isDecompiled: isDecomp,
        decompiledBanner,
        encoding: data.encoding,
        bom: data.bom,
        javaKind: name.endsWith('.java') ? javaKindOfText(name, content) : undefined,
      };

      setTabs(prev => {
        if (prev.some(t => normPath(t.path) === targetNorm)) {
          return prev;
        }
        return [...prev, newTab];
      });
      if (latestOpenTargetRef.current === targetNorm) {
        setActiveTabId(newTab.id);
      }
    } catch (e) {
      console.error('Failed to open file', e);
    }
  };

  const openFileRef = React.useRef(openFile);
  openFileRef.current = openFile;

  /** Re-read open tabs from disk (after replace-in-files, git operations...). */
  const reloadTabsFromDisk = async (paths?: string[]) => {
    const wanted = paths ? new Set(paths.map(normPath)) : null;
    const targets = tabsRef.current.filter((t) => !wanted || wanted.has(normPath(t.path)));
    if (!targets.length) return;
    // one cheap stat call instead of N full file downloads: only tabs whose mtime really changed are re-read
    let changed: Set<string> | null = null;
    try {
      const m = await (await fetch('/api/fs/mtimes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paths: targets.map((t) => t.path) }),
      })).json();
      if (m.success) changed = new Set(targets.filter((t) => knownMtime(t.path) !== m.mtimes[t.path]).map((t) => t.path));
    } catch {}
    for (const t of targets) {
      if (changed && !changed.has(t.path)) continue;
      try {
        const d = await (await fetch(`/api/fs/read?path=${encodeURIComponent(t.path)}`)).json();
        if (!d.success) continue;
        noteMtime(t.path, d.mtimeMs);
        if (d.content === tabStore.getContent(t.id)) continue;
        const timer = autoSaveTimers.current.get(t.id);
        if (timer) { clearTimeout(timer); autoSaveTimers.current.delete(t.id); }
        conflictTabs.current.delete(t.id);
        tabStore.setContent(t.id, d.content, false);
        window.dispatchEvent(new CustomEvent('jetide:reload-tab', { detail: { path: t.path, content: d.content } }));
      } catch {}
    }
  };

  /** `interactive` = the user pressed Ctrl+S. Autosave / flush never opens a dialog. */
  const writeTab = async (tab: TabItem, content: string, interactive = false): Promise<boolean> => {
    let r = await safeWrite(tab.path, content, false, { encoding: tab.encoding, bom: tab.bom });
    if (r === 'conflict') {
      if (!interactive) {
        if (!conflictTabs.current.has(tab.id)) {
          conflictTabs.current.add(tab.id);
          flash(`⚠ '${tab.name}' changed on disk - autosave paused for this file. Press Ctrl+S to choose.`, 10_000);
        }
        return false;
      }
      const ok = await confirmDialog({
        title: 'File Changed on Disk',
        message: `'${tab.name}' was changed on disk since you opened it.\n\nOverwrite = replace the disk version with your editor content\nReload = load the disk version (your edits are kept in Local History)`,
        okText: 'Overwrite',
        cancelText: 'Reload from Disk',
        danger: true,
      });
      if (ok) {
        r = await safeWrite(tab.path, content, true, { encoding: tab.encoding, bom: tab.bom });
      } else {
        await fetch('/api/history/snapshot', {            // "Reload" must never destroy the buffer
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ file: tab.path, content, label: 'Editor buffer before reload from disk' }),
        }).catch(() => {});
        conflictTabs.current.delete(tab.id);
        await reloadTabsFromDisk([tab.path]);
        return false;
      }
    }
    if (r === 'ok') conflictTabs.current.delete(tab.id);
    if (r === 'error') flash(`✗ Could not save ${tab.name} (see the backend log)`);
    if (r === 'ok' && /\.java$/i.test(tab.path)) debugClient.hotReplace();
    // our own writes are filtered out of the file watcher, so ignore-rule edits need an explicit full status refresh (incl. --ignored)
    if (r === 'ok' && /(^|[\\/])\.gitignore$/.test(tab.path)) void depsRef.current.getGitOps().refreshGit();
    return r === 'ok';
  };

  /** Writes any pending debounced autosave right now (used before close / replace-in-files). */
  const flushAutoSaves = async (onlyIds?: string[]) => {
    const ids = onlyIds ?? Array.from(autoSaveTimers.current.keys());
    await Promise.all(ids.map(async (id) => {
      const timer = autoSaveTimers.current.get(id);
      if (!timer) return;
      clearTimeout(timer);
      autoSaveTimers.current.delete(id);
      const t = tabsRef.current.find(x => x.id === id);
      if (!t || t.isReadOnly) return;
      try {
        const content = tabStore.getContent(t.id);
        if (await writeTab(t, content)) tabStore.markSavedIf(t.id, content);
      } catch {}
    }));
  };

  const closeTabsNow = (ids: string[]) => {
    const idSet = new Set(ids);
    const closing = tabsRef.current.filter(t => idSet.has(t.id)).map(t => t.path);
    for (const p of closing) {
      if (p && !closedTabsRef.current.includes(p)) closedTabsRef.current.push(p);
    }
    if (closedTabsRef.current.length > 50) closedTabsRef.current = closedTabsRef.current.slice(-50);
    void flushAutoSaves(ids).then(() => new Promise<void>((r) => setTimeout(r, 0))).then(() => {   // let React commit the tab list first
      // (skip ids that were re-opened while the flush was running)
      tabStore.remove(ids.filter((id) => !tabsRef.current.some((t) => t.id === id)));
      for (const p of closing) {
        fetch('/api/lsp/close', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: p }),
        }).catch(() => {});
      }
    });
    const remaining = tabsRef.current.filter(t => !idSet.has(t.id));
    setTabs(prev => prev.filter(t => !idSet.has(t.id)));
    setActiveTabId(cur => (cur && !idSet.has(cur) ? cur : (remaining.at(-1)?.id ?? null)));
    setExtraSplitTabIds((prev) => prev.map((x) => (x && idSet.has(x) ? null : x)));
    if (depsRef.current.splitTabId && idSet.has(depsRef.current.splitTabId)) {
      setSplitTabIdState(null);
      setIsSplit(false);
    }
  };

  // Save File (Immediate manual save)
  const saveFile = async (tabId: string) => {
    const existingTimer = autoSaveTimers.current.get(tabId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      autoSaveTimers.current.delete(tabId);
    }

    const tab = tabsRef.current.find(t => t.id === tabId);
    if (!tab || tab.isReadOnly) return;

    try {
      const content = tabStore.getContent(tabId);
      if (await writeTab(tab, content, true)) tabStore.markSavedIf(tabId, content);
      // Immediately sync Git status on manual save (status only - branch list and
      // history cannot change from writing a file).
      depsRef.current.getGitOps().refreshGit({ statusOnly: true });     // status only; tree/blame are refreshed by explicit repo changes
    } catch (e) {
      console.error('Failed to save file', e);
    }
  };
  const saveFileRef = React.useRef(saveFile);
  saveFileRef.current = saveFile;

  const closeTabs = async (ids: string[]) => {
    const dirty = tabsRef.current.filter((t) => ids.includes(t.id) && !t.isReadOnly && tabStore.isModified(t.id) && !autoSaveTimers.current.has(t.id));
    if (dirty.length) {
      const names = dirty.map((t) => t.name).join(', ');
      const saveFirst = await confirmDialog({
        title: 'Unsaved Changes',
        message: `Save changes to ${names} before closing?`,
        okText: 'Save',
        cancelText: 'Don\'t Save',
      });
      if (saveFirst) {
        await Promise.all(dirty.map((t) => saveFile(t.id)));
        // a failed / conflicted save leaves the tab dirty: keep it open instead of throwing the edits away
        const stillDirty = new Set(dirty.filter((t) => tabStore.isModified(t.id)).map((t) => t.id));
        if (stillDirty.size) flash(`✗ ${stillDirty.size} file(s) could not be saved and stay open`, 8000);
        closeTabsNow(ids.filter((id) => !stillDirty.has(id)));
        return;
      }
      const discard = await confirmDialog({
        title: 'Discard Changes',
        message: `Discard the unsaved changes in ${names}?`,
        okText: 'Discard',
        danger: true,
      });
      if (!discard) return;
    }
    closeTabsNow(ids);
  };
  const closeTab = (tabId: string) => closeTabs([tabId]);

  const reopenClosedTab = async () => {
    while (closedTabsRef.current.length > 0) {
      const lastPath = closedTabsRef.current.pop();
      if (!lastPath) continue;
      if (!tabsRef.current.some((t) => t.path === lastPath)) {
        const name = lastPath.split(/[\\/]/).pop() || lastPath;
        await openFile(lastPath, name);
        return;
      }
    }
  };

  const newScratch = async () => {
    try {
      const res = await fetch('/api/fs/scratch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ext: '.txt' }),
      });
      const d = await res.json();
      if (d?.success && d.path) {
        await openFile(d.path, d.name || 'scratch.txt');
      }
    } catch {}
  };

  /** File/folder renamed on disk: re-point open tabs so autosave never recreates the old path. */
  const handlePathRenamed = (oldPath: string, newPath: string) => {
    const o = normPath(oldPath);
    const remap = (id: string) => {
      const p = normPath(id);
      return p === o || p.startsWith(o + '/') ? newPath + id.slice(oldPath.length) : id;
    };
    for (const t of tabsRef.current) {
      const np = remap(t.path);
      if (np !== t.path) tabStore.rename(t.id, np);
    }
    setTabs(prev => prev.map(t => {
      const np = remap(t.path);
      return np === t.path ? t : { ...t, id: np, path: np, name: np.split(/[\\/]/).pop() || t.name };
    }));
    setActiveTabId(cur => (cur ? remap(cur) : cur));
    setSplitTabIdState(cur => (cur ? remap(cur) : cur));
    setExtraSplitTabIds(prev => prev.map(x => (x ? remap(x) : x)));
  };

  /** 'reload' = the file is really in this encoding (re-decode it); 'convert' = rewrite the file in this encoding. */
  const setTabEncoding = async (tabId: string, encoding: string, mode: 'reload' | 'convert') => {
    const tab = tabsRef.current.find((t) => t.id === tabId);
    if (!tab || tab.isReadOnly) return;
    if (mode === 'convert') {
      await flushAutoSaves([tabId]);
      const ok = await confirmDialog({
        title: 'Convert Encoding',
        message: `Convert '${tab.name}' to ${encoding} and save it now?`,
        okText: 'Convert & Save',
      });
      if (!ok) return;
      const content = tabStore.getContent(tabId);
      const r = await safeWrite(tab.path, content, true, { encoding, bom: tab.bom });
      if (r === 'ok') {
        tabStore.markSavedIf(tabId, content);
        setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, encoding } : t)));
        flash(`Saved '${tab.name}' as ${encoding}`);
      } else flash(`✗ Could not save as ${encoding} (some characters may not be representable)`);
      return;
    }
    if (tabStore.isModified(tabId)) {
      const ok = await confirmDialog({
        title: 'Discard Edits',
        message: 'Discard unsaved edits and reload the file from disk with this encoding?',
        okText: 'Discard & Reload',
        danger: true,
      });
      if (!ok) return;
    }
    try {
      const d = await (await fetch(`/api/fs/read?path=${encodeURIComponent(tab.path)}&encoding=${encodeURIComponent(encoding)}`)).json();
      if (!d.success) { flash(`✗ ${d.error || 'Cannot reload with this encoding'}`); return; }
      noteMtime(tab.path, d.mtimeMs);
      const timer = autoSaveTimers.current.get(tabId);
      if (timer) { clearTimeout(timer); autoSaveTimers.current.delete(tabId); }
      tabStore.setContent(tabId, d.content, false);
      window.dispatchEvent(new CustomEvent('jetide:reload-tab', { detail: { path: tab.path, content: d.content } }));
      setTabs((prev) => prev.map((t) => (t.id === tabId ? { ...t, encoding: d.encoding, bom: d.bom } : t)));
    } catch (e: any) { flash(`✗ ${e.message}`); }
  };

  // Permanently delete file or directory and immediately close any open tabs
  const deleteFileAndTabs = async (targetPath: string) => {
    if (!targetPath) return;
    try {
      const normTarget = normPath(targetPath);
      for (const t of tabsRef.current) {
        const p = normPath(t.path);
        if (p === normTarget || p.startsWith(normTarget + '/')) {
          const timer = autoSaveTimers.current.get(t.id);
          if (timer) clearTimeout(timer);
          autoSaveTimers.current.delete(t.id);
        }
      }
      const res = await fetch('/api/fs/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetPath }),
      });
      const del = await res.json().catch(() => ({ success: false, error: `HTTP ${res.status}` }));
      if (!del.success) { flash(`✗ ${del.error || 'Delete failed'}`); return; }     // nothing was deleted: keep the tabs

      const inTarget = (id: string) => { const p = normPath(id); return p === normTarget || p.startsWith(normTarget + '/'); };
      const doomed = tabsRef.current.filter((t) => inTarget(t.path)).map((t) => t.id);
      tabStore.remove(doomed);
      const remaining = tabsRef.current.filter((t) => !inTarget(t.path));
      setTabs(remaining);
      setActiveTabId((cur) => (cur && !inTarget(cur) ? cur : remaining.at(-1)?.id ?? null));
      if (depsRef.current.splitTabId && inTarget(depsRef.current.splitTabId)) { setSplitTabIdState(null); setIsSplit(false); }
      for (const t of tabsRef.current) if (inTarget(t.path)) {
        fetch('/api/lsp/close', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ filePath: t.path }) }).catch(() => {});
      }

      await depsRef.current.refreshTree();
      await depsRef.current.getGitOps().refreshGit();
    } catch (e) {
      console.error('Failed to delete file and tabs', e);
    }
  };

  // Update Buffer Content (with debounced 800ms auto-save)
  const updateTabContent = (tabId: string, content: string) => {
    // Ignores the echo of a programmatic setValue (disk reload / EOL switch), which used to mark the tab dirty and re-save it.
    if (tabStore.getContent(tabId) === content) return;
    tabStore.setContent(tabId, content, true);

    const existingTimer = autoSaveTimers.current.get(tabId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    if (conflictTabs.current.has(tabId)) return;               // paused until the user resolves it with Ctrl+S

    // A dev server (Vite/PostCSS) compiles every save: don't write a lone "@" or unbalanced braces to disk yet.
    const tabLang = tabsRef.current.find(t => t.id === tabId)?.language;
    const half = (tabLang === 'css' || tabLang === 'scss' || tabLang === 'less') &&
      (/^\s*@[\w-]*\s*$/m.test(content) || (content.match(/\{/g)?.length ?? 0) !== (content.match(/\}/g)?.length ?? 0));
    const auto = readAutoSave();
    if (auto.mode !== 'afterDelay') return;                    // 'off' / 'onFocusLoss': Ctrl+S or window blur saves
    const saveDelay = half ? Math.max(4000, auto.delay) : auto.delay;

    const timer = setTimeout(async () => {
      autoSaveTimers.current.delete(tabId);
      const currentTab = tabsRef.current.find(t => t.id === tabId);
      if (!currentTab) return;               // tab closed / deleted / renamed meanwhile - never recreate the file
      try {
        if (await writeTab(currentTab, content)) tabStore.markSavedIf(tabId, content);   // only clears the dirty dot if nothing was typed during the write
        // Automatically sync Git status on auto-save (debounced)
        depsRef.current.getGitOps().debouncedRefreshGitStatus();
      } catch (e) {
        console.error('Auto-save error', e);
      }
    }, saveDelay);

    autoSaveTimers.current.set(tabId, timer);
  };

  useEffect(() => {
    const onBlur = () => {
      if (readAutoSave().mode !== 'onFocusLoss') return;
      for (const t of tabsRef.current) if (!t.isReadOnly && tabStore.isModified(t.id)) void saveFileRef.current(t.id);
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [workspacePath]);

  const setTabLanguage = (tabId: string, language: string) => {
    setTabs(prev => prev.map(t => (t.id === tabId ? { ...t, language } : t)));
  };

  return {
    openFile,
    openFileRef,
    closeTab,
    closeTabs,
    reopenClosedTab,
    newScratch,
    flushAutoSaves,
    handlePathRenamed,
    reloadTabsFromDisk,
    setTabEncoding,
    deleteFileAndTabs,
    saveFile,
    updateTabContent,
    setTabLanguage,
  };
}
