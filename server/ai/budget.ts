// ---------------------------------------------------------------- token budgeting
export const CHARS_PER_TOKEN = 3.2;                                  // conservative for source code
export const estTokens = (n: number) => Math.ceil(n / CHARS_PER_TOKEN);

export interface Budget { inputTokens: number; maxOut: number }

/** Input budget per provider tier. Groq free = 8000 TPM that counts input + max_tokens + history. */
export function budgetFor(cfg: { baseUrl: string }): Budget {
  const env = Number(process.env.JETIDE_AI_MAX_INPUT_TOKENS);
  const u = cfg.baseUrl;
  let b: Budget;
  if (u.includes('groq.com')) b = { inputTokens: 4600, maxOut: 2400 };
  else if (u.includes('googleapis')) b = { inputTokens: 200_000, maxOut: 8192 };
  else if (u.includes('x.ai')) b = { inputTokens: 100_000, maxOut: 8192 };
  else if (u.includes('openrouter')) b = { inputTokens: 24_000, maxOut: 4096 };
  else if (/localhost|127\.0\.0\.1/.test(u)) b = { inputTokens: 3000, maxOut: 1024 };   // Ollama default ctx is small
  else b = { inputTokens: 60_000, maxOut: 4096 };
  if (Number.isFinite(env) && env >= 1000) b.inputTokens = Math.floor(env);
  return b;
}

/** Cuts to `max` chars. With `focus` it keeps the window around that text, otherwise head + tail. */
export function clip(text: string, max: number, focus?: string): string {
  if (max <= 0) return '';
  if (text.length <= max) return text;
  const mark = '\n/* …truncated by JetIDE… */\n';
  const room = Math.max(0, max - mark.length * 2);
  if (focus && focus.trim()) {
    const at = text.indexOf(focus.slice(0, 200));
    if (at >= 0) {
      const start = Math.max(0, Math.min(at - Math.floor(room * 0.3), text.length - room));
      const end = Math.min(text.length, start + room);
      return (start > 0 ? mark : '') + text.slice(start, end) + (end < text.length ? mark : '');
    }
  }
  const head = Math.floor(room * 0.65);
  return text.slice(0, head) + mark + text.slice(text.length - (room - head));
}

export interface CtxSection { head: string; body: string; priority: number; floor: number; focus?: string; fenced?: boolean }

/** Every section gets `floor` chars first, then the remainder goes to the most important (lowest priority number). */
export function packContext(sections: CtxSection[], maxChars: number): string {
  const live = sections.filter((s) => s.body.trim());
  const over = (s: CtxSection) => s.head.length + (s.fenced ? 12 : 2);
  let remaining = maxChars - live.reduce((n, s) => n + over(s), 0);
  const give = new Map<CtxSection, number>();
  for (const s of live) { const g = Math.max(0, Math.min(s.body.length, s.floor, remaining)); give.set(s, g); remaining -= g; }
  for (const s of [...live].sort((a, b) => a.priority - b.priority)) {
    const have = give.get(s)!, want = s.body.length - have;
    if (want <= 0 || remaining <= 0) continue;
    const extra = Math.min(want, remaining);
    give.set(s, have + extra); remaining -= extra;
  }
  return live.map((s) => {
    const body = clip(s.body, give.get(s)!, s.focus);
    if (!body) return '';
    return s.fenced ? `${s.head}\n\`\`\`\n${body}\n\`\`\`\n` : `${s.head}\n${body}\n`;
  }).filter(Boolean).join('\n');
}

export function takeBlocks(blocks: string[], max: number): string {
  let out = '';
  for (const b of blocks) { if (out.length + b.length + 2 > max) break; out += (out ? '\n\n' : '') + b; }
  return out;
}

/** Newest messages first; the last one is always kept (clipped if enormous). */
export function fitMessages(msgs: Array<{ role: string; content: string }>, maxChars: number) {
  const out: Array<{ role: string; content: string }> = [];
  let used = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    let c = msgs[i].content;
    if (i === msgs.length - 1) c = clip(c, Math.max(2000, Math.floor(maxChars * 0.7)));
    else if (used + c.length > maxChars) break;
    used += c.length;
    out.unshift({ role: msgs[i].role, content: c });
  }
  while (out.length > 1 && out[0].role === 'assistant') out.shift();   // some providers require a leading user turn
  return out;
}
