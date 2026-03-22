import React, { useEffect, useRef, useState, useMemo } from 'react';
import { Settings as Cog, Trash2, X, Bot, History, Plus } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';
import { isSensitivePath } from '../../utils/sensitive';
import { tabStore } from '../../store/tabStore';
import { detectLanguage } from '../../utils/language';
import { getIdeMarkers } from '../../utils/diagnostics';
import {
  AiClientConfig,
  AttachedPill,
  ChatThread,
  MentionOption,
  Msg,
  Preset,
  PRESETS,
} from './ai/typesAndPresets';
import { useChatThreads } from './ai/useChatThreads';
import { ChatHistoryDrawer } from './ai/ChatHistoryDrawer';
import { AiSettingsPanel } from './ai/AiSettingsPanel';
import { MessageList } from './ai/MessageList';
import { ChatInputDock } from './ai/ChatInputDock';

export type { ChatThread, AttachedPill };

interface AiChatViewProps {
  isRightPanel?: boolean;
  onCollapse?: () => void;
}

export const AiChatView: React.FC<AiChatViewProps> = ({ isRightPanel, onCollapse }) => {
  const { workspacePath, activeTab, tabs, notify } = useIDE();
  const projectName = useMemo(() => {
    if (!workspacePath) return 'Project';
    const clean = workspacePath.replace(/[\\/]+$/, '');
    const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
    return idx >= 0 ? clean.slice(idx + 1) : clean;
  }, [workspacePath]);

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const {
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
  } = useChatThreads(workspacePath, textareaRef);

  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [useActive, setUseActive] = useState(true);
  const [useIndex, setUseIndex] = useState(true);
  const [showCfg, setShowCfg] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  // Attached context pills
  const [attachedPills, setAttachedPills] = useState<AttachedPill[]>([]);

  // Mention autocomplete state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionStartIndex, setMentionStartIndex] = useState<number>(0);
  const [mentionCursorPos, setMentionCursorPos] = useState<number>(0);
  const [fileOptions, setFileOptions] = useState<MentionOption[]>([]);
  const [selectedMentionIndex, setSelectedMentionIndex] = useState<number>(0);

  const [cfg, setCfg] = useState<AiClientConfig>({
    baseUrl: '',
    model: '',
    completionModel: '',
    apiKey: '',
    hasKey: false,
    keySource: '',
    foundKeys: {},
  });

  const [inline, setInline] = useState(() => {
    try {
      return localStorage.getItem('jetide_ai_inline') === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => () => abortRef.current?.abort(), []);   // closing the panel must stop the (billed) stream

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [msgs]);

  useEffect(() => {
    fetch(`/api/ai/config?workspace=${encodeURIComponent(workspacePath)}`)
      .then((r) => r.json())
      .then(
        (d) =>
          d.success &&
          setCfg((c) => ({
            ...c,
            baseUrl: d.baseUrl,
            model: d.model,
            completionModel: d.completionModel,
            hasKey: d.hasKey,
            keySource: d.keySource || '',
            foundKeys: d.foundKeys || {},
          }))
      )
      .catch(() => {});
  }, [showCfg, workspacePath]);

  // Query files across the entire project when user types @
  useEffect(() => {
    if (mentionQuery === null || !workspacePath) {
      setFileOptions([]);
      return;
    }
    let cancelled = false;
    fetch(`/api/fs/find-files?path=${encodeURIComponent(workspacePath)}&q=${encodeURIComponent(mentionQuery)}&limit=12`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled && d.success && Array.isArray(d.files)) {
          const opts: MentionOption[] = d.files.map((f: { name: string; path: string }) => {
            const rel = f.path.replace(/\\/g, '/').replace(workspacePath.replace(/\\/g, '/') + '/', '');
            return {
              id: f.path,
              type: 'file',
              label: f.name,
              desc: rel,
              path: f.path,
            };
          });
          setFileOptions(opts);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mentionQuery, workspacePath]);

  // Build combined mention menu options
  const mentionItems = useMemo<MentionOption[]>(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    const specials: MentionOption[] = [
      { id: 'code', type: 'code' as const, label: '@code', desc: 'Active editor code selection' },
      { id: 'problems', type: 'problems' as const, label: '@problems', desc: 'Current compiler & diagnostic errors' },
      { id: 'open', type: 'open' as const, label: '@open', desc: 'All open editor tabs' },
      { id: 'git', type: 'git' as const, label: '@git', desc: 'Uncommitted Git changes / diff' },
    ].filter((s) => s.label.toLowerCase().includes(q) || s.desc.toLowerCase().includes(q));

    return [...specials, ...fileOptions];
  }, [mentionQuery, fileOptions]);

  // Handle textarea text changes for mention trigger
  const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    const pos = e.target.selectionStart;
    setInput(val);

    const beforeCursor = val.slice(0, pos);
    const atMatch = /(?:^|\s)@([^\s]*)$/.exec(beforeCursor);
    if (atMatch) {
      setMentionQuery(atMatch[1]);
      setMentionStartIndex(pos - atMatch[1].length - 1);
      setMentionCursorPos(pos);
      setSelectedMentionIndex(0);
    } else {
      setMentionQuery(null);
    }
  };

  const selectMention = (opt: MentionOption) => {
    if (opt.type === 'file' && opt.path) {
      const exists = attachedPills.some((p) => p.path === opt.path);
      if (!exists) {
        setAttachedPills((p) => [
          ...p,
          { id: opt.path!, type: 'file', label: opt.label, path: opt.path },
        ]);
      }
    } else if (opt.type === 'code') {
      const ed = (window as any).__jetide_active_editor;
      const sel = ed?.getModel?.() && ed.getSelection ? ed.getModel().getValueInRange(ed.getSelection()) : '';
      setAttachedPills((p) => [
        ...p.filter((x) => x.type !== 'code'),
        { id: 'code', type: 'code', label: 'Selection', payload: sel },
      ]);
    } else if (opt.type === 'problems') {
      const markers = getIdeMarkers();
      setAttachedPills((p) => [
        ...p.filter((x) => x.type !== 'problems'),
        { id: 'problems', type: 'problems', label: `${markers.length} Problems`, payload: markers },
      ]);
    } else if (opt.type === 'open') {
      setAttachedPills((p) => [
        ...p.filter((x) => x.type !== 'open'),
        { id: 'open', type: 'open', label: `${tabs.length} Open Tabs`, payload: tabs },
      ]);
    } else if (opt.type === 'git') {
      setAttachedPills((p) => [
        ...p.filter((x) => x.type !== 'git'),
        { id: 'git', type: 'git', label: 'Git Changes' },
      ]);
    }

    // Clean up the @... token from input text
    const before = input.slice(0, mentionStartIndex);
    const after = input.slice(mentionCursorPos);
    setInput(before + (before && !before.endsWith(' ') ? ' ' : '') + after);
    setMentionQuery(null);
    textareaRef.current?.focus();
  };

  const removePill = (id: string) => {
    setAttachedPills((p) => p.filter((x) => x.id !== id));
  };

  const saveCfg = async () => {
    try {
      const res = await postJson<{ success: boolean; hasKey: boolean; keySource: string; foundKeys: any }>(
        '/api/ai/config',
        {
          baseUrl: cfg.baseUrl,
          model: cfg.model,
          completionModel: cfg.completionModel,
          apiKey: cfg.apiKey || undefined,
          workspace: workspacePath,
        }
      );
      try {
        localStorage.setItem('jetide_ai_inline', inline ? '1' : '0');
      } catch {}
      setCfg((c) => ({
        ...c,
        apiKey: '',
        hasKey: res.hasKey,
        keySource: res.keySource || '',
        foundKeys: res.foundKeys || c.foundKeys,
      }));
      setShowCfg(false);
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const applyPreset = (p: Preset) => {
    setCfg((c) => ({
      ...c,
      baseUrl: p.baseUrl,
      model: p.model,
      completionModel: p.completionModel,
      apiKey: p.id === 'ollama' ? 'ollama' : '',
    }));
  };

  const activePreset = PRESETS.find(
    (p) => p.baseUrl.replace(/\/+$/, '') === (cfg.baseUrl || '').replace(/\/+$/, '')
  );

  const send = async () => {
    const text = input.trim();
    if ((!text && !attachedPills.length) || busy) return;

    // Gather inline file mentions and attached pills
    const inlineFileMatches = [...text.matchAll(/(?:^|\s)@([^\s@]+\.\w+)/g)].map((m) => m[1]);
    const pillFiles = attachedPills.filter((p) => p.type === 'file' && p.path).map((p) => p.path!);
    const allFiles = [...new Set([...inlineFileMatches, ...pillFiles])];

    const ed = (window as any).__jetide_active_editor;
    const model = ed?.getModel?.();
    let sel = model && ed.getSelection ? model.getValueInRange(ed.getSelection()) : '';
    const codePill = attachedPills.find((p) => p.type === 'code');
    if (codePill?.payload) sel = codePill.payload;

    // Compiler / LSP Diagnostics from Monaco
    const markers = getIdeMarkers().map((m) => ({
      file: m.resource?.fsPath || m.resource?.path || '',
      line: m.startLineNumber,
      message: m.message,
      severity: m.severity,
    }));

    // Open tabs
    const openTabsList = tabs.map((t) => ({
      name: t.name,
      path: t.path,
    }));

    const history: Msg[] = [...msgs, { role: 'user', content: text || 'Please inspect attached context.' }];
    setMsgs([...history, { role: 'assistant', content: '' }]);
    setInput('');
    setAttachedPills([]);
    setErr('');
    setBusy(true);

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const res = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ac.signal,
        body: JSON.stringify({
          workspace: workspacePath,
          messages: history,
          files: allFiles.filter((f) => !isSensitivePath(f)),
          useIndex,
          problems: markers.slice(0, 25),
          openTabs: openTabsList.slice(0, 10),
          activeFile:
            useActive && activeTab && !activeTab.isImage && !isSensitivePath(activeTab.path)
              ? {
                  path: activeTab.path,
                  content: tabStore.getContent(activeTab.id).slice(0, 400_000),
                  selection: sel,
                }
              : null,
        }),
      });

      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `HTTP ${res.status}`);
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '',
        acc = '',
        pendingFlush: ReturnType<typeof setTimeout> | null = null;
      const flush = () => {                      // ~16 UI updates/s instead of one full-chat re-render per token
        pendingFlush = null;
        const snap = acc;
        setMsgs((p) => p.map((x, i) => (i === p.length - 1 ? { ...x, content: snap } : x)));
      };
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const l of lines) {
          const m = /^data:\s*(.*)$/.exec(l.trim());
          if (!m || m[1] === '[DONE]') continue;
          try {
            const j = JSON.parse(m[1]);
            if (j.error) throw new Error(j.error);
            if (j.meta) {
              setMsgs((p) => p.map((x, i) => (i === p.length - 1 ? { ...x, meta: j.meta } : x)));
            }
            if (j.t) {
              acc += j.t;
              if (!pendingFlush) pendingFlush = setTimeout(flush, 60);
            }
          } catch (e: any) {
            if (!(e instanceof SyntaxError)) throw e;
          }
        }
      }
      if (pendingFlush) clearTimeout(pendingFlush);
      flush();
    } catch (e: any) {
      if (e?.name !== 'AbortError') setErr(e.message);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const copyText = (text: string, idx: number) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(idx);
    setTimeout(() => setCopiedIndex(null), 1500);
  };

  const apply = async (rel: string, code: string) => {
    const root = workspacePath.replace(/[\\/]+$/, '').replace(/\\/g, '/');
    const joined = (/^([a-zA-Z]:|[\\/])/.test(rel) ? rel : `${root}/${rel}`).replace(/\\/g, '/');
    const parts: string[] = [];
    for (const seg of joined.split('/')) {
      if (seg === '..') { if (parts.length > 1) parts.pop(); }
      else if (seg !== '.') parts.push(seg);
    }
    const abs = parts.join('/');
    if (!workspacePath || !abs.toLowerCase().startsWith(root.toLowerCase() + '/')) {
      notify(`✗ Refusing a path outside the project: ${rel}`);
      return;
    }
    let original = '';
