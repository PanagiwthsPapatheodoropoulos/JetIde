/** Rejects regexes whose repeated groups can backtrack catastrophically: (a+)+  (a|aa)+  ((a*)b)*  (.*a){10}.
 *  Heuristic by design: execution of user regexes ALSO goes through RegexRunner (hard timeout). */
export function regexIsSafe(src: string): boolean {
  if (src.length > 500) return false;
  type G = { quant: boolean; alt: boolean };
  const stack: G[] = [{ quant: false, alt: false }];
  // 0 = none, 1 = bounded repeat ({n}, n>=2), 2 = unbounded (+ * {n,} {n,m})
  const repeatAt = (i: number): 0 | 1 | 2 => {
    const c = src[i];
    if (c === '+' || c === '*') return 2;
    if (c !== '{') return 0;
    const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i, i + 24));
    if (!m) return 0;
    return m[2] !== undefined ? 2 : Number(m[1]) >= 2 ? 1 : 0;
  };
  let inClass = false;
  let closed: G | null = null;                 // group that closed just before this character
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const top = stack[stack.length - 1];
    if (c === '\\') { i++; closed = null; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    const rep = repeatAt(i);
    if (closed && !rep) { top.quant ||= closed.quant; top.alt ||= closed.alt; }   // plain group: its contents bubble up
    if (c === '[') { inClass = true; closed = null; continue; }
    if (c === '(') { stack.push({ quant: false, alt: false }); closed = null; continue; }
    if (c === '|') { top.alt = true; closed = null; continue; }
    if (c === ')') {
      if (stack.length === 1) return false;    // unbalanced
      closed = stack.pop()!;
      continue;
    }
    if (rep) {
      if (closed && (closed.quant || closed.alt)) return false;
      if (rep === 2) top.quant = true;
      if (c === '{') i = src.indexOf('}', i);
      closed = null;
      continue;
    }
    if (c !== '?') closed = null;              // a lazy / optional '?' keeps `closed` for the next char
  }
  return true;
}
