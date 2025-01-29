import React from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import { useToast } from '../../store/notificationStore';
import { useGitProgress } from '../../store/gitProgressStore';
import { postJson } from '../../utils/api';

/** JetBrains-style balloon: bottom-left, shows progress ("Pulling...") then the result, auto-hides. */
export const ToastHost: React.FC = () => {
  const msg = useToast();
  const gp = useGitProgress();
  if (!msg) return null;
  const error = msg.startsWith('✗');
  const progress = !error && /(\.\.\.|…)\s*$/.test(msg);
  const text = error ? msg.replace(/^✗\s*/, '') : msg;
  const accent = error ? 'bg-jb-red' : progress ? 'bg-jb-blue' : 'bg-jb-green';
  return (
    <div key={msg} role={error ? 'alert' : 'status'} aria-live={error ? 'assertive' : 'polite'} className="fixed left-14 bottom-9 z-[600] w-[340px] max-w-[calc(100vw-4rem)] pointer-events-none animate-fade-in font-sans">
      <div className="flex overflow-hidden rounded-lg border border-jb-border bg-jb-menu shadow-2xl">
        <div className={`w-1 shrink-0 ${accent}`} />
        <div className="flex items-start gap-2.5 px-3 py-2.5 min-w-0">
          {progress ? (
            <span className="mt-0.5 w-3.5 h-3.5 shrink-0 rounded-full border-2 border-jb-blue/30 border-t-jb-blue animate-spin" />
          ) : error ? (
            <AlertCircle className="mt-0.5 w-4 h-4 shrink-0 text-jb-red" />
          ) : (
            <CheckCircle2 className="mt-0.5 w-4 h-4 shrink-0 text-jb-green" />
          )}
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-jb-textDim">{error ? 'Failed' : progress ? 'Working' : 'Done'}</div>
            <div className="text-[12.5px] text-jb-text break-words line-clamp-4">{text}</div>
            {progress && gp && (
              <div className="mt-1.5 flex items-center gap-2 pointer-events-auto">
                {gp.percent != null && (
                  <div className="flex-1 h-1 rounded bg-jb-border overflow-hidden">
                    <div className="h-full bg-jb-blue transition-all" style={{ width: `${gp.percent}%` }} />
                  </div>
                )}
                <span className="text-[10.5px] text-jb-textDim shrink-0">{gp.label}{gp.percent != null ? ` ${gp.percent}%` : ''}</span>
                <button onClick={() => void postJson('/api/git/cancel', { op: gp.op }).catch(() => {})} className="text-[11px] text-jb-red hover:underline shrink-0">Cancel</button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
