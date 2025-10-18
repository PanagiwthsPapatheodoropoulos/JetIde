import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';
import { stripJsonc } from './themeManager';
import { arr, inside } from './common';

export function safeEntryPath(dest: string, entryName: string): string {
  const n = entryName.replace(/\\/g, '/');
  if (n.includes('\0') || /^([a-zA-Z]:|\/)/.test(n) || n.split('/').includes('..')) throw new Error(`Unsafe path in archive: ${entryName}`);
  const root = path.resolve(dest);
  const out = path.resolve(root, n);
  const rel = path.relative(root, out);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error(`Path traversal attempt in archive: ${entryName}`);
  return out;
}

/** A .vsix is a zip: everything useful lives under "extension/". No dependency needed. */
export function unzip(buf: Buffer, dest: string, strip = 'extension/'): void {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('Not a valid .vsix file');
  const totalEntries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const MAX_ENTRIES = 20_000, MAX_TOTAL = 500 * 1024 * 1024;
  let total = 0, count = 0;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    if (++count > MAX_ENTRIES) throw new Error('Archive has too many entries');
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const mode = (buf.readUInt32LE(p + 38) >>> 16) & 0o170000;
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen).replace(/\\/g, '/');   // some Windows tools write "extension\package.json"
    p += 46 + nlen + elen + clen;
    if (mode === 0o120000) continue;                                  // never create symlinks from an archive
    if (!name.startsWith(strip) || name.endsWith('/') || (method !== 0 && method !== 8)) continue;
    const out = safeEntryPath(dest, name.slice(strip.length));
    const dataStart = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(dataStart, dataStart + csize);
    const data = method === 8 ? (raw.length === 0 ? Buffer.alloc(0) : zlib.inflateRawSync(raw, { maxOutputLength: 200 * 1024 * 1024 })) : raw;
    total += data.length;
    if (total > MAX_TOTAL) throw new Error('Archive is too large when extracted');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
}

export function loadLocalTheme(dir: string, file: string, depth: number): any {
  if (!inside(dir, file)) throw new Error('Theme path escapes the extension');
  const raw = JSON.parse(stripJsonc(fs.readFileSync(file, 'utf8')));
  if (typeof raw.include === 'string' && depth < 3) {
    const base = loadLocalTheme(dir, path.resolve(path.dirname(file), raw.include), depth + 1);
    return {
      ...base, ...raw,
      colors: { ...base.colors, ...raw.colors },
      tokenColors: [...arr(base.tokenColors), ...arr(raw.tokenColors)],
      semanticTokenColors: { ...(base.semanticTokenColors || {}), ...(raw.semanticTokenColors || {}) },
    };
  }
  return raw;
}

export const resolveIconPath = (icon: any): string => {
  if (!icon) return '';
  if (typeof icon === 'string') return icon;
  if (typeof icon === 'object') {
    return icon.dark || icon.light || Object.values(icon)[0] || '';
  }
  return '';
};

export function findEntryHtml(dir: string, viewId?: string, containerId?: string): string | null {
  const common = [
    'webview-ui/build/index.html',
    'dist/webview/index.html',
    'webview/index.html',
    'gui/build/index.html',
    'gui/dist/index.html',
    'gui/index.html',
    'build/index.html',
    'dist/index.html',
    'media/index.html',
    'media/main.html',
    'out/webview/index.html',
    'out/media/index.html',
    'out/index.html',
    'web/index.html',
    'public/index.html',
    'index.html',
  ];
  for (const c of common) {
    if (fs.existsSync(path.join(dir, c))) return c;
  }

  // Dynamic deep search across extension subdirectories up to depth 4
  const htmlFiles: string[] = [];
  function walk(current: string, depth: number) {
    if (depth > 4) return;
    try {
      const entries = fs.readdirSync(current, { withFileTypes: true });
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name === '.git' || e.name === '.vscode-test') continue;
        const full = path.join(current, e.name);
        if (e.isDirectory()) {
          walk(full, depth + 1);
        } else if (e.isFile() && e.name.toLowerCase().endsWith('.html')) {
          htmlFiles.push(path.relative(dir, full).replace(/\\/g, '/'));
        }
      }
    } catch {}
  }
  walk(dir, 0);

  if (htmlFiles.length === 0) return null;
  if (htmlFiles.length === 1) return htmlFiles[0];

  const targetWords = [viewId, containerId].filter(Boolean).map((w) => w!.toLowerCase());
  for (const word of targetWords) {
    const m = htmlFiles.find((f) => f.toLowerCase().includes(word));
    if (m) return m;
  }

  const prioritized = htmlFiles.find((f) => /build|dist|media|webview|gui/i.test(f) && /index\.html$|main\.html$/i.test(f));
  if (prioritized) return prioritized;

  return htmlFiles[0];
}
