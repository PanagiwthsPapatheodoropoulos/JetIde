import {
  registerDynamicLspProviders,
  setupLspDiagnosticsListener,
  registerSemanticTokens,
} from '../../../utils/monacoLspBridge';
import { installDiagnosticsBridge } from '../../../utils/diagnostics';
import { registerExtraProviders } from '../../../utils/extraProviders';
import { registerLspExtras } from '../../../utils/lspExtras';
import { registerTestLens } from '../../../utils/testLens';
import {
  registerEnhancedJavaSyntax,
  registerEnhancedCppSyntax,
  registerEnhancedTypeScriptSyntax,
} from '../../../utils/languageSyntax';
import { monacoOptionsFrom, readEffectiveSettings } from '../../../utils/editorSettings';
import { registerAiInline } from '../../../utils/aiInline';
import { syncMonacoTheme } from '../../../theme/themeManager';

// HEAD revision cache for the VCS gutter: `git show` spawns a process, so we never run it
// per keystroke - the original content only changes on commit / checkout.
export const HEAD_CACHE_TTL_MS = 30_000;

export function readEditorSettings(): Record<string, unknown> {
  return monacoOptionsFrom(readEffectiveSettings());
}

export const EDITOR_OPTIONS: any = {
  fontFamily: '"JetBrains Mono", Consolas, monospace',
  fontSize: 13.5,
  lineHeight: 22,
  letterSpacing: 0,
  minimap: { enabled: true, maxColumn: 80, renderCharacters: false },
  scrollBeyondLastLine: false,
  automaticLayout: true,
  cursorBlinking: 'smooth',
  cursorSmoothCaretAnimation: 'on',
  smoothScrolling: true,
  renderLineHighlight: 'all',
  renderLineHighlightOnlyWhenFocus: false,
  bracketPairColorization: { enabled: true },
  'semanticHighlighting.enabled': true,
  guides: { bracketPairs: true, indentation: true },
  quickSuggestions: { other: true, comments: false, strings: true },
  suggestOnTriggerCharacters: true,
  acceptSuggestionOnEnter: 'on',
  acceptSuggestionOnCommitCharacter: false,
  tabCompletion: 'on',
  parameterHints: { enabled: true, cycle: true },
  hover: { enabled: true, delay: 300 },
  wordBasedSuggestions: 'off',   // enabled per-model below only for languages that have no provider
  // Snippet-kind items (JDT.LS postfix templates) are compared BEFORE the fuzzy score, so they can never outrank real members.
  snippetSuggestions: 'bottom',
  suggestSelection: 'first',
  suggest: {
    localityBonus: false,            // words near the cursor must not reorder the language server's own ranking
    shareSuggestSelections: false,
    filterGraceful: true,
    snippetsPreventQuickSuggestions: false,
    preview: false,
  },
  inlineSuggest: { enabled: true },
  formatOnType: true,
  formatOnPaste: true,
  glyphMargin: true,
  folding: true,
  foldingHighlight: true,
  stickyScroll: { enabled: true, maxLineCount: 3 },
  // VS Code-style auto-closing pairs & auto-delete on backspace
  autoClosingBrackets: 'always',
  autoClosingQuotes: 'always',
  autoClosingDelete: 'always',
  autoClosingOvertype: 'always',
  autoSurround: 'languageDefined',
  find: {
    seedSearchStringFromSelection: 'always',
    autoFindInSelection: 'never',
    addExtraSpaceOnTop: false,
    loop: true,
    globalFindClipboard: false,
  },
};

// Build a proper, percent-encoded file:// URI (a raw `C:\x` would make "c" the URI scheme).
export const toModelUri = (p: string): string => {
  if (!p) return 'file:///untitled';
  if (/^file:\/\//i.test(p)) return p;
  const n = p.replace(/\\/g, '/');
  const enc = n.split('/').map((s) => (/^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s))).join('/');
  return n.startsWith('/') ? `file://${enc}` : `file:///${enc}`;
};

let monacoPrepared = false;   // beforeMount runs per <Editor> mount; the providers below are global to the shared monaco instance

