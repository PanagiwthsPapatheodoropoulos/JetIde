import React, { useEffect, useMemo, useState } from 'react';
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
  const start = async (o?: { target?: string; framework?: string; root?: string; filter?: string }) => {
    const f = o?.framework || fw;
    if (!f || busy) return;
    if (o?.framework) {
      setFw(o.framework);
      setFws((p) => (p.some((x) => x.id === o.framework) ? p : [...p, { id: o.framework!, label: o.framework! }]));
    }
    setTargetLabel(o?.target ? `${o.target.split(/[\\/]/).pop() || ''}${o.filter ? ` › ${o.filter.replace(/^\^|\$$|^\*/g, '')}` : ''}` : '');
    setBusy(true); setErr(''); setRun(null); setSel(null); setView('tests');
    try {
      await flushAutoSaves();
      setRun(await postJson<RunData>('/api/dev/test/run', { framework: f, dir: o?.root || workspacePath, filter: o?.filter ?? (o?.target ? '' : filter), target: o?.target }));
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };

  // "Run Tests in …" from the project tree context menu
  useEffect(() => {
    const go = () => {
      const p = (window as any).__jetide_pending_tests;
      if (!p) return;
      (window as any).__jetide_pending_tests = null;
      void start(p);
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
        {targetLabel && <span className="px-1.5 py-0.5 rounded bg-jb-green/15 text-jb-green text-[11px] truncate max-w-[180px]" title={targetLabel}>▶ {targetLabel}</span>}
        {run && (
          <>
            <span className="text-jb-green">{counts.passed} passed</span>
            <span className={counts.failed ? 'text-jb-red' : 'text-jb-textDim'}>{counts.failed} failed</span>
            <span className="text-jb-textDim">{counts.skipped} skipped · {run.duration.toFixed(1)}s</span>
            <label className="flex items-center gap-1 text-jb-textMuted cursor-pointer ml-2"><input type="checkbox" className="accent-jb-blue" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} />failures only</label>
          </>
        )}
        <div className="ml-auto flex gap-1">
          {(['tests', 'output'] as const).map((v) => <button key={v} onClick={() => setView(v)} className={`px-2 py-0.5 rounded ${view === v ? 'bg-jb-active text-white' : 'text-jb-textMuted hover:text-white'}`}>{v}</button>)}
        </div>
      </div>
      {err && <div className="px-3 py-2 text-jb-red whitespace-pre-wrap">{err}</div>}
      {view === 'output' ? (
        <pre className="flex-1 overflow-auto p-3 font-mono text-[12px] text-jb-text whitespace-pre-wrap select-text">{run?.output || (busy ? 'Running…' : 'Nothing run yet.')}</pre>
      ) : (
        <div className="flex flex-1 min-h-0">
          <div className="w-1/2 overflow-y-auto border-r border-jb-border">
            {!run && !busy && !err && <div className="p-4 text-jb-textDim">Pick a framework and press Run. Results are parsed from the framework's own report (JUnit XML / JSON), not from console scraping.</div>}
            {run && run.results.length === 0 && <div className="p-4 text-jb-textDim">No test results were produced. Open the "output" tab for details.</div>}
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
          <pre className="w-1/2 overflow-auto p-3 font-mono text-[12px] whitespace-pre-wrap select-text text-jb-text">
            {selected ? (selected.message || (selected.status === 'passed' ? 'Passed.' : 'No message.')) : 'Select a test to see its failure message.'}
          </pre>
        </div>
      )}
    </div>
  );
};