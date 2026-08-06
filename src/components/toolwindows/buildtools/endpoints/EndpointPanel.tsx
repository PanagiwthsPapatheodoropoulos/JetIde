import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Loader2, Play } from 'lucide-react';
import {
  Endpoint, EndpointParam, NO_BODY, RequestDraft, TestResult,
  buildQueryFromDraft, defaultFor, fmtMs, fmtSize, pathVars, prettyBody, resolveRequest, toCurl,
} from '../../../../utils/endpointClient';

export const METHOD_STYLE: Record<string, string> = {
  GET: 'text-jb-green', POST: 'text-jb-blue', PUT: 'text-jb-amber', PATCH: 'text-jb-amber', DELETE: 'text-jb-red',
};
export const SHORT: Record<string, string> = { DELETE: 'DEL', OPTIONS: 'OPT' };
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

export const tone = (r: TestResult) =>
  r.error || r.status === 0 || r.status >= 400 ? 'text-jb-red bg-jb-red/10' : r.status >= 300 ? 'text-jb-amber bg-jb-amber/10' : 'text-jb-green bg-jb-green/10';

export const INPUT = 'bg-jb-bg border border-jb-border rounded text-[11px] text-jb-text px-1.5 py-0.5 font-mono min-w-0';

const copy = (text: string) => { void navigator.clipboard?.writeText(text).catch(() => {}); };

// ---------------------------------------------------------------------------------------------------------------------
// Request / response panel under a row
// ---------------------------------------------------------------------------------------------------------------------
interface PanelProps {
  ep: Endpoint; k: string; draft?: RequestDraft; result?: TestResult; busy: boolean; base: string; globalHeaders: string;
  onRun: (ep: Endpoint) => void; onDraft: (k: string, patch: RequestDraft | null) => void;
}

