import * as fs from 'fs';
import * as path from 'path';
import type * as http from 'http';
import { isTrustedRequest } from '../security/originGuard';
import { type AiCfg, readFileCfg, writeFileCfg, readCfg, upstream } from './config';
import { CHARS_PER_TOKEN, estTokens, budgetFor, type CtxSection, packContext, takeBlocks, fitMessages } from './budget';
import { SENSITIVE_FILE, scanWorkspaceModules, retrieve, SYSTEM } from './retrieval';

type JsonReply = (payload: object, status?: number) => boolean;

async function handleConfigRoute(
  req: http.IncomingMessage, getBody: () => Promise<any>, json: JsonReply,
  safeWs: (p: unknown) => string | undefined, queryWs?: string
): Promise<boolean> {
  if (req.method === 'POST') {
    const b = await getBody();
    const cur = readFileCfg();
    const next: Partial<AiCfg> & { _rawApiKey?: string } = { ...cur };
    for (const k of ['model', 'completionModel'] as const) {
      if (typeof b[k] !== 'string') continue;
      next[k] = b[k].trim();
    }
    if (typeof b.baseUrl === 'string') {
      const v = b.baseUrl.trim();
      if (v && !/^https?:\/\//i.test(v)) throw Object.assign(new Error('baseUrl must be http(s)'), { status: 400 });
      if (v !== cur.baseUrl) {
        delete next.apiKey;
        delete next._rawApiKey;
      }
      next.baseUrl = v;
    }
    if (typeof b.apiKey === 'string') {
      if (b.apiKey.trim()) {
        next.apiKey = b.apiKey.trim();
        delete next._rawApiKey;
      } else {
        delete next.apiKey;
        delete next._rawApiKey;
      }
    }
    writeFileCfg(next);
    const c = readCfg(safeWs(b.workspace) || queryWs);
    return json({
      success: true,
      baseUrl: c.baseUrl,
      model: c.model,
      completionModel: c.completionModel,
      hasKey: !!c.apiKey,
      keySource: c.keySource,
      foundKeys: c.foundKeys,
    });
  }
  const c = readCfg(queryWs);
  return json({
    success: true,
    baseUrl: c.baseUrl,
    model: c.model,
    completionModel: c.completionModel,
    hasKey: !!c.apiKey,
    keySource: c.keySource,
    foundKeys: c.foundKeys,
  });
}

async function handleChatRoute(
  getBody: () => Promise<any>, res: http.ServerResponse, ac: AbortController,
  ctx: { trust: (p: unknown, what: string) => string }
): Promise<boolean> {
  const b = await getBody();
  const ws = ctx.trust(b.workspace, 'chat about');
  const cfg0 = readCfg(ws);
  const msgs0 = (Array.isArray(b.messages) ? b.messages : [])
    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-20)
    .map((m: any) => ({ role: m.role as string, content: String(m.content) }));
  if (!msgs0.length) throw new Error('No message');
  const question = msgs0[msgs0.length - 1].content;
  const af = b.activeFile;
  const rel = (p: string) => path.relative(ws, p).replace(/\\/g, '/');

  // ---- 1. raw sections: nothing is truncated here ----
  const sections: CtxSection[] = [];
  sections.push({ head: '### Project Architecture:', body: scanWorkspaceModules(ws).summary + (af?.path ? `Currently Focused File: ${rel(af.path)}\n` : ''), priority: 5, floor: 1500 });
  if (Array.isArray(b.openTabs) && b.openTabs.length) {
    sections.push({
      head: '### Open Editor Tabs:', priority: 6, floor: 600,
      body: b.openTabs.slice(0, 10).map((t: any) => `- ${t.name || path.basename(String(t.path))} (${rel(String(t.path || ''))})`).join('\n'),
    });
  }
  if (Array.isArray(b.problems) && b.problems.length) {
    sections.push({
      head: `### Active Diagnostics & Problems (${b.problems.length}):`, priority: 3, floor: 1500,
      body: b.problems.slice(0, 20).map((p: any) => `- ${p.file ? rel(String(p.file)) : 'file'}:${p.line || 1} -> ${String(p.message).slice(0, 300)}`).join('\n'),
    });
  }
  const sel = af && typeof af.selection === 'string' ? af.selection : '';
  if (sel.trim()) sections.push({ head: '### Selected text:', body: sel, priority: 1, floor: 4000, fenced: true });
  if (af && typeof af.path === 'string' && typeof af.content === 'string') {
    sections.push({ head: `### Active file: ${rel(af.path)}`, body: af.content.slice(0, 400_000), priority: 2, floor: 6000, fenced: true, focus: sel });
  }
  const attached: string[] = [];
  for (const f of (Array.isArray(b.files) ? b.files : []).slice(0, 10)) {
    try {
      const abs = ctx.trust(path.resolve(ws, String(f)), 'read');
      if (SENSITIVE_FILE.test(abs) || fs.statSync(abs).size > 300_000) continue;
      sections.push({ head: `### Attached file: ${rel(abs)}`, body: fs.readFileSync(abs, 'utf8'), priority: 1, floor: 4000, fenced: true });
      attached.push(rel(abs));
    } catch {}
  }

  // ---- 2. pick provider/budget (route to the big-context fallback only when it is really needed) ----
  const rawChars = sections.reduce((n, s) => n + s.body.length, 0) + msgs0.reduce((n: number, m: { content: string }) => n + m.content.length, 0);
  let use: AiCfg = cfg0;
  let budget = budgetFor(cfg0);
  const needTokens = estTokens(rawChars + SYSTEM.length);
  if (needTokens > budget.inputTokens && cfg0.bigApiKey && cfg0.bigBaseUrl) {
    use = { ...cfg0, baseUrl: cfg0.bigBaseUrl, apiKey: cfg0.bigApiKey, model: cfg0.bigModel || cfg0.model };
    budget = budgetFor(use);
  }

  // ---- 3. codebase retrieval, capped to a share of the budget ----
  let retrieved: { blocks: string[]; files: string[] } = { blocks: [], files: [] };
  if (b.useIndex !== false) {
    try { retrieved = await retrieve(ws, question, af?.path, af?.content, Math.floor(budget.inputTokens * CHARS_PER_TOKEN * 0.3)); } catch {}
  }

  // ---- 4. assemble at a given scale (scale < 1 is used by the retry) ----
  const assemble = (scale: number) => {
    const total = Math.floor((budget.inputTokens * CHARS_PER_TOKEN - SYSTEM.length - ws.length - 300) * scale);
    const history = fitMessages(msgs0, Math.floor(total * 0.3));
    const histChars = history.reduce((n, m) => n + m.content.length, 0);
    const avail = Math.max(1500, total - histChars);
    const retChars = retrieved.blocks.length ? Math.floor(avail * 0.35) : 0;
    let context = packContext(sections, avail - retChars);
    const extra = takeBlocks(retrieved.blocks, retChars + Math.max(0, avail - retChars - context.length));   // unused budget flows to retrieval
    if (extra) context += '\n' + extra;
    return { history, system: `${SYSTEM}\nProject root: ${ws}${context ? `\n\nContext:\n${context}` : ''}` };
  };
  const sendUp = (scale: number) => {
    const a = assemble(scale);
    return upstream(use, {
      model: use.model, stream: true, temperature: 0.2, max_tokens: budget.maxOut,
      ...(use.baseUrl.includes('groq.com') && /gpt-oss/.test(use.model) ? { reasoning_effort: 'low' } : {}),   // reasoning tokens count against TPM
      messages: [{ role: 'system', content: a.system }, ...a.history],
    }, ac.signal);
  };
  let up: any;
  try { up = await sendUp(1); }
  catch (e: any) {
    // "Limit 8000, Requested 19012": shrink using the provider's own numbers and retry exactly once
    const m = /Limit (\d+),\s*Requested (\d+)/i.exec(String(e?.message));
    if ((e?.upstreamStatus === 413 || e?.upstreamStatus === 429) && m) {
      up = await sendUp(Math.min(0.8, (Number(m[1]) * 0.75) / Number(m[2])));
    } else throw e;
  }

  const retrievedFiles = [...new Set([...(af?.path ? [rel(af.path)] : []), ...attached, ...retrieved.files])];
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  const providerName = use.baseUrl.includes('groq.com') ? 'Groq'
    : use.baseUrl.includes('googleapis') ? 'Google Gemini'
    : use.baseUrl.includes('x.ai') ? 'xAI Grok'
    : use.baseUrl.includes('openrouter') ? 'OpenRouter'
    : use.baseUrl.includes('localhost:11434') ? 'Ollama'
    : 'OpenAI';
  res.write(`data: ${JSON.stringify({
    meta: {
      model: use.model, provider: providerName, subproject: path.basename(ws),
      sources: retrievedFiles.slice(0, 10),
      routed: use !== cfg0,                                   // code went to the fallback provider: the UI shows it
      trimmed: needTokens > budget.inputTokens,
    }
  })}\n\n`);
  const reader = up.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const l of lines) {
      const m = /^data:\s*(.*)$/.exec(l.trim());
      if (!m || m[1] === '[DONE]') continue;
      try { const t = JSON.parse(m[1]).choices?.[0]?.delta?.content; if (t) res.write(`data: ${JSON.stringify({ t })}\n\n`); } catch {}
    }
  }
  res.write('data: [DONE]\n\n');
  res.end();
  return true;
}

