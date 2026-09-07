import React, { useEffect } from 'react';
import { TabItem } from '../../types/ide';
import { authToken } from '../../utils/backend';
import { clearRecovery, listRecovery, saveRecovery } from '../../utils/recovery';
import { confirmDialog } from '../../utils/dialogs';
import { tabStore } from '../../store/tabStore';

interface UseRecoveryJournalDeps {
  workspacePath: string;
  tabsRef: React.MutableRefObject<TabItem[]>;
  openFileRef: React.MutableRefObject<(path: string, name: string, options?: any) => Promise<void>>;
}

export function useRecoveryJournal({ workspacePath, tabsRef, openFileRef }: UseRecoveryJournalDeps) {
  const journalReady = React.useRef(false);

  // Recovery / Hot-exit: check journal on workspace load
  useEffect(() => {
    if (!workspacePath) {
      journalReady.current = false;
      return;
    }
    journalReady.current = false;
    let cancelled = false;
    listRecovery(workspacePath).then((items) => {
      if (cancelled) return;
      if (items && items.length > 0) {
        const names = items.map((i) => i.name || i.path.split(/[\\/]/).pop() || 'file').join(', ');
        void confirmDialog({
          title: 'Recovered Edits',
          message: `JetIDE found recovered unsaved edits from an unexpected shutdown for:\n${names}\n\nRestore them?`,
          okText: 'Restore',
          cancelText: 'Discard',
        }).then(async (ok) => {
          if (ok) {
            for (const item of items) {
              const name = item.name || item.path.split(/[\\/]/).pop() || 'file';
              await openFileRef.current(item.path, name);
              tabStore.setContent(item.path, item.content, true);
            }
          }
          void clearRecovery(workspacePath);
          journalReady.current = true;
        });
        return;
      }
      journalReady.current = true;
    }).catch(() => {
      if (!cancelled) journalReady.current = true;
    });
    return () => { cancelled = true; };
  }, [workspacePath]);

  // Periodic recovery journal sync (every 3s) + unload/visibility flush
  useEffect(() => {
    if (!workspacePath) return;
    let last = new Map<string, string>();       // what the backend journal already holds
    const unchanged = (d: Array<{ path: string; content: string }>) =>
      d.length === last.size && d.every((x) => last.get(x.path) === x.content);   // same string object => O(1)
    const syncJournal = () => {
      if (!journalReady.current) return;
      const dirty = tabsRef.current
        .filter((t) => !t.isReadOnly && tabStore.isModified(t.id))
        .map((t) => ({ path: t.path, content: tabStore.getContent(t.id) }));
      if (unchanged(dirty)) return;             // nothing new: no POST, no disk write
      last = new Map(dirty.map((x) => [x.path, x.content]));
      if (dirty.length > 0) void saveRecovery(workspacePath, dirty);
      else void clearRecovery(workspacePath);
    };

    const interval = setInterval(syncJournal, 3000);
    const onVisibilityOrUnload = () => {
      if (!journalReady.current) return;
      const dirty = tabsRef.current
        .filter((t) => !t.isReadOnly && tabStore.isModified(t.id))
        .map((t) => ({ path: t.path, content: tabStore.getContent(t.id) }));
      if (unchanged(dirty)) return;
      if (dirty.length > 0) {
        if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
          const blob = new Blob([JSON.stringify({ token: authToken(), workspace: workspacePath, files: dirty })], { type: 'application/json' });
          navigator.sendBeacon('/api/recovery/save', blob);
        } else {
          void saveRecovery(workspacePath, dirty);
        }
      } else {
        if (typeof navigator !== 'undefined' && navigator.sendBeacon) {
          const blob = new Blob([JSON.stringify({ token: authToken(), workspace: workspacePath })], { type: 'application/json' });
          navigator.sendBeacon('/api/recovery/clear', blob);
        } else {
          void clearRecovery(workspacePath);
        }
      }
    };

    window.addEventListener('visibilitychange', onVisibilityOrUnload);
    window.addEventListener('beforeunload', onVisibilityOrUnload);
    return () => {
      clearInterval(interval);
      window.removeEventListener('visibilitychange', onVisibilityOrUnload);
      window.removeEventListener('beforeunload', onVisibilityOrUnload);
    };
  }, [workspacePath]);
}
