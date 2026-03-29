import React, { useEffect, useRef, useState } from 'react';
import { Play, Pause, Square, StepForward, ArrowDownToLine, ArrowUpFromLine, ChevronRight, ChevronDown, Bug, Plus, X, RotateCcw } from 'lucide-react';
import { promptDialog } from '../../utils/dialogs';
import { useDebug, DebugVar, debugStore } from '../../store/debugStore';
import { debugClient } from '../../utils/debugClient';
import { useIDE } from '../../context/IDEContext';

const VarRow: React.FC<{ v: DebugVar; depth: number; vars: Record<number, DebugVar[]>; parentRef: number }> = ({ v, depth, vars, parentRef }) => {
  const [open, setOpen] = useState(false);
  const expandable = v.ref > 0;
  const children = vars[v.ref];
  return (
    <div>
      <div
        style={{ paddingLeft: depth * 12 + 4 }}
        className="flex items-center gap-1 py-0.5 hover:bg-jb-hover cursor-default font-mono text-[12px]"
        onClick={() => { if (!expandable) return; if (!open && !children) debugClient.variables(v.ref); setOpen(!open); }}
        onDoubleClick={async () => {
          const nv = await promptDialog(`New value for ${v.name}:`, v.value);
          if (nv !== null) debugClient.setVariable(parentRef, v.name, nv);
        }}
        title="Double-click to edit the value"
      >
        {expandable ? (open ? <ChevronDown className="w-3 h-3 text-jb-textDim shrink-0" /> : <ChevronRight className="w-3 h-3 text-jb-textDim shrink-0" />) : <span className="w-3 shrink-0" />}
        <span className="text-jb-purple">{v.name}</span>
        <span className="text-jb-textDim">=</span>
        <span className="text-jb-text truncate">{v.value}</span>
        {v.type && <span className="text-jb-textDim text-[10.5px] ml-2 shrink-0">{v.type}</span>}
      </div>
      {open && children?.map((c, i) => <VarRow key={c.name + i} v={c} depth={depth + 1} vars={vars} parentRef={v.ref} />)}
    </div>
  );
};

const WatchRow: React.FC<{ expr: string; stopped: boolean; activeFrame: number; stopToken: unknown; onRemove: () => void }> = ({ expr, stopped, activeFrame, stopToken, onRemove }) => {
  const [result, setResult] = useState<string>('...');
  const [isError, setIsError] = useState(false);

  useEffect(() => {
    if (!stopped) {
      setResult('not available');
      setIsError(false);
      return;
    }
    let alive = true;
    debugClient.evaluateAsync(expr, activeFrame).then((res) => {
      if (!alive) return;
      if (res.error) {
        setResult(res.error);
        setIsError(true);
      } else {
        setResult(res.result ?? 'undefined');
        setIsError(false);
      }
    });
    return () => { alive = false; };
  }, [expr, stopped, activeFrame, stopToken]);

  return (
    <div className="flex items-center justify-between px-2 py-0.5 hover:bg-jb-hover group font-mono text-[12px]">
      <div className="flex items-center gap-1 min-w-0 truncate">
        <span className="text-jb-cyan">{expr}</span>
        <span className="text-jb-textDim">=</span>
        <span className={`truncate ${isError ? 'text-jb-red' : 'text-jb-text'}`}>{result}</span>
      </div>
      <button
        onClick={(e) => { e.stopPropagation(); onRemove(); }}
        className="opacity-0 group-hover:opacity-100 p-0.5 text-jb-textDim hover:text-white hover:bg-jb-hover rounded transition-opacity shrink-0 ml-1"
        title="Remove Watch"
      >
        <X className="w-3 h-3" />
      </button>
    </div>
  );
};

const Btn: React.FC<{ title: string; onClick: () => void; disabled?: boolean; children: React.ReactNode; color?: string }> = ({ title, onClick, disabled, children, color }) => (
  <button title={title} onClick={onClick} disabled={disabled} className={`p-1.5 rounded hover:bg-jb-hover disabled:opacity-30 ${color || 'text-jb-text'}`}>{children}</button>
);

