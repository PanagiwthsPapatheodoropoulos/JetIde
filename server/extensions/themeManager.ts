import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as dns from 'dns/promises';
import { httpsGetBuffer, isPrivateAddr } from '../lspBootstrap/lspBootstrap';

export interface ThemeDef {
  id: string; name: string; type: 'dark' | 'light'; source: string;
  tokens: Record<string, string>;
  monaco: { base: 'vs' | 'vs-dark'; rules: Array<{ token: string; foreground?: string; fontStyle?: string }>; colors: Record<string, string> };
  terminal: Record<string, string>;
}

const DIR = path.join(os.homedir(), '.jetide', 'themes');
const MAX_BYTES = 32 * 1024 * 1024;
const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,90}$/;
const OVSX = 'https://open-vsx.org/api';

// ---------- colour helpers ----------
type RGB = [number, number, number];
function parseColor(c: unknown): { rgb: RGB; a: number } | null {
  if (typeof c !== 'string') return null;
  const str = c.trim();
  const m = str.match(/^#([0-9a-f]{3,8})$/i);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map((x) => x + x).join('');
    if (h.length === 6 || h.length === 8) {
      return { rgb: [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB, a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    }
  }
  const rgbMatch = str.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
  if (rgbMatch) {
    const r = parseInt(rgbMatch[1], 10), g = parseInt(rgbMatch[2], 10), b = parseInt(rgbMatch[3], 10);
    const a = rgbMatch[4] !== undefined ? parseFloat(rgbMatch[4]) : 1;
    return { rgb: [r, g, b] as RGB, a: isNaN(a) ? 1 : Math.max(0, Math.min(1, a)) };
  }
  return null;
}
const hex = (c: RGB) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const mix = (a: RGB, b: RGB, t: number): RGB => [0, 1, 2].map((i) => a[i] * (1 - t) + b[i] * t) as RGB;
const lum = (c: RGB) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255;

export function stripJsonc(text: string): string {
  let out = '', i = 0, str = false;
  while (i < text.length) {
    const c = text[i], n = text[i + 1];
    if (str) { out += c; if (c === '\\') { out += n ?? ''; i += 2; continue; } if (c === '"') str = false; i++; continue; }
    if (c === '"') { str = true; out += c; i++; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i += 2; continue; }
    out += c; i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

const SCOPE_MAP: Array<[RegExp, string[]]> = [
  [/^(support\.type\.property-name|meta\.object-literal\.key|entity\.name\.tag\.yaml)/, ['string.key', 'attribute.name']],
  [/^invalid/, ['invalid']],
  [/^(markup\.heading|entity\.name\.section)/, ['keyword']],
  [/^(meta\.annotation|storage\.type\.annotation|entity\.name\.function\.decorator|meta\.decorator)/, ['annotation']],
  [/^comment/, ['comment']],
  [/^string\.regexp|^regexp/, ['regexp']],
  [/^string/, ['string']],
  [/^constant\.numeric/, ['number']],
  [/^constant/, ['constant']],
  [/^keyword\.operator/, ['operator', 'delimiter']],
  [/^(keyword|storage)/, ['keyword']],
  [/^(entity\.name\.(function|method)|support\.function)/, ['function']],
  [/^(entity\.name\.(type|class|namespace)|support\.(class|type)|entity\.other\.inherited-class)/, ['type', 'class']],
  [/^(entity\.name\.tag|meta\.tag)/, ['tag']],
  [/^entity\.other\.attribute-name/, ['attribute.name']],
  [/^variable/, ['variable']],
  [/^punctuation/, ['delimiter']],
];
const ANSI = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan', 'White'];

export function convert(raw: any, name: string, source: string, uiType?: 'dark' | 'light'): ThemeDef {
  const colors: Record<string, string> = raw && typeof raw.colors === 'object' && raw.colors ? raw.colors : {};
  const bg0 = parseColor(colors['editor.background']);
  const type: 'dark' | 'light' =
    raw.type === 'light' || raw.type === 'dark' ? raw.type : uiType ?? (bg0 && lum(bg0.rgb) > 0.5 ? 'light' : 'dark');
  const bg: RGB = bg0?.rgb ?? (type === 'light' ? [255, 255, 255] : [30, 31, 34]);
  const pick = (...keys: string[]): RGB | null => {
    for (const k of keys) { const c = parseColor(colors[k]); if (c) return c.a < 1 ? mix(bg, c.rgb, c.a) : c.rgb; }
    return null;
  };
  const fg = pick('foreground', 'editor.foreground') ?? (type === 'light' ? [34, 36, 38] : [223, 225, 229]);
  const blue = pick('focusBorder', 'button.background', 'textLink.foreground', 'activityBarBadge.background') ?? ([53, 116, 240] as RGB);
  const green = pick('terminal.ansiGreen', 'gitDecoration.addedResourceForeground', 'editorGutter.addedBackground') ?? ([89, 168, 105] as RGB);
  const red = pick('terminal.ansiRed', 'editorError.foreground', 'gitDecoration.deletedResourceForeground') ?? ([219, 88, 96] as RGB);
  const sidebar = pick('sideBar.background', 'activityBar.background', 'editorGroupHeader.tabsBackground') ?? mix(bg, fg, 0.04);
  const active = pick('list.activeSelectionBackground', 'tab.activeBackground', 'editor.selectionBackground') ?? mix(bg, blue, 0.3);
  const textDim = mix(fg, bg, 0.55);
  const tokens: Record<string, RGB> = {
    bg, sidebar,
    panel: pick('panel.background', 'editorWidget.background', 'terminal.background') ?? mix(bg, fg, 0.03),
    bar: pick('editorGroupHeader.tabsBackground', 'tab.inactiveBackground', 'statusBar.background', 'titleBar.activeBackground') ?? mix(bg, sidebar, 0.5),
    border: pick('panel.border', 'sideBar.border', 'editorGroup.border', 'contrastBorder', 'tab.border') ?? mix(bg, fg, 0.14),
    borderLight: mix(bg, fg, 0.22),
    hover: pick('list.hoverBackground', 'toolbar.hoverBackground') ?? mix(bg, fg, 0.08),
    active, activeBorder: blue, blue, green,
    amber: pick('terminal.ansiYellow', 'editorWarning.foreground', 'gitDecoration.modifiedResourceForeground') ?? ([224, 159, 62] as RGB),
    red,
    purple: pick('terminal.ansiMagenta') ?? ([179, 136, 255] as RGB),
    cyan: pick('terminal.ansiCyan') ?? ([41, 182, 246] as RGB),
    text: fg,
    textMuted: pick('descriptionForeground', 'tab.inactiveForeground') ?? mix(fg, bg, 0.4),
    textDim,
    gutter: bg,
    gutterText: pick('editorLineNumber.foreground') ?? textDim,
    menu: pick('menu.background', 'dropdown.background', 'editorSuggestWidget.background') ?? sidebar,
    selection: active,
    strong: type === 'light' ? [0, 0, 0] : [255, 255, 255],
    vcsModified: pick('gitDecoration.modifiedResourceForeground') ?? blue,
    vcsAdded: green, vcsNew: green,
    vcsUntracked: pick('gitDecoration.untrackedResourceForeground') ?? red,
    vcsIgnored: pick('gitDecoration.ignoredResourceForeground') ?? textDim,
    vcsDeleted: red,
  };

  // Workbench chrome tokens (title bar, status bar, tabs, inputs, badges, scrollbars).
  // Fallbacks keep the look identical to the previous generic chrome when a theme doesn't define them.
  Object.assign(tokens, {
    titlebar: pick('titleBar.activeBackground') ?? bg,
    titlebarText: pick('titleBar.activeForeground') ?? fg,
    titlebarBorder: pick('titleBar.border', 'panel.border', 'sideBar.border') ?? tokens.border,
    statusbar: pick('statusBar.background') ?? bg,
    statusbarText: pick('statusBar.foreground') ?? textDim,
    statusbarBorder: pick('statusBar.border', 'panel.border') ?? tokens.border,
    tabActive: pick('tab.activeBackground', 'editor.background') ?? bg,
    tabInactive: pick('tab.inactiveBackground', 'editorGroupHeader.tabsBackground') ?? sidebar,
    tabActiveText: pick('tab.activeForeground') ?? tokens.strong,
    tabInactiveText: pick('tab.inactiveForeground') ?? tokens.textMuted,
    tabActiveBorder: pick('tab.activeBorderTop', 'tab.activeBorder', 'focusBorder') ?? blue,
    input: pick('input.background') ?? bg,
    inputText: pick('input.foreground') ?? fg,
    inputBorder: pick('input.border', 'dropdown.border') ?? tokens.border,
    inputPlaceholder: pick('input.placeholderForeground') ?? textDim,
    badge: pick('badge.background', 'activityBarBadge.background') ?? blue,
    badgeText: pick('badge.foreground', 'activityBarBadge.foreground') ?? ([255, 255, 255] as RGB),
    scrollbar: pick('scrollbarSlider.background') ?? tokens.border,
    scrollbarHover: pick('scrollbarSlider.hoverBackground') ?? tokens.borderLight,
    scrollbarActive: pick('scrollbarSlider.activeBackground') ?? textDim,
  });

  const rules = new Map<string, { foreground?: string; fontStyle?: string }>();
  rules.set('', { foreground: hex(fg).slice(1) });
  for (const tc of Array.isArray(raw.tokenColors) ? raw.tokenColors : []) {
    const f = parseColor(tc?.settings?.foreground);
    const fontStyle = typeof tc?.settings?.fontStyle === 'string' ? tc.settings.fontStyle.trim() : undefined;
    const scopes = ([] as string[]).concat(tc?.scope ?? []).flatMap((s) => String(s).split(',')).map((s) => s.trim()).filter(Boolean);
    const patch = { ...(f ? { foreground: hex(f.a < 1 ? mix(bg, f.rgb, f.a) : f.rgb).slice(1) } : {}), ...(fontStyle !== undefined ? { fontStyle } : {}) };
    if (!scopes.length) { if (f) rules.set('', { ...rules.get('')!, ...patch }); continue; }
    for (const sc of scopes) {
      const hit = SCOPE_MAP.find(([re]) => re.test(sc));
      if (hit) for (const tok of hit[1]) rules.set(tok, { ...(rules.get(tok) || {}), ...patch });
    }
  }

  // VS Code semantic token colours: "type", "type.modifier", optional ":language" suffix (ignored), "*.x" wildcards unsupported.
  // A modifier rule (variable.readonly) must NOT overwrite the plain "variable" rule.
  const sem = raw.semanticTokenColors;
  if (sem && typeof sem === 'object') {
    const explicit = new Set<string>();
    for (const [rawKey, val] of Object.entries(sem)) {
      const key = rawKey.split(':')[0].trim();
      if (!key || key.startsWith('*')) continue;
      const f = parseColor(typeof val === 'string' ? val : (val as any)?.foreground);
      const fs0 = typeof val === 'object' && typeof (val as any)?.fontStyle === 'string' ? (val as any).fontStyle.trim() : undefined;
      if (!f && fs0 === undefined) continue;
      rules.set(key, {
        ...(rules.get(key) || {}),
        ...(f ? { foreground: hex(f.a < 1 ? mix(bg, f.rgb, f.a) : f.rgb).slice(1) } : {}),
        ...(fs0 !== undefined ? { fontStyle: fs0 } : {}),
      });
      explicit.add(key);
    }
    // VS Code's token-type inheritance, applied only where the theme did not style the child itself
    const INHERIT: Record<string, string[]> = { type: ['class', 'interface', 'struct', 'enum', 'typeParameter'], function: ['method', 'macro'] };
    for (const [parent, kids] of Object.entries(INHERIT)) {
      if (!explicit.has(parent)) continue;
      const style = rules.get(parent)!;
      for (const k of kids) if (!explicit.has(k)) rules.set(k, { ...(rules.get(k) || {}), ...style });
    }
  }
  const mc: Record<string, string> = {};
  for (const [k, v] of Object.entries(colors)) if (parseColor(v)) mc[k] = v;
  mc['editor.background'] ??= hex(bg);
  mc['editor.foreground'] ??= hex(fg);

  const terminal: Record<string, string> = { background: hex(bg), foreground: hex(fg), cursor: hex(pick('terminalCursor.foreground') ?? fg) };
  const sel = pick('terminal.selectionBackground', 'editor.selectionBackground');
  if (sel) terminal.selectionBackground = hex(sel);
  for (const n of ANSI) {
    const c = pick(`terminal.ansi${n}`); if (c) terminal[n.toLowerCase()] = hex(c);
    const b = pick(`terminal.ansiBright${n}`); if (b) terminal['bright' + n] = hex(b);
  }
  const slug = slugOf;
  return {
    id: slug(`${source}-${name}`).slice(0, 90) || 'theme', name, type, source,
    tokens: Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, hex(v)])),
    monaco: { base: type === 'light' ? 'vs' : 'vs-dark', rules: [...rules].map(([token, r]) => ({ token, ...r })), colors: mc },
    terminal,
  };
}

// ---------- storage ----------
export function save(def: ThemeDef): ThemeDef {
  if (!SAFE_ID.test(def.id)) throw new Error('Invalid theme id');
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(path.join(DIR, def.id + '.json'), JSON.stringify(def));
  return def;
}
export function listThemes(): ThemeDef[] {
  try {
    return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).flatMap((f) => {
      try { const t = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); return t?.id && t?.tokens ? [t as ThemeDef] : []; } catch { return []; }
    });
  } catch { return []; }
}
export function removeTheme(id: string): void {
  if (!SAFE_ID.test(id)) throw new Error('Invalid theme id');
  fs.rmSync(path.join(DIR, id + '.json'), { force: true });
}