async function handleCompleteRoute(
  getBody: () => Promise<any>, json: JsonReply, ac: AbortController,
  safeWs: (p: unknown) => string | undefined
): Promise<boolean> {
  const b = await getBody();
  const cfg = readCfg(safeWs(b.workspace));
  const prefix = String(b.prefix || '').slice(-6000);
  const suffix = String(b.suffix || '').slice(0, 2000);
  const lang = String(b.language || '');
  const edit = typeof b.instruction === 'string' && b.instruction.trim();
  const messages = edit
    ? [
        { role: 'system', content: 'Rewrite the SELECTED code according to the instruction. Reply with ONLY the replacement code: no explanations, no markdown fences.' },
        { role: 'user', content: `Language: ${lang}\nInstruction: ${b.instruction}\n\nContext before:\n${prefix.slice(-2500)}\n\nSelected code:\n${String(b.selection || '').slice(0, 20000)}\n\nContext after:\n${suffix.slice(0, 1000)}` },
      ]
    : [
        { role: 'system', content: `You are a ${lang} code completion engine. Reply with ONLY the code that belongs at the <CURSOR> marker: no explanations, no markdown fences, do not repeat existing code. If nothing sensible fits, reply with an empty string.` },
        { role: 'user', content: `${prefix}<CURSOR>${suffix}` },
      ];
  const useDedicatedComp = !edit && !!cfg.completionBaseUrl && !!cfg.completionApiKey;
  const effectiveCfg = useDedicatedComp
    ? { ...cfg, baseUrl: cfg.completionBaseUrl!, apiKey: cfg.completionApiKey!, model: cfg.completionModel }
    : cfg;

  const compTimer = setTimeout(() => ac.abort(), 25_000);
  try {
    const up = await upstream(effectiveCfg, {
      model: (!edit && cfg.completionModel) || cfg.model, temperature: 0, max_tokens: edit ? 2000 : 160, messages,
    }, ac.signal);
    let text: string = (await up.json()).choices?.[0]?.message?.content ?? '';
    text = text.replace(/^```[^\n]*\n/, '').replace(/\n?```\s*$/, '');
    return json({ success: true, text });
  } finally {
    clearTimeout(compTimer);
  }
}

