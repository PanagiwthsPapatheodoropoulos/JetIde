import type * as Monaco from 'monaco-editor';
import { waitForBackend } from '../backend';
import { LSP_LANG_LIST } from '../lspLanguages';
import { getGlobalWorkspacePath, lspPost } from './shared';
import { buildImportEdit, modelUnresolvedMap } from './imports';

export function registerLanguageFeatureProviders(monaco: typeof Monaco): void {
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
              workspacePath: getGlobalWorkspacePath(),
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
            workspacePath: getGlobalWorkspacePath(),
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
              workspacePath: getGlobalWorkspacePath(),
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
            body: JSON.stringify({ language: lang, filePath: codeAction.__file, workspacePath: getGlobalWorkspacePath(), raw: codeAction.__raw }),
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
              workspacePath: getGlobalWorkspacePath(),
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
              workspacePath: getGlobalWorkspacePath(),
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
              workspacePath: getGlobalWorkspacePath(),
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
              workspacePath: getGlobalWorkspacePath(),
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