const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-._]+|[-._]+$/g, '');

/** Theme ids start with slug(source): only those files are opened (was: parse every installed theme on each install/uninstall). */
export function removeThemesBySource(source: string): void {
  const prefix = slugOf(source) + '-';
  let files: string[] = [];
  try { files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && f.startsWith(prefix)); } catch { return; }
  for (const f of files) {
    try {
      const p = path.join(DIR, f);
      if (JSON.parse(fs.readFileSync(p, 'utf8'))?.source === source) fs.rmSync(p, { force: true });
    } catch {}
  }
}

export function installThemeFromJson(text: string, name?: string, source = 'file', uiType?: 'dark' | 'light'): ThemeDef {
  if (text.length > MAX_BYTES) throw new Error('Theme file is too large');
  const raw = JSON.parse(stripJsonc(text));
  if (!raw || (typeof raw.colors !== 'object' && !Array.isArray(raw.tokenColors))) throw new Error('Not a VS Code colour theme');
  return save(convert(raw, name || raw.name || 'Custom theme', source, uiType));
}

// ---------- network (https only, no private hosts, size + time limits) ----------
export function isPrivateIp(ip: string): boolean {
  return !ip || isPrivateAddr(ip);
}

export function assertPublicHttps(u: string): URL {
  const url = new URL(u);
  const h = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') throw new Error('Only https:// URLs are allowed');
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.startsWith('[') ||
      /^(127|10|0)\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) {
    throw new Error('Private addresses are not allowed');
  }
  return url;
}

