import type * as Monaco from 'monaco-editor';
import { lspPost } from './monacoLspBridge';
import { LSP_LANG_LIST } from './lspLanguages';

let registered = false;

export function registerLspExtras(monaco: typeof Monaco, getWorkspace: () => string): void {
  if (registered) return;
  registered = true;

  const toRange = (r: any) => new monaco.Range(r.start.line + 1, r.start.character + 1, r.end.line + 1, r.end.character + 1);

  // language|method -> "do not ask again until". The server tells us (capabilities / runtime error), nothing is hardcoded per language.
  const unsupported = new Map<string, number>();
  const post = async (model: Monaco.editor.ITextModel, body: Record<string, any>) => {
    const key = `${body.language}|${body.method}`;
    if ((unsupported.get(key) ?? 0) > Date.now()) return null;
    const res = await lspPost('/api/lsp/request', model, body);
    if (res?.unsupported) { unsupported.set(key, Date.now() + 10 * 60_000); return null; }
    return res;
  };

  for (const lang of LSP_LANG_LIST) {
    // 1. Implementation
    monaco.languages.registerImplementationProvider(lang, {
      async provideImplementation(model, position) {
        const filePath = model.uri.fsPath || model.uri.path;
        const res = await post(model, {
          method: 'textDocument/implementation',
          params: {
            textDocument: { uri: model.uri.toString() },
            position: { line: position.lineNumber - 1, character: position.column - 1 },
          },
          language: lang,
          filePath,
          workspacePath: getWorkspace(),
        });
        const list = Array.isArray(res?.result) ? res.result : (res?.result ? [res.result] : []);
        return list.map((loc: any) => ({
          uri: monaco.Uri.parse(loc.uri || loc.targetUri),
          range: toRange(loc.range || loc.targetSelectionRange || loc.targetRange),
        }));
      },
    });

    // 2. Type Definition
    monaco.languages.registerTypeDefinitionProvider(lang, {
      async provideTypeDefinition(model, position) {
        const filePath = model.uri.fsPath || model.uri.path;
        const res = await post(model, {
          method: 'textDocument/typeDefinition',
          params: {
            textDocument: { uri: model.uri.toString() },
            position: { line: position.lineNumber - 1, character: position.column - 1 },
          },
          language: lang,
          filePath,
          workspacePath: getWorkspace(),
        });
        const list = Array.isArray(res?.result) ? res.result : (res?.result ? [res.result] : []);
        return list.map((loc: any) => ({
          uri: monaco.Uri.parse(loc.uri || loc.targetUri),
          range: toRange(loc.range || loc.targetSelectionRange || loc.targetRange),
        }));
      },
    });

    // 3. Document Highlights
    monaco.languages.registerDocumentHighlightProvider(lang, {
      async provideDocumentHighlights(model, position) {
        const filePath = model.uri.fsPath || model.uri.path;
        const res = await post(model, {
          method: 'textDocument/documentHighlight',
          params: {
            textDocument: { uri: model.uri.toString() },
            position: { line: position.lineNumber - 1, character: position.column - 1 },
          },
          language: lang,
          filePath,
          workspacePath: getWorkspace(),
        });
        if (!Array.isArray(res?.result)) return [];
        return res.result.map((h: any) => ({
          range: toRange(h.range),
          kind: h.kind === 3 ? monaco.languages.DocumentHighlightKind.Write : (h.kind === 2 ? monaco.languages.DocumentHighlightKind.Read : monaco.languages.DocumentHighlightKind.Text),
        }));
      },
    });

    // 4. Folding Ranges
    monaco.languages.registerFoldingRangeProvider(lang, {
      async provideFoldingRanges(model) {
        const filePath = model.uri.fsPath || model.uri.path;
        const res = await post(model, {
          method: 'textDocument/foldingRange',
          params: {
            textDocument: { uri: model.uri.toString() },
          },
          language: lang,
          filePath,
          workspacePath: getWorkspace(),
        });
        if (!Array.isArray(res?.result) || res.result.length === 0) return undefined;
        return res.result.map((f: any) => ({
          start: f.startLine + 1,
          end: f.endLine + 1,
          kind: f.kind === 'comment' ? monaco.languages.FoldingRangeKind.Comment
            : f.kind === 'imports' ? monaco.languages.FoldingRangeKind.Imports
            : f.kind === 'region' ? monaco.languages.FoldingRangeKind.Region
            : undefined,
        }));
      },
    });

    // 5. Selection Ranges
    monaco.languages.registerSelectionRangeProvider(lang, {
      async provideSelectionRanges(model, positions) {
        const filePath = model.uri.fsPath || model.uri.path;
        const res = await post(model, {
          method: 'textDocument/selectionRange',
          params: {
            textDocument: { uri: model.uri.toString() },
            positions: positions.map((p) => ({ line: p.lineNumber - 1, character: p.column - 1 })),
          },
          language: lang,
          filePath,
          workspacePath: getWorkspace(),
        });
        if (!Array.isArray(res?.result)) return [];
        const mapRange = (r: any): any => ({
          range: toRange(r.range),
          parent: r.parent ? mapRange(r.parent) : undefined,
        });
        return res.result.map(mapRange);
      },
    });

    // 6. Document Links
    monaco.languages.registerLinkProvider(lang, {
      async provideLinks(model) {
        const filePath = model.uri.fsPath || model.uri.path;
        const res = await post(model, {
          method: 'textDocument/documentLink',
          params: {
            textDocument: { uri: model.uri.toString() },
          },
          language: lang,
          filePath,
          workspacePath: getWorkspace(),
        });
        if (!Array.isArray(res?.result)) return { links: [] };
        return {
          links: res.result.map((l: any) => ({
            range: toRange(l.range),
            url: l.target,
            tooltip: l.tooltip,
          })),
        };
      },
    });

    // 7. Inlay Hints
    monaco.languages.registerInlayHintsProvider(lang, {
      async provideInlayHints(model, range) {
        const filePath = model.uri.fsPath || model.uri.path;
        const res = await post(model, {
          method: 'textDocument/inlayHint',
          params: {
            textDocument: { uri: model.uri.toString() },
            range: {
              start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
              end: { line: range.endLineNumber - 1, character: range.endColumn - 1 },
            },
          },
          language: lang,
          filePath,
          workspacePath: getWorkspace(),
        });
        if (!Array.isArray(res?.result)) return { hints: [], dispose: () => {} };
        return {
          hints: res.result.map((h: any) => {
            let labelText = typeof h.label === 'string' ? h.label : (Array.isArray(h.label) ? h.label.map((p: any) => p.value).join('') : '');
            if (labelText.length > 28) labelText = labelText.slice(0, 26) + '…';
            return {
              label: labelText,
              position: { lineNumber: h.position.line + 1, column: h.position.character + 1 },
              kind: h.kind === 1 ? monaco.languages.InlayHintKind.Type : monaco.languages.InlayHintKind.Parameter,
              paddingLeft: h.paddingLeft,
              paddingRight: h.paddingRight,
            };
          }),
          dispose: () => {},
        };
      },
    });
  }
}
