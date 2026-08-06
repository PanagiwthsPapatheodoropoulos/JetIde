import React, { memo, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Play } from 'lucide-react';
import { Endpoint, RequestDraft, TestResult, fmtMs } from '../../../../utils/endpointClient';
import { EndpointPanel, METHOD_STYLE, SHORT, tone } from './EndpointPanel';

// ---------------------------------------------------------------------------------------------------------------------
// One endpoint row: [chevron] [METHOD] [path ............] [status chip] [▶ test]
// ---------------------------------------------------------------------------------------------------------------------
interface RowProps {
  ep: Endpoint; k: string; draft?: RequestDraft; result?: TestResult; busy: boolean; expanded: boolean;
  base: string; globalHeaders: string;                  // '' while collapsed, so a base change does not re-render closed rows
  onRun: (ep: Endpoint) => void; onToggle: (k: string) => void; onOpen: (ep: Endpoint) => void;
  onDraft: (k: string, patch: RequestDraft | null) => void;
}

export const EndpointRow = memo(function EndpointRow(p: RowProps) {
  const { ep, k, result, busy, expanded } = p;
  const [armed, setArmed] = useState(false);
  const armTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(armTimer.current), []);

  const method = (p.draft?.method || ep.method).toUpperCase();
  const run = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    if (method === 'DELETE' && !armed) {                          // destructive: needs a second click within 3 s
      setArmed(true);
      armTimer.current = setTimeout(() => setArmed(false), 3000);
      return;
    }
    clearTimeout(armTimer.current);
    setArmed(false);
    p.onRun(ep);
  };
  const toggle = (e: React.MouseEvent) => { e.stopPropagation(); p.onToggle(k); };

  return (
    <div>
      <div
        title={ep.rel ? `${ep.rel}:${ep.line}${ep.summary ? ' · ' + ep.summary : ''}` : ep.summary || 'Discovered from the running app (OpenAPI)'}
        onClick={() => (ep.file ? p.onOpen(ep) : p.onToggle(k))}
        className="flex items-center gap-1.5 pl-1.5 pr-2 py-[3px] text-[12px] hover:bg-jb-hover cursor-pointer"
      >
        <button onClick={toggle} title="Edit request / view response" className="shrink-0 text-jb-textDim hover:text-jb-text">
          {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
        </button>
        <span className={`w-10 shrink-0 text-[10.5px] font-semibold ${METHOD_STYLE[method] ?? 'text-jb-textDim'}`}>{SHORT[method] ?? method}</span>
        <span className="truncate flex-1 text-jb-text">{ep.path}</span>
        {result && (
          <button onClick={toggle} title={result.error || `${result.method} ${result.url}`} className={`shrink-0 px-1 rounded text-[10px] font-semibold ${tone(result)}`}>
            {result.error ? 'ERR' : `${result.status} · ${fmtMs(result.durationMs)}`}
          </button>
        )}
        <button
          onClick={run} disabled={busy}
          title={armed ? 'Click again to send DELETE' : `Send ${method} request`}
          aria-label={`Send ${method} ${ep.path}`}
          className={`shrink-0 h-5 min-w-[22px] px-1 flex items-center justify-center rounded border hover:bg-jb-hover disabled:opacity-60 ${armed ? 'text-jb-red border-jb-red' : 'text-jb-green border-jb-border'}`}
        >
          {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : armed ? <span className="text-[10px] font-semibold">Sure?</span> : <Play className="w-3 h-3 fill-current" />}
        </button>
      </div>
      {expanded && <EndpointPanel ep={ep} k={k} draft={p.draft} result={result} busy={busy} base={p.base} globalHeaders={p.globalHeaders} onRun={p.onRun} onDraft={p.onDraft} />}
    </div>
  );
});
