import React, { useEffect, useRef, useState } from 'react';
import { Lock, Eye, EyeOff } from 'lucide-react';
import { postJson } from '../../utils/api';

interface Prompt { id: string; prompt: string }

/** git / ssh asked for a username, password, token or key passphrase (relayed by the askpass helper). */
export const GitPromptDialog: React.FC = () => {
  const [queue, setQueue] = useState<Prompt[]>([]);
  const [value, setValue] = useState('');
  const [showSecret, setShowSecret] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d?.id) setQueue((q) => (q.some((x) => x.id === d.id) ? q : [...q, { id: String(d.id), prompt: String(d.prompt || '') }]));
    };
    window.addEventListener('jetide:git-prompt', on);
    return () => window.removeEventListener('jetide:git-prompt', on);
  }, []);

  const cur = queue[0];
  useEffect(() => {
    setValue('');
    setShowSecret(false);
    if (cur) setTimeout(() => input.current?.focus(), 30);
  }, [cur?.id]);
  if (!cur) return null;

  const secret = /password|passphrase|token|secret/i.test(cur.prompt);
  const answer = (cancelled: boolean) => {
    void postJson('/api/git/prompt-answer', { id: cur.id, value: cancelled ? undefined : value, cancelled }).catch(() => {});
    setQueue((q) => q.slice(1));
  };

  return (
    <div className="fixed inset-0 z-[700] bg-black/60 flex items-center justify-center p-4 font-sans" role="dialog" aria-modal="true" aria-label="Git authentication">
      <form
        onSubmit={(e) => { e.preventDefault(); answer(false); }}
        onKeyDown={(e) => { if (e.key === 'Escape') answer(true); }}
        className="w-full max-w-md bg-jb-panel border border-jb-border rounded-lg shadow-2xl p-4 space-y-3 text-[12.5px] text-jb-text"
      >
        <div className="flex items-center gap-2 text-white font-semibold text-[13px]"><Lock className="w-4 h-4 text-jb-amber" />Git authentication</div>
        <div className="text-jb-textMuted break-words">{cur.prompt}</div>
        <div className="relative flex items-center">
          <input
            ref={input}
            type={secret && !showSecret ? 'password' : 'text'}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="off"
            className={`w-full bg-jb-bg border border-jb-border rounded px-2.5 py-1.5 text-white outline-none focus:border-jb-blue ${secret ? 'pr-8' : ''}`}
          />
          {secret && (
            <button
              type="button"
              onClick={() => setShowSecret(!showSecret)}
              className="absolute right-2 text-jb-textDim hover:text-white p-0.5 rounded transition-colors"
              title={showSecret ? 'Hide secret' : 'Show secret'}
              aria-label={showSecret ? 'Hide secret' : 'Show secret'}
            >
              {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => answer(true)} className="px-3 py-1.5 rounded hover:bg-jb-hover">Cancel</button>
          <button type="submit" className="px-4 py-1.5 rounded bg-jb-blue hover:bg-blue-600 text-white font-medium">OK</button>
        </div>
      </form>
    </div>
  );
};
