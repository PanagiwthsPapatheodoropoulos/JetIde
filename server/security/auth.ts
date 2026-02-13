import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const FILE = path.join(os.homedir(), '.jetide', 'session-token');
const ROTATE_MS = 12 * 3600_000;

function load(): string {
  if (/^[\w-]{32,}$/.test(process.env.JETIDE_TOKEN || '')) return process.env.JETIDE_TOKEN!;   // Electron main may pass its own
  try {
    const t = fs.readFileSync(FILE, 'utf8').trim();
    if (/^[a-f0-9]{64}$/.test(t) && Date.now() - fs.statSync(FILE).mtimeMs < ROTATE_MS) return t;   // survives dev-server restarts
  } catch {}
  const t = crypto.randomBytes(32).toString('hex');
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, t, { mode: 0o600 }); } catch {}
  return t;
}

export const STRICT_TOKEN = process.env.JETIDE_STRICT_TOKEN === '1';
export const SESSION_TOKEN = load();
if (process.env.JETIDE_STRICT_TOKEN === '1') {   // packaged / remote: never let spawned processes inherit it
  delete process.env.JETIDE_TOKEN;
  delete process.env.JETIDE_STRICT_TOKEN;
}

export function tokenOk(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  const a = Buffer.from(v), b = Buffer.from(SESSION_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
