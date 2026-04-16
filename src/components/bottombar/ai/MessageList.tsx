import React from 'react';
import { AlertCircle, Bot, Brain, Check, Copy, FileCode, Sparkles, Trash2 } from 'lucide-react';
import { Markdown } from '../../toolwindows/extensions/ExtensionsWindow';
import { Msg, parseThinkingAndContent, splitBlocks } from './typesAndPresets';

interface MessageListProps {
  msgs: Msg[];
  projectName: string;
  copiedIndex: number | null;
  err: string;
  endRef: React.RefObject<HTMLDivElement>;
  onSetInput: (val: string) => void;
  onCopyText: (text: string, idx: number) => void;
  onDeleteMessage: (idx: number) => void;
  onApply: (rel: string, code: string) => Promise<void>;
}

export const MessageList: React.FC<MessageListProps> = ({
  msgs,
  projectName,
  copiedIndex,
  err,
  endRef,
  onSetInput,
  onCopyText,
  onDeleteMessage,
  onApply,
}) => (
  <div className="flex-1 overflow-y-auto px-3 py-3 select-text space-y-4">
    {!msgs.length && (
      <div className="text-center py-6 px-3 space-y-3">
        <div className="inline-flex p-2.5 rounded-full bg-jb-blue/10 text-jb-blue mb-1">
          <Sparkles className="w-5 h-5" />
        </div>
        <div className="text-[13px] font-medium text-white">
          JetIDE Project Assistant
        </div>
        <div className="text-[11.5px] text-jb-textDim leading-relaxed max-w-xs mx-auto">
          Scanning opened project <strong>{projectName}</strong> and all its subfolders.
          Ask architectural questions, request multi-file fixes, or cross-reference modules.
        </div>

        <div className="pt-2 flex flex-wrap justify-center gap-1.5 max-w-xs mx-auto text-[11px]">
          <button
            onClick={() => onSetInput('Explain the architecture of this project across its subfolders')}
            className="px-2 py-1 rounded bg-jb-panel border border-jb-border hover:bg-jb-hover text-jb-textMuted hover:text-white"
          >
            Project architecture
          </button>
          <button
            onClick={() => onSetInput('How do the subprojects interact and communicate with each other?')}
            className="px-2 py-1 rounded bg-jb-panel border border-jb-border hover:bg-jb-hover text-jb-textMuted hover:text-white"
          >
            Module communication
          </button>
          <button
            onClick={() => onSetInput('Check active compiler diagnostics and test coverage issues')}
            className="px-2 py-1 rounded bg-jb-panel border border-jb-border hover:bg-jb-hover text-jb-textMuted hover:text-white"
          >
            Check issues
          </button>
        </div>
      </div>
    )}

    {msgs.map((m, i) => {
      // Parse thinking step and answer content
      const { thinking, answer, isThinking } =
        m.role === 'assistant'
          ? parseThinkingAndContent(m.content)
          : { thinking: '', answer: m.content, isThinking: false };

      return (
        <div key={i} className="space-y-1">
          <div className="flex items-center justify-between text-[10.5px] text-jb-textDim font-medium">
            <span className="flex items-center gap-1 uppercase tracking-wide">
              {m.role === 'user' ? (
                <>
                  <span className="w-1.5 h-1.5 rounded-full bg-jb-blue" />
                  <span>You</span>
                </>
              ) : (
                <>
                  <Bot className="w-3 h-3 text-jb-blue" />
                  <span>AI Assistant</span>
                </>
              )}
            </span>
            <div className="flex items-center gap-1">
              {m.role === 'assistant' && answer && (
                <button
                  onClick={() => onCopyText(answer, i)}
                  className="hover:text-white p-0.5 rounded transition-colors"
                  title="Copy full response"
                >
                  {copiedIndex === i ? (
                    <Check className="w-3 h-3 text-emerald-400" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                </button>
              )}
              <button
                onClick={() => onDeleteMessage(i)}
                className="hover:text-rose-400 p-0.5 rounded transition-colors text-jb-textDim"
                title="Delete this message"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          </div>

          {/* Model Attribution & Scanned Sources Badge */}
          {m.role === 'assistant' && m.meta && (
            <div className="flex flex-wrap items-center gap-1.5 my-1 text-[10.5px]">
              <span className="px-1.5 py-0.5 rounded bg-jb-panel border border-jb-border/70 text-jb-blue font-mono font-medium flex items-center gap-1 shadow-2xs">
                <Sparkles className="w-2.5 h-2.5" />
                <span>
                  {m.meta.provider} · {m.meta.model}
                </span>
              </span>

              <span className="px-1.5 py-0.5 rounded bg-emerald-950/60 text-emerald-400 border border-emerald-800/40 font-mono">
                📁 {m.meta.subproject || projectName}
              </span>
              {m.meta.routed && (
                <span className="px-1.5 py-0.5 rounded bg-amber-950/60 text-amber-300 border border-amber-800/40" title="The context was too large for your selected model, so this question was sent to the large-context fallback provider. Set JETIDE_AI_ROUTING=off to disable.">
                  auto-routed
                </span>
              )}
              {m.meta.trimmed && <span className="px-1.5 py-0.5 rounded bg-jb-panel border border-jb-border/60 text-jb-textDim" title="Context was trimmed to fit the model's limits">trimmed</span>}

              {m.meta.sources && m.meta.sources.length > 0 && (
                <details className="text-jb-textDim cursor-pointer group">
                  <summary className="hover:text-white inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-jb-sidebar border border-jb-border/60">
                    <FileCode className="w-3 h-3 text-jb-blue" />
                    <span>{m.meta.sources.length} sources scanned</span>
                  </summary>
                  <div className="mt-1 p-1.5 rounded bg-jb-panel/90 border border-jb-border/60 text-[10px] space-y-0.5 font-mono text-jb-textMuted max-h-36 overflow-y-auto">
                    {m.meta.sources.map((s, idx) => (
                      <div key={idx} className="flex items-center gap-1 text-jb-text hover:text-white">
                        <span className="text-jb-blue">•</span>
                        <span className="truncate">{s}</span>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          {/* User Bubble */}
          {m.role === 'user' ? (
            <div className="p-2.5 rounded-lg bg-jb-panel/80 border border-jb-border/60 text-white whitespace-pre-wrap leading-relaxed shadow-sm">
              {m.content}
            </div>
          ) : (
            <div className="text-jb-text leading-relaxed space-y-2">
              {/* Thinking Process Accordion */}
              {thinking ? (
                <details
                  className="mb-2 rounded-lg border border-jb-border/70 bg-jb-panel/50 overflow-hidden group select-text"
                  open={isThinking}
                >
                  <summary className="px-2.5 py-1.5 bg-jb-sidebar/70 text-[11px] text-jb-textMuted cursor-pointer hover:text-white flex items-center justify-between select-none">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Brain
                        className={`w-3.5 h-3.5 ${
                          isThinking ? 'text-amber-400 animate-pulse' : 'text-jb-blue'
                        }`}
                      />
                      <span>
                        {isThinking ? 'Thinking through project codebase...' : 'Thought Process (Analyzed)'}
                      </span>
                    </span>
                    <span className="text-[10px] text-jb-textDim font-mono">
                      {isThinking ? 'analyzing' : 'completed'}
                    </span>
                  </summary>
                  <div className="p-2.5 text-[11px] leading-relaxed text-jb-textDim font-mono bg-[#18191c] border-t border-jb-border/40 whitespace-pre-wrap max-h-56 overflow-y-auto">
                    {thinking}
                  </div>
                </details>
              ) : null}

              {/* Final Answer & Code Blocks */}
              {answer ? (
                splitBlocks(answer).map((b, j) => {
                  if (b.kind === 'text') {
                    return <Markdown key={j} text={b.text} base="" allowRemoteImages={false} />;
                  }
                  const fileMatch = /file=["']?([^"'\s]+)["']?/.exec(b.info);
                  const rel = fileMatch ? fileMatch[1] : '';
                  return (
                    <div
                      key={j}
                      className="my-2 border border-jb-border rounded-lg overflow-hidden bg-jb-panel shadow-sm"
                    >
                      {rel ? (
                        <div className="flex items-center justify-between px-2.5 py-1.5 bg-jb-sidebar border-b border-jb-border text-[11px]">
                          <span className="font-mono text-jb-textMuted truncate flex items-center gap-1.5">
                            <FileCode className="w-3.5 h-3.5 text-jb-blue" />
                            <span>{rel}</span>
                          </span>
                          <button
                            onClick={() => void onApply(rel, b.code)}
                            className="px-2.5 py-1 rounded bg-jb-blue text-white text-[11px] font-medium hover:bg-jb-blue/90 shadow-sm"
                          >
                            Review &amp; Apply
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between px-2.5 py-1 bg-jb-sidebar border-b border-jb-border text-[10.5px] text-jb-textDim font-mono">
                          <span>{b.info || 'code'}</span>
                          <button
                            onClick={() => onCopyText(b.code, 1000 + j)}
                            className="hover:text-white flex items-center gap-1"
                          >
                            <Copy className="w-2.5 h-2.5" />
                            <span>Copy</span>
                          </button>
                        </div>
                      )}
                      <pre className="p-2.5 overflow-x-auto font-mono text-[11.5px] leading-relaxed bg-[#1e1f22]">
                        {b.code}
                      </pre>
                    </div>
                  );
                })
              ) : isThinking ? null : (
                <div className="text-jb-textDim italic text-[11.5px]">Waiting for response...</div>
              )}
            </div>
          )}
        </div>
      );
    })}

    {err && (
      <div className="p-2.5 rounded border border-rose-900/60 bg-rose-950/40 text-rose-300 text-[11.5px] flex items-start gap-2">
        <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
        <div className="whitespace-pre-wrap">{err}</div>
      </div>
    )}
    <div ref={endRef} />
  </div>
);
