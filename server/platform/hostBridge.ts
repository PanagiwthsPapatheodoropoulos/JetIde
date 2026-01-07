/**
 * Host bridge for the Tauri shell. MUST be the very first import of server/index.ts.
 *  1. process.send / process.on('message') over stdout/stdin lines (Tauri has no Node IPC channel).
 *  2. Cookie auth: the shell's first navigation is `/?boot=<token>`. We answer 302 + an HttpOnly cookie, and every later
 *     request / WebSocket carrying that cookie is treated as if it had the X-JetIDE-Token header (what Electron injected).
 */
import * as http from 'http';
import * as crypto from 'crypto';
import { createInterface } from 'readline';

const MARK = process.env.JETIDE_HOST_MARK || '@@JETIDE@@';
delete process.env.JETIDE_HOST_MARK;                 // children (terminals, LSPs, git) must not learn the nonce
const hostStdio = process.env.JETIDE_HOST_STDIO === '1';
delete process.env.JETIDE_HOST_STDIO;
const TOKEN = process.env.JETIDE_TOKEN || '';          // read BEFORE auth.ts (this file is imported first)
const STRICT = process.env.JETIDE_STRICT_TOKEN === '1';

if (hostStdio && typeof process.send !== 'function') {
  (process as any).send = (msg: unknown, _h?: unknown, _o?: unknown, cb?: (e: Error | null) => void): boolean => {
    try { process.stdout.write(`${MARK}${JSON.stringify(msg)}\n`, (e) => cb?.(e ?? null)); return true; }
    catch (e) { cb?.(e as Error); return false; }
  };
  try { (process as any).connected = true; } catch {}
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    try { const m = JSON.parse(line); if (m && typeof m === 'object') (process as any).emit('message', m, undefined); } catch {}
  });
  // the desktop shell died or closed our stdin: shut the language servers down instead of leaking them
  rl.on('close', () => {
    try { (process as any).emit('message', { type: 'shutdown' }, undefined); } catch {}
    setTimeout(() => process.exit(0), 4000);
  });
}

if (STRICT && TOKEN) {
  const cookieValue = (port: string) => crypto.createHmac('sha256', TOKEN).update(`jetide-cookie|${port}`).digest('hex');
  const safeEq = (a: string, b: string): boolean => {
    const x = Buffer.from(a), y = Buffer.from(b);
    return x.length === y.length && crypto.timingSafeEqual(x, y);
  };
  const cookieOf = (req: http.IncomingMessage, name: string): string => {
    const h = req.headers.cookie;
    if (!h) return '';
    for (const part of h.split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return '';
  };

  /** true = the response was already sent (boot redirect) */
  const authenticate = (req: http.IncomingMessage, res?: http.ServerResponse): boolean => {
    if (req.headers['x-jetide-token']) return false;
    const port = /:(\d+)$/.exec(String(req.headers.host || ''))?.[1] || '80';   // the port the BROWSER used (tunnels differ)
    const want = cookieValue(port);
    if (res && req.method === 'GET' && typeof req.url === 'string' && req.url.includes('boot=')) {
      try {
        const u = new URL(req.url, 'http://127.0.0.1');
        const boot = u.searchParams.get('boot');
        if (boot && safeEq(boot, TOKEN)) {
          u.searchParams.delete('boot');
          res.writeHead(302, {
            Location: u.pathname + u.search,
            'Set-Cookie': `jetide_auth_${port}=${want}; Path=/; HttpOnly; SameSite=Strict`,
            'Cache-Control': 'no-store',
          });
          res.end();
          return true;
        }
      } catch {}
    }
    // cookies are NOT port-isolated: only accept them from our own origin (or a top-level navigation).
    // Empty header (old WebKit) falls through to the cookie check.
    const sfs = String(req.headers['sec-fetch-site'] || '');
    if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;
    if (safeEq(cookieOf(req, `jetide_auth_${port}`), want)) req.headers['x-jetide-token'] = TOKEN;
    return false;
  };

  const origEmit = http.Server.prototype.emit;
  (http.Server.prototype as any).emit = function (this: http.Server, ev: string | symbol, ...args: any[]) {
    if (ev === 'request') { if (authenticate(args[0], args[1])) return true; }
    else if (ev === 'upgrade') authenticate(args[0]);
    return (origEmit as any).call(this, ev, ...args);
  };
}

export {};
