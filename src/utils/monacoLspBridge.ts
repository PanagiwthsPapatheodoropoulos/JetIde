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

            codeAction.edit = { edits };
          }
        } catch {}
        return codeAction;
      },
    }, { providedCodeActionKinds: ['quickfix', 'refactor', 'source'] });

    // Real LSP Document Formatting Provider (Ctrl+Alt+L)
    monaco.languages.registerDocumentFormattingEditProvider(lang, {
      async provideDocumentFormattingEdits(model, options) {
        try {
          const res = await fetch('/api/lsp/format', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              language: lang,
              filePath: model.uri.fsPath || model.uri.path,
              code: model.getValue(),
              workspacePath: globalGetWorkspacePath(),
              options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
            }),
          });
          const data = await res.json();
          if (data.success && Array.isArray(data.edits)) {
            return data.edits.map((e: any) => ({
              range: {
                startLineNumber: e.range.start.line,
                startColumn: e.range.start.character,
                endLineNumber: e.range.end.line,
                endColumn: e.range.end.character,
              },
              text: e.newText,
            }));
          }
        } catch (e) {
          console.error('Format provider error', e);
        }
        return [];
      },
    });

    // Format selection / format on paste
    monaco.languages.registerDocumentRangeFormattingEditProvider(lang, {
      async provideDocumentRangeFormattingEdits(model, range, options) {
        try {
          const res = await fetch('/api/lsp/format', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              language: lang,
              filePath: model.uri.fsPath || model.uri.path,
              code: model.getValue(),
              workspacePath: globalGetWorkspacePath(),
              options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces },
              range: { startLine: range.startLineNumber, startCol: range.startColumn, endLine: range.endLineNumber, endCol: range.endColumn },
            }),
          });
          const data = await res.json();
          if (data.success && Array.isArray(data.edits)) {
            return data.edits.map((e: any) => ({
              range: {
                startLineNumber: e.range.start.line, startColumn: e.range.start.character,
                endLineNumber: e.range.end.line, endColumn: e.range.end.character,
              },
              text: e.newText,
            }));
          }
        } catch {}
        return [];
      },
    });

    // Real LSP Rename Symbol Provider (Shift+F6)
    monaco.languages.registerRenameProvider(lang, {
      async provideRenameEdits(model, position, newName) {
        try {
          const res = await fetch('/api/lsp/rename', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              language: lang,
              filePath: model.uri.fsPath || model.uri.path,
              code: model.getValue(),
              line: position.lineNumber,
              column: position.column,
              newName,
              workspacePath: globalGetWorkspacePath(),
            }),
          });
          const data = await res.json();
          if (data.success && data.changes) {
            const edits: Monaco.languages.IWorkspaceTextEdit[] = [];
            const onDisk: Record<string, any[]> = {};
            for (const [fileUri, textEdits] of Object.entries(data.changes)) {
              const targetUri = monaco.Uri.parse(fileUri);
              // Monaco silently ignores edits for files with no open model: write those on the server
              if (!monaco.editor.getModel(targetUri)) { onDisk[fileUri] = textEdits as any[]; continue; }
              for (const te of (textEdits as any[])) {
                edits.push({
                  resource: targetUri,
                  textEdit: {
                    range: {
                      startLineNumber: (te.range?.start?.line ?? 0) + 1,
                      startColumn: (te.range?.start?.character ?? 0) + 1,
                      endLineNumber: (te.range?.end?.line ?? 0) + 1,
                      endColumn: (te.range?.end?.character ?? 0) + 1,
                    },
                    text: te.newText || '',
                  },
                  versionId: undefined,
                });
              }
            }
            if (Object.keys(onDisk).length) {
              try {
                await fetch('/api/fs/apply-text-edits', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ changes: onDisk }),
                });
                window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
              } catch (e) { console.error('Rename: failed to update unopened files', e); }
            }
            return { edits };
          }
        } catch (e) {
          console.error('Rename provider error', e);
        }
        return null;
      },
    });

    // Find References Provider (Alt+F7 / Shift+F12)
    monaco.languages.registerReferenceProvider(lang, {
      async provideReferences(model, position) {
        const wordInfo = model.getWordAtPosition(position);
        if (!wordInfo) return [];

        try {
          const res = await fetch('/api/lsp/references', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              word: wordInfo.word,
              language: lang,
              filePath: model.uri.fsPath || model.uri.path,
              code: model.getValue(),
              line: position.lineNumber,
              column: position.column,
              workspacePath: globalGetWorkspacePath(),
            }),
          });
          const data = await res.json();
          if (data.success && Array.isArray(data.references)) {
            return data.references.map((r: any) => ({
              uri: monaco.Uri.file(r.filePath),
              range: {
                startLineNumber: r.line,
                startColumn: r.column,
                endLineNumber: r.line,
                endColumn: r.column + wordInfo.word.length,
              },
            }));
          }
        } catch {}
        return [];
      },
    });

    // ─── Signature Help Provider (Parameter Hints) ───────────────────────────
    monaco.languages.registerSignatureHelpProvider(lang, {
      signatureHelpTriggerCharacters: ['(', ',', '<'],
      signatureHelpRetriggerCharacters: [','],
      async provideSignatureHelp(model, position) {
        try {
          const data = await lspPost('/api/lsp/signature', model, {
            word: model.getWordAtPosition(position)?.word || '',
            line: position.lineNumber,
            column: position.column,
            filePath: model.uri.fsPath || model.uri.path,
            workspacePath: globalGetWorkspacePath(),
            language: lang,
          });
          if (data.success && data.found && Array.isArray(data.signatures) && data.signatures.length > 0) {
            return {
              value: {
                signatures: data.signatures.map((s: any) => ({
                  label: s.label,
                  documentation: s.documentation ? { value: s.documentation } : undefined,
                  parameters: (s.parameters || []).map((p: any) => ({
                    label: p.label,
                    documentation: p.documentation ? { value: p.documentation } : undefined,
                  })),
                })),
                activeSignature: data.activeSignature ?? 0,
                activeParameter: data.activeParameter ?? 0,
              },
              dispose: () => {},
            };
          }
        } catch (e) {
          console.error('Signature help provider error', e);
        }
        return null;
      },
    });
  }
}

