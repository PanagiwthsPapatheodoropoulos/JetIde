import { useSyncExternalStore } from 'react';
import { waitForBackend } from '../utils/backend';

export interface ThemeDef {
  id: string; name: string; type: 'dark' | 'light'; source: string;
  tokens: Record<string, string>;
  monaco: { base: 'vs' | 'vs-dark'; rules: Array<{ token: string; foreground?: string; fontStyle?: string }>; colors: Record<string, string> };
  terminal: Record<string, string>;
}
export const MONACO_THEME = 'jetide-active';

const DARCULA: ThemeDef = {
  id: 'darcula', name: 'JetIDE Dark', type: 'dark', source: 'builtin',
  tokens: {
    bg: '#1e1f22', sidebar: '#2b2d30', panel: '#25272a', bar: '#26282b', border: '#393b40', borderLight: '#4e5157',
    hover: '#35373c', active: '#2e436e', activeBorder: '#3574f0', blue: '#3574f0', green: '#59a869', amber: '#e09f3e',
    red: '#db5860', purple: '#b388ff', cyan: '#29b6f6', text: '#dfe1e5', textMuted: '#868a91', textDim: '#6f737a',
    gutter: '#1e1f22', gutterText: '#6f737a', menu: '#2b2d30', selection: '#2e436e', strong: '#ffffff',
    vcsModified: '#6897bb', vcsAdded: '#59a869', vcsUntracked: '#c75450', vcsIgnored: '#84532d', vcsNew: '#73c991', vcsDeleted: '#e5534b',
  },
  monaco: {
    base: 'vs-dark',
    rules: [
      { token: '', foreground: 'BCBEC4' },
      { token: 'comment', foreground: '7A7E85', fontStyle: 'italic' },
      { token: 'comment.doc', foreground: '7A7E85', fontStyle: 'italic' },
      { token: 'comment.doc.tag', foreground: 'C77DBB', fontStyle: 'italic' },
      { token: 'keyword', foreground: 'CF8E6D' },
      { token: 'string', foreground: '6AAB73' }, { token: 'string.escape', foreground: 'CF8E6D' },
      { token: 'number', foreground: '2AACB8' }, { token: 'regexp', foreground: '6AAB73' },
      { token: 'operator', foreground: 'BCBEC4' }, { token: 'delimiter', foreground: 'BCBEC4' },
      // types / classes (Monarch + semantic tokens)
      { token: 'type', foreground: 'B8A5E3' }, { token: 'type.identifier', foreground: 'B8A5E3' },
      { token: 'class', foreground: 'B8A5E3' }, { token: 'class.identifier', foreground: 'B8A5E3' },
      { token: 'interface', foreground: 'B8A5E3' }, { token: 'struct', foreground: 'B8A5E3' },
      { token: 'enum', foreground: 'B8A5E3' }, { token: 'typeParameter', foreground: 'B8A5E3' },
      { token: 'namespace', foreground: 'BCBEC4' },
      { token: 'type.declaration', foreground: 'E8E8E8' }, { token: 'class.declaration', foreground: 'E8E8E8' },
      { token: 'interface.declaration', foreground: 'E8E8E8' }, { token: 'enum.declaration', foreground: 'E8E8E8' },
      { token: 'struct.declaration', foreground: 'E8E8E8' },
      // members
      { token: 'function', foreground: '56A8F5' }, { token: 'function.call', foreground: '56A8F5' },
      { token: 'method', foreground: '56A8F5' }, { token: 'macro', foreground: '56A8F5' },
      { token: 'variable', foreground: 'BCBEC4' }, { token: 'variable.parameter', foreground: 'BCBEC4' },
      { token: 'parameter', foreground: 'BCBEC4' },
      { token: 'property', foreground: 'C77DBB' },
      { token: 'constant', foreground: 'C77DBB', fontStyle: 'italic' }, { token: 'enumMember', foreground: 'C77DBB', fontStyle: 'italic' },
      { token: 'event', foreground: 'BCBEC4' }, { token: 'label', foreground: 'BCBEC4' },
      { token: 'annotation', foreground: 'B3AE60' }, { token: 'decorator', foreground: 'B3AE60' },
      { token: 'tag', foreground: 'D5B778' }, { token: 'attribute.name', foreground: 'BCBEC4' }, { token: 'attribute.value', foreground: '6AAB73' },
    ],
    colors: {
      'editor.background': '#1E1F22', 'editor.foreground': '#BCBEC4', 'editor.lineHighlightBackground': '#26282E',
      'editor.selectionBackground': '#2E436E', 'editor.inactiveSelectionBackground': '#26344E', 'editorCursor.foreground': '#BBBBBB',
      'editorWhitespace.foreground': '#4E5157', 'editorLineNumber.foreground': '#4E5157', 'editorLineNumber.activeForeground': '#A4A8B0',
      'editorGutter.background': '#1E1F22', 'editorGutter.modifiedBackground': '#3574F0', 'editorGutter.addedBackground': '#59A869',
      'editorGutter.deletedBackground': '#DB5860', 'editorIndentGuide.background': '#2E3035', 'editorIndentGuide.activeBackground': '#43454B',
      'editorWidget.background': '#25272A', 'editorWidget.border': '#393B40', 'editorSuggestWidget.background': '#25272A',
      'editorSuggestWidget.border': '#393B40', 'editorSuggestWidget.selectedBackground': '#2E436E', 'editorSuggestWidget.highlightForeground': '#3574F0',
    },
  },
  terminal: { black: '#1e1f22', red: '#db5860', green: '#59a869', yellow: '#e09f3e', blue: '#3574f0', magenta: '#b388ff', cyan: '#29b6f6', white: '#dfe1e5' },
};
const LIGHT: ThemeDef = {
  id: 'light', name: 'JetIDE Light', type: 'light', source: 'builtin',
  tokens: {
    bg: '#ffffff', sidebar: '#f7f8fa', panel: '#f2f3f5', bar: '#f0f1f4', border: '#d3d5db', borderLight: '#c9ccd6',
    hover: '#e6e8ee', active: '#d5e1fb', activeBorder: '#3574f0', blue: '#3574f0', green: '#208a3c', amber: '#c78800',
    red: '#d93a49', purple: '#871094', cyan: '#007e8a', text: '#222426', textMuted: '#6c707e', textDim: '#8c909c',
    gutter: '#ffffff', gutterText: '#a1a3ab', menu: '#ffffff', selection: '#cfdcf8', strong: '#000000',
    vcsModified: '#1f5fd1', vcsAdded: '#208a3c', vcsUntracked: '#c0392b', vcsIgnored: '#8c909c', vcsNew: '#208a3c', vcsDeleted: '#c0392b',
  },
  monaco: {
    base: 'vs',
    rules: [
      { token: '', foreground: '080808' }, { token: 'comment', foreground: '8C8C8C', fontStyle: 'italic' },
      { token: 'comment.doc', foreground: '8C8C8C', fontStyle: 'italic' },
      { token: 'keyword', foreground: '0033B3' }, { token: 'string', foreground: '067D17' }, { token: 'number', foreground: '1750EB' },
      { token: 'type', foreground: '00627A' }, { token: 'type.identifier', foreground: '00627A' },
      { token: 'class', foreground: '00627A', fontStyle: 'bold' }, { token: 'class.identifier', foreground: '00627A', fontStyle: 'bold' },
      { token: 'interface', foreground: '00627A' },
      { token: 'function', foreground: '00627A' }, { token: 'function.call', foreground: '00627A' },
      { token: 'variable', foreground: '871094' }, { token: 'variable.parameter', foreground: '001080' },
      { token: 'constant', foreground: '871094', fontStyle: 'bold' }, { token: 'annotation', foreground: '9E880D' },
    ],
    colors: { 'editor.background': '#FFFFFF', 'editor.foreground': '#080808', 'editor.lineHighlightBackground': '#FCFAED', 'editor.selectionBackground': '#A6D2FF' },
  },
  terminal: { background: '#ffffff', foreground: '#222426', cursor: '#222426', selectionBackground: '#cfdcf8', black: '#000000', red: '#c4262e', green: '#208a3c', yellow: '#9a6700', blue: '#3574f0', magenta: '#871094', cyan: '#007e8a', white: '#6c707e' },
};
export const BUILTIN_THEMES = [DARCULA, LIGHT];

