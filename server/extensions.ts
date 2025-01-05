import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import type * as http from 'http';
import { httpsGetBuffer } from './lspBootstrap';
import { fetchText, assertPublicResolved, convert, save, stripJsonc, removeThemesBySource } from './themeManager';

const OVSX = 'https://open-vsx.org/api';
const EXT_DIR = path.join(os.homedir(), '.jetide', 'extensions');
const ID_RE = /^[\w.-]+$/;
const MIME: Record<string, string> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.eot': 'application/vnd.ms-fontobject',
};
const FONT_FORMAT: Record<string, string> = { '.woff2': 'woff2', '.woff': 'woff', '.ttf': 'truetype', '.otf': 'opentype', '.eot': 'embedded-opentype', '.svg': 'svg' };
const CSS_SIZE = /^\d+(\.\d+)?(%|px|em|rem)$/;
const CSS_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%/]+\)|[a-z]{3,20})$/i;
const MAX_VSIX = 150 * 1024 * 1024;
const arr = (v: any): any[] => (Array.isArray(v) ? v : []);
const inside = (parent: string, child: string) => {
  const r = path.relative(parent, child);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};
const extDir = (id: string) => path.join(EXT_DIR, id);
const fileUrl = (id: string, rel: string) => `/api/ext/file?ext=${encodeURIComponent(id)}&p=${encodeURIComponent(rel.replace(/\\/g, '/'))}`;

async function fetchBuffer(u: string, max: number): Promise<Buffer> {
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

/** A .vsix is a zip: everything useful lives under "extension/". No dependency needed. */
function unzip(buf: Buffer, dest: string, strip = 'extension/'): void {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('Not a valid .vsix file');
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let written = 0;
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), elen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nlen).replace(/\\/g, '/');   // some Windows tools write "extension\package.json"
    p += 46 + nlen + elen + clen;
    if (!name.startsWith(strip) || name.endsWith('/') || (method !== 0 && method !== 8)) continue;
    const out = path.resolve(dest, name.slice(strip.length));
    if (!inside(dest, out)) continue;                                   // zip-slip guard
    const dataStart = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(dataStart, dataStart + csize);
    const data = method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: 200 * 1024 * 1024 }) : raw;
    written += data.length;
    if (written > 400 * 1024 * 1024) throw new Error('Extension is too large');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
  }
}

function loadLocalTheme(dir: string, file: string, depth: number): any {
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

const readMeta = (id: string): any => { try { return JSON.parse(fs.readFileSync(path.join(extDir(id), '.jetide-meta.json'), 'utf8')); } catch { return null; } };

/** package.nls.json: "%displayName%" style placeholders (very common in VSIX files). */
const nlsOf = (dir: string): Record<string, string> => {
  try {
    const o = JSON.parse(stripJsonc(fs.readFileSync(path.join(dir, 'package.nls.json'), 'utf8')));
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries<any>(o)) out[k] = typeof v === 'string' ? v : String(v?.message ?? '');
    return out;
  } catch { return {}; }
};
const tr = (nls: Record<string, string>, v: unknown): string => {
  const s = typeof v === 'string' ? v : '';
  const m = /^%(.+)%$/.exec(s);
  return m ? (nls[m[1]] || s) : s;
};

const installing = new Set<string>();