/**
 * Connects to the backend WebSocket /ws/lsp-diagnostics stream to receive real-time
 * compiler / linter diagnostics (red/yellow squiggly error and warning markers) from
 * active language servers (Eclipse JDT.LS, Pyright, TypeScript, Rust-Analyzer, etc.)
 */
let semanticRegistered = false;
/**
 * Semantic highlighting for every language that has a real server (classes, interfaces, fields, methods, enum members...).
 * The legend comes from the backend, so there is nothing to keep in sync by hand.
 */
export function registerSemanticTokens(monaco: typeof Monaco, getWorkspacePath: () => string): void {
  if (semanticRegistered) return;
  semanticRegistered = true;
  void (async () => {
    let legend: Monaco.languages.SemanticTokensLegend | null = null;
    for (let i = 0; i < 6 && !legend; i++) {
      await waitForBackend();
      try { const d = await (await fetch('/api/lsp/semanticLegend')).json(); if (d?.legend?.tokenTypes) legend = d.legend; } catch {}
      if (!legend) await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
    if (!legend) { semanticRegistered = false; return; }

    // a server that just finished importing/indexing has tokens now: ask Monaco to re-request them
    const changed = new monaco.Emitter<void>();
    let sig = '';
    window.addEventListener('lsp-status-push', (e) => {
      const s = (((e as CustomEvent).detail || []) as Array<{ language: string; status: string }>)
        .filter((x) => x.status === 'running').map((x) => x.language).sort().join(',');
      if (s !== sig) { sig = s; changed.fire(); }
    });

    for (const lang of LSP_LANG_LIST) {
      if (lang === 'tailwindcss') continue;
      monaco.languages.registerDocumentSemanticTokensProvider(lang, {
        onDidChange: changed.event,
        getLegend: () => legend!,
        async provideDocumentSemanticTokens(model) {
          try {
            const d = await lspPost('/api/lsp/semanticTokens', model, {
              language: lang, filePath: model.uri.fsPath || model.uri.path, workspacePath: getWorkspacePath(),
            });
            if (d?.success && Array.isArray(d.data) && d.data.length) return { data: new Uint32Array(d.data) };
          } catch {}
          return null;                       // no server yet: the Monarch colours stay
        },
        releaseDocumentSemanticTokens() {},
      });
    }
  })();
}

let diagInstalled = false;
/** Case/separator-insensitive on Windows, exact elsewhere. No fuzzy endsWith matching. */
const normFs = (p: string): string => {
  const s = (p || '').replace(/\\/g, '/').replace(/^file:\/+/i, '').replace(/^\/(?=[a-zA-Z]:)/, '');
  return /^[a-zA-Z]:/.test(s) ? s.toLowerCase() : s;
};
const lastDiagnostics = new BoundedMap<string, any[]>(2000);
const lastDiagnosticFiles = new BoundedMap<string, string>(2000);   // normalised key -> real path (keeps the original casing)
let diagNotifyTimer: any = null;
const notifyDiagnosticsLater = () => {                              // a JDT.LS import sends thousands of messages: one UI refresh per 300 ms
  if (!diagNotifyTimer) diagNotifyTimer = setTimeout(() => { diagNotifyTimer = null; notifyDiagnosticsChanged(); }, 300);
};
/** Everything the language servers reported so far (also for files that are not open). */
export function getCachedLspDiagnostics(): Array<{ filePath: string; diagnostics: any[] }> {
  const out: Array<{ filePath: string; diagnostics: any[] }> = [];
  for (const [k, d] of lastDiagnostics) if (d.length) out.push({ filePath: lastDiagnosticFiles.get(k) ?? k, diagnostics: d });
  return out;
}

function applyCached(monaco: typeof Monaco, model: Monaco.editor.ITextModel) {
  const diags = lastDiagnostics.get(normFs(model.uri.fsPath || model.uri.path));
  if (!diags) return;
  const markers: Monaco.editor.IMarkerData[] = diags.map((d: any) => ({
    severity: d.severity === 2 ? monaco.MarkerSeverity.Warning
            : d.severity === 3 ? monaco.MarkerSeverity.Info
            : d.severity === 4 ? monaco.MarkerSeverity.Hint
            : monaco.MarkerSeverity.Error,
    message: d.message,
    startLineNumber: (d.range?.start?.line ?? 0) + 1,
    startColumn: (d.range?.start?.character ?? 0) + 1,
    endLineNumber: (d.range?.end?.line ?? 0) + 1,
    endColumn: (d.range?.end?.character ?? 0) + 1,
    source: d.source || 'LSP',
  }));
  monaco.editor.setModelMarkers(model, 'lsp', markers);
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