export const DebugView: React.FC = () => {
  const d = useDebug();
  const { activeTab, workspacePath, flushAutoSaves, openFile } = useIDE();
  const [expr, setExpr] = useState('');
  const [newWatch, setNewWatch] = useState('');
  const [addingWatch, setAddingWatch] = useState(false);
  const outRef = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = outRef.current; if (el) el.scrollTop = el.scrollHeight; }, [d.output.length, d.repl.length]);

  const stopped = d.status === 'stopped';
  const live = d.status !== 'idle';

  return (
    <div className="flex h-full w-full bg-jb-bg text-[12.5px] select-none">
      <div className="w-9 border-r border-jb-border bg-jb-sidebar flex flex-col items-center py-2 gap-1 shrink-0">
        {!live ? (
          <Btn title="Debug current file (Shift+F9)" color="text-jb-green" disabled={!activeTab}
            onClick={async () => { if (!activeTab) return; await flushAutoSaves(); debugClient.start(activeTab.path, workspacePath); }}>
            <Bug className="w-4 h-4" />
          </Btn>
        ) : (
          <>
            <Btn title="Resume (F9)" color="text-jb-green" disabled={!stopped} onClick={() => debugClient.command('continue')}><Play className="w-4 h-4" /></Btn>
            <Btn title="Pause" disabled={d.status !== 'running'} onClick={() => debugClient.command('pause')}><Pause className="w-4 h-4" /></Btn>
            <Btn title="Step Over (F8)" disabled={!stopped} onClick={() => debugClient.command('next')}><StepForward className="w-4 h-4" /></Btn>
            <Btn title="Step Into (F7)" disabled={!stopped} onClick={() => debugClient.command('stepIn')}><ArrowDownToLine className="w-4 h-4" /></Btn>
            <Btn title="Step Out (Shift+F8)" disabled={!stopped} onClick={() => debugClient.command('stepOut')}><ArrowUpFromLine className="w-4 h-4" /></Btn>
            <Btn title="Run to Cursor (Alt+F9)" disabled={!stopped || !activeTab}
              onClick={() => {
                const ed = (window as any).__jetide_active_editor;
                const p = ed?.getPosition?.();
                if (activeTab && p) debugClient.runToCursor(activeTab.path, p.lineNumber);
              }}>
              <span className="text-[11px] font-bold">⇥</span>
            </Btn>
            <Btn title="Restart" onClick={() => debugClient.restart()}><RotateCcw className="w-4 h-4" /></Btn>
            <Btn title="Thread dump + deadlock check (Java)" onClick={() => (debugClient as any).command('threadDump')}><span className="text-[10px] font-bold">TD</span></Btn>
            <Btn title="Heap histogram (Java)" onClick={() => (debugClient as any).command('heapHistogram')}><span className="text-[10px] font-bold">HP</span></Btn>
            <Btn title="Stop (Ctrl+F2)" color="text-jb-red" onClick={() => debugClient.command('stop')}><Square className="w-4 h-4" /></Btn>
          </>
        )}
      </div>

      <div className="w-56 border-r border-jb-border overflow-y-auto shrink-0">
        <div className="px-2 py-1 text-[10.5px] uppercase font-semibold text-jb-textDim border-b border-jb-border/60">
          Frames {d.status === 'starting' ? '- starting...' : d.status === 'running' ? '- running' : d.reason ? `- ${d.reason}` : ''}
        </div>
        {d.threads.length > 1 && (
          <select
            value={d.activeThread ?? ''}
            onChange={(e) => debugClient.selectThread(Number(e.target.value))}
            className="w-full bg-jb-bg border-b border-jb-border/60 px-2 py-1 text-[11.5px] text-white outline-none"
            title="Switch thread"
          >
            {d.threads.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
        {d.frames.map((f) => (
          <div key={f.id}
            onClick={() => {
              debugClient.selectFrame(f.id);
              if (f.path) {
                void openFile(f.path, f.path.split(/[\\/]/).pop() || f.path).then(() =>
                  window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { line: f.line, column: f.column } })));
              }
            }}
            className={`px-2 py-1 cursor-pointer truncate ${f.id === d.activeFrame ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'}`}
            title={f.path}>
            {f.name} <span className="text-jb-textDim">{f.path?.split(/[\\/]/).pop()}:{f.line}</span>
          </div>
        ))}
        {!d.frames.length && <div className="p-3 text-jb-textDim">{live ? 'Waiting for a breakpoint...' : 'Click the gutter (or Ctrl+F8) to set breakpoints, then Shift+F9.'}</div>}
        {d.exceptionAvailable && d.exceptionAvailable.length > 0 && (
          <div className="mt-2 border-t border-jb-border/60 pt-1">
            <div className="px-2 py-1 text-[10.5px] uppercase font-semibold text-jb-textDim">Exceptions</div>
            {d.exceptionAvailable.map((ex) => {
              const active = d.exceptionFilters.includes(ex.filter);
              return (
                <label key={ex.filter} className="flex items-center gap-2 px-2 py-1 hover:bg-jb-hover cursor-pointer text-[11.5px]">
                  <input
                    type="checkbox"
                    checked={active}
                    onChange={() => debugClient.toggleExceptionFilter(ex.filter)}
                    className="accent-jb-blue"
                  />
                  <span className="truncate" title={ex.label}>{ex.label}</span>
                </label>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex-1 min-w-0 border-r border-jb-border overflow-y-auto flex flex-col">
        {/* Watches Section */}
        <div className="border-b border-jb-border/60">
          <div className="px-2 py-1 text-[10.5px] uppercase font-semibold text-jb-textDim flex items-center justify-between">
            <span>Watches</span>
            <button
              onClick={() => setAddingWatch(true)}
              className="p-0.5 rounded hover:bg-jb-hover hover:text-white transition-colors"
              title="Add Watch Expression"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {addingWatch && (
            <div className="p-1 border-b border-jb-border/40">
              <input
                autoFocus
                value={newWatch}
                onChange={(e) => setNewWatch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newWatch.trim()) {
                    debugClient.addWatch(newWatch.trim());
                    setNewWatch('');
                    setAddingWatch(false);
                  } else if (e.key === 'Escape') {
                    setAddingWatch(false);
                    setNewWatch('');
                  }
                }}
                onBlur={() => {
                  if (newWatch.trim()) debugClient.addWatch(newWatch.trim());
                  setNewWatch('');
                  setAddingWatch(false);
                }}
                placeholder="Watch expression (Enter to add)..."
                className="w-full bg-jb-panel border border-jb-blue rounded px-2 py-0.5 text-[11.5px] font-mono text-white outline-none"
              />
            </div>
          )}
          <div className="py-0.5">
            {d.watches?.map((w) => (
              <WatchRow
                key={w}
                expr={w}
                stopped={stopped}
                activeFrame={d.activeFrame}
                stopToken={d.frames}
                onRemove={() => debugClient.removeWatch(w)}
              />
            ))}
            {(!d.watches || d.watches.length === 0) && !addingWatch && (
              <div className="px-2 py-1 text-[11px] text-jb-textDim/60 italic">No watch expressions</div>
            )}
          </div>
        </div>

        {/* Variables Section */}
        <div className="flex-1 overflow-y-auto">
          <div className="px-2 py-1 text-[10.5px] uppercase font-semibold text-jb-textDim border-b border-jb-border/60">Variables</div>
          {d.scopes.map((s) => (
            <div key={s.ref}>
              <div className="px-2 py-0.5 text-jb-textMuted font-semibold">{s.name}</div>
              {d.vars[s.ref]?.map((v, i) => <VarRow key={v.name + i} v={v} depth={0} vars={d.vars} parentRef={s.ref} />)}
              {!d.vars[s.ref] && <button className="px-3 text-jb-blue hover:underline" onClick={() => debugClient.variables(s.ref)}>load</button>}
            </div>
          ))}
        </div>
      </div>

      <div className="w-[38%] flex flex-col shrink-0 select-text">
        <div className="px-2 py-1 text-[10.5px] uppercase font-semibold text-jb-textDim border-b border-jb-border/60">Console</div>
        <div ref={outRef} className="flex-1 overflow-y-auto px-2 py-1 font-mono text-[12px] whitespace-pre-wrap">
          {d.output.map((o, i) => <span key={i} className={o.category === 'stderr' ? 'text-jb-red' : 'text-jb-text'}>{o.text}</span>)}
          {d.repl.map((r, i) => (
            <div key={i}><span className="text-jb-textDim">&gt; {r.expr}</span><br /><span className={r.error ? 'text-jb-red' : 'text-jb-green'}>{r.error ?? r.result ?? '...'}</span></div>
          ))}
        </div>
        {live && (
          <input
            placeholder="Program input - Enter to send to the running program"
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              const v = e.currentTarget.value;
              e.currentTarget.value = '';
              debugStore.set((p) => ({ ...p, output: [...p.output, { category: 'stdout', text: v + '\n' }] }));   // no TTY echo
              debugClient.sendInput(v + '\n');
            }}
            className="bg-transparent border-t border-jb-border px-2 py-1 outline-none text-white font-mono text-[12px] placeholder:text-jb-textDim/60"
          />
        )}
        <input
          value={expr}
          disabled={!stopped}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && expr.trim()) { debugClient.evaluate(expr.trim()); setExpr(''); } }}
          placeholder={stopped ? 'Evaluate expression - Enter' : 'Evaluate (available while stopped)'}
          className="bg-transparent border-t border-jb-border px-2 py-1 outline-none text-white font-mono text-[12px] placeholder:text-jb-textDim/60"
        />
      </div>
    </div>
  );
};