interface ThemeState { current: ThemeDef; installed: ThemeDef[] }
let state: ThemeState = { current: DARCULA, installed: [] };
const listeners = new Set<() => void>();
const setState = (p: Partial<ThemeState>) => { state = { ...state, ...p }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useThemeState = () => useSyncExternalStore(subscribe, () => state);
export const allThemes = () => [...BUILTIN_THEMES, ...state.installed];

const channels = (h: string) => {
  const m = /^#?([0-9a-f]{6})/i.exec(h);
  if (!m) return '0 0 0';
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
};

/** Workbench tokens older themes (cached / installed before this feature) don't have: derived from the core tokens. */
const WORKBENCH_FALLBACK: Record<string, (t: Record<string, string>) => string> = {
  titlebar: (t) => t.bg, titlebarText: (t) => t.text, titlebarBorder: (t) => t.border,
  statusbar: (t) => t.bg, statusbarText: (t) => t.textDim, statusbarBorder: (t) => t.border,
  tabActive: (t) => t.bg, tabInactive: (t) => t.sidebar, tabActiveText: (t) => t.strong,
  tabInactiveText: (t) => t.textMuted, tabActiveBorder: (t) => t.blue,
  input: (t) => t.bg, inputText: (t) => t.text, inputBorder: (t) => t.border, inputPlaceholder: (t) => t.textDim,
  badge: (t) => t.blue, badgeText: () => '#ffffff',
  scrollbar: (t) => t.border, scrollbarHover: (t) => t.borderLight, scrollbarActive: (t) => t.textDim,
};

function completeTokens(base: Record<string, string>, own: Record<string, string>): Record<string, string> {
  const merged = { ...base, ...own };
  for (const [k, derive] of Object.entries(WORKBENCH_FALLBACK)) if (!own[k]) merged[k] = derive(merged);
  return merged;
}

export function applyTheme(def: ThemeDef, persist = true): void {
  const base = def.type === 'light' ? LIGHT : DARCULA;
  const full: ThemeDef = { ...def, tokens: completeTokens(base.tokens, def.tokens), terminal: { ...base.terminal, ...def.terminal }, monaco: def.monaco ?? base.monaco };
  const root = document.documentElement;
  for (const [k, v] of Object.entries(full.tokens)) root.style.setProperty(`--jb-${k}`, channels(v));
  root.dataset.themeType = full.type;
  root.style.colorScheme = full.type;
  const monaco = (window as any).monaco;
  if (monaco) {
    monaco.editor.defineTheme(MONACO_THEME, { base: full.monaco.base, inherit: true, rules: full.monaco.rules.map((r) => ({ ...r })), colors: full.monaco.colors });
    monaco.editor.setTheme(MONACO_THEME);
  }
  if (persist) {
    try { localStorage.setItem('jetide_theme', full.id); localStorage.setItem('jetide_theme_def', JSON.stringify(full)); } catch {}
  }
  setState({ current: full });
  window.dispatchEvent(new CustomEvent('jetide:theme-changed'));
}

export function selectTheme(id: string): void {
  const t = allThemes().find((x) => x.id === id);
  if (t) applyTheme(t);
}

export async function refreshInstalled(): Promise<void> {
  try {
    await waitForBackend();
    const d = await (await fetch('/api/themes')).json();
    if (!d.success) return;
    setState({ installed: d.themes as ThemeDef[] });
    const saved = localStorage.getItem('jetide_theme');
    const hit = allThemes().find((t) => t.id === saved);
    if (hit && JSON.stringify(hit) !== JSON.stringify(state.current)) applyTheme(hit, false);
  } catch {}
}

export function initTheme(): void {
  let def = DARCULA;
  try {
    const cached = JSON.parse(localStorage.getItem('jetide_theme_def') || 'null');
    if (cached?.id && cached.tokens) def = cached;          // instant, no backend needed
  } catch {}
  applyTheme(def, false);
  void refreshInstalled();
}

export function getTerminalTheme(): Record<string, string> {
  const { tokens, terminal } = state.current;
  return { background: tokens.bg, foreground: tokens.text, cursor: tokens.text, selectionBackground: tokens.selection, ...terminal };
}

/** Current value of a theme token as a CSS colour (Monaco decorations need real colour strings, not CSS variables). */
export function themeColor(name: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--jb-${name}`).trim();
  return v ? `rgb(${v.split(/\s+/).join(',')})` : '#888888';
}