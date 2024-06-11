const expandedCache = new Map<string, Set<string>>();

export function getExpanded(ws: string): Set<string> {
  let s = expandedCache.get(ws);
  if (!s) {
    try { s = new Set<string>(JSON.parse(localStorage.getItem(`jetide_expanded_${ws}`) || '[]')); } catch { s = new Set<string>(); }
    expandedCache.set(ws, s);
  }
  return s;
}
export function clearExpandedCache(ws: string) { expandedCache.delete(ws); }
