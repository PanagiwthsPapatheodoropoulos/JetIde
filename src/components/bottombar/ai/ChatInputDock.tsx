import React from 'react';
import { AlertCircle, AtSign, Code, FileCode, GitBranch, Layers, Send, Square, X } from 'lucide-react';
import { AttachedPill, MentionOption } from './typesAndPresets';

interface ChatInputDockProps {
  projectName: string;
  isRightPanel?: boolean;
  busy: boolean;
  input: string;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
  attachedPills: AttachedPill[];
  mentionQuery: string | null;
  setMentionQuery: React.Dispatch<React.SetStateAction<string | null>>;
  mentionItems: MentionOption[];
  selectedMentionIndex: number;
  setSelectedMentionIndex: React.Dispatch<React.SetStateAction<number>>;
  onInputChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onSelectMention: (opt: MentionOption) => void;
  onRemovePill: (id: string) => void;
  onSend: () => void;
  onStop: () => void;
}

export const ChatInputDock: React.FC<ChatInputDockProps> = ({
  projectName,
  isRightPanel,
  busy,
  input,
  setInput,
  textareaRef,
  attachedPills,
  mentionQuery,
  setMentionQuery,
  mentionItems,
  selectedMentionIndex,
  setSelectedMentionIndex,
  onInputChange,
  onSelectMention,
  onRemovePill,
  onSend,
  onStop,
}) => (
  <>
    {/* 6. ATTACHED PILLS BAR */}
    {attachedPills.length > 0 && (
      <div className="px-3 py-1.5 bg-jb-sidebar/60 border-t border-jb-border/60 flex flex-wrap gap-1.5 shrink-0 select-none">
        {attachedPills.map((pill) => (
          <span
            key={pill.id}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] bg-jb-blue/20 text-jb-blue border border-jb-blue/40"
          >
            {pill.type === 'file' && <FileCode className="w-3 h-3" />}
            {pill.type === 'code' && <Code className="w-3 h-3" />}
            {pill.type === 'problems' && <AlertCircle className="w-3 h-3 text-amber-400" />}
            {pill.type === 'git' && <GitBranch className="w-3 h-3" />}
            {pill.type === 'open' && <Layers className="w-3 h-3" />}
            <span className="truncate max-w-[140px]">{pill.label}</span>
            <button
              onClick={() => onRemovePill(pill.id)}
              className="hover:text-white p-0.5 rounded-full"
              title="Remove"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </span>
        ))}
      </div>
    )}

    {/* 7. MENTION AUTOCOMPLETE POPUP */}
    {mentionQuery !== null && mentionItems.length > 0 && (
      <div className="mx-2 mb-1 bg-jb-panel border border-jb-border rounded-lg shadow-xl overflow-hidden shrink-0 z-50 max-h-48 overflow-y-auto text-[11.5px]">
        <div className="px-2.5 py-1 bg-jb-sidebar border-b border-jb-border text-[10px] text-jb-textDim font-medium flex items-center justify-between">
          <span>MENTION CONTEXT</span>
          <span>↑↓ to navigate, Enter to select</span>
        </div>
        {mentionItems.map((item, idx) => {
          const isSel = idx === selectedMentionIndex;
          return (
            <div
              key={item.id}
              onMouseDown={(e) => {
                e.preventDefault();
                onSelectMention(item);
              }}
              className={`px-2.5 py-1.5 flex items-center justify-between cursor-pointer transition-colors ${
                isSel ? 'bg-jb-blue text-white' : 'hover:bg-jb-hover text-jb-text'
              }`}
            >
              <div className="flex items-center gap-2 truncate">
                {item.type === 'file' && <FileCode className="w-3.5 h-3.5 shrink-0 text-jb-blue" />}
                {item.type === 'code' && <Code className="w-3.5 h-3.5 shrink-0 text-jb-amber" />}
                {item.type === 'problems' && <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />}
                {item.type === 'git' && <GitBranch className="w-3.5 h-3.5 shrink-0 text-emerald-400" />}
                {item.type === 'open' && <Layers className="w-3.5 h-3.5 shrink-0 text-cyan-400" />}
                <span className="font-medium truncate">{item.label}</span>
              </div>
              <span
                className={`text-[10px] font-mono truncate max-w-[140px] ml-2 ${
                  isSel ? 'text-white/80' : 'text-jb-textDim'
                }`}
              >
                {item.desc}
              </span>
            </div>
          );
        })}
      </div>
    )}

    {/* 8. INPUT DOCK */}
    <div className="border-t border-jb-border p-2 bg-jb-sidebar/40 shrink-0">
      <div className="relative flex flex-col bg-jb-panel border border-jb-border rounded-lg overflow-hidden focus-within:border-jb-blue transition-colors">
        <textarea
          ref={textareaRef}
          value={input}
          rows={isRightPanel ? 3 : 2}
          onChange={onInputChange}
          onKeyDown={(e) => {
            if (mentionQuery !== null && mentionItems.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedMentionIndex((i) => (i + 1) % mentionItems.length);
                return;
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedMentionIndex((i) => (i - 1 + mentionItems.length) % mentionItems.length);
                return;
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault();
                if (mentionItems[selectedMentionIndex]) {
                  onSelectMention(mentionItems[selectedMentionIndex]);
                }
                return;
              }
              if (e.key === 'Escape') {
                e.preventDefault();
                setMentionQuery(null);
                return;
              }
            }

            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void onSend();
            }
          }}
          placeholder={`Ask about ${projectName} (capturing all subfolders), or type @ for files/errors...`}
          className="w-full bg-transparent px-2.5 py-2 text-white outline-none resize-none placeholder:text-jb-textDim/50 text-[12px] leading-relaxed"
        />

        <div className="flex items-center justify-between px-2 py-1.5 border-t border-jb-border/40 text-[10.5px] text-jb-textDim">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setInput((prev) => prev + (prev && !prev.endsWith(' ') ? ' ' : '') + '@');
                setMentionQuery('');
                textareaRef.current?.focus();
              }}
              className="p-1 rounded hover:bg-jb-hover hover:text-white flex items-center gap-0.5 text-jb-textMuted"
              title="Mention context: file, selection, errors, git..."
            >
              <AtSign className="w-3 h-3 text-jb-blue" />
              <span>Context</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-[10px] hidden sm:inline">Enter ↵</span>
            {busy ? (
              <button
                onClick={onStop}
                className="px-2.5 py-1 rounded bg-rose-600/90 text-white font-medium flex items-center gap-1 shadow-sm"
                title="Stop generating"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                onClick={onSend}
                disabled={!input.trim() && !attachedPills.length}
                className="px-2.5 py-1 rounded bg-jb-blue text-white font-medium disabled:opacity-40 hover:bg-jb-blue/90 flex items-center gap-1 shadow-sm"
                title="Send message (Enter)"
              >
                <Send className="w-3 h-3" />
                <span>Send</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  </>
);