export async function handleAiRequest(
  pathname: string, getBody: () => Promise<any>, res: http.ServerResponse, req: http.IncomingMessage,
  ctx: { trust: (p: unknown, what: string) => string }
): Promise<boolean> {
  const json: JsonReply = (payload, status = 200): boolean => { res.writeHead(status); res.end(JSON.stringify(payload)); return true; };
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  try {
    const queryWsRaw = new URL(req.url || '', 'http://127.0.0.1').searchParams.get('workspace') || undefined;
    const safeWs = (p: unknown): string | undefined => {
      try { return typeof p === 'string' && p ? ctx.trust(p, 'read AI settings of') : undefined; } catch { return undefined; }
    };
    const queryWs = safeWs(queryWsRaw);

    if (['/api/ai/config', '/api/ai/chat', '/api/ai/complete'].includes(pathname) && !isTrustedRequest(req)) {
      return json({ success: false, error: 'Forbidden origin' }, 403);
    }

    if (pathname === '/api/ai/config') return await handleConfigRoute(req, getBody, json, safeWs, queryWs);
    if (pathname === '/api/ai/chat') return await handleChatRoute(getBody, res, ac, ctx);
    if (pathname === '/api/ai/complete') return await handleCompleteRoute(getBody, json, ac, safeWs);
  } catch (e: any) {
    if (res.headersSent) { try { res.write(`data: ${JSON.stringify({ error: e?.message || String(e) })}\n\n`); res.end(); } catch {} return true; }
    return json({ success: false, error: e?.message ?? String(e) }, e?.status || 500);
  }
  return false;
}
