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
      { token: 'keyword.directive', foreground: 'CF8E6D', fontStyle: 'bold' },
      { token: 'preprocessor', foreground: 'CF8E6D' },
      { token: 'string', foreground: '6AAB73' }, { token: 'string.escape', foreground: 'CF8E6D' },
      { token: 'string.include', foreground: '6AAB73' },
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
      { token: 'keyword', foreground: '0033B3' },
      { token: 'keyword.directive', foreground: '0033B3', fontStyle: 'bold' },
      { token: 'preprocessor', foreground: '0033B3' },
      { token: 'string', foreground: '067D17' },
      { token: 'string.include', foreground: '067D17' }, { token: 'number', foreground: '1750EB' },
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
export const CURSOR_DARK: ThemeDef = {
  id: 'cursor-dark', name: 'Cursor Dark', type: 'dark', source: 'builtin',
  tokens: {
    bg: '#0f111a', sidebar: '#090b10', panel: '#090b10', bar: '#090b10', border: '#191c26', borderLight: '#262a36',
    hover: '#171922', active: '#1f2230', activeBorder: '#80cbc4', blue: '#82aaff', green: '#c3e88d', amber: '#ffcb6b',
    red: '#ff5370', purple: '#c792ea', cyan: '#89ddff', text: '#eeffff', textMuted: '#757d91', textDim: '#5c6370',
    gutter: '#0f111a', gutterText: '#464b5d', menu: '#141721', selection: '#26334d', strong: '#ffffff',
    vcsModified: '#82aaff', vcsAdded: '#c3e88d', vcsUntracked: '#ff5370', vcsIgnored: '#5c6370', vcsNew: '#c3e88d', vcsDeleted: '#ff5370',
    titlebar: '#090b10', titlebarText: '#eeffff', titlebarBorder: '#191c26',
    statusbar: '#090b10', statusbarText: '#8f93a2', statusbarBorder: '#191c26',
    tabActive: '#0f111a', tabInactive: '#141721', tabActiveText: '#ffffff', tabInactiveText: '#757d91', tabActiveBorder: '#80cbc4',
    input: '#141721', inputText: '#eeffff', inputBorder: '#262a36', inputPlaceholder: '#5c6370',
    badge: '#80cbc4', badgeText: '#090b10',
    scrollbar: '#191c26', scrollbarHover: '#262a36', scrollbarActive: '#3f4455',
  },
  monaco: {
    base: 'vs-dark',
    rules: [
      { token: '', foreground: 'EEFFFF' },
      { token: 'comment', foreground: '676E95', fontStyle: 'italic' },
      { token: 'comment.doc', foreground: '676E95', fontStyle: 'italic' },
      { token: 'comment.doc.tag', foreground: 'C792EA', fontStyle: 'italic' },
      // Keywords & modifiers
      { token: 'keyword', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.directive', foreground: 'C792EA', fontStyle: 'bold' },
      { token: 'preprocessor', foreground: 'C792EA' },
      { token: 'keyword.control', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.this', foreground: 'FF5370', fontStyle: 'italic' },
      { token: 'variable.language.this', foreground: 'FF5370', fontStyle: 'italic' },
      { token: 'keyword.return', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.synchronized', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.public', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.private', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.protected', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.final', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.static', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.class', foreground: 'FFCB6B' },
      { token: 'keyword.new', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'keyword.null', foreground: 'F78C6C' },
      { token: 'keyword.true', foreground: 'F78C6C' },
      { token: 'keyword.false', foreground: 'F78C6C' },
      { token: 'storage', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'storage.type', foreground: 'C792EA', fontStyle: 'italic' },
      { token: 'storage.modifier', foreground: 'C792EA', fontStyle: 'italic' },
      // Strings & Numbers
      { token: 'string', foreground: 'C3E88D' },
      { token: 'string.include', foreground: 'C3E88D' },
      { token: 'string.escape', foreground: '89DDFF' },
      { token: 'number', foreground: 'F78C6C' },
      { token: 'number.float', foreground: 'F78C6C' },
      { token: 'number.hex', foreground: 'F78C6C' },
      { token: 'regexp', foreground: '80CBC4' },
      // Delimiters & Operators
      { token: 'operator', foreground: '89DDFF' },
      { token: 'delimiter', foreground: '89DDFF' },
      { token: 'delimiter.bracket', foreground: '89DDFF' },
      // Types / Classes
      { token: 'type.declaration', foreground: 'FFCB6B' },
      { token: 'class.declaration', foreground: 'FFCB6B' },
      { token: 'interface.declaration', foreground: 'FFCB6B' },
      { token: 'enum.declaration', foreground: 'FFCB6B' },
      { token: 'struct.declaration', foreground: 'FFCB6B' },
      { token: 'type', foreground: '82AAFF' },
      { token: 'type.identifier', foreground: '82AAFF' },
      { token: 'class', foreground: 'FFCB6B' },
      { token: 'class.identifier', foreground: 'FFCB6B' },
      { token: 'interface', foreground: '82AAFF' },
      { token: 'struct', foreground: '82AAFF' },
      { token: 'enum', foreground: 'FFCB6B' },
      { token: 'typeParameter', foreground: '80CBC4' },
      { token: 'namespace', foreground: 'EEFFFF' },
      // Functions & Methods
      { token: 'function', foreground: '82AAFF' },
      { token: 'function.call', foreground: '82AAFF' },
      { token: 'method', foreground: '82AAFF' },
      { token: 'method.declaration', foreground: '82AAFF' },
      { token: 'macro', foreground: '82AAFF' },
      // Variables & Properties
      { token: 'variable', foreground: 'EEFFFF' },
      { token: 'variable.parameter', foreground: 'EEFFFF' },
      { token: 'variable.readonly', foreground: 'EEFFFF' },
      { token: 'parameter', foreground: 'EEFFFF' },
      { token: 'property', foreground: 'EEFFFF' },
      { token: 'property.declaration', foreground: 'EEFFFF' },
      { token: 'constant', foreground: '82AAFF' },
      { token: 'enumMember', foreground: '82AAFF' },
      { token: 'event', foreground: 'EEFFFF' },
      { token: 'label', foreground: 'EEFFFF' },
      { token: 'annotation', foreground: 'FFCB6B' },
      { token: 'decorator', foreground: 'FFCB6B' },
      { token: 'tag', foreground: 'F07178' },
      { token: 'attribute.name', foreground: 'C792EA' },
      { token: 'attribute.value', foreground: 'C3E88D' },
    ],
    colors: {
      'editor.background': '#0F111A',
      'editor.foreground': '#EEFFFF',
      'editor.lineHighlightBackground': '#141721',
      'editor.selectionBackground': '#26334D',
      'editor.inactiveSelectionBackground': '#1A2233',
      'editorCursor.foreground': '#FFCC00',
      'editorWhitespace.foreground': '#262A36',
      'editorLineNumber.foreground': '#464B5D',
      'editorLineNumber.activeForeground': '#EEFFFF',
      'editorGutter.background': '#0F111A',
      'editorGutter.modifiedBackground': '#82AAFF',
      'editorGutter.addedBackground': '#C3E88D',
      'editorGutter.deletedBackground': '#FF5370',
      'editorIndentGuide.background': '#1A1D28',
      'editorIndentGuide.activeBackground': '#2E3346',
      'editorWidget.background': '#141721',
      'editorWidget.border': '#262A36',
      'editorSuggestWidget.background': '#141721',
      'editorSuggestWidget.border': '#262A36',
      'editorSuggestWidget.selectedBackground': '#26334D',
      'editorSuggestWidget.highlightForeground': '#80CBC4',
    },
  },
  terminal: {
    black: '#090B10', red: '#FF5370', green: '#C3E88D', yellow: '#FFCB6B',
    blue: '#82AAFF', magenta: '#C792EA', cyan: '#89DDFF', white: '#EEFFFF',
  },
};
export const BUILTIN_THEMES = [CURSOR_DARK, DARCULA, LIGHT];

interface ThemeState { current: ThemeDef; installed: ThemeDef[] }
let state: ThemeState = { current: CURSOR_DARK, installed: [] };
const listeners = new Set<() => void>();
const setState = (p: Partial<ThemeState>) => { state = { ...state, ...p }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useThemeState = () => useSyncExternalStore(subscribe, () => state);
export const allThemes = () => [...BUILTIN_THEMES, ...state.installed];

const channels = (h: string) => {
  const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])[0-9a-f]?$/i.exec(h);
  const m = short
    ? [h, short[1] + short[1] + short[2] + short[2] + short[3] + short[3]]
    : /^#?([0-9a-f]{6})/i.exec(h);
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

function normalizeTheme(def: ThemeDef): ThemeDef {
  const base = def.type === 'light' ? LIGHT : DARCULA;
  return {
    ...def,
    tokens: completeTokens(base.tokens, def.tokens),
    terminal: { ...base.terminal, ...def.terminal },
    monaco: def.monaco ?? base.monaco,
  };
}

/** Register and activate the current theme in Monaco (safe to call both before and after monaco loads). */
export function syncMonacoTheme(monacoInstance: any = (window as any).monaco): void {
  if (!monacoInstance?.editor) return;
  const full = normalizeTheme(state.current);
  monacoInstance.editor.defineTheme(MONACO_THEME, {
    base: full.monaco.base,
    inherit: true,
    rules: (full.monaco.rules || []).map((r) => ({ ...r })),
    colors: full.monaco.colors || {},
  });
  monacoInstance.editor.setTheme(MONACO_THEME);
}

export function applyTheme(def: ThemeDef, persist = true): void {
  const full = normalizeTheme(def);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(full.tokens)) root.style.setProperty(`--jb-${k}`, channels(v));
  root.dataset.themeType = full.type;
  root.style.colorScheme = full.type;
  if (persist) {
    try { localStorage.setItem('jetide_theme', full.id); localStorage.setItem('jetide_theme_def', JSON.stringify(full)); } catch {}
  }
  setState({ current: full });
  syncMonacoTheme();
  window.dispatchEvent(new CustomEvent('jetide:theme-changed'));
}

export function selectTheme(id: string): void {
  const t = allThemes().find((x) => x.id === id || (id === 'cursor' && x.id === 'cursor-dark'));
  if (t) {
    try { localStorage.setItem('jetide_cursor_v1_set', '1'); } catch {}
    applyTheme(t);
  }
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
    else syncMonacoTheme();
  } catch {}
}

export function initTheme(): void {
  let def: ThemeDef = CURSOR_DARK;
  try {
    const hasExplicit = localStorage.getItem('jetide_cursor_v1_set');
    const savedId = localStorage.getItem('jetide_theme');
    const cached = JSON.parse(localStorage.getItem('jetide_theme_def') || 'null');
    if (hasExplicit && cached?.id && cached.tokens && (!savedId || cached.id === savedId)) {
      def = cached;
    } else if (hasExplicit && savedId) {
      def = allThemes().find((t) => t.id === savedId) ?? CURSOR_DARK;
    } else {
      // Default to the requested Cursor Dark theme
      def = CURSOR_DARK;
      localStorage.setItem('jetide_cursor_v1_set', '1');
      localStorage.setItem('jetide_theme', CURSOR_DARK.id);
      localStorage.setItem('jetide_theme_def', JSON.stringify(CURSOR_DARK));
    }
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