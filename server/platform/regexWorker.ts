import { Worker } from 'worker_threads';

const SRC = `
const { parentPort, workerData } = require('worker_threads');
const re = new RegExp(workerData.pattern, workerData.flags);
parentPort.on('message', ({ id, text }) => {
  try {
    re.lastIndex = 0;
    const count = (text.match(re) || []).length;
    let next = '';
    if (count) { re.lastIndex = 0; next = workerData.literal ? text.replace(re, () => workerData.replacement) : text.replace(re, workerData.replacement); }
    parentPort.postMessage({ id, count, next });
  } catch (e) { parentPort.postMessage({ id, error: String((e && e.message) || e) }); }
});
`;

export interface RegexOutcome { count: number; next: string }

/** Runs match + replace off the main thread. A pattern that does not finish in \`timeoutMs\` kills the worker and yields null. */
export class RegexRunner {
  private w: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, (r: RegexOutcome | null) => void>();

  constructor(private pattern: string, private flags: string, private replacement: string, private literal: boolean, private timeoutMs = 2500) {}

  private spawn(): Worker {
    const w = new Worker(SRC, { eval: true, workerData: { pattern: this.pattern, flags: this.flags, replacement: this.replacement, literal: this.literal } });
    w.on('message', (m: { id: number; count?: number; next?: string; error?: string }) => {
      const cb = this.pending.get(m.id);
      if (!cb) return;
      this.pending.delete(m.id);
      cb(m.error ? null : { count: m.count ?? 0, next: m.next ?? '' });
    });
    w.on('error', () => this.kill());
    w.unref();
    return (this.w = w);
  }

  run(text: string): Promise<RegexOutcome | null> {
    const w = this.w ?? this.spawn();
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.pending.delete(id); this.kill(); resolve(null); }, this.timeoutMs);
      this.pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
      w.postMessage({ id, text });
    });
  }

  private kill(): void {
    const w = this.w;
    this.w = null;
    if (w) void w.terminate();
    for (const cb of this.pending.values()) cb(null);
    this.pending.clear();
  }
  close(): void { this.kill(); }
}
