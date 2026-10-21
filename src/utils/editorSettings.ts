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
  { key: 'autoClosingDelete', label: 'Auto-Close Delete (Backspace Pair)', category: 'Typing', type: 'select', default: 'always', options: [{ value: 'always', label: 'Always' }, { value: 'auto', label: 'Auto' }, { value: 'never', label: 'Never' }] },
  { key: 'autoClosingOvertype', label: 'Auto-Close Overtype', category: 'Typing', type: 'select', default: 'always', options: [{ value: 'always', label: 'Always' }, { value: 'auto', label: 'Auto' }, { value: 'never', label: 'Never' }] },
  { key: 'suggestOnTriggerCharacters', label: 'Suggest on Trigger Characters', category: 'IntelliSense', type: 'boolean', default: true },
  { key: 'terminalFontSize', label: 'Terminal Font Size', category: 'Terminal', type: 'number', default: 0, min: 0, max: 40, step: 0.5, description: '0 = same size as the editor' },
  { key: 'terminalFontFamily', label: 'Terminal Font Family', category: 'Terminal', type: 'string', default: '', description: 'Empty = same font as the editor' },
  { key: 'excludedFolders', label: 'Excluded Folders', category: 'Search & Indexing', type: 'string', default: 'node_modules, .git, dist, build, target, .idea, .vscode, .settings, __pycache__, .next, .nuxt', description: 'Comma-separated folder names excluded from file indexing and search' },
  // User-level only: a project file (.jetide/settings.json) can never set these
  { key: 'mavenHome', label: 'Maven Home', category: 'SDKs & Toolchains', type: 'string', default: '', description: 'Folder that contains bin/mvn. Empty = PATH / project wrapper' },
  { key: 'cmakePath', label: 'CMake', category: 'SDKs & Toolchains', type: 'string', default: '', description: 'cmake executable or its folder. Empty = PATH' },
  { key: 'cCompilerPath', label: 'C/C++ Compiler', category: 'SDKs & Toolchains', type: 'string', default: '', description: 'gcc / clang / cl executable or its folder. Also used to find system headers' },
  { key: 'formatter.typescript', label: 'Formatter: JS / TS', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server' }, { value: 'prettier', label: 'Prettier' }, { value: 'biome', label: 'Biome' }] },
  { key: 'formatter.cpp', label: 'Formatter: C / C++', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server (clangd)' }, { value: 'clang-format', label: 'clang-format' }] },
  { key: 'formatter.java', label: 'Formatter: Java', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server (JDT.LS)' }, { value: 'google-java-format', label: 'google-java-format' }] },
  { key: 'formatter.python', label: 'Formatter: Python', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server' }, { value: 'black', label: 'Black' }, { value: 'ruff', label: 'Ruff' }] },
  { key: 'formatter.go', label: 'Formatter: Go', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server (gopls)' }, { value: 'gofmt', label: 'gofmt' }] },
  { key: 'formatter.rust', label: 'Formatter: Rust', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server (rust-analyzer)' }, { value: 'rustfmt', label: 'rustfmt' }] },
  { key: 'formatter.shell', label: 'Formatter: Shell', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server' }, { value: 'shfmt', label: 'shfmt' }] },
  { key: 'formatter.kotlin', label: 'Formatter: Kotlin', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Language server' }, { value: 'ktlint', label: 'ktlint' }] },
  { key: 'formatter.terraform', label: 'Formatter: Terraform', category: 'Formatting', type: 'select', default: 'auto', options: [{ value: 'auto', label: 'Default' }, { value: 'terraform-fmt', label: 'terraform fmt' }] },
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

let projectOverrides: Record<string, any> = {};
/** Settings of the open project (.jetide/settings.json). Returns true when something changed. */
export function setProjectSettingsOverrides(next: Record<string, any>): boolean {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(next || {})) clean[k] = k in SCHEMA ? validateSetting(k, v) : v;
  const changed = JSON.stringify(clean) !== JSON.stringify(projectOverrides);
  projectOverrides = clean;
  return changed;
}
/** User settings + project overrides. Never write this back to localStorage (readStoredSettings stays the raw user copy). */
export function readEffectiveSettings(): Record<string, any> {
  return { ...readStoredSettings(), ...projectOverrides };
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
  if (s.inlayHints !== undefined) {
    const val = s.inlayHints === false || s.inlayHints === 'off' ? 'off'
      : s.inlayHints === 'offUnlessPressed' ? 'offUnlessPressed' : 'on';
    o.inlayHints = { enabled: val };
  }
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
  o.autoClosingBrackets = s.autoClosingBrackets ?? 'always';
  o.autoClosingQuotes = s.autoClosingQuotes ?? 'always';
  o.autoClosingDelete = s.autoClosingDelete ?? 'always';
  o.autoClosingOvertype = s.autoClosingOvertype ?? 'always';
  o.autoSurround = s.autoSurround ?? 'languageDefined';
  if (s.suggestOnTriggerCharacters !== undefined) o.suggestOnTriggerCharacters = Boolean(s.suggestOnTriggerCharacters);
  return o;
}
