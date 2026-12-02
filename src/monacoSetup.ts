import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';
import { registerExtraLanguages } from './utils/extraLanguages';
import { registerEnhancedJavaSyntax } from './utils/languageSyntax';
import { syncMonacoTheme } from './theme/themeManager';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';

(self as any).MonacoEnvironment = {
  getWorker(_: unknown, label: string) {
    switch (label) {
      case 'json': return new JsonWorker();
      case 'css': case 'scss': case 'less': return new CssWorker();
      case 'html': case 'handlebars': case 'razor': return new HtmlWorker();
      case 'typescript': case 'javascript': return new TsWorker();
      default: return new EditorWorker();
    }
  },
};
(window as any).monaco = monaco;        // ProblemsView / diagnostics read window.monaco
loader.config({ monaco });
syncMonacoTheme(monaco);                 // monacoSetup loads lazily after initTheme(), so define & apply the active theme now
registerExtraLanguages(monaco);          // .vue / .svelte / .prisma (Monaco ships none of them)

// Monaco's in-browser TS worker cannot see node_modules / @types/node, so it reports every `react` / `fs` import as missing.
// Semantic diagnostics belong to the real typescript-language-server. Syntax checking is handed over only while that server runs.
const tsApi: any = (monaco.languages as any).typescript;
const applyTsDiagnostics = (lspUp: boolean) => {
  if (!tsApi) return;
  for (const d of [tsApi.typescriptDefaults, tsApi.javascriptDefaults]) {
    try {
      d?.setDiagnosticsOptions({
        ...(d.getDiagnosticsOptions?.() ?? {}),
        noSemanticValidation: true,
        noSuggestionDiagnostics: true,
        noSyntaxValidation: lspUp,
      });
    } catch {}
  }
};
applyTsDiagnostics(false);
let tsLspUp = false;
window.addEventListener('lsp-status-push', (e) => {
  const list = (((e as CustomEvent).detail || []) as Array<{ language: string; status: string }>);
  const up = list.some((s) => s.language === 'typescript' && (s.status === 'running' || s.status === 'indexing'));
  if (up !== tsLspUp) { tsLspUp = up; applyTsDiagnostics(up); }
});

// Universal bracket auto-closing & auto-deleting pairs (VS Code behavior)
const BASELINE_BRACKETS: monaco.languages.LanguageConfiguration = {
  brackets: [
    ['{', '}'],
    ['[', ']'],
    ['(', ')'],
  ],
  autoClosingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: '`', close: '`' },
  ],
  surroundingPairs: [
    { open: '{', close: '}' },
    { open: '[', close: ']' },
    { open: '(', close: ')' },
    { open: '"', close: '"' },
    { open: "'", close: "'" },
    { open: '`', close: '`' },
  ],
  onEnterRules: [
    {
      beforeText: /^\s*.*\{\s*$/,
      afterText: /^\s*\}/,
      action: { indentAction: 2 /* IndentAction.IndentOutdent */ },
    },
    {
      beforeText: /^\s*.*\(\s*$/,
      afterText: /^\s*\)/,
      action: { indentAction: 2 /* IndentAction.IndentOutdent */ },
    },
    {
      beforeText: /^\s*.*\[\s*$/,
      afterText: /^\s*\]/,
      action: { indentAction: 2 /* IndentAction.IndentOutdent */ },
    },
  ],
};

// setLanguageConfiguration REPLACES the entire configuration (comments, wordPattern, folding, indentation).
// Only languages registered by registerExtraLanguages get the baseline.
const BASELINE_ONLY = new Set(['vue', 'svelte', 'prisma']);
for (const l of monaco.languages.getLanguages()) {
  if (!BASELINE_ONLY.has(l.id)) continue;
  try {
    monaco.languages.setLanguageConfiguration(l.id, BASELINE_BRACKETS);
  } catch {}
}
registerEnhancedJavaSyntax(monaco);