/** Single install pipeline for Open VSX downloads AND user supplied .vsix files. */
export async function installFromVsixBuffer(vsix: Buffer, hint: { namespace?: string; name?: string; meta?: any } = {}) {
  fs.mkdirSync(EXT_DIR, { recursive: true });
  for (const d of fs.readdirSync(EXT_DIR)) {                     // leftovers of a crashed install
    if (!d.startsWith('.stage-')) continue;
    const p = path.join(EXT_DIR, d);
    try { if (Date.now() - fs.statSync(p).mtimeMs > 3_600_000) fs.rmSync(p, { recursive: true, force: true }); } catch {}
  }
  const stage = path.join(EXT_DIR, `.stage-${process.pid}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
  try {
    unzip(vsix, stage);
    const pkgFile = path.join(stage, 'package.json');
    if (!fs.existsSync(pkgFile)) throw new Error('Not a VS Code extension (extension/package.json is missing)');
    const pkg = JSON.parse(stripJsonc(fs.readFileSync(pkgFile, 'utf8')));
    const ns = String(hint.namespace || pkg.publisher || '');
    const name = String(hint.name || pkg.name || '');
    if (!ID_RE.test(ns) || !ID_RE.test(name)) throw new Error('The package has no valid publisher / name');
    const id = `${ns}.${name}`;
    if (installing.has(id)) throw new Error(`${id} is already being installed`);
    installing.add(id);
    try {
      const dir = extDir(id);
      removeThemesBySource(id);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.renameSync(stage, dir);

      const nls = nlsOf(dir);
      const c = pkg.contributes || {};
      const themes: Array<{ id: string; name: string; type: string }> = [];
      for (const t of arr(c.themes).slice(0, 40)) {
        try {
          const raw = loadLocalTheme(dir, path.resolve(dir, t.path), 0);
          const light = t.uiTheme === 'vs' || t.uiTheme === 'hc-light';
          const def = save(convert(raw, tr(nls, t.label) || t.id || name, id, light ? 'light' : 'dark'));
          themes.push({ id: def.id, name: def.name, type: def.type });
        } catch { /* unsupported theme format (.tmTheme): skip */ }
      }
      const meta = hint.meta || {};
      const info = {
        id, namespace: ns, name, version: String(meta.version || pkg.version || ''),
        displayName: meta.displayName || tr(nls, pkg.displayName) || name,
        description: meta.description || tr(nls, pkg.description) || '', publisher: ns,
        license: typeof meta.license === 'string' ? meta.license : (typeof pkg.license === 'string' ? pkg.license : ''),
        icon: typeof pkg.icon === 'string' ? fileUrl(id, pkg.icon) : '',
        source: hint.meta ? 'open-vsx' : 'vsix',
        themes,
        iconThemes: arr(c.iconThemes).filter((t: any) => t?.id && t?.path).map((t: any) => ({ id: String(t.id), label: tr(nls, t.label) || String(t.id), path: String(t.path) })),
        snippets: arr(c.snippets).map((s: any) => ({ language: String(s.language), path: String(s.path) })),
        languages: arr(c.languages).map((l: any) => String(l.id)),
        grammars: arr(c.grammars).length,
        keybindings: arr(c.keybindings).length,
      };
      fs.writeFileSync(path.join(dir, '.jetide-meta.json'), JSON.stringify(info));
      return info;
    } finally { installing.delete(id); }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });        // no-op after a successful rename
  }
}

async function installExtension(ns: string, name: string) {
  if (!ID_RE.test(ns) || !ID_RE.test(name)) throw new Error('Invalid extension id');
  const meta = JSON.parse(await fetchText(`${OVSX}/${ns}/${name}`));
  const download: string = meta.files?.download || `${OVSX}/${ns}/${name}/${meta.version}/file/${ns}.${name}-${meta.version}.vsix`;
  const vsix = await fetchBuffer(download, MAX_VSIX);
  return installFromVsixBuffer(vsix, { namespace: ns, name, meta });
}

function readRaw(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let n = 0;
    req.on('data', (c: Buffer) => { n += c.length; if (n > max) { reject(new Error('File is too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function listInstalled(): any[] {
  try { return fs.readdirSync(EXT_DIR).filter((d) => ID_RE.test(d) && !d.startsWith('.') && !d.endsWith('.tmp')).map(readMeta).filter(Boolean); } catch { return []; }
}

/** VS Code writes fontCharacter as the JSON string "\\E001": decode it so the client renders the real character. */
function glyphChar(v: unknown): string {
  const s = String(v ?? '');
  const m = /^\\+([0-9a-f]{1,6})$/i.exec(s);
  if (!m) return s.slice(0, 4);
  const cp = parseInt(m[1], 16);
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
}

function loadIconTheme(extId: string, themeId: string) {
  const meta = readMeta(extId);
  const t = meta?.iconThemes?.find((x: any) => x.id === themeId);
  if (!t) throw new Error('Icon theme not found');
  const dir = extDir(extId);
  const file = path.resolve(dir, t.path);
  if (!inside(dir, file)) throw new Error('Invalid icon theme path');
  const raw = JSON.parse(stripJsonc(fs.readFileSync(file, 'utf8')));
  const base = path.dirname(file);
  const urlOf = (rel: unknown): string | null => {
    if (typeof rel !== 'string') return null;
    const abs = path.resolve(base, rel.replace(/\\/g, '/'));
    return inside(dir, abs) ? fileUrl(extId, path.relative(dir, abs)) : null;
  };

  // one unique @font-face family per extension: two icon themes can both call their font "icons"
  const family = (id: string) => `${extId}__${id}`.replace(/[^\w-]/g, '_');
  const fonts = arr(raw.fonts).slice(0, 8).flatMap((f: any) => {
    const id = String(f?.id ?? '');
    const src = arr(f?.src).flatMap((s: any) => {
      const abs = typeof s?.path === 'string' ? path.resolve(base, s.path.replace(/\\/g, '/')) : '';
      if (!abs || !inside(dir, abs) || !fs.existsSync(abs)) return [];
      const fmt = FONT_FORMAT[path.extname(abs).toLowerCase()] ?? (/^[\w-]{1,20}$/.test(String(s.format ?? '')) ? String(s.format) : undefined);
      return [{ url: fileUrl(extId, path.relative(dir, abs)), format: fmt }];
    });
    if (!id || !src.length) return [];
    return [{
      family: family(id), src,
      weight: /^(normal|bold|[1-9]00)$/.test(String(f.weight)) ? String(f.weight) : undefined,
      style: /^(normal|italic|oblique)$/.test(String(f.style)) ? String(f.style) : undefined,
      size: CSS_SIZE.test(String(f.size)) ? String(f.size) : undefined,
    }];
  });

  const defs: Record<string, string> = {};
  const glyphs: Record<string, { fontCharacter: string; fontId: string; fontColor?: string; fontSize?: string }> = {};
  for (const [k, v] of Object.entries<any>(raw.iconDefinitions || {})) {
    const img = urlOf(v?.iconPath);
    if (img) { defs[k] = img; continue; }
    if (v?.fontCharacter == null) continue;
    const font = fonts.find((f) => f.family === (v.fontId ? family(String(v.fontId)) : fonts[0]?.family));
    if (!font) continue;
    const size = CSS_SIZE.test(String(v.fontSize)) ? String(v.fontSize) : font.size;
    glyphs[k] = {
      fontCharacter: glyphChar(v.fontCharacter), fontId: font.family,
      ...(CSS_COLOR.test(String(v.fontColor)) ? { fontColor: String(v.fontColor) } : {}),
      ...(size ? { fontSize: size } : {}),
    };
  }

  const lc = (o: any, stripDot = false): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries<any>(o || {})) if (typeof v === 'string') out[(stripDot ? k.replace(/^\./, '') : k).toLowerCase()] = v;
    return out;
  };
  const maps = (o: any) => ({
    file: o?.file, folder: o?.folder, folderExpanded: o?.folderExpanded,
    fileExtensions: lc(o?.fileExtensions, true), fileNames: lc(o?.fileNames),
    folderNames: lc(o?.folderNames), folderNamesExpanded: lc(o?.folderNamesExpanded),
    languageIds: o?.languageIds || {},
  });
  return { id: `${extId}::${themeId}`, label: t.label, version: meta.version, defs, glyphs, fonts, ...maps(raw), light: raw.light ? maps(raw.light) : undefined };
}

export async function handleExtRequest(pathname: string, url: URL, getBody: () => Promise<any>, res: http.ServerResponse, req?: http.IncomingMessage): Promise<boolean> {
  const send = (payload: object, status = 200): boolean => { res.writeHead(status); res.end(JSON.stringify(payload)); return true; };
  const q = url.searchParams;
  try {
    switch (pathname) {
      case '/api/ext/search': {
        const text = q.get('q') || '';
        const params = new URLSearchParams({
          query: text, size: '30', offset: q.get('offset') || '0',
          sortBy: text ? 'relevance' : 'downloadCount', sortOrder: 'desc',
        });
        if (q.get('category')) params.set('category', q.get('category')!);
        const d = JSON.parse(await fetchText(`${OVSX}/-/search?${params}`));
        const extensions = (d.extensions || []).map((e: any) => ({
          id: `${e.namespace}.${e.name}`, namespace: e.namespace, name: e.name,
          displayName: e.displayName || e.name, description: e.description || '', version: e.version,
          downloads: e.downloadCount || 0, rating: e.averageRating, icon: e.files?.icon || '',
        }));
        return send({ success: true, total: d.totalSize || 0, extensions });
      }
      case '/api/ext/detail': {
        const ns = q.get('ns') || '', name = q.get('name') || '';
        if (!ID_RE.test(ns) || !ID_RE.test(name)) return send({ success: false, error: 'Invalid id' }, 400);
        const m = JSON.parse(await fetchText(`${OVSX}/${ns}/${name}`));
        let readme = '';
        try { if (m.files?.readme) readme = await fetchText(m.files.readme); } catch {}
        let contributes: any = {};
        try {
          const pkg = JSON.parse(stripJsonc(await fetchText(`${OVSX}/${ns}/${name}/${m.version}/file/package.json`)));
          const c = pkg.contributes || {};
          contributes = {
            themes: (c.themes || []).length, iconThemes: (c.iconThemes || []).length, snippets: (c.snippets || []).length,
            languages: (c.languages || []).length, grammars: (c.grammars || []).length, commands: (c.commands || []).length,
            keybindings: (c.keybindings || []).length, configuration: c.configuration ? 1 : 0, debuggers: (c.debuggers || []).length,
          };
        } catch {}
        return send({
          success: true,
          ext: {
            id: `${ns}.${name}`, namespace: ns, name, version: m.version, displayName: m.displayName || name,
            description: m.description || '', license: m.license || '', categories: m.categories || [], tags: (m.tags || []).slice(0, 12),
            downloads: m.downloadCount || 0, rating: m.averageRating, reviews: m.reviewCount || 0, timestamp: m.timestamp,
            repository: m.repository || '', homepage: m.homepage || '', icon: m.files?.icon || '',
            readme, readmeBase: `${OVSX}/${ns}/${name}/${m.version}/file/`, contributes,
          },
        });
      }
      case '/api/ext/install': {
        const b = await getBody();
        return send({ success: true, extension: await installExtension(String(b.namespace), String(b.name)) });
      }
      case '/api/ext/install-vsix': {
        let buf: Buffer;
        if (req && String(req.headers['content-type'] || '').startsWith('application/octet-stream')) {
          buf = await readRaw(req, MAX_VSIX);                       // browser drop / file picker: raw stream, no base64 overhead
        } else {
          const b = await getBody();                                // desktop: { filePath }
          const fp = typeof b.filePath === 'string' ? path.resolve(b.filePath) : '';
          if (!fp || !/\.vsix$/i.test(fp)) throw new Error('A .vsix file is required');
          const st = fs.statSync(fp);
          if (!st.isFile() || st.size > MAX_VSIX) throw new Error('Not a readable .vsix file under 150 MB');
          buf = fs.readFileSync(fp);
        }
        const extension = await installFromVsixBuffer(buf);
        return send({ success: true, extension, installed: extension.themes });
      }
      case '/api/ext/uninstall': {
        const b = await getBody();
        const id = `${b.namespace}.${b.name}`;
        if (!ID_RE.test(String(b.namespace)) || !ID_RE.test(String(b.name))) throw new Error('Invalid id');
        removeThemesBySource(id);
        fs.rmSync(extDir(id), { recursive: true, force: true });
        return send({ success: true });
      }
      case '/api/ext/list':
        return send({ success: true, extensions: listInstalled() });
      case '/api/ext/icon-themes': {
        const themes = listInstalled().flatMap((e) => (e.iconThemes || []).map((t: any) => ({ id: `${e.id}::${t.id}`, label: t.label, ext: e.displayName, version: e.version })));
        return send({ success: true, themes });
      }
      case '/api/ext/icon-theme': {
        const [extId, themeId] = String(q.get('id') || '').split('::');
        if (!ID_RE.test(extId || '') || !themeId) return send({ success: false, error: 'Invalid id' }, 400);
        return send({ success: true, theme: loadIconTheme(extId, themeId) });
      }
      case '/api/ext/snippets': {
        const out: Array<{ language: string; items: any[] }> = [];
        for (const e of listInstalled()) {
          for (const s of e.snippets || []) {
            try {
              const f = path.resolve(extDir(e.id), s.path);
              if (!inside(extDir(e.id), f) || fs.statSync(f).size > 2_000_000) continue;
              const raw = JSON.parse(stripJsonc(fs.readFileSync(f, 'utf8')));
              const items = Object.entries<any>(raw).map(([n, v]) => ({
                name: n, prefix: ([] as string[]).concat(v.prefix ?? []).map(String),
                body: ([] as string[]).concat(v.body ?? []).join('\n'), description: v.description || '',
              })).filter((i) => i.prefix.length && i.body);
              out.push({ language: s.language, items });
            } catch {}
          }
        }
        return send({ success: true, snippets: out });
      }
      case '/api/ext/file': {
        const ext = q.get('ext') || '', p = q.get('p') || '';
        if (!ID_RE.test(ext)) return send({ success: false }, 400);
        const dir = extDir(ext), f = path.resolve(dir, p);
        if (!inside(dir, f) || !fs.existsSync(f) || !fs.statSync(f).isFile()) return send({ success: false }, 404);
        const type = MIME[path.extname(f).toLowerCase()];
        if (!type) return send({ success: false }, 415);
        res.setHeader('Content-Type', type);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");   // an SVG opened directly can never run script
        res.writeHead(200, { 'Content-Length': fs.statSync(f).size });
        fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);                              // no whole-file readFileSync per icon
        return true;
      }
    }
  } catch (e: any) {
    return send({ success: false, error: e?.message ?? String(e) }, 500);
  }
  return false;
}
