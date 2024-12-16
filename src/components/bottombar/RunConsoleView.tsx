import React, { useRef, useEffect } from 'react';
import { useIDE } from '../../context/IDEContext';
import { useRunState, runStore } from '../../store/runStore';
import { RerunIcon, StopSquareIcon } from '../icons/JetBrainsIcons';
import { Trash2, ArrowDownCircle } from 'lucide-react';
import { ansiToSegments, AnsiState } from '../../utils/ansi';
import { tip, useKeymapVersion } from '../../utils/keymap';
import { linkify } from '../../utils/linkify';

export const RunConsoleView: React.FC = () => {
  useKeymapVersion();
  const { executeRun, stopRun, clearRunOutput } = useIDE();
  const runState = useRunState();
  const consoleEndRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const scrollerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollerRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [runState.output]);

  const cacheRef = useRef<{ entries: any[]; seq: number; st: AnsiState; nodes: React.ReactNode[] }>(
    { entries: [], seq: 0, st: {}, nodes: [] }
  );
  const rendered = React.useMemo(() => {
    const out = runState.output;
    let c = cacheRef.current;
    // out[0] is the oldest surviving chunk: its position in the cache tells how many fell off the cap
    const dropped = out.length ? c.entries.indexOf(out[0]) : -1;
    if (dropped < 0) c = cacheRef.current = { entries: [], seq: 0, st: {}, nodes: [] };   // cleared / new run
    else if (dropped > 0) { c.entries.splice(0, dropped); c.nodes.splice(0, dropped); }
    for (let i = c.entries.length; i < out.length; i++) {
      const entry = out[i];
      const base = entry.type === 'stderr' ? 'text-jb-red' : entry.type === 'system' ? 'text-jb-blue font-semibold' : 'text-jb-text';
      c.entries.push(entry);
      c.nodes.push(
        <span key={c.seq++} className={base}>
          {entry.type === 'system'
            ? entry.text
            : ansiToSegments(entry.text, c.st).map((s, j) => (
                <span key={j} style={{ color: s.color, fontWeight: s.bold ? 600 : undefined }}>{linkify(s.text, runState.config?.cwd || '', `${c.seq}-${j}-`)}</span>
              ))}
        </span>
      );
    }
    return c.nodes.slice();
  }, [runState.output]);

  return (
    <div
      tabIndex={0}
      onKeyDown={(e) => {
        // Ctrl+C in the run console stops the process (copy still works when text is selected)
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && !window.getSelection()?.toString() && runState.isRunning) {
          e.preventDefault();
          void stopRun();
        }
      }}
      className="flex h-full w-full bg-jb-bg font-mono text-[12.5px] select-text outline-none"
    >
      {/* LEFT ACTION TOOLBAR FOR RUN CONSOLE */}
      <div className="w-9 border-r border-jb-border bg-jb-sidebar flex flex-col items-center py-2 gap-2 shrink-0 select-none">
        <button
          onClick={() => executeRun()}
          className="p-1.5 hover:bg-jb-hover rounded text-jb-green"
          title={tip('Rerun', 'run')}
        >
          <RerunIcon className="w-4 h-4" />
        </button>

        <button
          onClick={stopRun}
          disabled={!runState.isRunning}
          className="p-1.5 hover:bg-jb-hover disabled:opacity-30 rounded text-jb-red"
          title="Stop Process (Ctrl+F2)"
        >
          <StopSquareIcon className="w-4 h-4" />
        </button>

        <button
          onClick={clearRunOutput}
          className="p-1.5 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"
          title="Clear Console"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>

        <button
          onClick={() => {
            const el = scrollerRef.current;
            if (el) { el.scrollTop = el.scrollHeight; stickRef.current = true; }
          }}
          className="p-1.5 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"
          title="Scroll to End"
        >
          <ArrowDownCircle className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* CONSOLE OUTPUT STREAM */}
      <div
        ref={scrollerRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="flex-1 p-3 overflow-y-auto whitespace-pre-wrap leading-relaxed"
      >
        {runState.output.length === 0 ? (
          <div className="text-jb-textDim select-none">
            Process console idle. Click the Run button or press Shift+F10 to execute code.
          </div>
        ) : (
          rendered
        )}
        {runState.isRunning && (
          <input
            type="text"
            placeholder="Input for the running process - press Enter to send"
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              const value = e.currentTarget.value;
              e.currentTarget.value = '';
              // the process has no TTY, so nothing echoes what you typed: echo it locally
              runStore.set((p) => ({ ...p, output: [...p.output, { type: 'stdout', text: value + '\n' }] }));
              fetch('/api/run/stdin', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ data: value + '\n' }),
              }).catch(() => {});
            }}
            className="mt-1 w-full bg-transparent border-b border-jb-border/60 focus:border-jb-blue outline-none text-white text-[12.5px] font-mono placeholder:text-jb-textDim/60"
          />
        )}
        <div ref={consoleEndRef} />
      </div>
    </div>
  );
};
