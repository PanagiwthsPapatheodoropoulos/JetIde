import './platform/hostBridge';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { setupBackend, handleApiRequest, shutdownAllServers, bootWarmup, isTrustedRequest } from './backendServer';
import { stopAllHosts } from './extHost/extHost';
import { logCrash, logLine } from './platform/crashLog';
import { ptyAvailable } from './terminal/ptyManager';
import { SESSION_TOKEN, STRICT_TOKEN, tokenOk } from './security/auth';
import { buildCsp } from './security/csp';
import { closeRemote } from './remote/remote';

const PORT = Number(process.env.JETIDE_PORT) || 5174;
const here = path.dirname(fileURLToPath(import.meta.url));

// Packaged app: the backend also serves the built UI (so /api is same-origin, no file:// and no webSecurity:false).
const STATIC_DIR = process.env.JETIDE_SERVE_UI === '1'
  ? [process.env.JETIDE_STATIC_DIR, path.resolve(here, '../dist'), path.resolve(here, '../../dist')]
      .map((d) => (d ? path.resolve(d) : d))
      .find((d): d is string => !!d && fs.existsSync(path.join(d, 'index.html')))
  : undefined;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.jpeg': 'image/jpeg', '.txt': 'text/plain; charset=utf-8', '.mp3': 'audio/mpeg', '.otf': 'font/otf',
};
const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

function serveStatic(req: http.IncomingMessage, res: http.ServerResponse): boolean {
  if (!STATIC_DIR || (req.method !== 'GET' && req.method !== 'HEAD')) return false;
  // the page carries the session token: never hand it to a DNS-rebound host
  if (!isTrustedRequest(req)) { res.writeHead(403); res.end(); return true; }
  let rel: string;
  try { rel = decodeURIComponent(new URL(req.url || '/', 'http://x').pathname); } catch { res.writeHead(400); res.end(); return true; }
  let file = path.resolve(STATIC_DIR, '.' + rel);
  if (file !== STATIC_DIR && !file.startsWith(STATIC_DIR + path.sep)) { res.writeHead(403); res.end(); return true; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(rel)) { res.writeHead(404); res.end(); return true; }      // missing asset: never answer with index.html
    file = path.join(STATIC_DIR, 'index.html');                                 // SPA route
  }
  if (path.basename(file) === 'index.html') {
    if (STRICT_TOKEN && !tokenOk(req.headers['x-jetide-token'])) { res.writeHead(403); res.end(); return true; }   // the page embeds the session token
    const html = fs.readFileSync(file, 'utf8').replace('<head>', `<head>\n<meta name="jetide-token" content="${SESSION_TOKEN}">`);
    res.writeHead(200, { ...SEC, 'Content-Type': MIME['.html'], 'Cache-Control': 'no-store', 'Content-Security-Policy': buildCsp({ header: true }) });
    res.end(req.method === 'HEAD' ? undefined : html);
    return true;
  }
  res.writeHead(200, {
    ...SEC,
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': rel.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  if (req.method === 'HEAD') { res.end(); return true; }
  const stream = fs.createReadStream(file);
  stream.on('error', () => { try { res.destroy(); } catch {} });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    if (await handleApiRequest(req, res)) return;
    if ((req.url || '').startsWith('/api/')) {            // an endpoint nobody implements must never be answered with the SPA
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: `Unknown endpoint ${(req.url || '').split('?')[0]}` }));
      return;
    }
    if (serveStatic(req, res)) return;
    res.writeHead(404); res.end();
  } catch (e) {
    console.error('[server] unhandled', e);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});

setupBackend(server);

server.on('error', (e: any) => {
  console.error(e?.code === 'EADDRINUSE'
    ? `[jetide] port ${PORT} is already in use (set JETIDE_PORT to use another one)`
    : `[jetide] server error: ${e?.message}`);
  process.exit(1);
});

// loopback only: never expose fs/terminal/run endpoints on the network
server.listen(PORT, '127.0.0.1', () => {
  console.log(`[jetide] backend on http://127.0.0.1:${PORT}${STATIC_DIR ? ` (serving UI from ${STATIC_DIR})` : ''}`);
  bootWarmup();
  void ptyAvailable();
});

let stopping = false;
const stop = async () => {
  if (stopping) return;
  stopping = true;
  try { await Promise.race([stopAllHosts(), new Promise((r) => setTimeout(r, 2500))]); } catch {}
  try { shutdownAllServers(); } catch {}
  server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
process.on('message', (m: any) => {
  if (m?.type === 'shutdown') stop();
  else if (m?.type === 'remote-closed') closeRemote(Number(m.port));
});
// remote backend started over SSH: the session ending (stdin EOF) must stop it, otherwise it lingers on the host
if (process.env.JETIDE_EXIT_ON_STDIN_CLOSE === '1') {
  process.stdin.resume();
  process.stdin.on('end', stop);
  process.stdin.on('close', stop);
}

// A reset client socket is not a corrupted process; anything else is: log (sync), kill child servers, exit non-zero.
// `concurrently --restart-tries` (dev) and Electron main (packaged) respawn a clean backend.
const BENIGN = new Set(['ECONNRESET', 'EPIPE', 'ECONNABORTED', 'ERR_STREAM_WRITE_AFTER_END', 'ERR_STREAM_DESTROYED']);
let dying = false;
process.on('uncaughtException', (e: any) => {
  if (e && BENIGN.has(e.code)) { logLine('warn', `ignored ${e.code}`, e); return; }
  console.error('[server] uncaughtException - exiting so the supervisor restarts a clean backend', e);
  logCrash('uncaughtException', e);
  if (dying) return;
  dying = true;
  try { shutdownAllServers(); } catch {}
  setTimeout(() => process.exit(1), 400);
});
process.on('unhandledRejection', (e) => { console.error('[server] unhandledRejection', e); logCrash('unhandledRejection', e); });