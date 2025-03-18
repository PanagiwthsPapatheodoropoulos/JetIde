const key = (ws: string) => `jetide_recent_files_${ws}`;

export function readRecentFiles(ws: string): Array<{ path: string; name: string }> {
  try { const v = JSON.parse(localStorage.getItem(key(ws)) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
}

export function pushRecentFile(ws: string, path: string, name: string): void {
  if (!ws || !path) return;
  try {
    const next = [{ path, name }, ...readRecentFiles(ws).filter((f) => f.path.toLowerCase() !== path.toLowerCase())].slice(0, 30);
    localStorage.setItem(key(ws), JSON.stringify(next));
  } catch {}
}
