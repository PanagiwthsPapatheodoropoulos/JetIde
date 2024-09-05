/** Subsequence match score (higher = better, -1 = no match). Rewards word starts (separators / camelCase) and consecutive letters. */
export function fuzzyScore(query: string, text: string, queryLower = query.toLowerCase(), textLower = text.toLowerCase()): number {
  const q = queryLower;
  const t = textLower;
  if (!q) return 0;
  let ti = 0, score = 0, streak = 0, first = -1;
  for (let qi = 0; qi < q.length; qi++) {
    const found = t.indexOf(q[qi], ti);
    if (found < 0) return -1;
    if (first < 0) first = found;
    const boundary =
      found === 0 || /[\\/._\- ]/.test(t[found - 1]) ||
      (text[found] !== text[found].toLowerCase() && text[found - 1] === text[found - 1].toLowerCase());   // camelCase hump
    streak = qi > 0 && found === ti ? streak + 1 : 0;
    score += 10 + (boundary ? 15 : 0) + streak * 8 - Math.min(found - ti, 10);
    ti = found + 1;
  }
  return score - first - Math.floor(t.length / 8);
}
