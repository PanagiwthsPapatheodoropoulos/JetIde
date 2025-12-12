import * as fs from 'fs';
import * as path from 'path';
import * as dns from 'dns';
import * as https from 'https';
import * as http from 'http';
import * as tls from 'tls';
import * as zlib from 'zlib';
import * as crypto from 'crypto';
import { execFile } from 'child_process';
import { bootstrapErrors, dedupe, ensureDir, runAsync, setStatus, JETIDE_LSP_HOME } from './common';

// ============================================================================
// Download, proxy, SSRF validation & checksum helpers
// ============================================================================
/** HTTPS_PROXY / HTTP_PROXY / NO_PROXY support via a CONNECT tunnel (no extra dependency). */
function proxyAgentFor(target: string): https.Agent | undefined {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
  if (!raw) return undefined;
  const host = new URL(target).hostname.toLowerCase();
  const skip = (process.env.NO_PROXY || process.env.no_proxy || '').split(',')
    .map((s) => s.trim().toLowerCase().replace(/^\*?\./, '')).filter(Boolean);
  if (skip.includes('*') || skip.some((s) => host === s || host.endsWith('.' + s))) return undefined;
  let proxy: URL;
  try { proxy = new URL(/^\w+:\/\//.test(raw) ? raw : `http://${raw}`); } catch { return undefined; }
  const agent = new https.Agent();
  (agent as any).createConnection = (opts: any, cb: (err: Error | null, socket?: any) => void) => {
    const headers: Record<string, string> = {};
    if (proxy.username) {
      headers['Proxy-Authorization'] = 'Basic ' +
        Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`).toString('base64');
    }
    const req = http.request({ host: proxy.hostname, port: Number(proxy.port) || 80, method: 'CONNECT', path: `${opts.host}:${opts.port || 443}`, headers });
    req.once('connect', (res, socket) => {
      if (res.statusCode !== 200) { socket.destroy(); cb(new Error(`Proxy CONNECT failed (${res.statusCode})`)); return; }
      cb(null, tls.connect({ socket, servername: opts.servername || opts.host }));
    });
    req.once('error', (e) => cb(e));
    req.end();
  };
  return agent;
}

export function isPrivateAddr(ip: string): boolean {
  if (!ip) return true;
  ip = ip.toLowerCase();
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
    if (ip.includes(':')) return true;                       // hex-form mapped address (::ffff:7f00:1): refuse
  }
  if (ip.includes(':')) {                                    // IPv6
    return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || /^ff/.test(ip);
  }
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) return true;   // unparsable: refuse
  const [a, b] = parts;
  if (a === 127 || a === 10 || a === 0 || a >= 224) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;        // CGNAT
  if (a === 198 && (b === 18 || b === 19)) return true;
  return false;
}

function publicOnlyLookup(hostname: string, options: any, cb: (err: Error | null, address: string | any[], family: number) => void): void {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) { cb(err, address, family); return; }
    const addrs = Array.isArray(address) ? address : [{ address: address as string, family }];
    for (const a of addrs) {
      if (isPrivateAddr(a.address)) {
        cb(new Error(`DNS rebinding rejected: ${hostname} resolved to private address ${a.address}`), '', 4);
        return;
      }
    }
    cb(null, address, family);
  });
}

/** Proxy-aware GET that does NOT follow redirects (callers validate each hop). */
export function httpsGetBuffer(
  url: string,
  maxBytes = 2 * 1024 * 1024,
  timeoutMs = 20000,
  customHeaders?: Record<string, string>
): Promise<{ status: number; location?: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'JetIDE', ...customHeaders }, agent: proxyAgentFor(url), lookup: publicOnlyLookup },
      (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new Error('Response too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ status: res.statusCode || 0, location: res.headers.location, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timed out')));
  });
}

export function httpsGetJson(url: string, redirects = 0): Promise<any> {
  return new Promise((resolve, reject) => {
    if (redirects > 5) { reject(new Error('Too many redirects')); return; }
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    const auth = token && new URL(url).hostname === 'api.github.com' ? { Authorization: `Bearer ${token}` } : {};
    const req = https.get(url, { headers: { 'User-Agent': 'JetIDE-Bootstrap', Accept: 'application/vnd.github+json', ...auth }, agent: proxyAgentFor(url) }, (res) => {
      if (res.statusCode && [301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        httpsGetJson(res.headers.location, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}: ${url}${res.statusCode === 403 ? ' (GitHub rate limit? set GITHUB_TOKEN)' : ''}`));
        return;
      }
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); } });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error(`Timed out: ${url}`)));
  });
}

