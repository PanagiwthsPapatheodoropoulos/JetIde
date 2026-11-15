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

export function setupLspDiagnosticsListener(monaco: typeof Monaco): () => void {
  // beforeMount runs on every editor mount, and the editor is keyed by tab id, so
  // without this guard each tab switch would open another WebSocket that never closes.
  if (diagInstalled) return () => {};
  diagInstalled = true;
  monaco.editor.onDidCreateModel((m) => applyCached(monaco, m));   // re-apply after tab switches / reopen

  let ws: WebSocket | null = null;
  let retryTimer: any = null;
  let disposed = false;
  let attempt = 0;

  const connect = async () => {
    if (disposed) return;
    await whenVisible();
    if (disposed) return;
    try {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const host = window.location.host || `127.0.0.1:${(import.meta as any).env?.VITE_JETIDE_PORT || 5174}`;
      const wsPath = globalGetWorkspacePath() || '';
      const qs = wsPath ? `?workspacePath=${encodeURIComponent(wsPath)}` : '';
      ws = new WebSocket(`${protocol}//${host}/ws/lsp-diagnostics${qs}`);
      ws.onopen = () => { attempt = 0; };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          
          if (data.type === 'lsp-status') {
            // push first: listeners adopt it and skip the redundant HTTP poll that 'lsp-status-update' used to trigger
            window.dispatchEvent(new CustomEvent('lsp-status-push', { detail: data.servers || [] }));
            window.dispatchEvent(new CustomEvent('lsp-status-update'));
            return;
          }
          if (data.type === 'fs-change') { window.dispatchEvent(new CustomEvent('jetide:fs-change', { detail: data })); return; }
          if (data.type === 'git-prompt') { window.dispatchEvent(new CustomEvent('jetide:git-prompt', { detail: data })); return; }
          if (data.type === 'git-progress') { window.dispatchEvent(new CustomEvent('jetide:git-progress', { detail: data })); return; }
          if (data.type === 'notice') { window.dispatchEvent(new CustomEvent('jetide:notice', { detail: data })); return; }

          if (data.type === 'diagnostics' && data.filePath) {
            const key = normFs(data.filePath);
            lastDiagnostics.set(key, data.diagnostics || []);
            lastDiagnosticFiles.set(key, data.filePath);
            for (const model of monaco.editor.getModels()) {
              if (normFs(model.uri.fsPath || model.uri.path) === key) applyCached(monaco, model);
            }
            notifyDiagnosticsLater();
          }
        } catch {}
      };

      ws.onclose = () => { if (!disposed) retryTimer = setTimeout(connect, backoff(attempt++)); };
      ws.onerror = () => { ws?.close(); };
    } catch {
      retryTimer = setTimeout(connect, backoff(attempt++));
    }
  };

  connect();

  return () => {
    disposed = true;
    if (retryTimer) clearTimeout(retryTimer);
    if (ws) ws.close();
  };
}

// 4. INTELLIGENT AUTO-CLOSING TAG HOOK
export function setupAutoClosingTags(editor: Monaco.editor.IStandaloneCodeEditor, monaco: typeof Monaco) {
  editor.onDidChangeModelContent((event) => {
    if (event.changes.length !== 1) return;
    const change = event.changes[0];

    const model = editor.getModel();
    if (!model) return;

    const lang = model.getLanguageId();
    const filePath = model.uri.fsPath || model.uri.path || '';
    const isMarkupOrJsx = lang === 'html' || lang === 'xml' ||
      lang === 'typescriptreact' || lang === 'javascriptreact' ||
      filePath.endsWith('.tsx') || filePath.endsWith('.jsx');
    if (!isMarkupOrJsx) {
      return;
    }

    const pos = editor.getPosition();
    if (!pos) return;

    // A. Auto-close opening tags on '>': <h1> -> <h1></h1>
    if (change.text === '>') {
      const line = model.getLineContent(pos.lineNumber);
      const beforeCursor = line.substring(0, pos.column - 1);
      const afterCursor = line.substring(pos.column - 1);

      // If typing inside or completing a closing tag (starts with '</'), NEVER auto-close!
      if (/<\/[^>]*>$/.test(beforeCursor)) {
        return;
      }

      // Match opening tag: <tagName attrs...>
      const match = beforeCursor.match(/<([a-zA-Z0-9_\-.]+)(?:\s+[^<]*?)?>$/);
      if (!match) return;
      const tagBody = match[0];
      if (/=>$/.test(tagBody)) return;                                        // arrow function, not the end of the tag
      if ((tagBody.match(/\{/g) || []).length !== (tagBody.match(/\}/g) || []).length) return;   // inside {...}
      if ((tagBody.match(/"/g) || []).length % 2 || (tagBody.match(/'/g) || []).length % 2) return; // inside a string
      // `useState<string>`, `Array<T>`, `FC<Props>`: an identifier right before "<" means generics, not a tag
      if (/[\w$\])]$/.test(beforeCursor.slice(0, match.index ?? 0))) return;

      const tagName = match[1];

      // Skip self-closing tags and void tags (e.g. <input>, <img>, <br>)
      if (beforeCursor.endsWith('/>') || VOID_TAGS.has(tagName.toLowerCase())) return;

      // If next text is already closing this tag, do NOT duplicate
      if (afterCursor.startsWith(`</${tagName}>`)) return;

      const closingTag = `</${tagName}>`;
      const cursorInside = new monaco.Position(pos.lineNumber, pos.column);

      editor.executeEdits('auto-close-tag', [
        {
          range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
          text: closingTag,
          forceMoveMarkers: false,
        },
      ]);

      editor.setPosition(cursorInside);
      return;
    }

    // B. Auto-complete self-closing slash: <input / -> <input />
    if (change.text === '/') {
      const line = model.getLineContent(pos.lineNumber);
      const beforeCursor = line.substring(0, pos.column - 1);
      const afterCursor = line.substring(pos.column - 1);

      // If inside an opening tag right after '/': <tagName ... /
      if (/<[a-zA-Z0-9_\-]+(?:\s+[^>]*?)?\/$/.test(beforeCursor) && !afterCursor.startsWith('>')) {
        editor.executeEdits('auto-close-slash', [
          {
            range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column),
            text: '>',
            forceMoveMarkers: false,
          },
        ]);
        editor.setPosition(new monaco.Position(pos.lineNumber, pos.column + 1));
      }
    }
  });
}

function findLastUnclosedTag(text: string): string | null {
  const tagRegex = /<\/?([a-zA-Z0-9_\-]+)(?:\s+[^>]*)?>/g;
  const stack: string[] = [];
  let match;

  while ((match = tagRegex.exec(text)) !== null) {
    const full = match[0];
    const name = match[1];

    if (full.endsWith('/>') || VOID_TAGS.has(name.toLowerCase()) || full.startsWith('<?') || full.startsWith('<!')) {
      continue;
    }

    if (full.startsWith('</')) {
      if (stack.length > 0 && stack[stack.length - 1] === name) {
        stack.pop();
      }
    } else {
      stack.push(name);
    }
  }

  return stack.length > 0 ? stack[stack.length - 1] : null;
}