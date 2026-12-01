import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { seal as sealSecret, open as openSecret, secretsEncrypted } from '../security/secrets';
import { assertPublicResolved } from '../extensions/themeManager';

const CFG_FILE = path.join(os.homedir(), '.jetide', 'ai.json');

export async function assertAiBaseUrl(rawUrl: string): Promise<string> {
  let u: URL;
  try { u = new URL(rawUrl); } catch { throw Object.assign(new Error('Invalid baseUrl'), { status: 400 }); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw Object.assign(new Error('baseUrl must use http or https'), { status: 400 });
  }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (!isLoopback) {
    if (u.protocol !== 'https:') throw Object.assign(new Error('Remote AI baseUrl must use https'), { status: 400 });
    await assertPublicResolved(u.toString());
  }
  return u.toString().replace(/\/+$/, '');
}

export interface AiCfg {
  baseUrl: string;
  apiKey: string;
  model: string;
  completionBaseUrl?: string;
  completionApiKey?: string;
  completionModel: string;
  keySource?: string;
  foundKeys?: { gemini: boolean; grok: boolean; openrouter: boolean; openai: boolean };
  /** Optional large-context fallback (Gemini). Only ever points at Google's fixed host. */
  bigBaseUrl?: string;
  bigApiKey?: string;
  bigModel?: string;
}

function parseEnv(content: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    env[k] = v;
  }
  return env;
}

const envFileCache = new Map<string, { mtimeMs: number; env: Record<string, string> }>();

function readEnvFile(p: string): Record<string, string> | null {
  try {
    const st = fs.statSync(p);
    const cached = envFileCache.get(p);
    if (cached && cached.mtimeMs === st.mtimeMs) return cached.env;
    const env = parseEnv(fs.readFileSync(p, 'utf8'));
    envFileCache.set(p, { mtimeMs: st.mtimeMs, env });
    return env;
  } catch {
    envFileCache.delete(p);
    return null;
  }
}

function loadEnvCandidates(_ws?: string): { env: Record<string, string>; files: string[] } {
  const env: Record<string, string> = {};
  const foundFiles: string[] = [];
  // Only user-level .env files are trusted for API keys (never workspace/.env or process.cwd()/.env).
  const candidatePaths = [
    path.join(os.homedir(), '.jetide', '.env'),
    path.join(os.homedir(), '.env'),
  ];
  for (const p of candidatePaths) {
    const parsed = readEnvFile(p);
    if (parsed) {
      foundFiles.push(p);
      Object.assign(env, parsed);
    }
  }
  return { env, files: foundFiles };
}

export function readFileCfg(): Partial<AiCfg> & { _rawApiKey?: string } {
  try {
    const cfg = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8'));
    const stored = typeof cfg.apiKey === 'string' ? cfg.apiKey : '';
    if (stored) {
      cfg._rawApiKey = stored;
      cfg.apiKey = openSecret(stored);
      if (secretsEncrypted() && !stored.startsWith('enc:v1:') && cfg.apiKey) writeFileCfg(cfg);   // migrate plaintext on first read
    }
    return cfg;
  } catch { return {}; }
}

export function writeFileCfg(cfg: Partial<AiCfg> & { _rawApiKey?: string }): void {
  fs.mkdirSync(path.dirname(CFG_FILE), { recursive: true });
  const disk: any = { ...cfg };
  delete disk._rawApiKey;
  if (cfg.apiKey) {
    disk.apiKey = sealSecret(cfg.apiKey);
  } else if (cfg._rawApiKey) {
    disk.apiKey = cfg._rawApiKey;
  }
  fs.writeFileSync(CFG_FILE, JSON.stringify(disk), { mode: 0o600 });
}

