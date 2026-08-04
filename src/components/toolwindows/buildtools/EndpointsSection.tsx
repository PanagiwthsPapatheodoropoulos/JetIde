import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Play, RefreshCw, Search } from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import {
  BaseTarget, Endpoint, RequestDraft, TestResult,
  endpointKey, getJson, loadJson, resolveRequest, saveJson, sendRequest,
} from '../../../utils/endpointClient';
import { INPUT } from './endpoints/EndpointPanel';
import { EndpointRow } from './endpoints/EndpointRow';

const MAX_ROWS = 400;
const MAX_RESULTS = 300;
const MAX_DRAFTS = 300;
const FALLBACK_BASE = 'http://localhost:8080';

// ---------------------------------------------------------------------------------------------------------------------
// Section
// ---------------------------------------------------------------------------------------------------------------------
export const EndpointsSection: React.FC = () => {
  const { workspacePath, openFile } = useIDE();
  const ws = workspacePath || '';
  const K = { drafts: `jetide.http.drafts:${ws}`, base: `jetide.http.base:${ws}`, headers: `jetide.http.headers:${ws}` };

  const [endpoints, setEndpoints] = useState<Endpoint[]>([]);
  const [targets, setTargets] = useState<BaseTarget[]>([]);
  const [spec, setSpec] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState('');
  const [base, setBase] = useState<string>(() => loadJson(K.base, ''));
  const [globalHeaders, setGlobalHeaders] = useState<string>(() => loadJson(K.headers, ''));
  const [showHeaders, setShowHeaders] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, RequestDraft>>(() => loadJson(K.drafts, {}));
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const [batchNote, setBatchNote] = useState('');

  // "Auto" (empty) = the first port that is really listening, else the first configured one.
  const effectiveBase = base.trim() || targets.find((t) => t.listening)?.url || targets[0]?.url || FALLBACK_BASE;
  const baseListening = targets.find((t) => t.url === effectiveBase)?.listening;

  const baseRaw = useRef(base);
  baseRaw.current = base;
  const live = useRef({ base: effectiveBase, headers: globalHeaders, drafts });
  live.current = { base: effectiveBase, headers: globalHeaders, drafts };
  const seqs = useRef<Record<string, number>>({});
  const aborts = useRef<Record<string, AbortController>>({});
  const loadSeq = useRef(0);

  // ---- loading -----------------------------------------------------------------------------------------------------
  const enrich = useCallback(async (baseUrl: string, seq: number) => {
    const d = await getJson(`/api/dev/endpoints?path=${encodeURIComponent(ws)}&base=${encodeURIComponent(baseUrl)}`);
    if (seq !== loadSeq.current || !d?.success) return;
    setEndpoints(d.endpoints ?? []);
    setSpec(d.openapi ?? null);
  }, [ws]);

  const load = useCallback(async () => {
    if (!ws) return;
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const q = encodeURIComponent(ws);
      const [t, e] = await Promise.all([getJson(`/api/dev/endpoints/targets?path=${q}`), getJson(`/api/dev/endpoints?path=${q}`)]);
      if (seq !== loadSeq.current) return;
      const list: BaseTarget[] = t?.success ? t.targets ?? [] : [];
      setTargets(list);
      setEndpoints(e?.success ? e.endpoints ?? [] : []);
      setSpec(null);
      const b = baseRaw.current.trim() || list.find((x) => x.listening)?.url;
      if (b) await enrich(b, seq);                                   // second phase: runtime OpenAPI enrichment never blocks the list
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [ws, enrich]);

  useEffect(() => {
    void load();
    let t: ReturnType<typeof setTimeout>;
    const soon = () => { clearTimeout(t); t = setTimeout(() => void load(), 1500); };
    window.addEventListener('jetide:backend-up', soon);
    window.addEventListener('jetide:build-reloaded', soon);
    window.addEventListener('jetide:fs-change', soon);
    return () => {
      clearTimeout(t);
      window.removeEventListener('jetide:backend-up', soon);
      window.removeEventListener('jetide:build-reloaded', soon);
      window.removeEventListener('jetide:fs-change', soon);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws]);

  // user typed / picked another base: persist it and refresh the runtime spec for that server
  const firstBase = useRef(true);
  useEffect(() => {
    if (firstBase.current) { firstBase.current = false; return; }
    saveJson(K.base, base);
    const t = setTimeout(() => void enrich(live.current.base, ++loadSeq.current), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  useEffect(() => { saveJson(K.headers, globalHeaders); }, [globalHeaders]);       // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setTimeout(() => {
      const keys = Object.keys(drafts);
      saveJson(K.drafts, keys.length > MAX_DRAFTS ? Object.fromEntries(keys.slice(-MAX_DRAFTS).map((k) => [k, drafts[k]])) : drafts);
    }, 400);
    return () => clearTimeout(t);
  }, [drafts]);                                                                    // eslint-disable-line react-hooks/exhaustive-deps

  // ---- actions (stable identities so memoised rows do not re-render) ---------------------------------------------------
  const run = useCallback(async (ep: Endpoint): Promise<TestResult | null> => {
    const key = endpointKey(ep);
    const req = resolveRequest(ep, live.current.drafts[key], live.current.base, live.current.headers);
    aborts.current[key]?.abort();
    const ctrl = new AbortController();
    aborts.current[key] = ctrl;
    const seq = (seqs.current[key] = (seqs.current[key] ?? 0) + 1);       // a slow answer must never overwrite a newer one
    setBusy((b) => ({ ...b, [key]: true }));
    try {
      const result = await sendRequest(req, ctrl.signal);
      if (seqs.current[key] !== seq) return null;
      setResults((r) => {
        const n = { ...r, [key]: result };
        const ks = Object.keys(n);
        for (const old of ks.slice(0, Math.max(0, ks.length - MAX_RESULTS))) delete n[old];
        return n;
      });
      return result;
    } catch {
      return null;                                                         // aborted by a newer send
    } finally {
      if (seqs.current[key] === seq) setBusy((b) => { const { [key]: _drop, ...rest } = b; return rest; });
    }
  }, []);

  const onToggle = useCallback((k: string) => setExpanded((e) => ({ ...e, [k]: !e[k] })), []);
  const onDraft = useCallback((k: string, patch: RequestDraft | null) => setDrafts((d) => {
    if (patch === null) { const { [k]: _drop, ...rest } = d; return rest; }
    return { ...d, [k]: { ...d[k], ...patch } };
  }), []);
  const onOpen = useCallback((e: Endpoint) => {
    void openFile(e.file, e.file.split(/[\\/]/).pop() || e.file).then(() =>
      setTimeout(() => window.dispatchEvent(new CustomEvent('jetide:reveal-line', { detail: { filePath: e.file, line: e.line, column: 1 } })), 80));
  }, [openFile]);

  // ---- derived -----------------------------------------------------------------------------------------------------
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? endpoints.filter((e) => `${e.method} ${e.path} ${e.handler} ${e.framework} ${e.summary ?? ''}`.toLowerCase().includes(q)) : endpoints;
  }, [endpoints, filter]);
  const visible = shown.slice(0, MAX_ROWS);
  const groups = useMemo(() => {
    const m = new Map<string, Endpoint[]>();
    for (const e of visible) (m.get(e.framework) ?? m.set(e.framework, []).get(e.framework)!).push(e);
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [visible]);

  const runAllGet = async () => {
    const list = shown.filter((e) => e.method === 'GET').slice(0, 100);
    if (!list.length || batch) return;
    setBatchNote('');
    setBatch({ done: 0, total: list.length });
    let i = 0, done = 0, ok = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (i < list.length) {
        const r = await run(list[i++]);
        if (r && !r.error && r.status < 400) ok++;
        setBatch({ done: ++done, total: list.length });
      }
    }));
    setBatch(null);
    setBatchNote(`${ok}/${list.length} GET OK`);
  };

  if (!ws) return null;

  return (
    <div className="border-t border-jb-border">
      <div className="flex items-center gap-1.5 px-3 pt-3 pb-1">
        <span className="flex-1 text-[10.5px] font-semibold uppercase tracking-wider text-jb-textDim">
          Endpoints ({endpoints.length}){spec ? <span className="normal-case tracking-normal font-normal" title={`Runtime spec found at ${spec}`}> · live</span> : null}
        </span>
        {batchNote && !batch && <span className="text-[10.5px] text-jb-textDim">{batchNote}</span>}
        <button onClick={() => void runAllGet()} disabled={!!batch || !shown.some((e) => e.method === 'GET')}
          title="Send every listed GET endpoint (max 100) as a smoke test"
          className="text-[10.5px] text-jb-textDim hover:text-jb-text disabled:opacity-40 flex items-center gap-1">
          {batch ? <><Loader2 className="w-3 h-3 animate-spin" /> {batch.done}/{batch.total}</> : <><Play className="w-3 h-3 fill-current" /> All GET</>}
        </button>
        <button onClick={() => setShowHeaders((s) => !s)} title="Default headers sent with every request (e.g. Authorization)"
          className={`text-[10.5px] ${globalHeaders.trim() ? 'text-jb-blue' : 'text-jb-textDim'} hover:text-jb-text`}>Headers</button>
        <button onClick={() => void load()} title="Rescan" className="p-1 text-jb-textDim hover:text-white rounded">
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      <div className="px-2 pb-1 flex items-center gap-1.5">
        <span title={baseListening === undefined ? 'Not detected' : baseListening ? 'Something is listening on this port' : 'Nothing is listening on this port'}
          className={`w-2 h-2 rounded-full shrink-0 ${baseListening ? 'bg-jb-green' : 'bg-jb-textDim/50'}`} />
        <input list="jetide-http-bases" value={base} onChange={(e) => setBase(e.target.value)} spellCheck={false}
          placeholder={`Auto: ${effectiveBase}`} className={`${INPUT} flex-1`} aria-label="Base URL" />
        <datalist id="jetide-http-bases">
          {targets.map((t) => <option key={t.url} value={t.url}>{`${t.listening ? '● ' : '○ '}${t.source}`}</option>)}
        </datalist>
      </div>

      {showHeaders && (
        <textarea value={globalHeaders} onChange={(e) => setGlobalHeaders(e.target.value)} rows={3} spellCheck={false}
          placeholder={'Authorization: Bearer <token>\nX-Tenant: dev'} className={`${INPUT} mx-2 mb-1 w-[calc(100%-16px)] resize-y`} />
      )}

      <div className="px-2 pb-1 relative">
        <Search className="w-3 h-3 absolute left-3.5 top-1.5 text-jb-textDim pointer-events-none" />
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter endpoints" className={`${INPUT} w-full pl-6 font-sans`} />
      </div>

      {!loading && !endpoints.length && (
        <div className="px-3 py-2 text-[12px] text-jb-textDim">
          No endpoints found. Spring, Express, NestJS, Next.js, SvelteKit, Nuxt, Astro, Remix, ASP.NET, Go, Rust, C++, Python, Laravel, Rails, Ktor and JAX-RS are scanned from source;
          start the app to also pick up its OpenAPI spec.
        </div>
      )}

      {groups.map(([framework, list]) => (
        <div key={framework}>
          <button onClick={() => setCollapsed((c) => ({ ...c, [framework]: !c[framework] }))}
            className="w-full flex items-center gap-1 px-2 py-[3px] text-[11px] font-medium text-jb-textMuted hover:bg-jb-hover">
            {collapsed[framework] ? <ChevronRight className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            <span>{framework}</span><span className="text-jb-textDim">({list.length})</span>
          </button>
          {!collapsed[framework] && list.map((ep) => {
            const k = endpointKey(ep);
            const open = !!expanded[k];
            return (
              <EndpointRow key={`${k}:${ep.line}`} ep={ep} k={k} draft={drafts[k]} result={results[k]} busy={!!busy[k]} expanded={open}
                base={open ? effectiveBase : ''} globalHeaders={open ? globalHeaders : ''}
                onRun={run} onToggle={onToggle} onOpen={onOpen} onDraft={onDraft} />
            );
          })}
        </div>
      ))}
      {shown.length > MAX_ROWS && <div className="px-3 py-1 text-[11px] text-jb-textDim">Showing {MAX_ROWS} of {shown.length}. Use the filter to narrow the list.</div>}
    </div>
  );
};