export async function assertPublicResolved(u: string): Promise<URL> {
  const url = assertPublicHttps(u);
  try {
    const addresses = await dns.lookup(url.hostname, { all: true });
    for (const a of addresses) {
      if (isPrivateIp(a.address)) {
        throw new Error('Private addresses are not allowed');
      }
    }
  } catch (err: any) {
    if (err.message === 'Private addresses are not allowed') throw err;
    throw new Error(`DNS resolution failed for ${url.hostname}`);
  }
  return url;
}

export async function fetchText(u: string): Promise<string> {
  let url = await assertPublicResolved(u);
  let cur = url.href;
  for (let i = 0; i < 4; i++) {
    const res = await httpsGetBuffer(cur, MAX_BYTES);
    if (res.status >= 300 && res.status < 400 && res.location) {
      url = await assertPublicResolved(new URL(res.location, cur).href);
      cur = url.href;
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    return res.body.toString('utf8');
  }
  throw new Error('Too many redirects');
}
export async function installThemeFromUrl(u: string): Promise<ThemeDef> {
  return installThemeFromJson(await fetchText(u), undefined, 'url');
}

async function loadWithIncludes(url: string, depth: number): Promise<any> {
  const raw = JSON.parse(stripJsonc(await fetchText(url)));
  if (typeof raw.include === 'string' && depth < 3) {
    const base = await loadWithIncludes(new URL(raw.include, url).href, depth + 1);
    return {
      ...base,
      ...raw,
      colors: { ...base.colors, ...raw.colors },
      tokenColors: [...(Array.isArray(base.tokenColors) ? base.tokenColors : []), ...(Array.isArray(raw.tokenColors) ? raw.tokenColors : [])],
      semanticTokenColors: { ...(base.semanticTokenColors || {}), ...(raw.semanticTokenColors || {}) },
    };
  }
  return raw;
}
export async function searchOpenVsx(q: string) {
  const data = JSON.parse(await fetchText(`${OVSX}/-/search?query=${encodeURIComponent(q || 'theme')}&category=Themes&size=24&sortBy=downloadCount`));
  return (data.extensions || []).map((e: any) => ({
    namespace: e.namespace, name: e.name, displayName: e.displayName || e.name,
    description: e.description || '', version: e.version, downloads: e.downloadCount || 0,
  }));
}
export async function installThemeFromOpenVsx(ns: string, name: string): Promise<ThemeDef[]> {
  if (!/^[\w.-]+$/.test(ns) || !/^[\w.-]+$/.test(name)) throw new Error('Invalid extension id');
  const meta = JSON.parse(await fetchText(`${OVSX}/${ns}/${name}`));
  const base = `${OVSX}/${ns}/${name}/${encodeURIComponent(meta.version)}/file`;
  const pkg = JSON.parse(await fetchText(`${base}/package.json`));
  const themes: any[] = pkg.contributes?.themes ?? [];
  if (!themes.length) throw new Error('This extension contains no colour themes');
  const out: ThemeDef[] = [];
  for (const t of themes.slice(0, 12)) {
    const rel = String(t.path).replace(/^\.\//, '').split('/').map(encodeURIComponent).join('/');
    const raw = await loadWithIncludes(`${base}/${rel}`, 0);
    out.push(save(convert(raw, t.label || t.id || name, `${ns}.${name}`, t.uiTheme === 'vs' ? 'light' : 'dark')));
  }
  return out;
}