export function readCfg(ws?: string): AiCfg {
  const f = readFileCfg();
  const { env } = loadEnvCandidates(ws);

  // Discover all available keys across env files and system process.env
  const geminiKey = String(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  const grokKey = String(env.GROK_API_KEY || env.XAI_API_KEY || process.env.GROK_API_KEY || process.env.XAI_API_KEY || '').trim();
  const openrouterKey = String(env.OPENROUTER_API_KEY || process.env.OPENROUTER_API_KEY || '').trim();
  const openaiKey = String(env.OPENAI_API_KEY || process.env.OPENAI_API_KEY || '').trim();
  const genericKey = String(env.JETIDE_AI_KEY || process.env.JETIDE_AI_KEY || '').trim();

  const foundKeys = {
    gemini: !!geminiKey,
    grok: !!grokKey,
    openrouter: !!openrouterKey,
    openai: !!openaiKey,
  };

  // Determine requested / saved baseUrl and model
  // Only user-level sources may decide WHERE keys are sent (never a project's .env)
  const userEnv = readEnvFile(path.join(os.homedir(), '.jetide', '.env')) || {};
  const customUrl = process.env.JETIDE_AI_URL || userEnv.JETIDE_AI_URL || f.baseUrl;
  const customModel = process.env.JETIDE_AI_MODEL || userEnv.JETIDE_AI_MODEL || f.model;
  const customComp = process.env.JETIDE_AI_COMPLETION_MODEL || userEnv.JETIDE_AI_COMPLETION_MODEL || f.completionModel;

  let activeUrl = customUrl ? String(customUrl).replace(/\/+$/, '') : '';
  let activeModel = customModel || '';
  let activeComp = customComp || '';
  let activeKey = (f.apiKey || '').trim();
  let keySource = f.apiKey ? 'saved in settings' : '';
  const dflt = (cur: string, def: string) => cur || def;

  // If a specific provider URL is already selected (e.g. user selected Grok or Gemini in settings)
  if (activeUrl) {
    if (activeUrl.includes('googleapis') || activeModel.startsWith('gemini')) {
      if (!activeKey) { activeKey = geminiKey || genericKey; if (activeKey) keySource = 'GEMINI_API_KEY (.env)'; }
      activeModel = dflt(activeModel, 'gemini-flash-lite-latest');
      activeComp = dflt(activeComp, 'gemini-flash-lite-latest');
    } else if (activeUrl.includes('groq.com') || (activeUrl.includes('x.ai') && grokKey.startsWith('gsk_'))) {
      if (!activeKey) {
        activeKey = grokKey || genericKey;
        if (activeKey) {
          keySource = 'GROK_API_KEY (Groq .env)';
        } else if (geminiKey) {
          activeKey = geminiKey;
          activeUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
          activeModel = dflt(activeModel, 'gemini-flash-lite-latest');
          activeComp = dflt(activeComp, 'gemini-flash-lite-latest');
          keySource = 'GEMINI_API_KEY (.env)';
        }
      }
      activeModel = dflt(activeModel, 'openai/gpt-oss-120b');
      activeComp = dflt(activeComp, geminiKey ? 'gemini-flash-lite-latest' : 'openai/gpt-oss-20b');
      if (!activeUrl.includes('googleapis')) activeUrl = 'https://api.groq.com/openai/v1';
    } else if (activeUrl.includes('x.ai') || activeModel.startsWith('grok')) {
      if (!activeKey) { activeKey = grokKey || genericKey; if (activeKey) keySource = 'GROK_API_KEY (.env)'; }
      activeModel = dflt(activeModel, 'grok-2-latest');
      activeComp = dflt(activeComp, geminiKey ? 'gemini-flash-lite-latest' : 'grok-beta');
    } else if (activeUrl.includes('openrouter')) {
      if (!activeKey) { activeKey = openrouterKey || genericKey; if (activeKey) keySource = 'OPENROUTER_API_KEY (.env)'; }
      activeModel = dflt(activeModel, 'google/gemini-2.0-flash-001');
      activeComp = dflt(activeComp, 'meta-llama/llama-3.2-3b-instruct');
    } else if (activeUrl.includes('api.openai.com')) {
      if (!activeKey) { activeKey = openaiKey || genericKey; if (activeKey) keySource = 'OPENAI_API_KEY (.env)'; }
      activeModel = dflt(activeModel, 'gpt-4o-mini');
      activeComp = dflt(activeComp, 'gpt-4o-mini');
    } else {
      if (!activeKey) { activeKey = genericKey; if (activeKey) keySource = 'JETIDE_AI_KEY (.env)'; }   // never send provider keys to an unknown host
    }
  } else {
    // No specific URL configured: work with whatever key it finds!
    if (geminiKey) {
      activeUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
      activeModel = 'gemini-flash-lite-latest';
      activeComp = 'gemini-flash-lite-latest';
      activeKey = geminiKey;
      keySource = 'GEMINI_API_KEY (.env)';
    } else if (grokKey) {
      if (grokKey.startsWith('gsk_')) {
        activeUrl = 'https://api.groq.com/openai/v1';
        activeModel = 'openai/gpt-oss-120b';
        activeComp = 'openai/gpt-oss-20b';
        activeKey = grokKey;
        keySource = 'GROK_API_KEY (Groq .env)';
      } else {
        activeUrl = 'https://api.x.ai/v1';
        activeModel = 'grok-2-latest';
        activeComp = 'grok-beta';
        activeKey = grokKey;
        keySource = 'GROK_API_KEY (.env)';
      }
    } else if (openrouterKey) {
      activeUrl = 'https://openrouter.ai/api/v1';
      activeModel = 'google/gemini-2.0-flash-001';
      activeComp = 'meta-llama/llama-3.2-3b-instruct';
      activeKey = openrouterKey;
      keySource = 'OPENROUTER_API_KEY (.env)';
    } else if (openaiKey) {
      activeUrl = 'https://api.openai.com/v1';
      activeModel = 'gpt-4o-mini';
      activeComp = 'gpt-4o-mini';
      activeKey = openaiKey;
      keySource = 'OPENAI_API_KEY (.env)';
    } else {
      // Default to Google Gemini free tier
      activeUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
      activeModel = 'gemini-flash-lite-latest';
      activeComp = 'gemini-flash-lite-latest';
      activeKey = genericKey;
      if (genericKey) keySource = 'JETIDE_AI_KEY (.env)';
    }
  }

  // Cost efficiency: if chatting with Grok/Groq but a free Gemini key exists, route high-volume inline ghost completions to Gemini (free)
  let completionBaseUrl: string | undefined;
  let completionApiKey: string | undefined;
  if ((activeUrl.includes('x.ai') || activeUrl.includes('groq.com')) && geminiKey) {
    completionBaseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
    completionApiKey = geminiKey;
    activeComp = 'gemini-flash-lite-latest';
  }

  // Large-context fallback. Opt-out: JETIDE_AI_ROUTING=off. The provider is always shown in the chat badge.
  let bigBaseUrl: string | undefined, bigApiKey: string | undefined, bigModel: string | undefined;
  if (geminiKey && !activeUrl.includes('googleapis') && (process.env.JETIDE_AI_ROUTING || userEnv.JETIDE_AI_ROUTING) !== 'off') {
    bigBaseUrl = 'https://generativelanguage.googleapis.com/v1beta/openai';
    bigApiKey = geminiKey;
    bigModel = 'gemini-flash-lite-latest';
  }

  return {
    baseUrl: activeUrl,
    apiKey: activeKey,
    model: activeModel,
    completionBaseUrl,
    completionApiKey,
    completionModel: activeComp,
    keySource,
    foundKeys,
    bigBaseUrl, bigApiKey, bigModel,
  };
}

export async function upstream(cfg: AiCfg, body: object, signal: AbortSignal): Promise<any> {
  if (!cfg.apiKey) {
    throw new Error('No API key configured for AI assistant. Please configure your API key in AI Settings or add GEMINI_API_KEY or GROK_API_KEY in ~/.jetide/.env.');
  }
  const safeBase = await assertAiBaseUrl(cfg.baseUrl);
  const r = await fetch(`${safeBase}/chat/completions`, {
    method: 'POST', signal,
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const errText = await r.text();
    let msg = errText.slice(0, 400);
    try {
      const parsed = JSON.parse(errText);
      if (parsed.error?.message) msg = parsed.error.message;
      else if (Array.isArray(parsed) && parsed[0]?.error?.message) msg = parsed[0].error.message;
    } catch {}
    const hint = (r.status === 413 || r.status === 429) && /tokens per minute|TPM/i.test(msg)
      ? '\n\nHint: this model has a small tokens-per-minute quota. Untick "Active file", use @-mentions, or add GEMINI_API_KEY to ~/.jetide/.env (JetIDE then routes large questions to Gemini).'
      : '';
    throw Object.assign(new Error(`AI provider answered ${r.status}: ${msg}${hint}`), { upstreamStatus: r.status });
  }
  return r;
}
