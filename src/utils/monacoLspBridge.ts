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

        if (lt < 0 || /[\w$\])]$/.test(textBeforeWord.slice(0, lt))) return { suggestions: [] };
        const hasOpeningBracket = true;
        const startColumn = hasOpeningBracket
          ? (textBeforeWord.lastIndexOf('<') + 1)
          : wordInfo.startColumn;

        const range: Monaco.IRange = {
          startLineNumber: line,
          endLineNumber: line,
          startColumn,
          endColumn: wordInfo.endColumn,
        };

        const makeSnippet = (tag: string, isVoid: boolean): string => {
          if (isVoid) {
            if (tag === 'input') return '<input type="${1:text}" $0/>';
            if (tag === 'img') return '<img src="${1}" alt="${2}" />$0';
            if (tag === 'link') return '<link rel="${1:stylesheet}" href="${2}" />$0';
            if (tag === 'meta') return '<meta name="${1}" content="${2}" />$0';
            return `<${tag} />$0`;
          }
          if (tag === 'a') return '<a href="${1:#}">$0</a>';
          if (tag === 'button') return '<button type="${1:button}">$0</button>';
          if (tag === 'form') return '<form action="$1" method="${2:post}">\n\t$0\n</form>';
          return `<${tag}>$0</${tag}>`;
        };

        const currentWordLower = (wordInfo.word || '').toLowerCase();

        // 3. Dynamic JSX/React custom component tag expansion (e.g. MyComponent -> <MyComponent>$0</MyComponent>)
        if (wordInfo.word && /^[A-Z][a-zA-Z0-9_-]*$/.test(wordInfo.word)) {
          const comp = wordInfo.word;
          suggestions.push({
            label: comp,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: `<${comp}>...</${comp}>`,
            documentation: `React Component: <${comp}>...</${comp}>`,
            insertText: `<${comp}>$0</${comp}>`,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: '0000_comp',
          });
          suggestions.push({
            label: `${comp} /`,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: `<${comp} />`,
            documentation: `Self-closing React Component: <${comp} />`,
            insertText: `<${comp} $0/>`,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: '0001_comp_self',
          });
        }

        // 4. Tag pool: pom.xml -> Maven tags, other XML -> none (only the typed word), JSX -> HTML tags
        const isPom = /pom\.xml$/i.test(filePath);
        const dynTags = isPom || lang === 'xml' ? null : await htmlTagNames();
        const tagPool = isPom ? (await mavenTags()) : (lang === 'xml' ? [] : (dynTags?.length ? dynTags : []));
        for (const tag of tagPool) {
          const isVoid = VOID_TAGS.has(tag);
          const snippetText = makeSnippet(tag, isVoid);
          const detail = isVoid ? `<${tag} />` : `<${tag}>...</${tag}>`;

          const isExact = tag === currentWordLower;
          const isPrefix = currentWordLower ? tag.startsWith(currentWordLower) : true;
          const sortPrefix = isExact ? '0000' : isPrefix ? '0001' : '0010';

          suggestions.push({
            label: tag,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail,
            documentation: `Tag snippet: ${detail}`,
            insertText: snippetText,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: `${sortPrefix}_${tag}`,
          });

          if (!isVoid && (lang === 'typescriptreact' || lang === 'javascriptreact' || isJsx)) {
            suggestions.push({
              label: `${tag} /`,
              kind: monaco.languages.CompletionItemKind.Snippet,
              detail: `<${tag} />`,
              documentation: `Self-closing tag: <${tag} />`,
              insertText: `<${tag} $0/>`,
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              range,
              sortText: `${sortPrefix}_${tag}_self`,
            });
          }
        }

        // 5. Dynamic arbitrary word fallback if user typed any valid tag name not in tagPool
        if (currentWordLower && !tagPool.includes(currentWordLower) && /^[a-zA-Z][a-zA-Z0-9_-]*$/.test(currentWordLower)) {
          suggestions.unshift({
            label: wordInfo.word,
            kind: monaco.languages.CompletionItemKind.Snippet,
            detail: `<${wordInfo.word}>...</${wordInfo.word}>`,
            documentation: `Custom tag: <${wordInfo.word}>...</${wordInfo.word}>`,
            insertText: `<${wordInfo.word}>$0</${wordInfo.word}>`,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
            sortText: '0000_custom',
          });
        }

        // range starts at "<", so Monaco must filter "<di" against "<div"
        for (const s of suggestions) (s as any).filterText = '<' + String(s.label).replace(/ \/$/, '');
        return { suggestions };
      },
    });
  };

  const tagSnippet = (tag: string): string =>
    tag === 'a' ? '<a href="$1">$0</a>'
    : tag === 'img' ? '<img src="$1" alt="$2" />$0'
    : VOID_TAGS.has(tag) ? `<${tag} $0/>`
    : `<${tag}>$0</${tag}>`;

  const registerBareTagCompletion = (lang: string) => {
    monaco.languages.registerCompletionItemProvider(lang, {
      async provideCompletionItems(model, position) {
        const none = { suggestions: [] as Monaco.languages.CompletionItem[] };
        const filePath = model.uri.fsPath || model.uri.path || '';
        if (lang !== 'html' && !/\.(tsx|jsx)$/i.test(filePath)) return none;
        const w = model.getWordUntilPosition(position);
        if (!/^[a-z][a-z0-9]*$/.test(w.word)) return none;                       // components (Capitalised) are handled elsewhere
        const lineText = model.getLineContent(position.lineNumber);
        if (/[<\/.$@#:\-"'=]$/.test(lineText.slice(0, w.startColumn - 1))) return none;

        const text = model.getValueInRange({
          startLineNumber: lang === 'html' ? 1 : Math.max(1, position.lineNumber - 30), startColumn: 1,
          endLineNumber: position.lineNumber, endColumn: w.startColumn,
        });
        if (lang === 'html') {
          if (text.lastIndexOf('<') > text.lastIndexOf('>')) return none;                         // inside a tag / comment
          if (/<(script|style)\b[^>]*>(?![\s\S]*<\/(?:script|style)>)/i.test(text)) return none;  // inside <script>/<style>
        } else {
          const t = text.trimEnd();
          if (t.endsWith('=>') || !/(?:>|\breturn\s*\(|=>\s*\(|&&\s*\(|\|\|\s*\(|\?\s*\(|:\s*\()$/.test(t)) return none;   // JSX position only
        }

        const names = (await htmlTagNames()) ?? [];
        const q = w.word.toLowerCase();
        const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: w.startColumn, endColumn: w.endColumn };
        return {
          suggestions: names.filter((n) => n.toLowerCase().startsWith(q)).map((tag) => ({
            label: tag,
            kind: monaco.languages.CompletionItemKind.Property,        // Snippet kind would sink to the bottom (snippetSuggestions: 'bottom')
            detail: VOID_TAGS.has(tag) ? `<${tag} />` : `<${tag}></${tag}>`,
            insertText: tagSnippet(tag),
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            filterText: tag,
            sortText: `0_${tag}`,
            range,
          })),
        };
      },
    });
  };
  for (const l of ['html', 'typescript', 'javascript']) registerBareTagCompletion(l);

  registerMarkupTagCompletion('xml');      // html has a real server now
  registerMarkupTagCompletion('typescriptreact');
  registerMarkupTagCompletion('javascriptreact');
  registerMarkupTagCompletion('typescript');
  registerMarkupTagCompletion('javascript');

  // 4. UNIVERSAL DEFINITION (Ctrl+Click / F12), HOVER (Javadoc / Types), REFERENCES, FORMATTING & RENAME
  const ALL_LANGS = LSP_LANG_LIST.filter((l: string) => l !== 'tailwindcss');

  for (const lang of ALL_LANGS) {
    // Go to Definition Provider (Ctrl+Click / F12)
    monaco.languages.registerDefinitionProvider(lang, {
      async provideDefinition(model, position) {
        const wordInfo = model.getWordAtPosition(position);
        if (!wordInfo) return null;

        try {
          const res = await fetch('/api/lsp/definition', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              word: wordInfo.word,
              line: position.lineNumber,
              column: position.column,
              filePath: model.uri.fsPath || model.uri.path,
              code: model.getValue(),
              workspacePath: globalGetWorkspacePath(),
              language: lang,
            }),
          });
          const data = await res.json();
          if (data.success && data.found && data.filePath) {
            return {
              uri: monaco.Uri.file(data.filePath),
              range: {
                startLineNumber: data.line || 1,
                startColumn: data.column || 1,
                endLineNumber: data.line || 1,
                endColumn: data.column || 1,
              },
            };
          }
        } catch (e) {
          console.error('Definition provider error', e);
        }
        return null;
      },
    });

    // Rich Hover Tooltip Provider (Javadoc, Docstrings, Types, Unresolved Symbols)
    monaco.languages.registerHoverProvider(lang, {
      async provideHover(model, position) {
        const wordInfo = model.getWordAtPosition(position);
        if (!wordInfo) return null;

        // 2. Query dynamic LSP hover
        try {
          const data = await lspPost('/api/lsp/hover', model, {
            word: wordInfo.word,
            line: position.lineNumber,
            column: position.column,
            filePath: model.uri.fsPath || model.uri.path,
            workspacePath: globalGetWorkspacePath(),
            language: lang,
          });
          if (data.success && data.found) {
            if (data.markdown) {
              return {
                range: {
                  startLineNumber: position.lineNumber, startColumn: wordInfo.startColumn,
                  endLineNumber: position.lineNumber, endColumn: wordInfo.endColumn,
                },
                contents: [{ value: data.markdown }],
              };
            }
            const contents: Monaco.IMarkdownString[] = [];

            if (data.signature) {
              const codeLang = lang === 'typescriptreact' || lang === 'javascriptreact' ? 'typescript' : lang;
              contents.push({
                value: `\`\`\`${codeLang}\n${data.signature}\n\`\`\``,
              });
            }

            if (data.doc) {
              contents.push({ value: data.doc });
            }

            if (data.source) {
              contents.push({ value: `*Declared in ${data.source}*` });
            }

            return {
              range: {
                startLineNumber: position.lineNumber,
                startColumn: wordInfo.startColumn,
                endLineNumber: position.lineNumber,
                endColumn: wordInfo.endColumn,
              },
              contents,
            };
          }
        } catch (e) {
          console.error('Hover provider error', e);
        }
        return null;
      },
    });

    // Quick Fix / Intention Actions Provider (Alt+Enter)
    monaco.languages.registerCodeActionProvider(lang, {
      async provideCodeActions(model, range, context) {
        // Monaco asks on every cursor move to decide whether to show the lightbulb. Only hit the server for
        // explicit requests (Alt+Enter) or when a problem marker is under the cursor.
        if (context.trigger === 2 /* Auto */ && !(context.markers && context.markers.length)) {
          return { actions: [], dispose: () => {} };
        }
        const code = model.getValue();
        const actions: Monaco.languages.CodeAction[] = [];
        const filePath = model.uri.fsPath || model.uri.path;

        // 1. Query real LSP code actions (auto-imports, quick fixes from compiler)
        try {
          const res = await fetch('/api/lsp/codeAction', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              language: lang,
              filePath,
              code,
              range: {
                startLine: range.startLineNumber,
                startCol: range.startColumn,
                endLine: range.endLineNumber,
                endCol: range.endColumn,
              },
              only: context.only ? [context.only] : undefined,
              workspacePath: globalGetWorkspacePath(),
            }),
          });
          const data = await res.json();
          if (data.success && Array.isArray(data.actions)) {
            for (const act of data.actions) {
              const edits: Monaco.languages.IWorkspaceTextEdit[] = [];
              if (act.edit?.changes) {
                for (const [fileUri, textEdits] of Object.entries(act.edit.changes)) {
                  for (const te of (textEdits as any[])) {
                    edits.push({
                      resource: monaco.Uri.parse(fileUri),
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
              }
              actions.push({
                title: act.title,
                kind: act.kind || 'quickfix',
                isPreferred: act.isPreferred ?? false,
                edit: edits.length > 0 ? { edits } : undefined,
                ...(act.raw ? { __raw: act.raw, __file: filePath } : {}),
              } as any);
            }
          }
        } catch {}

        // 2. Unresolved symbol candidates fallback
        const uri = model.uri.toString();
        const list = modelUnresolvedMap.get(uri);
        if (list && list.length > 0) {
          const matches = list.filter((u) =>
            (u.line >= range.startLineNumber && u.line <= range.endLineNumber &&
             range.startColumn <= u.endColumn && range.endColumn >= u.startColumn)
          );
          const targets = matches.length > 0
            ? matches
            : list.filter((u) => u.line === range.startLineNumber);

          for (const target of targets) {
            for (const cand of target.candidates) {
              const edits = buildImportEdit(cand, code, lang);
              if (edits && edits.length > 0) {
                actions.push({
                  title: `Import '${cand.label}' (${cand.importStatement.trim()})`,
                  kind: 'quickfix',
                  isPreferred: true,
                  edit: {
                    edits: edits.map((e) => ({
                      resource: model.uri,
                      textEdit: e,
                      versionId: model.getVersionId(),
                    })),
                  },
                });
              }
            }
          }
        }

        return { actions, dispose: () => {} };
      },
      // Monaco calls this only when the user applies an action that arrived without an edit.
      async resolveCodeAction(codeAction: any) {
        if (codeAction.edit || !codeAction.__raw) return codeAction;
        try {
          const res = await fetch('/api/lsp/codeActionResolve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ language: lang, filePath: codeAction.__file, workspacePath: globalGetWorkspacePath(), raw: codeAction.__raw }),
          });
          const data = await res.json();
          if (data.success && data.changes) {
            const edits: Monaco.languages.IWorkspaceTextEdit[] = [];
            for (const [fileUri, textEdits] of Object.entries(data.changes)) {
              for (const te of textEdits as any[]) {
                edits.push({
                  resource: monaco.Uri.parse(fileUri),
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