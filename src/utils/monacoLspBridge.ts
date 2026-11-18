import type * as Monaco from 'monaco-editor';
import { getGlobalWorkspacePath, setGlobalWorkspacePath } from './lsp/shared';
import { registerCompletionProviders } from './lsp/completionProvider';
import { registerMarkupTagProviders, setupAutoClosingTags } from './lsp/markupTags';
import { registerLanguageFeatureProviders, registerSemanticTokens } from './lsp/languageProviders';

export { LANGUAGE_BLOCK_SNIPPETS } from './lsp/snippets';
export {
  calculateImportInsertPosition,
  buildImportEdit,
  type UnresolvedOccurrence,
  scanModelUnresolvedSymbols,
  optimizeImports,
} from './lsp/imports';
export { noteSynced, isSynced, resetSynced, lspPost } from './lsp/shared';
export { registerSemanticTokens } from './lsp/languageProviders';
export { resetLspDiagnostics, getCachedLspDiagnostics, setupLspDiagnosticsListener } from './lsp/diagnosticsBridge';
export { setupAutoClosingTags };

let isRegistered = false;

export function registerDynamicLspProviders(monaco: typeof Monaco, getWorkspacePath: () => string) {
  setGlobalWorkspacePath(getWorkspacePath);
  if (isRegistered) return;
  isRegistered = true;

  // One invariant for every provider registered after this point (this bridge, lspExtras, extraProviders, semantic tokens):
  // only file:// models reach them, so diff/in-memory models can never hit the language servers.
  try {
    const langs: any = monaco.languages;
    for (const name of Object.keys(langs).filter((k) => /^register\w+Provider$/.test(k))) {
      const orig = langs[name];
      if (typeof orig !== 'function') continue;
      langs[name] = (selector: any, ...rest: any[]) =>
        orig.call(langs, typeof selector === 'string' ? { language: selector, scheme: 'file' } : selector, ...rest);
    }
  } catch { /* frozen namespace: lspPost / lspRequest guards still protect the server */ }

  monaco.editor.registerCommand('jetide.genericTypeArgs', async (_accessor: any, lang: string, name: string) => {
    const ed = (window as any).__jetide_active_editor;
    const model = ed?.getModel?.();
    const pos = ed?.getPosition?.();
    if (!model || !pos) return;
    const text: string = model.getLineContent(pos.lineNumber);
    const before = text.slice(0, pos.column - 1);
    const after = text.slice(pos.column - 1);
    if (!before.endsWith(name)) return;
    if (/(?:@|\.|::)\s*$/.test(before.slice(0, before.length - name.length))) return;   // annotation / member access
    if (/^\s*(?:import|package|using|use|from)\b/.test(text)) return;
    if (/^\s*(?:<|\.|\(|::|\[)/.test(after)) return;                                   // List<..>, List.of(, new X(

    if (lang !== 'java' && /\bnew\s+$/.test(before.slice(0, before.length - name.length))) return;   // `new Map<>()` is only valid Java

    const version = model.getVersionId();
    let arity = 0;
    try {
      const res = await fetch('/api/lsp/typeParams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: lang, name, line: pos.lineNumber, column: pos.column - 1,
          filePath: model.uri.fsPath || model.uri.path, code: model.getValue(),
          workspacePath: getGlobalWorkspacePath(),
        }),
      });
      arity = (await res.json())?.arity ?? 0;
    } catch { return; }
    if (!arity) return;
    const now = ed.getPosition();
    if (model.getVersionId() !== version || !now || now.lineNumber !== pos.lineNumber || now.column !== pos.column) return;   // user kept typing
    ed.pushUndoStop();
    ed.executeEdits('jetide-generic-args', [{ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), text: '<>', forceMoveMarkers: true }]);
    ed.setPosition({ lineNumber: pos.lineNumber, column: pos.column + 1 });
    ed.pushUndoStop();
    // no forced suggest popup here: it re-offered "List<E>" inside the brackets and needed a second Enter.
    // Typing the first letter of the type argument opens the list by itself (quickSuggestions).
  });

  registerCompletionProviders(monaco);
  registerMarkupTagProviders(monaco);
  registerLanguageFeatureProviders(monaco);
}
