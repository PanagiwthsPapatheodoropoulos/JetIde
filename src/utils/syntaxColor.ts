import { detectLanguage } from './language';

const lineCache = new Map<string, string>();
// .mtkN colour classes are regenerated per theme: cached HTML would be stale
if (typeof window !== 'undefined') window.addEventListener('jetide:theme-changed', () => lineCache.clear());

export const languageOfFile = (p: string): string => detectLanguage(p.split(/[\\/]/).pop() || p);

function sanitizeColorizedHtml(raw: string): string {
  return raw.replace(/<(?!\/?span(\s+class="[^"]*")?\s*>)[^>]+>/gi, '');
}

/** HTML for ONE line, tokenized by the same engine + theme as the editor. '' = no tokenizer (plain text). */
export async function colorizeLine(text: string, lang: string): Promise<string> {
  const monaco = (window as any).monaco;
  if (!monaco || !text || !lang || lang === 'plaintext') return '';
  const key = `${lang}\u0000${text}`;
  const hit = lineCache.get(key);
  if (hit !== undefined) return hit;
  try {
    const rawHtml: string = (await monaco.editor.colorize(text, lang, { tabSize: 4 })).replace(/(<br\s*\/?>)+$/i, '');
    const html = sanitizeColorizedHtml(rawHtml);
    if (lineCache.size > 4000) lineCache.clear();
    lineCache.set(key, html);
    return html;
  } catch { return ''; }
}

/** Colours many lines in one pass so block comments / multi-line strings keep their state. One HTML string per line, or null. */
export async function colorizeBlock(lines: string[], lang: string): Promise<string[] | null> {
  const monaco = (window as any).monaco;
  if (!monaco || !lines.length || !lang || lang === 'plaintext') return null;
  try {
    const html: string = await monaco.editor.colorize(lines.join('\n'), lang, { tabSize: 4 });
    const parts = html.split(/<br\s*\/?>/i).map(sanitizeColorizedHtml);
    return parts.length >= lines.length ? parts.slice(0, lines.length) : null;
  } catch { return null; }
}

/** Wraps regex matches in <mark>, across token boundaries, without losing the token colours (the mark inherits them). */
export function highlightIn(root: HTMLElement, re: RegExp | null, boxed: boolean): void {
  if (!re) return;
  const nodes: Text[] = [];
  const starts: number[] = [];
  let full = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push(n as Text);
    starts.push(full.length);
    full += (n as Text).data;
  }
  const rx = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  const ranges: Array<[number, number]> = [];
  const hay = full.replace(/\u00a0/g, ' ');                       // Monaco emits &nbsp; for spaces; same length, offsets stay valid
  for (let m: RegExpExecArray | null; (m = rx.exec(hay)) && ranges.length < 60;) {
    if (!m[0]) { rx.lastIndex++; continue; }
    ranges.push([m.index, m.index + m[0].length]);
  }
  if (!ranges.length) return;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i];
    const s = starts[i];
    const e = s + node.data.length;
    const parts = ranges
      .map(([a, b]) => [Math.max(a, s) - s, Math.min(b, e) - s] as [number, number])
      .filter(([a, b]) => b > a)
      .sort((x, y) => y[0] - x[0]);                                // right to left keeps earlier offsets valid
    for (const [a, b] of parts) {
      const mid = node.splitText(a);
      mid.splitText(b - a);
      const mark = document.createElement('mark');
      mark.className = boxed ? 'fif-mark-box' : 'fif-mark';
      mid.parentNode!.replaceChild(mark, mid);
      mark.appendChild(mid);
    }
  }
}
