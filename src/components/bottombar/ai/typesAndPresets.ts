export interface Msg {
  role: 'user' | 'assistant';
  content: string;
  meta?: {
    model: string;
    provider: string;
    subproject?: string;
    sources?: string[];
    routed?: boolean;
    trimmed?: boolean;
  };
}

export interface ChatThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Msg[];
}

export interface AttachedPill {
  id: string;
  type: 'file' | 'code' | 'problems' | 'git' | 'open';
  label: string;
  path?: string;
  payload?: any;
}

export interface MentionOption {
  id: string;
  type: 'file' | 'code' | 'problems' | 'git' | 'open';
  label: string;
  desc: string;
  path?: string;
}

export type Block = { kind: 'text'; text: string } | { kind: 'code'; info: string; code: string };

export function splitBlocks(text: string): Block[] {
  const out: Block[] = [];
  const re = /```([^\n]*)\n([\s\S]*?)(?:```|$)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && m[0].length) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    out.push({ kind: 'code', info: m[1].trim(), code: m[2].replace(/\n$/, '') });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

export function parseThinkingAndContent(raw: string): { thinking: string; answer: string; isThinking: boolean } {
  const thinkStart = raw.indexOf('<think>');
  if (thinkStart === -1) {
    return { thinking: '', answer: raw, isThinking: false };
  }
  const thinkEnd = raw.indexOf('</think>');
  if (thinkEnd === -1) {
    // Still in the process of thinking
    const thinking = raw.slice(thinkStart + 7).trim();
    return { thinking, answer: '', isThinking: true };
  }
  const thinking = raw.slice(thinkStart + 7, thinkEnd).trim();
  const answer = (raw.slice(0, thinkStart) + raw.slice(thinkEnd + 8)).trim();
  return { thinking, answer, isThinking: false };
}

export const capThreads = (t: ChatThread[]): ChatThread[] =>
  t.slice(0, 40).map((x) => (x.messages.length > 200 ? { ...x, messages: x.messages.slice(-200) } : x));

export function formatTimeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

export interface Preset {
  id: string;
  name: string;
  tag?: string;
  baseUrl: string;
  model: string;
  completionModel: string;
  keyUrl?: string;
  keyHelp: string;
}

export interface AiClientConfig {
  baseUrl: string;
  model: string;
  completionModel: string;
  apiKey: string;
  hasKey: boolean;
  keySource?: string;
  foundKeys?: Record<string, boolean>;
}

export const PRESETS: Preset[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    tag: 'Free Tier',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-flash-latest',
    completionModel: 'gemini-flash-lite-latest',
    keyUrl: 'https://aistudio.google.com/app/apikey',
    keyHelp: 'Free key (no credit card): aistudio.google.com/app/apikey (up to 15 req/min, 1,500 req/day free)',
  },
  {
    id: 'groq',
    name: 'Groq (LPU)',
    tag: 'Ultra Fast',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'openai/gpt-oss-120b',
    completionModel: 'openai/gpt-oss-20b',
    keyUrl: 'https://console.groq.com/keys',
    keyHelp: 'Free tier at console.groq.com (lightning fast 500+ tok/s)',
  },
  {
    id: 'grok',
    name: 'xAI Grok',
    tag: 'xAI API',
    baseUrl: 'https://api.x.ai/v1',
    model: 'grok-2-latest',
    completionModel: 'grok-beta',
    keyUrl: 'https://console.x.ai',
    keyHelp: 'API key from console.x.ai (compatible with all Grok models)',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    tag: 'Free Models',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'google/gemini-2.0-flash-exp:free',
    completionModel: 'meta-llama/llama-3.2-3b-instruct:free',
    keyUrl: 'https://openrouter.ai/keys',
    keyHelp: 'Free key at openrouter.ai/keys (models ending in :free cost $0.00)',
  },
  {
    id: 'ollama',
    name: 'Ollama',
    tag: 'Local / Offline',
    baseUrl: 'http://localhost:11434/v1',
    model: 'qwen2.5-coder:7b',
    completionModel: 'qwen2.5-coder:7b',
    keyHelp: 'No API key needed! Run locally: ollama run qwen2.5-coder:7b',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    tag: 'Standard',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    completionModel: 'gpt-4o-mini',
    keyUrl: 'https://platform.openai.com/api-keys',
    keyHelp: 'API key from platform.openai.com/api-keys',
  },
];
