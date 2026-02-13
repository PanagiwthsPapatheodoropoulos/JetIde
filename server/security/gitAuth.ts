import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const DIR = path.join(os.homedir(), '.jetide', 'askpass');
/** Per backend run. Only the git children we spawn ever receive it. */
export const ASKPASS_SECRET = crypto.randomBytes(24).toString('hex');

const MAIN_JS = `const http = require('http');
const prompt = process.argv[2] || '';
const body = JSON.stringify({ prompt, secret: process.env.JETIDE_ASKPASS_SECRET, op: process.env.JETIDE_OP || '' });
const req = http.request({
  host: '127.0.0.1', port: Number(process.env.JETIDE_ASKPASS_PORT), path: '/api/git/askpass', method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
}, (res) => {
  let d = '';
  res.on('data', (c) => (d += c));
  res.on('end', () => {
    try {
      const j = JSON.parse(d);
      if (!j.success || j.cancelled) process.exit(1);
      process.stdout.write(String(j.value == null ? '' : j.value) + '\\n');
      process.exit(0);
    } catch { process.exit(1); }
  });
});
req.on('error', () => process.exit(1));
req.end(body);
`;
// Same approach as VS Code: git (also Git for Windows) runs a #!/bin/sh script; the node path travels in env vars, so no quoting problems.
const SH = '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "$JETIDE_ASKPASS_NODE" "$JETIDE_ASKPASS_MAIN" "$@"\n';

let files: { sh: string; main: string; node: string } | null = null;
const fwd = (p: string) => p.replace(/\\/g, '/');

export function askpassFiles(): { sh: string; main: string; node: string } {
  if (files) return files;
  fs.mkdirSync(DIR, { recursive: true });
  const sh = path.join(DIR, 'askpass.sh');
  const main = path.join(DIR, 'askpass-main.cjs');
  const put = (f: string, text: string, mode?: number) => {
    let cur = '';
    try { cur = fs.readFileSync(f, 'utf8'); } catch {}
    if (cur !== text) fs.writeFileSync(f, text, mode ? { mode } : undefined);
    if (mode && process.platform !== 'win32') { try { fs.chmodSync(f, mode); } catch {} }
  };
  put(main, MAIN_JS);
  put(sh, SH, 0o755);
  return (files = { sh: fwd(sh), main: fwd(main), node: fwd(process.execPath) });
}

export function secretOk(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const a = Buffer.from(v), b = Buffer.from(ASKPASS_SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

type Answer = { value?: string; cancelled?: boolean };
const pending = new Map<string, { resolve: (a: Answer) => void; timer: NodeJS.Timeout }>();

/** Shows the prompt in every open window; resolves with the first answer (or cancelled after 2 minutes / when no window is connected). */
export function askClient(prompt: string, op: string, broadcast: (m: object) => number): Promise<Answer> {
  return new Promise((resolve) => {
    const id = crypto.randomBytes(8).toString('hex');
    if (broadcast({ type: 'git-prompt', id, prompt, op }) === 0) { resolve({ cancelled: true }); return; }
    const timer = setTimeout(() => { pending.delete(id); resolve({ cancelled: true }); }, 120_000);
    pending.set(id, { resolve, timer });
  });
}

export function answerPrompt(id: string, value: string | undefined, cancelled: boolean): boolean {
  const p = pending.get(id);
  if (!p) return false;
  clearTimeout(p.timer);
  pending.delete(id);
  p.resolve(cancelled ? { cancelled: true } : { value: value ?? '' });
  return true;
}
