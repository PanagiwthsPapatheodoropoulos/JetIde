import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, XCircle, MinusCircle, Play, FlaskConical } from 'lucide-react';
import { useIDE } from '../../context/IDEContext';
import { postJson } from '../../utils/api';

interface TestResult { id: string; suite: string; name: string; status: 'passed' | 'failed' | 'skipped'; time: number; message: string }
interface RunData { results: TestResult[]; output: string; duration: number; ok: boolean }

export const TestRunnerView: React.FC = () => {
  const { workspacePath, flushAutoSaves } = useIDE();
  const [fws, setFws] = useState<Array<{ id: string; label: string }>>([]);
  const [fw, setFw] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<RunData | null>(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [view, setView] = useState<'tests' | 'output'>('tests');
  const [onlyFailed, setOnlyFailed] = useState(false);

  useEffect(() => {
    if (!workspacePath) return;
    let alive = true;
    fetch(`/api/dev/test/discover?path=${encodeURIComponent(workspacePath)}`).then((r) => r.json()).then((d) => {
      if (!alive || !d.success) return;
      setFws(d.frameworks); setFw((cur) => (d.frameworks.some((f: any) => f.id === cur) ? cur : d.frameworks[0]?.id || ''));
    }).catch(() => {});
    return () => { alive = false; };
  }, [workspacePath]);

  const [targetLabel, setTargetLabel] = useState('');
  const [liveOutput, setLiveOutput] = useState('');
  const [latestLine, setLatestLine] = useState('');
  const [liveElapsed, setLiveElapsed] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const outputPreRef = useRef<HTMLPreElement>(null);
  const liveRightPreRef = useRef<HTMLPreElement>(null);
  useEffect(() => () => abortRef.current?.abort(), []);

  // Auto-scroll output tab and live right pane as new logs arrive
  useEffect(() => {
    if (view === 'output' && outputPreRef.current) {
      outputPreRef.current.scrollTop = outputPreRef.current.scrollHeight;
    }
    if (liveRightPreRef.current && busy) {
      liveRightPreRef.current.scrollTop = liveRightPreRef.current.scrollHeight;
    }
  }, [liveOutput, run?.output, view, busy]);

  /** Stream test execution with real-time output chunks and progressive results */
  const stream = async (body: object) => {
    const ctl = new AbortController();
    abortRef.current = ctl;
    const t0 = Date.now();
    let queue: TestResult[] = [];
    let timer: any = null;
    const interval = setInterval(() => {
      setLiveElapsed((Date.now() - t0) / 1000);
    }, 150);

    const flush = () => {
      timer = null;
      if (!queue.length) return;
      const batch = queue;
      queue = [];
      setRun((p) => ({
        results: [...(p?.results ?? []), ...batch],
        output: p?.output ?? '',
        duration: (Date.now() - t0) / 1000,
        ok: true,
      }));
    };

    setRun({ results: [], output: '', duration: 0, ok: true });
    setLiveOutput('');
    setLatestLine('');

    try {
      const res = await fetch('/api/dev/test/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });

      if (!res.ok || !res.body) {
        let msg = `HTTP ${res.status}`;
        try { msg = (await res.json()).error || msg; } catch {}
        throw new Error(msg);
      }

      let finished = false;
      const handle = (line: string) => {
        if (!line.trim()) return;
        let ev: any;
        try { ev = JSON.parse(line); } catch { return; }

        if (ev.type === 'output' && typeof ev.text === 'string') {
          const text = ev.text.replace(/\r/g, '');
          setLiveOutput((p) => (p + text).slice(-600_000));
          const lines = text.trim().split('\n').map((l: string) => l.trim()).filter(Boolean);
          if (lines.length > 0) {
            setLatestLine(lines[lines.length - 1]);
          }
        } else if (ev.type === 'result') {
          queue.push(ev.result);
          if (!timer) timer = setTimeout(flush, 100);
        } else if (ev.type === 'done') {
          finished = true;
          clearTimeout(timer);
          timer = null;
          queue = [];
          setRun({
            results: ev.results,
            output: ev.output || liveOutput,
            duration: ev.duration,
            ok: ev.ok,
          });
          const firstFailed = ev.results?.find((t: any) => t.status === 'failed');
          if (firstFailed) setSel(firstFailed.id);
        }
      };

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split('\n');
        buf = parts.pop() ?? '';
        parts.forEach(handle);
      }
      if (buf) handle(buf);
      if (!finished) setErr('The test run ended before reporting a summary.');
    } finally {
      clearInterval(interval);
      flush();
      clearTimeout(timer);
      if (abortRef.current === ctl) abortRef.current = null;
    }
  };

  const start = async (o?: { target?: string; framework?: string; root?: string; filter?: string }) => {
    const f = o?.framework || fw;
    if (!f || busy) return;
    if (o?.framework) {
      setFw(o.framework);
      setFws((p) => (p.some((x) => x.id === o.framework) ? p : [...p, { id: o.framework!, label: o.framework! }]));
    }
    setTargetLabel(o?.target ? `${o.target.split(/[\\/]/).pop() || ''}${o.filter ? ` › ${o.filter.replace(/^\^|\$$|^\*/g, '')}` : ''}` : '');
    setBusy(true);
    setErr('');
    setRun(null);
    setSel(null);
    setLiveOutput('');
    setLatestLine('');
    setLiveElapsed(0);

    try {
      await flushAutoSaves();
      const body = { framework: f, dir: o?.root || workspacePath, filter: o?.filter ?? (o?.target ? '' : filter), target: o?.target };
      try {
        await stream(body);
      } catch (streamErr: any) {
        if (streamErr?.name !== 'AbortError') {
          // Fallback to buffered run if stream failed to establish
          try {
            setRun(await postJson<RunData>('/api/dev/test/run', body));
          } catch (e: any) {
            if (e?.name !== 'AbortError') setErr(e.message);
          }
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const startRef = useRef(start);
  startRef.current = start;                       // the listener below is registered once: it must call the latest `start`

  // "Run Tests in …" from the project tree context menu
  useEffect(() => {
    const go = () => {
      const p = (window as any).__jetide_pending_tests;
      if (!p) return;
      (window as any).__jetide_pending_tests = null;
      void startRef.current(p);
    };
    go();
    window.addEventListener('jetide:run-tests-now', go);
    return () => window.removeEventListener('jetide:run-tests-now', go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const counts = useMemo(() => {
    const c = { passed: 0, failed: 0, skipped: 0 };
    for (const t of run?.results ?? []) c[t.status]++;
    return c;
  }, [run]);
  const groups = useMemo(() => {
    const m = new Map<string, TestResult[]>();
    for (const t of run?.results ?? []) if (!onlyFailed || t.status === 'failed') (m.get(t.suite) ?? m.set(t.suite, []).get(t.suite)!).push(t);
    return [...m];
  }, [run, onlyFailed]);
  const selected = run?.results.find((t) => t.id === sel);
  const Icon = ({ s }: { s: TestResult['status'] }) => s === 'passed' ? <CheckCircle2 className="w-3.5 h-3.5 text-jb-green shrink-0" /> : s === 'failed' ? <XCircle className="w-3.5 h-3.5 text-jb-red shrink-0" /> : <MinusCircle className="w-3.5 h-3.5 text-jb-textDim shrink-0" />;

  return (
    <div className="flex flex-col h-full w-full bg-jb-bg text-[12.5px] select-none font-sans">
      <div className="h-8 px-2 flex items-center gap-2 border-b border-jb-border bg-jb-sidebar shrink-0">
        <FlaskConical className="w-3.5 h-3.5 text-jb-textMuted" />
        <select value={fw} onChange={(e) => setFw(e.target.value)} className="bg-jb-bg border border-jb-border rounded px-1.5 py-0.5 text-white text-[12px]">
          {fws.length === 0 && <option value="">No test framework detected</option>}
          {fws.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
        </select>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && start()} placeholder="Filter (-k / -t / -run / --tests)" className="bg-jb-bg border border-jb-border rounded px-2 py-0.5 w-56 text-white text-[12px] outline-none focus:border-jb-blue" />
        <button disabled={!fw || busy} onClick={() => start()} className="flex items-center gap-1 px-2.5 py-0.5 rounded bg-jb-blue text-white disabled:opacity-40"><Play className="w-3 h-3 fill-white" />{busy ? 'Running…' : 'Run all'}</button>
        {busy && abortRef.current && <button onClick={() => abortRef.current?.abort()} className="px-2 py-0.5 rounded border border-jb-red/60 text-jb-red hover:bg-jb-red/10">Stop</button>}
        {busy && (
          <div className="flex items-center gap-1.5 min-w-0 max-w-sm overflow-hidden">
            <span className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-jb-blue/20 text-jb-blue border border-jb-blue/30 text-[11px] font-mono shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-jb-blue animate-ping" />
              Running ({liveElapsed.toFixed(1)}s)
            </span>
            {latestLine && (
              <span className="font-mono text-[11px] text-jb-textDim truncate" title={latestLine}>
                › {latestLine}
              </span>
            )}
          </div>
        )}
        {targetLabel && <span className="px-1.5 py-0.5 rounded bg-jb-green/15 text-jb-green text-[11px] truncate max-w-[180px]" title={targetLabel}>▶ {targetLabel}</span>}
        {run && !busy && (
          <>
            <span className="text-jb-green">{counts.passed} passed</span>
            <span className={counts.failed ? 'text-jb-red' : 'text-jb-textDim'}>{counts.failed} failed</span>
            <span className="text-jb-textDim">{counts.skipped} skipped · {run.duration.toFixed(1)}s</span>
            <label className="flex items-center gap-1 text-jb-textMuted cursor-pointer ml-2"><input type="checkbox" className="accent-jb-blue" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} />failures only</label>
          </>
        )}
        <div className="ml-auto flex gap-1">
          {(['tests', 'output'] as const).map((v) => <button key={v} onClick={() => setView(v)} className={`px-2 py-0.5 rounded ${view === v ? 'bg-jb-active text-white' : 'text-jb-textMuted hover:text-white'}`}>{v}{v === 'output' && busy ? ' (live)' : ''}</button>)}
        </div>
      </div>
      {err && <div className="px-3 py-2 text-jb-red whitespace-pre-wrap">{err}</div>}
      {view === 'output' ? (
        <pre
          ref={outputPreRef}
          className="flex-1 overflow-auto p-3 font-mono text-[12px] text-jb-text whitespace-pre-wrap select-text bg-jb-bg"
        >
          {liveOutput || run?.output || (busy ? 'Starting tests…' : 'Nothing run yet.')}
        </pre>
      ) : (
        <div className="flex flex-1 min-h-0">
          <div className="w-1/2 overflow-y-auto border-r border-jb-border">
            {busy && (run?.results?.length ?? 0) === 0 && (
              <div className="p-4 flex flex-col gap-2.5">
                <div className="flex items-center gap-2 text-jb-blue font-medium">
                  <span className="w-2 h-2 rounded-full bg-jb-blue animate-pulse" />
                  <span>Running {fw} tests… ({liveElapsed.toFixed(1)}s)</span>
                </div>
                {latestLine && (
                  <div className="p-2.5 rounded bg-jb-sidebar border border-jb-border font-mono text-[11px] text-jb-textDim truncate">
                    {latestLine}
                  </div>
                )}
                <div>
                  <button
                    onClick={() => setView('output')}
                    className="px-2.5 py-1 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover text-jb-text hover:text-white text-[11px] transition-colors"
                  >
                    View terminal logs →
                  </button>
                </div>
              </div>
            )}
            {!run && !busy && !err && <div className="p-4 text-jb-textDim">Pick a framework and press Run. Results are parsed from the framework's own report (JUnit XML / JSON), not from console scraping.</div>}
            {run && !busy && run.results.length === 0 && <div className="p-4 text-jb-textDim">No test results were produced. Open the "output" tab for details.</div>}
            {groups.map(([suite, list]) => (
              <div key={suite}>
                <div className="px-2 py-1 bg-jb-sidebar text-jb-textMuted text-[11.5px] truncate sticky top-0">{suite} <span className="text-jb-textDim">({list.length})</span></div>
                {list.map((t) => (
                  <div key={t.id} onClick={() => setSel(t.id)} className={`flex items-center gap-2 px-3 py-[3px] cursor-pointer ${sel === t.id ? 'bg-jb-active text-white' : 'hover:bg-jb-hover'}`}>
                    <Icon s={t.status} /><span className="truncate flex-1">{t.name}</span>{t.time > 0 && <span className="text-[10.5px] text-jb-textDim">{t.time.toFixed(2)}s</span>}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="w-1/2 flex flex-col h-full overflow-hidden bg-jb-bg">
            {busy && !selected && (
              <div className="h-6 px-3 bg-jb-sidebar border-b border-jb-border/70 flex items-center justify-between text-[11px] text-jb-textDim shrink-0 font-medium">
                <span className="flex items-center gap-1.5 text-jb-blue">
                  <span className="w-1.5 h-1.5 rounded-full bg-jb-blue animate-pulse" />
                  Live Console Output
                </span>
                <span>{liveElapsed.toFixed(1)}s elapsed</span>
              </div>
            )}
            <pre
              ref={liveRightPreRef}
              className="flex-1 overflow-auto p-3 font-mono text-[11.5px] leading-5 whitespace-pre-wrap select-text text-jb-text"
            >
              {selected
                ? (selected.message || (selected.status === 'passed' ? '✓ Passed.' : 'No failure message recorded.'))
                : busy
                ? (liveOutput ? liveOutput.slice(-120_000) : 'Initializing test runner process…')
                : 'Select a test on the left to view its details and failure output.'}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
};