export function prepareMonacoDefaults(monaco: any, getWorkspacePath: () => string): void {
  syncMonacoTheme(monaco);
  if (monacoPrepared) return;
  monacoPrepared = true;
  if (!monaco.languages.getLanguages().some((l: any) => l.id === 'toml')) {
    monaco.languages.register({ id: 'toml', extensions: ['.toml'], filenames: ['Cargo.lock', 'poetry.lock', 'Pipfile'] });
    monaco.languages.setLanguageConfiguration('toml', {
      comments: { lineComment: '#' },
      brackets: [['[', ']'], ['{', '}']],
      autoClosingPairs: [{ open: '[', close: ']' }, { open: '{', close: '}' }, { open: '"', close: '"', notIn: ['string'] }, { open: "'", close: "'", notIn: ['string'] }],
    });
    monaco.languages.setMonarchTokensProvider('toml', {
      tokenizer: {
        root: [
          [/#.*$/, 'comment'],
          [/^\s*\[\[?[^\]]+\]\]?/, 'type.identifier'],
          [/^\s*[A-Za-z0-9_.\-"']+(?=\s*=)/, 'variable'],
          [/"""/, { token: 'string', next: '@mlstring' }],
          [/"([^"\\]|\\.)*"/, 'string'],
          [/'[^']*'/, 'string'],
          [/\b(true|false)\b/, 'keyword'],
          [/\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?)?/, 'number.date'],
          [/[+-]?(0x[0-9a-fA-F_]+|0o[0-7_]+|0b[01_]+|\d[\d_]*(\.[\d_]+)?([eE][+-]?\d+)?)/, 'number'],
          [/[=,]/, 'delimiter'],
        ],
        mlstring: [[/"""/, { token: 'string', next: '@pop' }], [/[^"]+|"/, 'string']],
      },
    } as any);
  }
  registerDynamicLspProviders(monaco, getWorkspacePath);
  registerExtraProviders(monaco, getWorkspacePath);     // Tailwind swatches + Cargo crate lens
  registerLspExtras(monaco, getWorkspacePath);
  registerTestLens(monaco);
  registerEnhancedJavaSyntax(monaco);
  registerEnhancedCppSyntax(monaco);
  registerEnhancedTypeScriptSyntax(monaco);
  installDiagnosticsBridge(monaco);
  setupLspDiagnosticsListener(monaco);
  registerSemanticTokens(monaco, getWorkspacePath);
  registerAiInline(monaco);

  monaco.languages.typescript.typescriptDefaults.setCompilerOptions({
    target: monaco.languages.typescript.ScriptTarget.ESNext,
    allowNonTextExtensions: true,
    moduleResolution: monaco.languages.typescript.ModuleResolutionKind.NodeJs,
    module: monaco.languages.typescript.ModuleKind.ESNext,
    noEmit: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    jsx: monaco.languages.typescript.JsxEmit.ReactJSX,
    allowJs: true,
    checkJs: false,
  });
  const diagnosticsOptions = {
    noSemanticValidation: true,
    noSyntaxValidation: true,
    noSuggestionDiagnostics: true,
  };
  monaco.languages.typescript.javascriptDefaults.setDiagnosticsOptions(diagnosticsOptions);
  monaco.languages.typescript.typescriptDefaults.setDiagnosticsOptions(diagnosticsOptions);

  // The real LSP server is the sole authoritative provider.
  const modeConfig = {
    completionItems: false, hovers: false, definitions: false, references: false, documentSymbols: false,
    documentHighlights: false, rename: false, diagnostics: false, signatureHelp: false, codeActions: false,
    documentFormattingEdits: false, documentRangeFormattingEdits: false, onTypeFormattingEdits: false,
  };
  monaco.languages.typescript.javascriptDefaults.setModeConfiguration(modeConfig);
  monaco.languages.typescript.typescriptDefaults.setModeConfiguration(modeConfig);

  const off = {
    completionItems: false, hovers: false, documentSymbols: false, documentHighlights: false,
    rename: false, diagnostics: false, documentFormattingEdits: false, documentRangeFormattingEdits: false,
    definitions: false, references: false, codeActions: false,
  };
  const disable = (d: any) => { try { d?.setModeConfiguration?.({ ...d.modeConfiguration, ...off }); } catch {} };
  const L: any = monaco.languages;
  disable(L.css?.cssDefaults); disable(L.css?.scssDefaults); disable(L.css?.lessDefaults);
  disable(L.html?.htmlDefaults); disable(L.json?.jsonDefaults);
}
