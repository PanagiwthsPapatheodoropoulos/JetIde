import * as fs from 'fs';
import * as path from 'path';
import { convert, save, stripJsonc, removeThemesBySource } from './themeManager';
import { stopHost } from '../extHost/extHost';
import {
  OVSX, EXT_DIR, ID_RE, FONT_FORMAT, CSS_SIZE, CSS_COLOR, MAX_VSIX,
  arr, inside, extDir, fileUrl, webviewUrl, fetchLargeText, fetchBuffer, nlsOf, tr,
} from './common';
import { unzip, loadLocalTheme, resolveIconPath, findEntryHtml } from './archive';

const installing = new Set<string>();
let listCache: { t: number; v: any[] } | null = null;

export function invalidateListCache(): void {
  listCache = null;
}

export const readMeta = (id: string): any => {
  try {
    const dir = extDir(id);
    const metaPath = path.join(dir, '.jetide-meta.json');
    const meta: any = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : { id };
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(stripJsonc(fs.readFileSync(pkgPath, 'utf8')));
      const nls = nlsOf(dir);
      const contributes = pkg.contributes || {};
      const viewsContainers = contributes.viewsContainers || {};
      const views = contributes.views || {};
      const activityBarViews: any[] = [];
      const allContainers = [...arr(viewsContainers.activitybar), ...arr(viewsContainers.panel)];
      for (const c of allContainers) {
        const cViews = arr(views[c.id]);
        const cTitle = tr(nls, c.title) || meta.displayName || c.id;
        const cIconRel = resolveIconPath(c.icon);
        const cIcon = cIconRel ? fileUrl(id, cIconRel) : meta.icon || '';

        if (cViews.length) {
          for (const v of cViews) {
            const vIconRel = resolveIconPath(v.icon);
            const vIcon = vIconRel ? fileUrl(id, vIconRel) : cIcon;
            const entryHtml = findEntryHtml(dir, v.id, c.id);
            activityBarViews.push({
              id: v.id,
              containerId: c.id,
              title: tr(nls, v.name) || cTitle,
              icon: vIcon,
              extensionId: id,
              type: v.type || 'webview',
              entryHtml: entryHtml ? webviewUrl(id, entryHtml) : null,
            });
          }
        } else {
          const entryHtml = findEntryHtml(dir, c.id, c.id);
          activityBarViews.push({
            id: c.id,
            containerId: c.id,
            title: cTitle,
            icon: cIcon,
            extensionId: id,
            type: 'webview',
            entryHtml: entryHtml ? webviewUrl(id, entryHtml) : null,
          });
        }
      }
      meta.views = activityBarViews;
    }
    return meta;
  } catch {
    return null;
  }
};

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
      await stopHost(id);
      removeThemesBySource(id);
      const backup = dir + '.bak.' + Date.now();
      let hadExisting = false;
      if (fs.existsSync(dir)) {
        try { fs.renameSync(dir, backup); hadExisting = true; } catch {}
      }
      try {
        fs.renameSync(stage, dir);
        if (hadExisting) fs.rmSync(backup, { recursive: true, force: true });
      } catch (err) {
        if (hadExisting) {
          try { fs.renameSync(backup, dir); } catch {}
        }
        throw err;
      }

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
      listCache = null;
      return info;
    } finally { installing.delete(id); }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });        // no-op after a successful rename
  }
}

export async function installExtension(ns: string, name: string) {
  if (!ID_RE.test(ns) || !ID_RE.test(name)) throw new Error('Invalid extension id');
  const meta = JSON.parse(await fetchLargeText(`${OVSX}/${ns}/${name}`));
  const download: string = meta.files?.download || `${OVSX}/${ns}/${name}/${meta.version}/file/${ns}.${name}-${meta.version}.vsix`;
  const vsix = await fetchBuffer(download, MAX_VSIX);
  return installFromVsixBuffer(vsix, { namespace: ns, name, meta });
}

export function listInstalled(): any[] {
  if (listCache && Date.now() - listCache.t < 5000) return listCache.v;
  let v: any[] = [];
  try { v = fs.readdirSync(EXT_DIR).filter((d) => ID_RE.test(d) && !d.startsWith('.') && !d.endsWith('.tmp')).map(readMeta).filter(Boolean); } catch {}
  listCache = { t: Date.now(), v };
  return v;
}

/** VS Code writes fontCharacter as the JSON string "\\E001": decode it so the client renders the real character. */
function glyphChar(v: unknown): string {
  const s = String(v ?? '');
  const m = /^\\+([0-9a-f]{1,6})$/i.exec(s);
  if (!m) return s.slice(0, 4);
  const cp = parseInt(m[1], 16);
  return cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
}

export function loadIconTheme(extId: string, themeId: string) {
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
