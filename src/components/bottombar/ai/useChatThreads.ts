import React, { useEffect, useMemo, useRef, useState } from 'react';
import { confirmDialog } from '../../../utils/dialogs';
import { capThreads, ChatThread, Msg } from './typesAndPresets';

export function useChatThreads(
  workspacePath: string,
  textareaRef: React.RefObject<HTMLTextAreaElement>
) {
  // Thread management & chat history
  const storageKey = useMemo(
    () => `jetide_ai_threads_${encodeURIComponent(workspacePath || 'default')}`,
    [workspacePath]
  );

  const [threads, setThreads] = useState<ChatThread[]>(() => {
    try {
      const saved = localStorage.getItem(`jetide_ai_threads_${encodeURIComponent(workspacePath || 'default')}`);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    const initialId = 'thread_' + Date.now();
    return [
      {
        id: initialId,
        title: 'New Conversation',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [],
      },
    ];
  });

  const [activeThreadId, setActiveThreadId] = useState<string>(() => threads[0]?.id || 'thread_1');
  const [showHistory, setShowHistory] = useState(false);

  // Sync threads when workspacePath or storageKey changes
  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setThreads(parsed);
          setActiveThreadId((prev) => (parsed.some((t: ChatThread) => t.id === prev) ? prev : parsed[0].id));
          return;
        }
      }
      if (storageKey !== 'jetide_ai_threads_default') {
        const def = localStorage.getItem('jetide_ai_threads_default');
        if (def) {
          const parsed = JSON.parse(def);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setThreads(parsed);
            setActiveThreadId(parsed[0].id);
            localStorage.setItem(storageKey, def);
            localStorage.removeItem('jetide_ai_threads_default');
            return;
          }
        }
      }
      const freshId = 'thread_' + Date.now();
      setThreads([{ id: freshId, title: 'New Conversation', createdAt: Date.now(), updatedAt: Date.now(), messages: [] }]);
      setActiveThreadId(freshId);
    } catch {}
  }, [storageKey]);

  const activeThread = useMemo(
    () => threads.find((t) => t.id === activeThreadId) || threads[0],
    [threads, activeThreadId]
  );

  const msgs = activeThread?.messages || [];

  const setMsgs = (updater: Msg[] | ((prev: Msg[]) => Msg[])) => {
    setThreads((prevThreads) => {
      const nextThreads = prevThreads.map((t) => {
        if (t.id === activeThreadId) {
          const nextMsgs = typeof updater === 'function' ? updater(t.messages) : updater;
          let title = t.title;
          if (title === 'New Conversation' && nextMsgs.length > 0) {
            const firstUser = nextMsgs.find((m) => m.role === 'user');
            if (firstUser?.content) {
              title = firstUser.content.slice(0, 36) + (firstUser.content.length > 36 ? '...' : '');
            }
          }
          return {
            ...t,
            title,
            updatedAt: Date.now(),
            messages: nextMsgs,
          };
        }
        return t;
      });
      return nextThreads;
    });
  };

  // debounced persistence (was: a full JSON.stringify + localStorage write per streamed token)
  const latestRef = useRef({ key: storageKey, threads });
  latestRef.current = { key: storageKey, threads };
  useEffect(() => {
    const t = setTimeout(() => {
      try { localStorage.setItem(storageKey, JSON.stringify(capThreads(threads))); } catch {}
    }, 500);
    return () => clearTimeout(t);
  }, [threads, storageKey]);
  useEffect(() => () => {
    try { localStorage.setItem(latestRef.current.key, JSON.stringify(capThreads(latestRef.current.threads))); } catch {}
  }, []);

  const startNewThread = () => {
    const newId = 'thread_' + Date.now();
    const newThread: ChatThread = {
      id: newId,
      title: 'New Conversation',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
    };
    setThreads((prevThreads) => {
      const nextThreads = [newThread, ...prevThreads];
      try {
        localStorage.setItem(storageKey, JSON.stringify(nextThreads));
      } catch {}
      return nextThreads;
    });
    setActiveThreadId(newId);
    setShowHistory(false);
    textareaRef.current?.focus();
  };

  const switchThread = (id: string) => {
    setActiveThreadId(id);
    setShowHistory(false);
  };

  const deleteThread = (id: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setThreads((prevThreads) => {
      let nextThreads = prevThreads.filter((t) => t.id !== id);
      if (!nextThreads.length) {
        const fallbackId = 'thread_' + Date.now();
        nextThreads = [
          {
            id: fallbackId,
            title: 'New Conversation',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            messages: [],
          },
        ];
      }
      if (activeThreadId === id) {
        setActiveThreadId(nextThreads[0].id);
      }
      try {
        localStorage.setItem(storageKey, JSON.stringify(nextThreads));
        if (storageKey !== 'jetide_ai_threads_default') {
          const def = localStorage.getItem('jetide_ai_threads_default');
          if (def) {
            const parsed = JSON.parse(def);
            if (Array.isArray(parsed)) {
              const filtered = parsed.filter((t: any) => t.id !== id);
              if (filtered.length) {
                localStorage.setItem('jetide_ai_threads_default', JSON.stringify(filtered));
              } else {
                localStorage.removeItem('jetide_ai_threads_default');
              }
            }
          }
        }
      } catch {}
      return nextThreads;
    });
  };

  const handleDeleteCurrentThread = async () => {
    if (activeThread?.messages.length) {
      const confirmed = await confirmDialog({
        title: 'Delete Conversation',
        message: `Delete conversation "${activeThread.title}"?`,
        okText: 'Delete',
        danger: true,
      });
      if (!confirmed) return;
    }
    deleteThread(activeThreadId);
  };

  const deleteMessage = (msgIndex: number) => {
    setMsgs((prev) => prev.filter((_, idx) => idx !== msgIndex));
  };

  const clearAllHistory = async () => {
    const confirmed = await confirmDialog({
      title: 'Clear All History',
      message: 'Are you sure you want to delete ALL AI conversations? This cannot be undone.',
      okText: 'Clear All',
      danger: true,
    });
    if (!confirmed) return;

    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('jetide_ai_threads_')) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        localStorage.removeItem(k);
      }
    } catch {}

    const freshId = 'thread_' + Date.now();
    const freshThreads: ChatThread[] = [
      {
        id: freshId,
        title: 'New Conversation',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        messages: [],
      },
    ];
    setThreads(freshThreads);
    setActiveThreadId(freshId);
    setShowHistory(false);
    try {
      localStorage.setItem(storageKey, JSON.stringify(freshThreads));
    } catch {}
  };

  return {
    threads,
    activeThreadId,
    showHistory,
    setShowHistory,
    msgs,
    setMsgs,
    startNewThread,
    switchThread,
    deleteThread,
    handleDeleteCurrentThread,
    deleteMessage,
    clearAllHistory,
  };
}
