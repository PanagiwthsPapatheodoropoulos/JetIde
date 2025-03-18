export interface SettingDef {
  key: string;
  label: string;
  category: string;
  type: 'boolean' | 'number' | 'string' | 'select';
  options?: Array<{ value: any; label: string }>;
  min?: number;
  max?: number;
  step?: number;
  default: any;
  description?: string;
}

export const EDITOR_SETTINGS: SettingDef[] = [
  { key: 'lineNumbers', label: 'Line Numbers', category: 'Display', type: 'select', default: 'on', options: [{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }, { value: 'relative', label: 'Relative' }] },
  { key: 'wordWrap', label: 'Word Wrap', category: 'Display', type: 'select', default: 'off', options: [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }, { value: 'wordWrapColumn', label: 'Word Wrap Column' }, { value: 'bounded', label: 'Bounded' }] },
  { key: 'minimap', label: 'Show Minimap', category: 'Display', type: 'boolean', default: true },
  { key: 'renderWhitespace', label: 'Render Whitespace', category: 'Display', type: 'select', default: 'selection', options: [{ value: 'none', label: 'None' }, { value: 'boundary', label: 'Boundary' }, { value: 'selection', label: 'Selection' }, { value: 'trailing', label: 'Trailing' }, { value: 'all', label: 'All' }] },
  { key: 'cursorBlinking', label: 'Cursor Blinking', category: 'Cursor', type: 'select', default: 'blink', options: [{ value: 'blink', label: 'Blink' }, { value: 'smooth', label: 'Smooth' }, { value: 'phase', label: 'Phase' }, { value: 'expand', label: 'Expand' }, { value: 'solid', label: 'Solid' }] },
  { key: 'cursorSmoothCaretAnimation', label: 'Smooth Caret Animation', category: 'Cursor', type: 'select', default: 'off', options: [{ value: 'off', label: 'Off' }, { value: 'explicit', label: 'Explicit' }, { value: 'on', label: 'On' }] },
  { key: 'smoothScrolling', label: 'Smooth Scrolling', category: 'Scrolling', type: 'boolean', default: true },
  { key: 'bracketPairColorization', label: 'Bracket Pair Colorization', category: 'Code & Syntax', type: 'boolean', default: true },
  { key: 'stickyScroll', label: 'Sticky Scroll (Header Pinning)', category: 'Display', type: 'boolean', default: true },
  { key: 'autoClosingBrackets', label: 'Auto-Close Brackets', category: 'Typing', type: 'select', default: 'always', options: [{ value: 'always', label: 'Always' }, { value: 'languageDefined', label: 'Language Defined' }, { value: 'beforeWhitespace', label: 'Before Whitespace' }, { value: 'never', label: 'Never' }] },
  { key: 'autoClosingQuotes', label: 'Auto-Close Quotes', category: 'Typing', type: 'select', default: 'always', options: [{ value: 'always', label: 'Always' }, { value: 'languageDefined', label: 'Language Defined' }, { value: 'beforeWhitespace', label: 'Before Whitespace' }, { value: 'never', label: 'Never' }] },
  { key: 'suggestOnTriggerCharacters', label: 'Suggest on Trigger Characters', category: 'IntelliSense', type: 'boolean', default: true },
  { key: 'terminalFontSize', label: 'Terminal Font Size', category: 'Terminal', type: 'number', default: 0, min: 0, max: 40, step: 0.5, description: '0 = same size as the editor' },
  { key: 'terminalFontFamily', label: 'Terminal Font Family', category: 'Terminal', type: 'string', default: '', description: 'Empty = same font as the editor' },
  { key: 'excludedFolders', label: 'Excluded Folders', category: 'Search & Indexing', type: 'string', default: 'node_modules, .git, dist, build, target, .idea, .vscode, __pycache__, .next, .nuxt', description: 'Comma-separated folder names excluded from file indexing and search' },
];

export const SCHEMA: Record<string, SettingDef> = Object.fromEntries(EDITOR_SETTINGS.map((s) => [s.key, s]));

export function validateSetting(key: string, val: unknown): unknown {
  const def = SCHEMA[key];
  if (!def) return val;
  if (def.type === 'boolean') return typeof val === 'boolean' ? val : val === 'true';
  if (def.type === 'number') {
    const n = Number(val);
    if (isNaN(n)) return def.default;
    if (def.min !== undefined && n < def.min) return def.min;
    if (def.max !== undefined && n > def.max) return def.max;
    return n;
  }
  if (def.type === 'select' && def.options) {
    if (def.options.some((o) => o.value === val)) return val;
    return def.default;
  }
  return typeof val === 'string' ? val : String(val ?? def.default);
}

export function readStoredSettings(): Record<string, any> {
  try {
    return JSON.parse(localStorage.getItem('jetide_settings') || '{}') || {};
  } catch {
    return {};
  }
}

export function monacoOptionsFrom(s: Record<string, any>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  if (s.fontSize) {
    const fs = parseFloat(s.fontSize);
    if (fs > 0) { o.fontSize = fs; o.lineHeight = Math.round(fs * 1.62); }
  }
  if (s.tabSize) {
    const ts = parseInt(s.tabSize, 10);
    if (ts > 0) o.tabSize = ts;
  }
  if (typeof s.fontFamily === 'string' && s.fontFamily.trim()) o.fontFamily = s.fontFamily.trim();
  if (s.inlayHints !== undefined) o.inlayHints = { enabled: s.inlayHints === false ? 'off' : 'on' };
  if (s.lineNumbers !== undefined) o.lineNumbers = s.lineNumbers;
  if (s.wordWrap !== undefined) o.wordWrap = s.wordWrap;
  if (s.minimap !== undefined) o.minimap = { enabled: Boolean(s.minimap) };
  if (s.renderWhitespace !== undefined) o.renderWhitespace = s.renderWhitespace;
  if (s.cursorBlinking !== undefined) o.cursorBlinking = s.cursorBlinking;
  if (s.cursorSmoothCaretAnimation !== undefined) o.cursorSmoothCaretAnimation = s.cursorSmoothCaretAnimation;
  if (s.smoothScrolling !== undefined) o.smoothScrolling = Boolean(s.smoothScrolling);
  if (s.bracketPairColorization !== undefined) {
    o.bracketPairColorization = { enabled: Boolean(s.bracketPairColorization) };
    o.guides = { bracketPairs: Boolean(s.bracketPairColorization), indentation: true };
  }
  if (s.stickyScroll !== undefined) o.stickyScroll = { enabled: Boolean(s.stickyScroll) };
  if (s.autoClosingBrackets !== undefined) o.autoClosingBrackets = s.autoClosingBrackets;
  if (s.autoClosingQuotes !== undefined) o.autoClosingQuotes = s.autoClosingQuotes;
  if (s.suggestOnTriggerCharacters !== undefined) o.suggestOnTriggerCharacters = Boolean(s.suggestOnTriggerCharacters);
  return o;
}
