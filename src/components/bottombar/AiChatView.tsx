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

  const clearKey = async () => {
    try {
      const res = await postJson<{ success: boolean; hasKey: boolean; keySource: string; foundKeys: any }>(
        '/api/ai/config',
        { apiKey: '', workspace: workspacePath }
      );
      setCfg((c) => ({
        ...c,
        apiKey: '',
        hasKey: res.hasKey,
        keySource: res.keySource || '',
        foundKeys: res.foundKeys || c.foundKeys,
      }));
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
    try {
      const d = await (await fetch(`/api/fs/read?path=${encodeURIComponent(abs)}`)).json();
      if (d.success) original = d.content;
    } catch {}
    window.dispatchEvent(
      new CustomEvent('jetide:compare', {
        detail: {
          originalTitle: 'Current',
          originalText: original,
          modifiedTitle: `AI Proposal: ${rel}`,
          modifiedText: code,
          language: detectLanguage(rel),
          filePath: abs,
        },
      })
    );
  };

  return (
    <div className="flex flex-col h-full w-full bg-jb-bg text-[12.5px] font-sans overflow-hidden relative">
      {/* 1. HEADER */}
      <div className="h-8 px-3 flex items-center justify-between border-b border-jb-border/70 bg-jb-sidebar shrink-0 select-none">
        <div className="flex items-center gap-2 overflow-hidden">
          <div className="flex items-center gap-1.5 text-white font-medium text-[12px]">
            <Bot className="w-4 h-4 text-jb-blue" />
            <span>AI Assistant</span>
          </div>

          {activePreset && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded bg-jb-panel border border-jb-border text-jb-textMuted font-mono truncate max-w-[110px]"
              title={`Provider: ${activePreset.name} | Model: ${cfg.model}`}
            >
              {activePreset.name.replace('Google ', '')}
            </span>
          )}

          {/* Project Badge: Capturing opened project and all its subfolders */}
          <span
            className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-950/60 text-emerald-400 border border-emerald-800/40 font-mono truncate max-w-[140px]"
            title={`Opened Project: ${projectName} (capturing all subfolders & modules: backend, ai_service, etc.)`}
          >
            📁 {projectName}
          </span>
        </div>

        <div className="flex items-center gap-1">
          {/* New Chat Button */}
          <button
            onClick={startNewThread}
            className="p-1 rounded text-jb-textDim hover:text-white hover:bg-jb-hover"
            title="Start new conversation thread"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>

          {/* History Button */}
          <button
            onClick={() => setShowHistory((v) => !v)}
            className={`p-1 rounded transition-colors ${
              showHistory
                ? 'bg-jb-panel text-white'
                : 'text-jb-textDim hover:text-white hover:bg-jb-hover'
            }`}
            title="Chat history sessions"
          >
            <History className="w-3.5 h-3.5" />
          </button>

          {/* Delete Current Conversation */}
          <button
            onClick={handleDeleteCurrentThread}
            className="p-1 rounded text-jb-textDim hover:text-rose-400 hover:bg-jb-hover transition-colors"
            title="Delete this conversation"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>

          {/* AI Settings */}
          <button
            onClick={() => setShowCfg((v) => !v)}
            className={`p-1 rounded hover:bg-jb-hover transition-colors ${
              !cfg.hasKey ? 'text-amber-400 animate-pulse' : 'text-jb-textDim hover:text-white'
            }`}
            title="Configure AI model & keys"
          >
            <Cog className="w-3.5 h-3.5" />
          </button>

          {isRightPanel && onCollapse && (
            <button
              onClick={onCollapse}
              className="p-1 rounded text-jb-textDim hover:text-white hover:bg-jb-hover ml-1"
              title="Close panel (Ctrl+\)"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* 2. CHAT HISTORY SLIDE-OVER DRAWER */}
      {showHistory && (
        <ChatHistoryDrawer
          threads={threads}
          activeThreadId={activeThreadId}
          onStartNewThread={startNewThread}
          onClose={() => setShowHistory(false)}
          onSwitchThread={switchThread}
          onDeleteThread={deleteThread}
          onClearAllHistory={clearAllHistory}
        />
      )}

      {/* 3. SETTINGS PANEL (Collapsible) */}
      {showCfg && (
        <AiSettingsPanel
          cfg={cfg}
          setCfg={setCfg}
          activePreset={activePreset}
          inline={inline}
          setInline={setInline}
          onApplyPreset={applyPreset}
          onSave={saveCfg}
          onClearKey={() => void clearKey()}
        />
      )}

      {!cfg.hasKey && !showCfg && !cfg.baseUrl?.includes('localhost') && !cfg.baseUrl?.includes('127.0.0.1') && (
        <div className="px-3 py-2 bg-amber-950/35 border-b border-amber-700/40 flex items-center justify-between gap-2 text-[11.5px] text-amber-200 shrink-0">
          <span>No API key configured. Add your own key to enable AI chat.</span>
          <button
            type="button"
            onClick={() => setShowCfg(true)}
            className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium shrink-0"
          >
            Add API Key
          </button>
        </div>
      )}

      {/* 4. CONTEXT SWITCHES BAR */}
      <div className="px-3 py-1 bg-jb-sidebar/40 border-b border-jb-border/50 flex items-center justify-between text-[11px] text-jb-textMuted shrink-0 select-none">
        <div className="flex items-center gap-2.5">
          <label className="flex items-center gap-1 cursor-pointer hover:text-jb-text" title="Include the active open file in context">
            <input
              type="checkbox"
              className="accent-jb-blue w-3 h-3"
              checked={useActive}
              onChange={(e) => setUseActive(e.target.checked)}
            />
            <span>Active file</span>
          </label>
          <label className="flex items-center gap-1 cursor-pointer hover:text-jb-text" title="Automatically scan entire project and all subfolders">
            <input
              type="checkbox"
              className="accent-jb-blue w-3 h-3"
              checked={useIndex}
              onChange={(e) => setUseIndex(e.target.checked)}
            />
            <span>All subfolders</span>
          </label>
        </div>
        <div className="text-[10px] text-jb-textDim font-mono">
          Type <span className="text-jb-blue">@</span> for context
        </div>
      </div>

      {/* 5. CHAT MESSAGES STREAM */}
      <MessageList
        msgs={msgs}
        projectName={projectName}
        copiedIndex={copiedIndex}
        err={err}
        endRef={endRef}
        onSetInput={setInput}
        onCopyText={copyText}
        onDeleteMessage={deleteMessage}
        onApply={apply}
      />

      {/* 6-8. ATTACHED PILLS, MENTIONS, INPUT DOCK */}
      <ChatInputDock
        projectName={projectName}
        isRightPanel={isRightPanel}
        busy={busy}
        input={input}
        setInput={setInput}
        textareaRef={textareaRef}
        attachedPills={attachedPills}
        mentionQuery={mentionQuery}
        setMentionQuery={setMentionQuery}
        mentionItems={mentionItems}
        selectedMentionIndex={selectedMentionIndex}
        setSelectedMentionIndex={setSelectedMentionIndex}
        onInputChange={handleInputChange}
        onSelectMention={selectMention}
        onRemovePill={removePill}
        onSend={() => void send()}
        onStop={() => abortRef.current?.abort()}
      />
    </div>
  );
};
