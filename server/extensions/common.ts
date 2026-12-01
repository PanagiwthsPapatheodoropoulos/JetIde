import * as os from 'os';
import * as path from 'path';
import type * as http from 'http';
import { httpsGetBuffer } from '../lspBootstrap/lspBootstrap';
import { assertPublicResolved, stripJsonc } from './themeManager';
import * as fs from 'fs';

export const OVSX = 'https://open-vsx.org/api';
export const EXT_DIR = path.join(os.homedir(), '.jetide', 'extensions');
// Lock down webview CSP by default; set JETIDE_WEBVIEW_ALLOW_REMOTE=1 to permit remote http:/https: origins in extensions.
const ALLOW_REMOTE_WEBVIEW = process.env.JETIDE_WEBVIEW_ALLOW_REMOTE === '1';
export const WEBVIEW_CSP = ALLOW_REMOTE_WEBVIEW
  ? "default-src 'self' 'unsafe-inline' 'unsafe-eval' http: https: data: blob:; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads"
  : "default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads";
// no leading dot / dash and no ".." anywhere: "." + "." used to produce the id ".." => rmSync(~/.jetide)
export const ID_RE = /^(?![.-])(?!.*\.\.)[\w.-]{1,128}$/;
// served only through /api/ext/webview (sandboxed iframe); never from /api/ext/file in the IDE origin
export const ACTIVE_EXT = new Set(['.html', '.js', '.mjs', '.wasm']);
export const MIME: Record<string, string> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject',
  '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.map': 'application/json',
};
export const FONT_FORMAT: Record<string, string> = { '.woff2': 'woff2', '.woff': 'woff', '.ttf': 'truetype', '.otf': 'opentype', '.eot': 'embedded-opentype', '.svg': 'svg' };
export const CSS_SIZE = /^\d+(\.\d+)?(%|px|em|rem)$/;
export const CSS_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]+\)|[a-z]{3,20})$/i;
export const MAX_VSIX = 300 * 1024 * 1024;

export const arr = (v: any): any[] => (Array.isArray(v) ? v : []);
export const inside = (parent: string, child: string) => {
  const r = path.relative(parent, child);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};

/** The single choke point for every rmSync / read / serve: always a direct child of EXT_DIR. */
export const extDir = (id: string): string => {
  const root = path.resolve(EXT_DIR);
  const d = path.resolve(root, id);
  if (!ID_RE.test(id) || path.dirname(d) !== root) throw new Error('Invalid extension id');
  return d;
};

export const fileUrl = (id: string, rel: string) => `/api/ext/file?ext=${encodeURIComponent(id)}&p=${encodeURIComponent(rel.replace(/\\/g, '/'))}`;
export const webviewUrl = (id: string, rel: string) => `/api/ext/webview/${encodeURIComponent(id)}/${rel.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/')}`;

/** Like fetchText but allows up to 16 MB – needed for large extension package.json files. */
export async function fetchLargeText(u: string): Promise<string> {
  let url = await assertPublicResolved(u);
  let cur = url.href;
  for (let i = 0; i < 5; i++) {
    const r = await httpsGetBuffer(cur, 16 * 1024 * 1024, 60_000);
    if (r.status >= 300 && r.status < 400 && r.location) {
      url = await assertPublicResolved(new URL(r.location, cur).href);
      cur = url.href; continue;
    }
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
    return r.body.toString('utf8');
  }
  throw new Error('Too many redirects');
}

export async function fetchBuffer(u: string, max: number): Promise<Buffer> {
  let url = await assertPublicResolved(u);
  let cur = url.href;
  for (let i = 0; i < 5; i++) {
    const r = await httpsGetBuffer(cur, max, 120_000);
    if (r.status >= 300 && r.status < 400 && r.location) {
      url = await assertPublicResolved(new URL(r.location, cur).href);
      cur = url.href;
      continue;
    }
    if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
    return r.body;
  }
  throw new Error('Too many redirects');
}

/** package.nls.json: "%displayName%" style placeholders (very common in VSIX files). */
export const nlsOf = (dir: string): Record<string, string> => {
  try {
    const o = JSON.parse(stripJsonc(fs.readFileSync(path.join(dir, 'package.nls.json'), 'utf8')));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries<any>(o)) out[k] = typeof v === 'string' ? v : String(v?.message ?? '');
    return out;
  } catch { return {}; }
};

export const tr = (nls: Record<string, string>, v: unknown): string => {
  const s = typeof v === 'string' ? v : '';
  const m = /^%(.+)%$/.exec(s);
  return m ? (nls[m[1]] || s) : s;
};

export function readRaw(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new Error('File is too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
