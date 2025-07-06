import { httpsGetBuffer } from '../lspBootstrap/lspBootstrap';

// ============================ crates.io ============================
const crateCache = new Map<string, { t: number; v: string | null }>();

export async function latestCrates(names: string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {}; const todo: string[] = [];
  for (const n of names) { const hit = crateCache.get(n); if (hit && Date.now() - hit.t < 3_600_000) out[n] = hit.v; else todo.push(n); }
  for (let i = 0; i < todo.length; i += 6) {
    await Promise.all(todo.slice(i, i + 6).map(async (n) => {
      let v: string | null = null;
      try {
        const r = await httpsGetBuffer(`https://crates.io/api/v1/crates/${n}`, 4 * 1024 * 1024, 10_000);
        if (r.status === 200) { const c = JSON.parse(r.body.toString('utf8')).crate; v = c?.max_stable_version || c?.max_version || null; }
      } catch {}
      crateCache.set(n, { t: v ? Date.now() : Date.now() - 3_480_000, v });   // failures are retried after ~2 min
      out[n] = v;
    }));
  }
  return out;
}