export async function httpsGetText(url: string, max = 64 * 1024): Promise<string | null> {
  let cur = url;
  for (let i = 0; i < 5; i++) {
    const r = await httpsGetBuffer(cur, max, 15000).catch(() => null);
    if (!r) return null;
    if (r.status >= 300 && r.status < 400 && r.location) { cur = new URL(r.location, cur).href; continue; }
    return r.status === 200 ? r.body.toString('utf8') : null;
  }
  return null;
}

export function downloadFile(url: string, destPath: string, redirectCount = 0): Promise<void> {
  if (redirectCount > 5) return Promise.reject(new Error(`Too many redirects: ${url}`));
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'JetIDE-Bootstrap' }, agent: proxyAgentFor(url) }, (res) => {
      if (res.statusCode && [301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        downloadFile(res.headers.location, destPath, redirectCount + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`Download failed (${res.statusCode}): ${url}`));
        return;
      }
      const partPath = `${destPath}.part`;
      const fileStream = fs.createWriteStream(partPath);
      const fail = (e: Error) => { try { fs.rmSync(partPath, { force: true }); } catch {} reject(e); };
      res.pipe(fileStream);
      res.on('error', fail);
      res.on('close', () => { if (!res.complete) fail(new Error(`Download aborted: ${url}`)); });
      fileStream.on('finish', () => fileStream.close(() => {
        try { fs.renameSync(partPath, destPath); resolve(); } catch (e: any) { fail(e); }
      }));
      fileStream.on('error', fail);
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error(`Download timed out: ${url}`)));
  });
}

/** Extracts .tar.gz or .zip (bsdtar auto-detects). The archive must live inside destDir. */
export function extractTarGz(archivePath: string, destDir: string): Promise<void> {
  ensureDir(destDir);
  if (/\.zip$/i.test(archivePath) && process.platform === 'linux') {
    return new Promise((resolve, reject) =>
      execFile('unzip', ['-q', '-o', archivePath, '-d', destDir], { windowsHide: true }, (e) => (e ? reject(new Error('unzip is required to extract .zip archives')) : resolve())));
  }
  const rel = path.relative(destDir, archivePath);
  const sameDir = !rel.startsWith('..') && !path.isAbsolute(rel);
  return new Promise((resolve, reject) =>
    execFile('tar', ['-xf', sameDir ? rel : archivePath, '-C', '.'], { cwd: destDir, windowsHide: true }, (e) => (e ? reject(e) : resolve()))
  );
}

/** Reads one text entry out of a .jar/.zip (central directory + inflate, no dependencies). */
export function readZipText(file: string, entry: string): string | null {
  let fd = -1;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) return null;
    const total = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOff = tail.readUInt32LE(eocd + 16);
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOff);
    let p = 0;
    for (let i = 0; i < total && p + 46 <= cd.length; i++) {
      if (cd.readUInt32LE(p) !== 0x02014b50) break;
      const method = cd.readUInt16LE(p + 10);
      const csize = cd.readUInt32LE(p + 20);
      const nlen = cd.readUInt16LE(p + 28), elen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
      const lho = cd.readUInt32LE(p + 42);
      if (cd.toString('utf8', p + 46, p + 46 + nlen) === entry) {
        const lh = Buffer.alloc(30);
        fs.readSync(fd, lh, 0, 30, lho);
        const dataOff = lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
        const data = Buffer.alloc(csize);
        fs.readSync(fd, data, 0, csize, dataOff);
        return (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
      }
      p += 46 + nlen + elen + clen;
    }
  } catch {} finally {
    if (fd >= 0) try { fs.closeSync(fd); } catch {}
  }
  return null;
}

function hashFile(file: string, algo: 'sha256' | 'sha1'): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash(algo);
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

/** "<url>.sha256" / "<url>.sha1" sidecar (Eclipse, Maven Central ...). Returns "sha256:<hex>" or null. */
export async function fetchSidecarDigest(url: string): Promise<string | null> {
  for (const algo of ['sha256', 'sha1'] as const) {
    const t = await httpsGetText(`${url}.${algo}`);
    const m = t && /\b([a-f0-9]{40,64})\b/i.exec(t);
    if (m && m[1].length === (algo === 'sha256' ? 64 : 40)) return `${algo}:${m[1]}`;
  }
  return null;
}

