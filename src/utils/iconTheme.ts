import { useEffect, useSyncExternalStore } from 'react';
import { detectLanguage } from './language';

export interface IconMaps {
  file?: string; folder?: string; folderExpanded?: string;
  fileExtensions?: Record<string, string>; fileNames?: Record<string, string>;
  folderNames?: Record<string, string>; folderNamesExpanded?: Record<string, string>;
  languageIds?: Record<string, string>;
}
export interface IconGlyph { fontCharacter: string; fontId: string; fontColor?: string; fontSize?: string }
export interface IconFont { family: string; src: Array<{ url: string; format?: string }>; weight?: string; style?: string; size?: string }
export interface IconTheme extends IconMaps {
  id: string; label: string; version?: string;
  defs: Record<string, string>; glyphs?: Record<string, IconGlyph>; fonts?: IconFont[]; light?: IconMaps;
}
export type ResolvedIcon = { type: 'image'; url: string } | { type: 'glyph'; glyph: IconGlyph };
export interface IconThemeInfo { id: string; label: string; ext: string; version?: string }

let current: IconTheme | null = null;
let list: IconThemeInfo[] = [];
let listLoaded = false;
let seq = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const useIconTheme = () => useSyncExternalStore(subscribe, () => current);
export const getIconThemeId = () => current?.id ?? null;

/** Live list of installed icon themes: updates by itself on jetide:extensions-changed (no reload, no per-component fetch). */
export function useIconThemesList(): IconThemeInfo[] {
  useEffect(() => { if (!listLoaded) void refreshIconThemesList(); }, []);
  return useSyncExternalStore(subscribe, () => list);
}

const STYLE_ID = 'jetide-icon-theme-fonts';
const clean = (s: string) => s.replace(/["\\\n\r]/g, '');
const tok = (s?: string) => (s && /^[\w\s.%-]{1,40}$/.test(s) ? s : 'normal');   // unquoted CSS values: whitelist only
/** Injects / updates / removes the @font-face rules of the active font-glyph icon theme. */
export function applyIconFonts(fonts?: IconFont[]): void {
  let el = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!fonts?.length) { el?.remove(); return; }
  if (!el) { el = document.createElement('style'); el.id = STYLE_ID; document.head.appendChild(el); }
  el.textContent = fonts.map((f) =>
    `@font-face{font-family:"${clean(f.family)}";src:${f.src.map((s) => `url("${clean(s.url)}")${s.format ? ` format("${clean(s.format)}")` : ''}`).join(',')};` +
    `font-weight:${tok(f.weight)};font-style:${tok(f.style)};font-display:block;}`).join('\n');
}

export async function setIconTheme(id: string | null, persist = true): Promise<void> {
  const my = ++seq;                                   // two quick selections: only the last answer wins
  let next: IconTheme | null = null;
  if (id) {
    try { const d = await (await fetch(`/api/ext/icon-theme?id=${encodeURIComponent(id)}`)).json(); next = d.success ? d.theme : null; } catch {}
  }
  if (my !== seq) return;
  current = next;
  applyIconFonts(next?.fonts);
  if (persist) {
    try { if (id && current) localStorage.setItem('jetide_icon_theme', id); else localStorage.removeItem('jetide_icon_theme'); } catch {}
  }
  emit();
}

export async function refreshIconThemesList(): Promise<void> {
  listLoaded = true;
  try {
    const d = await (await fetch('/api/ext/icon-themes')).json();
    if (!d.success) return;
    list = d.themes as IconThemeInfo[];
    emit();
    const cur = current;
    if (!cur) return;
    const entry = list.find((t) => t.id === cur.id);
    if (!entry) await setIconTheme(null);                                   // its extension was uninstalled
    else if (entry.version !== cur.version) await setIconTheme(cur.id, false); // updated / reinstalled: reload its files
  } catch {}
}

// light / dark merge is computed once per theme object, not once per rendered file row
const mergeMaps = (b: IconMaps, o?: IconMaps): IconMaps => !o ? b : {
  file: o.file ?? b.file, folder: o.folder ?? b.folder, folderExpanded: o.folderExpanded ?? b.folderExpanded,
  fileExtensions: { ...b.fileExtensions, ...o.fileExtensions }, fileNames: { ...b.fileNames, ...o.fileNames },
  folderNames: { ...b.folderNames, ...o.folderNames }, folderNamesExpanded: { ...b.folderNamesExpanded, ...o.folderNamesExpanded },
  languageIds: { ...b.languageIds, ...o.languageIds },
};
const variants = new WeakMap<IconTheme, { dark: IconMaps; light: IconMaps }>();
function variantsOf(t: IconTheme) {
  let v = variants.get(t);
  if (!v) { v = { dark: t, light: mergeMaps(t, t.light) }; variants.set(t, v); }
  return v;
}

/** Server keys are lower-cased; VS Code semantics: file name, then longest extension suffix, language id, default. */
export function resolveIcon(t: IconTheme, name: string, isDir: boolean, open: boolean): ResolvedIcon | null {
  const v = variantsOf(t);
  const m = document.documentElement.dataset.themeType === 'light' ? v.light : v.dark;
  const lower = name.toLowerCase();
  let key: string | undefined;

  if (isDir) {
    const fn = m.folderNames ?? {}, fe = m.folderNamesExpanded ?? {};
    if (open) key = fe[lower];
    key ??= fn[lower];
    if (!key && lower.includes('.')) {                       // Java package folder "com.acme.service" -> "service"
      const last = lower.slice(lower.lastIndexOf('.') + 1);
      if (open) key = fe[last];
      key ??= fn[last];
    }
    if (open) key ??= m.folderExpanded;
    key ??= m.folder;
  } else {
    key = m.fileNames?.[lower];
    for (let i = lower.indexOf('.'); i !== -1 && !key; i = lower.indexOf('.', i + 1)) key = m.fileExtensions?.[lower.slice(i + 1)];
    key ??= m.languageIds?.[detectLanguage(name)];
    key ??= m.file;
  }
  if (!key) return null;
  const glyph = t.glyphs?.[key] ?? t.glyphs?.['_' + key];
  if (glyph) return { type: 'glyph', glyph };
  const url = t.defs[key] ?? t.defs['_' + key];
  return url ? { type: 'image', url } : null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('jetide:extensions-changed', () => void refreshIconThemesList());
  window.addEventListener('jetide:backend-up', () => { if (listLoaded) void refreshIconThemesList(); });
  // light/dark switch: icons pick their variant at render time, so hand them a new snapshot
  window.addEventListener('jetide:theme-changed', () => {
    if (!current?.light) return;
    current = { ...current };
    emit();
  });
}
