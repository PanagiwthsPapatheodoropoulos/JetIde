const mtimes = new Map<string, number>();
const chains = new Map<string, Promise<unknown>>();
const key = (p: string) => p.replace(/\\/g, '/').toLowerCase();

export const noteMtime = (p: string, m?: number) => { if (typeof m === 'number') mtimes.set(key(p), m); };
export const knownMtime = (p: string): number | undefined => mtimes.get(key(p));

export type WriteResult = 'ok' | 'conflict' | 'error';

/** Writes are serialised per file and carry the mtime the editor last saw, so external changes are never silently overwritten. */
export function safeWrite(filePath: string, content: string, force = false, enc?: { encoding?: string; bom?: boolean }): Promise<WriteResult> {
  const k = key(filePath);
  const run = async (): Promise<WriteResult> => {
    try {
      const res = await fetch('/api/fs/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filePath, content, baseMtime: mtimes.get(k), force, encoding: enc?.encoding, bom: enc?.bom }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.status === 409 || d.conflict) return 'conflict';
      if (!d.success) return 'error';
      noteMtime(filePath, d.mtimeMs);
      return 'ok';
    } catch { return 'error'; }
  };
  const next = (chains.get(k) ?? Promise.resolve()).then(run, run);
  chains.set(k, next);
  void next.finally(() => { if (chains.get(k) === next) chains.delete(k); });
  return next as Promise<WriteResult>;
}