/** Deletes the file and throws when the digest is missing (unless overridden) or wrong. `expected` = "sha256:<hex>" | "<hex>". */
export async function assertDigest(file: string, expected: string | undefined | null, label: string): Promise<void> {
  if (!expected) {
    if (process.env.JETIDE_ALLOW_UNVERIFIED === '1') { console.warn(`[lspBootstrap] ${label}: no checksum published - installing UNVERIFIED (JETIDE_ALLOW_UNVERIFIED=1)`); return; }
    fs.rmSync(file, { force: true });
    throw new Error(`${label}: no checksum available, refusing an unverified download (set JETIDE_ALLOW_UNVERIFIED=1 to override)`);
  }
  const m = /^(?:(sha256|sha1):)?([a-f0-9]{40,64})$/i.exec(expected.trim());
  if (!m) { fs.rmSync(file, { force: true }); throw new Error(`${label}: unreadable checksum`); }
  const algo = (m[1]?.toLowerCase() as 'sha256' | 'sha1' | undefined) ?? (m[2].length === 40 ? 'sha1' : 'sha256');
  const actual = await hashFile(file, algo);
  if (actual.toLowerCase() !== m[2].toLowerCase()) {
    fs.rmSync(file, { force: true });
    throw new Error(`${label}: checksum mismatch (expected ${m[2].slice(0, 12)}..., got ${actual.slice(0, 12)}...)`);
  }
}

export function findFileIn(dir: string, names: string[], depth = 5): string | null {
  if (depth < 0) return null;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isFile() && names.includes(e.name)) return full;
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const r = findFileIn(path.join(dir, e.name), names, depth - 1);
      if (r) return r;
    }
  } catch {}
  return null;
}

export async function ensureGithubTool(o: {
  key: string; dirName: string; repo: string; pick: (assetName: string) => boolean; find: () => string | null;
}): Promise<string | null> {
  const cached = o.find();
  if (cached) return cached;
  if (process.env.JETIDE_NO_LSP_DOWNLOAD === '1') return null;
  return dedupe(o.key, async () => {
    setStatus(o.key, 'installing');
    const dir = path.join(JETIDE_LSP_HOME, o.dirName);
    try {
      const rel = await httpsGetJson(`https://api.github.com/repos/${o.repo}/releases/latest`);
      const asset = (rel.assets || []).find((a: any) => o.pick(a.name));
      if (!asset) throw new Error(`no ${o.key} build for ${process.platform}-${process.arch}`);
      fs.rmSync(dir, { recursive: true, force: true });
      ensureDir(dir);
      const archive = path.join(dir, asset.name);
      await downloadFile(asset.browser_download_url, archive);
      let digest: string | undefined = asset.digest;
      if (!digest) {   // older releases have no API digest: use the checksum file the project publishes instead of a hardcoded (soon stale) hash
        const side = (rel.assets || []).find((a: any) => a.name === `${asset.name}.sha256` || a.name === `${asset.name}.sha256sum` || a.name === 'checksums.txt' || a.name === 'SHA256SUMS');
        const text = side ? await httpsGetText(side.browser_download_url, 256 * 1024) : null;
        const line = side && side.name.startsWith(asset.name) ? text : text?.split(/\r?\n/).find((l) => l.includes(asset.name));
        const m = line && /\b([a-f0-9]{64})\b/i.exec(line);
        if (m) digest = `sha256:${m[1]}`;
      }
      await assertDigest(archive, digest, o.key);
      await extractTarGz(archive, dir);                      // bsdtar reads .zip and .tar.gz
      fs.rmSync(archive, { force: true });
      fs.writeFileSync(path.join(dir, '.complete'), new Date().toISOString());
      const bin = o.find();
      if (bin && process.platform !== 'win32') { try { fs.chmodSync(bin, 0o755); } catch {} }
      setStatus(o.key, bin ? 'idle' : 'failed');
      return bin;
    } catch (e: any) {
      console.error(`[lspBootstrap] ${o.key} install failed: ${e?.message || e}`);
      bootstrapErrors.set(o.key, String(e?.message || e));
      setStatus(o.key, 'failed');
      return null;
    }
  });
}
