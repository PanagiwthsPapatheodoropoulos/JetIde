import React from 'react';
import { Clock, MessageSquare, Plus, Trash2, X } from 'lucide-react';
import { confirmDialog } from '../../../utils/dialogs';
import { ChatThread, formatTimeAgo } from './typesAndPresets';

interface ChatHistoryDrawerProps {
  threads: ChatThread[];
  activeThreadId: string;
  onStartNewThread: () => void;
  onClose: () => void;
  onSwitchThread: (id: string) => void;
  onDeleteThread: (id: string, e?: React.MouseEvent) => void;
  onClearAllHistory: () => void;
}

export const ChatHistoryDrawer: React.FC<ChatHistoryDrawerProps> = ({
  threads,
  activeThreadId,
  onStartNewThread,
  onClose,
  onSwitchThread,
  onDeleteThread,
  onClearAllHistory,
}) => (
  <div className="absolute top-8 left-0 right-0 bottom-0 bg-jb-bg/95 backdrop-blur-xs z-50 flex flex-col border-b border-jb-border/70 select-none">
    <div className="px-3 py-2 bg-jb-sidebar border-b border-jb-border/70 flex items-center justify-between">
      <span className="font-medium text-white text-[12px] flex items-center gap-1.5">
        <Clock className="w-3.5 h-3.5 text-jb-blue" />
        <span>Conversation History ({threads.length})</span>
      </span>
      <div className="flex items-center gap-1">
        <button
          onClick={onStartNewThread}
          className="px-2 py-0.5 rounded bg-jb-blue text-white text-[11px] font-medium hover:bg-jb-blue/90 flex items-center gap-1"
        >
          <Plus className="w-3 h-3" />
          <span>New</span>
        </button>
        <button
          onClick={onClose}
          className="p-1 rounded text-jb-textDim hover:text-white hover:bg-jb-hover"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>

    <div className="flex-1 overflow-y-auto p-2 space-y-1">
      {threads.map((thread) => {
        const isCurrent = thread.id === activeThreadId;
        const msgCount = thread.messages.length;
        return (
          <div
            key={thread.id}
            onClick={() => onSwitchThread(thread.id)}
            className={`p-2 rounded-lg cursor-pointer transition-colors border flex items-center justify-between group ${
              isCurrent
                ? 'bg-jb-panel border-jb-blue/60 text-white shadow-xs'
                : 'bg-jb-sidebar/40 border-jb-border/40 text-jb-text hover:bg-jb-hover hover:text-white'
            }`}
          >
            <div className="flex items-center gap-2 truncate flex-1 mr-2">
              <MessageSquare className={`w-3.5 h-3.5 shrink-0 ${isCurrent ? 'text-jb-blue' : 'text-jb-textDim'}`} />
              <div className="truncate">
                <div className="font-medium truncate text-[11.5px] flex items-center gap-1.5">
                  <span>{thread.title}</span>
                  {isCurrent && (
                    <span className="text-[9px] px-1 py-0.2 bg-jb-blue/20 text-jb-blue rounded font-mono">
                      active
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-jb-textDim flex items-center gap-1.5">
                  <span>{formatTimeAgo(thread.updatedAt)}</span>
                  <span>•</span>
                  <span>{msgCount} {msgCount === 1 ? 'msg' : 'msgs'}</span>
                </div>
              </div>
            </div>

            <button
              onClick={async (e) => {
                e.stopPropagation();
                if (thread.messages.length > 0) {
                  const confirmed = await confirmDialog({
                    title: 'Delete Conversation',
                    message: `Delete conversation "${thread.title}"?`,
                    okText: 'Delete',
                    danger: true,
                  });
                  if (!confirmed) return;
                }
                onDeleteThread(thread.id, e);
              }}
              className="p-1.5 text-jb-textDim/70 hover:text-rose-400 hover:bg-rose-950/40 rounded transition-all ml-1 shrink-0"
              title="Delete conversation"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>

    <div className="p-2 border-t border-jb-border/60 bg-jb-sidebar flex justify-between items-center text-[11px]">
      <span className="text-jb-textDim font-mono text-[10px]">Saved locally per project</span>
      <button
        onClick={onClearAllHistory}
        className="text-jb-textDim hover:text-rose-400 text-[10.5px]"
      >
        Clear All History
      </button>
    </div>
  </div>
);
