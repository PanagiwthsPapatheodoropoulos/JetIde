/**
 * blameSync.ts
 *
 * Fixes the "GitLens shows the wrong commit" bug: git blame is computed against the
 * file on disk (at last save), but the Monaco buffer keeps changing between saves.
 * Every inserted or deleted line shifts everything below it, so matching blame by
 * raw line number silently goes stale until the next save/git-refresh.
 *
 * This does the same line-alignment JetBrains/VS Code do: diff the content the
 * blame was computed against ("base") vs. the live buffer ("current"), and remap
 * each visible line back to the base line it corresponds to. Lines that are new or
 * locally edited have no base line, so they correctly render as "not committed yet".
 */

export interface BlameLineLike {
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  authorMail: string;
  relativeTime: string;
  summary: string;
  [key: string]: any;
}

/** Cells (n*m) we are willing to spend on the LCS of the *differing middle* only. */
const MAX_ALIGN_CELLS = 4_000_000;
const alignMemo: Array<{ base: string; cur: string; map: Map<number, number> }> = [];

export function alignLines(baseContent: string, currentContent: string): Map<number, number> {
  for (const m of alignMemo) if (m.base === baseContent && m.cur === currentContent) return m.map;

  const map = new Map<number, number>();
  const a = baseContent.replace(/\r\n/g, '\n').split('\n');     // EOL-insensitive: LF blob vs CRLF working copy
  const b = currentContent.replace(/\r\n/g, '\n').split('\n');

  // 1. identical head/tail lines align for free (a typical edit touches one spot => O(n))
  const max = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < max && a[pre] === b[pre]) { map.set(pre + 1, pre + 1); pre++; }
  let suf = 0;
  while (suf < max - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) {
    map.set(b.length - suf, a.length - suf);
    suf++;
  }

  // 2. LCS only on what is left
  const am = a.slice(pre, a.length - suf);
  const bm = b.slice(pre, b.length - suf);
  const n = am.length, m = bm.length;
  if (n > 0 && m > 0 && n * m <= MAX_ALIGN_CELLS) {
    const w = m + 1;
    const dp = new Uint32Array((n + 1) * w);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < m; j++) {
        dp[(i + 1) * w + j + 1] = am[i] === bm[j]
          ? dp[i * w + j] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
      }
    }
    let i = n, j = m;
    while (i > 0 && j > 0) {
      if (am[i - 1] === bm[j - 1]) { map.set(pre + j, pre + i); i--; j--; }
      else if (dp[(i - 1) * w + j] >= dp[i * w + j - 1]) i--;
      else j--;
    }
  }

  alignMemo.unshift({ base: baseContent, cur: currentContent, map });
  if (alignMemo.length > 4) alignMemo.pop();
  return map;
}

export interface GutterChange { startLine: number; endLine: number; type: 'added' | 'modified' | 'deleted' }

/** JetBrains-style change bars: green = added, blue = modified, red = deletion marker. */
export function computeGutterChanges(headContent: string, currentContent: string): GutterChange[] {
  if (headContent === currentContent) return [];
  const align = alignLines(headContent, currentContent);
  const total = currentContent.split('\n').length;
  const headTotal = headContent.split('\n').length;
  const out: GutterChange[] = [];
  let prevBase = 0;
  let i = 1;
  while (i <= total) {
    const base = align.get(i);
    if (base !== undefined) {
      if (base - prevBase > 1 && (i === 1 || align.get(i - 1) !== undefined)) {
        out.push({ startLine: i, endLine: i, type: 'deleted' });
      }
      prevBase = base;
      i++;
      continue;
    }
    let j = i;
    while (j <= total && align.get(j) === undefined) j++;
    const nextBase = j <= total ? align.get(j)! : headTotal + 1;
    const gap = nextBase - prevBase - 1;     // original lines that were replaced
    const len = j - i;
    const modLen = Math.min(gap, len);
    if (modLen > 0) out.push({ startLine: i, endLine: i + modLen - 1, type: 'modified' });
    if (len > modLen) out.push({ startLine: i + modLen, endLine: j - 1, type: 'added' });
    i = j;
  }
  return out;
}

/** Resolves blame for a single line in the live buffer (used by inline GitLens text + hover). */
export function resolveBlameForCurrentLine<T extends BlameLineLike>(
  blameLines: T[],
  baseContent: string,
  currentContent: string,
  currentLineNumber: number
): T | undefined {
  if (blameLines.length === 0) return undefined;

  if (baseContent === currentContent) {
    return blameLines.find((b) => b.line === currentLineNumber);
  }

  const alignment = alignLines(baseContent, currentContent);
  const baseLine = alignment.get(currentLineNumber);
  if (baseLine === undefined) return undefined; // locally added/modified — no blame yet

  return blameLines.find((b) => b.line === baseLine);
}

/** Builds a full currentLine -> blame map in one pass, for rendering an entire gutter. */
export function buildShiftedBlameMap<T extends BlameLineLike>(
  blameLines: T[],
  baseContent: string,
  currentContent: string
): Map<number, T | undefined> {
  const result = new Map<number, T | undefined>();
  const totalLines = currentContent.split('\n').length;
  const byBaseLine = new Map(blameLines.map((b) => [b.line, b]));

  if (baseContent === currentContent) {
    for (let i = 1; i <= totalLines; i++) result.set(i, byBaseLine.get(i));
    return result;
  }

  const alignment = alignLines(baseContent, currentContent);
  for (let i = 1; i <= totalLines; i++) {
    const baseLine = alignment.get(i);
    result.set(i, baseLine !== undefined ? byBaseLine.get(baseLine) : undefined);
  }
  return result;
}
