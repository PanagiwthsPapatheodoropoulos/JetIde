import type * as http from 'http';

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

/**
 * Refuses cross-site requests (CSRF) and DNS-rebinding against the local API.
 * Allowed: same-origin browser calls and non-browser clients (no Origin header).
 * Set JETIDE_ALLOW_REMOTE=1 when you deliberately serve the IDE on a LAN / remote host.
 */
export function isTrustedRequest(req: http.IncomingMessage): boolean {
  const site = String(req.headers['sec-fetch-site'] || '');
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const host = String(req.headers.host || '');
  if (process.env.JETIDE_ALLOW_REMOTE !== '1' && !LOOPBACK.test(host.replace(/:\d+$/, ''))) return false;
  const origin = req.headers.origin;
  if (origin === 'null') return false;
  if (origin) { try { if (new URL(String(origin)).host !== host) return false; } catch { return false; } }
  return true;
}