export const EndpointPanel: React.FC<PanelProps> = ({ ep, k, draft, result, busy, base, globalHeaders, onRun, onDraft }) => {
  const [tab, setTab] = useState<'request' | 'response'>(result ? 'response' : 'request');
  const [rtab, setRtab] = useState<'body' | 'headers'>('body');
  const [rawQueryMode, setRawQueryMode] = useState<boolean>(() => draft?.query !== undefined);
  useEffect(() => { if (result) { setTab('response'); setRtab('body'); } }, [result?.at]);

  const vars = useMemo(() => pathVars(ep.path), [ep.path]);
  const pathParamMap = useMemo(() => {
    const map = new Map<string, EndpointParam>();
    for (const p of ep.params ?? []) if (p.in === 'path') map.set(p.name, p);
    return map;
  }, [ep.params]);

  const queryParams = useMemo(() => ep.params?.filter((p) => p.in === 'query') ?? [], [ep.params]);
  const bodyParam = useMemo(() => ep.params?.find((p) => p.in === 'body'), [ep.params]);
  const hasCustomQuery = Boolean(draft?.customQueryParams && draft.customQueryParams.length > 0);

  const req = resolveRequest(ep, draft, base, globalHeaders);
  const set = (patch: Partial<RequestDraft>) => onDraft(k, { ...(draft ?? {}), ...patch });
  const pretty = useMemo(() => (result ? prettyBody(result.body, result.headers['content-type']) : ''), [result?.at]);
  const location = result && result.status >= 300 && result.status < 400 ? result.headers.location : '';

  const tabBtn = (id: 'request' | 'response', label: string) => (
    <button onClick={() => setTab(id)} className={`px-2 py-0.5 text-[11px] ${tab === id ? 'text-jb-text border-b border-jb-blue' : 'text-jb-textDim hover:text-jb-text'}`}>{label}</button>
  );

  return (
    <div className="mx-2 mb-2 border border-jb-border rounded text-[11px] bg-jb-panel" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center border-b border-jb-border px-1">
        {tabBtn('request', 'Request')}
        {tabBtn('response', result ? `Response ${result.error ? '' : result.status}` : 'Response')}
        <span className="flex-1" />
        {ep.summary && <span className="text-[10.5px] text-jb-textDim truncate max-w-[45%] mr-2" title={ep.summary}>{ep.summary}</span>}
        <button title="Copy as cURL" onClick={() => copy(toCurl(req))} className="p-1 text-jb-textDim hover:text-jb-text"><Copy className="w-3 h-3" /></button>
      </div>

      {tab === 'request' && (
        <div className="p-2 flex flex-col gap-2">
          {/* Method and Base URL */}
          <div className="flex gap-1">
            <select value={req.method} onChange={(e) => set({ method: e.target.value })} className={`${INPUT} shrink-0 font-sans`}>
              {METHODS.map((m) => <option key={m}>{m}</option>)}
            </select>
            <input value={draft?.base ?? ''} onChange={(e) => set({ base: e.target.value })} placeholder={base} spellCheck={false}
              className={`${INPUT} flex-1`} title="Base URL for this endpoint only (empty = use the global one)" />
          </div>

          {/* Path Variables */}
          {vars.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-[10px] uppercase font-semibold text-jb-textDim tracking-wider">Path Variables</span>
              {vars.map((v) => {
                const pInfo = pathParamMap.get(v);
                return (
                  <label key={v} className="flex items-center gap-1.5">
                    <div className="w-28 shrink-0 flex items-center gap-1 min-w-0" title={`${v}${pInfo?.type ? ` (${pInfo.type})` : ''}`}>
                      <span className="font-mono text-[11px] truncate text-jb-text font-medium">{v}</span>
                      <span className="text-jb-red text-[11px] font-bold" title="Required">*</span>
                      {pInfo?.type && (
                        <span className="text-[9px] px-1 py-0.2 bg-jb-border/50 text-jb-textDim rounded truncate max-w-[80px]" title={pInfo.type}>
                          {pInfo.type}
                        </span>
                      )}
                    </div>
                    <input
                      value={draft?.vars?.[v] ?? ''}
                      onChange={(e) => set({ vars: { ...draft?.vars, [v]: e.target.value } })}
                      placeholder={pInfo?.defaultValue ?? defaultFor(v)}
                      spellCheck={false}
                      className={`${INPUT} flex-1`}
                    />
                  </label>
                );
              })}
            </div>
          )}

          {/* Query Arguments ("Κουτάκια") */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase font-semibold text-jb-textDim tracking-wider">
                Query Arguments {queryParams.length > 0 && <span className="text-[10px] text-jb-textDim/70">({queryParams.length})</span>}
              </span>
              <div className="flex items-center gap-2">
                {queryParams.some((p) => p.defaultValue !== undefined) && !rawQueryMode && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = { ...(draft?.queryParams ?? {}) };
                      for (const p of queryParams) {
                        if (p.defaultValue !== undefined && next[p.name] === undefined) {
                          next[p.name] = p.defaultValue;
                        }
                      }
                      set({ queryParams: next });
                    }}
                    className="text-[10px] text-jb-textDim hover:text-jb-blue"
                    title="Fill detected default values"
                  >
                    Fill defaults
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (!rawQueryMode) {
                      set({ query: buildQueryFromDraft(draft, ep) });
                      setRawQueryMode(true);
                    } else {
                      const next = { ...(draft ?? {}) };
                      delete next.query;
                      onDraft(k, Object.keys(next).length ? next : null);
                      setRawQueryMode(false);
                    }
                  }}
                  className="text-[10px] text-jb-textDim hover:text-jb-text px-1 py-0.2 rounded hover:bg-jb-hover"
                  title={rawQueryMode ? 'Switch to parameter boxes' : 'Switch to raw query string'}
                >
                  {rawQueryMode ? 'Use boxes' : 'Raw query'}
                </button>
              </div>
            </div>

            {rawQueryMode ? (
              <div className="flex items-center gap-1.5">
                <span className="w-16 shrink-0 text-jb-textDim font-mono">query</span>
                <input
                  value={draft?.query ?? ''}
                  onChange={(e) => set({ query: e.target.value })}
                  placeholder="key=value&other=123"
                  spellCheck={false}
                  className={`${INPUT} flex-1`}
                />
              </div>
            ) : (
              <>
                {queryParams.length === 0 && !hasCustomQuery && (
                  <div className="flex items-center justify-between text-jb-textDim italic px-2 py-1 bg-jb-bg/40 rounded border border-dashed border-jb-border/60 text-[10.5px]">
                    <span>No query arguments expected</span>
                    <button
                      type="button"
                      onClick={() => set({ customQueryParams: [...(draft?.customQueryParams ?? []), { key: '', value: '' }] })}
                      className="not-italic text-jb-blue hover:underline"
                    >
                      + Add argument
                    </button>
                  </div>
                )}

                {queryParams.length > 0 && (
                  <div className="flex flex-col gap-1 pl-1 border-l-2 border-jb-border/50">
                    {queryParams.map((p) => {
                      const val = draft?.queryParams?.[p.name] ?? '';
                      const hasDef = p.defaultValue !== undefined;
                      return (
                        <div key={p.name} className="flex items-center gap-1.5">
                          <div className="w-28 shrink-0 flex items-center gap-1 min-w-0" title={p.description || `${p.name}${p.type ? ` (${p.type})` : ''}`}>
                            <span className="font-mono text-[11px] truncate text-jb-text font-medium">{p.name}</span>
                            {p.required && <span className="text-jb-red text-[11px] font-bold" title="Required">*</span>}
                            {p.type && (
                              <span className="text-[9px] px-1 py-0.2 bg-jb-border/50 text-jb-textDim rounded truncate max-w-[80px]" title={p.type}>
                                {p.type}
                              </span>
                            )}
                          </div>
                          <input
                            value={val}
                            onChange={(e) => {
                              const next = { ...(draft?.queryParams ?? {}) };
                              if (e.target.value === '') delete next[p.name];
                              else next[p.name] = e.target.value;
                              set({ queryParams: next });
                            }}
                            placeholder={hasDef ? `default: ${p.defaultValue}` : (p.required ? 'required' : 'optional')}
                            spellCheck={false}
                            className={`${INPUT} flex-1`}
                          />
                          {hasDef && val !== p.defaultValue && (
                            <button
                              type="button"
                              onClick={() => set({ queryParams: { ...(draft?.queryParams ?? {}), [p.name]: p.defaultValue! } })}
                              className="text-[10px] text-jb-textDim hover:text-jb-blue px-1 shrink-0"
                              title={`Set to default (${p.defaultValue})`}
                            >
                              default
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {hasCustomQuery && (
                  <div className="flex flex-col gap-1 pl-1">
                    {draft?.customQueryParams?.map((row, idx) => (
                      <div key={idx} className="flex items-center gap-1.5">
                        <input
                          value={row.key}
                          onChange={(e) => {
                            const custom = [...(draft.customQueryParams ?? [])];
                            custom[idx] = { ...custom[idx], key: e.target.value };
                            set({ customQueryParams: custom });
                          }}
                          placeholder="param"
                          spellCheck={false}
                          className={`${INPUT} w-28 shrink-0 font-medium`}
                        />
                        <span className="text-jb-textDim">=</span>
                        <input
                          value={row.value}
                          onChange={(e) => {
                            const custom = [...(draft.customQueryParams ?? [])];
                            custom[idx] = { ...custom[idx], value: e.target.value };
                            set({ customQueryParams: custom });
                          }}
                          placeholder="value"
                          spellCheck={false}
                          className={`${INPUT} flex-1`}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const custom = (draft.customQueryParams ?? []).filter((_, i) => i !== idx);
                            set({ customQueryParams: custom });
                          }}
                          className="text-jb-textDim hover:text-jb-red px-1 text-[13px] leading-none"
                          title="Remove parameter"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {(queryParams.length > 0 || hasCustomQuery) && (
                  <button
                    type="button"
                    onClick={() => set({ customQueryParams: [...(draft?.customQueryParams ?? []), { key: '', value: '' }] })}
                    className="self-start text-[10.5px] text-jb-blue hover:underline pl-1"
                  >
                    + Add argument
                  </button>
                )}
              </>
            )}
          </div>

          {/* Headers */}
          <div className="flex flex-col gap-0.5">
            <span className="text-[10px] uppercase font-semibold text-jb-textDim tracking-wider">Headers</span>
            <textarea value={draft?.headers ?? ''} onChange={(e) => set({ headers: e.target.value })} rows={2} spellCheck={false}
              placeholder={'Header: value  (one per line)'} className={`${INPUT} w-full resize-y`} />
          </div>

          {/* Request Body */}
          {!NO_BODY.has(req.method) && (
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center justify-between text-jb-textDim text-[10.5px]">
                <span className="text-[10px] uppercase font-semibold text-jb-textDim tracking-wider">
                  Body {bodyParam?.type ? <span className="font-mono text-jb-blue font-medium normal-case">({bodyParam.type})</span> : null}
                </span>
                <button className="text-jb-blue hover:underline text-[10px]" onClick={() => {
                  try { set({ body: JSON.stringify(JSON.parse(draft?.body ?? ep.body ?? ''), null, 2) }); } catch { /* not JSON */ }
                }}>Format JSON</button>
              </div>
              <textarea value={draft?.body ?? ep.body ?? ''} onChange={(e) => set({ body: e.target.value })} rows={4} spellCheck={false}
                placeholder={bodyParam?.type ? `/* ${bodyParam.type} */\n{\n  \n}` : '{"key": "value"}'} className={`${INPUT} w-full resize-y`} />
            </div>
          )}

          {/* Live Request URL Preview */}
          <div className="font-mono text-[10.5px] text-jb-textDim break-all select-text bg-jb-bg/60 p-1.5 rounded border border-jb-border/40">
            <span className="font-semibold text-jb-text">{req.method}</span> {req.url}
          </div>

          <div className="flex gap-1.5">
            <button onClick={() => onRun(ep)} disabled={busy}
              className="bg-jb-blue text-white px-2 py-0.5 rounded flex items-center gap-1 disabled:opacity-50">
              {busy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3 fill-current" />} Send
            </button>
            <button onClick={() => onDraft(k, null)} className="px-2 py-0.5 rounded text-jb-textDim hover:text-jb-text hover:bg-jb-hover">Reset</button>
          </div>
        </div>
      )}

      {tab === 'response' && (
        <div className="p-2 flex flex-col gap-1.5">
          {!result && <div className="text-jb-textDim">No response yet. Press Send.</div>}
          {result && (
            <>
              <div className={`px-2 py-0.5 rounded font-semibold flex items-center justify-between gap-2 ${tone(result)}`}>
                <span className="truncate">{result.error ? result.error : `${result.status} ${result.statusText}`}</span>
                {!result.error && <span className="text-[10px] opacity-80 shrink-0">{fmtMs(result.durationMs)} · {fmtSize(result.size)}</span>}
              </div>
              {location && <div className="text-jb-textDim break-all">Redirects to <span className="text-jb-text font-mono">{location}</span> (not followed)</div>}
              {!result.error && (
                <>
                  <div className="flex items-center gap-2">
                    {(['body', 'headers'] as const).map((t) => (
                      <button key={t} onClick={() => setRtab(t)} className={rtab === t ? 'text-jb-text' : 'text-jb-textDim hover:text-jb-text'}>
                        {t === 'body' ? 'Body' : `Headers (${Object.keys(result.headers).length})`}
                      </button>
                    ))}
                    <span className="flex-1" />
                    <button onClick={() => copy(rtab === 'body' ? pretty : JSON.stringify(result.headers, null, 2))} className="text-jb-textDim hover:text-jb-text flex items-center gap-1"><Copy className="w-3 h-3" /> Copy</button>
                  </div>
                  <pre className="p-1.5 bg-jb-bg border border-jb-border rounded font-mono text-[10.5px] text-jb-text overflow-auto max-h-64 whitespace-pre-wrap break-all select-text">
                    {rtab === 'headers'
                      ? Object.entries(result.headers).map(([h, v]) => `${h}: ${v}`).join('\n')
                      : result.binary ? `<binary content, ${fmtSize(result.size)}>`
                        : !pretty ? '<empty body>'
                          : pretty.length > 20_000 ? pretty.slice(0, 20_000) + '\n… (shortened here, Copy gives you everything that was stored)' : pretty}
                  </pre>
                  {result.truncated && <div className="text-jb-amber">Response was larger than the 1 MB the IDE keeps, so it was cut.</div>}
                </>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
