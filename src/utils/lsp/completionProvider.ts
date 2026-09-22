import type * as Monaco from 'monaco-editor';
import { cursorContext } from '../cursorContext';
import { reportBackendFailure, waitForBackend } from '../backend';
import { LSP_LANG_LIST, serverKeyOf } from '../lspLanguages';
import {
  GENERIC_LANGS,
  getGlobalWorkspacePath,
  hasValidRange,
  isSynced,
  jsxAttributes,
  noteSynced,
  pythonBuiltins,
  usesTailwind,
  wordRange,
} from './shared';
import { blockSnippetSuggestions } from './snippets';
import { buildImportEdit } from './imports';
import {
  LANGUAGE_TRIGGER_CHARACTERS,
  attachGenericCommand,
  detectTrigger,
  mergeTriggers,
  normalizeSuggestion,
} from './normalization';

export function registerCompletionProviders(monaco: typeof Monaco): void {
  // Universal Completion for all languages (TypeScript, JavaScript, Java, Python, Rust, Go, C#, C/C++, HTML, CSS, JSON)
  // ---------------------------------------------------------------------------
  // In-flight completion request deduplication (performance): Monaco fires
  // provideCompletionItems on every keystroke and trigger event. Identical
  // concurrent requests (same file/position) share one promise, and a new
  // request for the same file aborts the previous one so they never stack up.
  // ---------------------------------------------------------------------------
  const inFlightCompletions = new Map<string, Promise<any>>();
  const inFlightControllers = new Map<string, AbortController>();

  const fetchLspCompletions = (lang: string, model: Monaco.editor.ITextModel, line: number, column: number, filePath: string, ctx = 'code'): Promise<any> => {
    const uri = model.uri.toString();
    const version = model.getVersionId();
    const key = `${lang}|${filePath}|${line}|${column}|${version}`;
    const existing = inFlightCompletions.get(key);
    if (existing) return existing; // identical request already in flight
    // Abort the previous request for this file (cursor moved on)
    const prev = inFlightControllers.get(filePath);
    if (prev) { try { prev.abort(); } catch {} }

    const controller = new AbortController();
    inFlightControllers.set(filePath, controller);

    // The document text travels only when the server does not already hold this exact version.
    const post = async () => {
      const send = async (withCode: boolean) => {
        const res = await fetch('/api/lsp/completion', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            language: lang, line, column, filePath, ctx, workspacePath: getGlobalWorkspacePath(),
            ...(withCode ? { code: model.getValue() } : { noCode: true }),
          }),
        });
        return res.json();
      };
      let data = await send(!isSynced(uri, version));
      if (data?.needCode) data = await send(true);
      if (data?.source === 'lsp') noteSynced(uri, version);
      return data;
    };

    const p = post()
      .catch(async (err: any) => {
        // Aborted requests (superseded by a newer keystroke) are normal.
        if (err?.name === 'AbortError') return { success: false, completions: [] };
        if (err instanceof TypeError) {            // dev server / backend restarting: wait until it answers, retry once
          reportBackendFailure();
          if ((await waitForBackend(8000)) && !controller.signal.aborted) {
            return post().catch(() => ({ success: false, completions: [] }));
          }
          return { success: false, completions: [] };
        }
        throw err;
      })
      .finally(() => {
        if (inFlightCompletions.get(key) === p) inFlightCompletions.delete(key);
        if (inFlightControllers.get(filePath) === controller) inFlightControllers.delete(filePath);
      });

    inFlightCompletions.set(key, p);
    return p;
  };

  const completionRegs = new Map<string, { sig: string; d: Monaco.IDisposable }>();
  const registerUniversalLanguageCompletion = (lang: string, triggers: string[] = LANGUAGE_TRIGGER_CHARACTERS[lang] || ['.', ':', '(', '<', '@']) => {
    const sig = triggers.join('\u0000');
    const prev = completionRegs.get(lang);
    if (prev?.sig === sig) return;                 // same triggers: keep the live provider
    prev?.d.dispose();
    const d = monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: triggers,
      async provideCompletionItems(model, position) {
        const line = position.lineNumber;
        const column = position.column;
        const filePath = model.uri.fsPath || model.uri.path;

        const lineContent = model.getLineContent(line);
        const isIncludeDirective = /^\s*#\s*(?:include|import)\b/.test(lineContent);

        const syntax = cursorContext(monaco, model, position);      // real tokenizer, 120-line window
        if (syntax.insideComment) return { suggestions: [] };
        const ctx = syntax.isClassNameString ? 'classname' : (syntax.insideString && !isIncludeDirective) ? 'string' : 'code';

        const prefix = lineContent.substring(0, column - 1);

        const wordInfo = model.getWordUntilPosition(position);
        const trigger = detectTrigger(lang, prefix, wordInfo.word.length, column);
        const headText = model.getValueInRange({ startLineNumber: Math.max(1, line - 40), startColumn: 1, endLineNumber: line, endColumn: column });
        trigger.allowParens =
          !/^\s*(?:import|from|using|package|use|export\s*\*)\b/.test(lineContent) &&
          !/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\w$*\s]+,\s*)?\{[^}]*$/.test(headText);

        // Non-Tailwind projects never see the bundled Tailwind catalog any more: they fall through to the normal server flow.
        if (syntax.isClassNameString && (await usesTailwind(filePath))) {
          const match = prefix.match(/([a-zA-Z0-9_:\-\[\]\/\.#]*)$/);
          const currentWord = match ? match[1] : '';

          try {
            const dynamic = await Promise.race([
              fetchLspCompletions(lang, model, line, column, filePath, ctx),
              new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
            ]);
            if (dynamic?.success && Array.isArray(dynamic.completions)) {
              const q = currentWord.toLowerCase();
              const dynSuggestions: Monaco.languages.CompletionItem[] = dynamic.completions
                .filter((c: any) => !q || c.label.toLowerCase().includes(q))
                .slice(0, 300)
                .map((c: any) => {
                  const item = normalizeSuggestion(monaco, c, trigger, line, wordInfo, lineContent);
                  (item as any).__filePath = filePath;
                  (item as any).__rawItem = c.rawItem;
                  return item;
                });
              return { suggestions: dynSuggestions };
            }
          } catch {}
          return { suggestions: [], incomplete: true };    // server still warming up: Monaco asks again on the next keystroke
        }

        try {
          const data = await fetchLspCompletions(lang, model, line, column, filePath, ctx);
          if (data && data.success) {
            window.dispatchEvent(new CustomEvent('jetide:engine', { detail: { lang, source: data.source === 'lsp' ? 'lsp' : 'fallback' } }));
          }
          if (data && data.success && Array.isArray(data.completions)) {
            let suggestions: Monaco.languages.CompletionItem[] = data.completions.map((c: any) => {
              const item = normalizeSuggestion(monaco, c, trigger, line, wordInfo, lineContent);
              attachGenericCommand(item, lang, lineContent);

              // Auto-insert import if missing!
              if (!item.additionalTextEdits && !c.rawItem) {
                const importEdits = buildImportEdit(c, model.getValue(), lang);
                if (importEdits) item.additionalTextEdits = importEdits;
              }

              // Attach raw item & file for lazy resolve
              (item as any).__filePath = filePath;
              (item as any).__rawItem = c.rawItem;

              return item;
            });

            suggestions = suggestions.filter((s) => hasValidRange(s, line));

            // Universal sanitization inside string literals across all languages
            const trustServerInString =
              ['json', 'html', 'css', 'scss', 'less', 'yaml', 'shell'].includes(lang) ||
              isIncludeDirective ||
              /(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"`][^'"`]*$/.test(prefix);
            if (syntax.insideString && !syntax.insideTemplateInterpolation && !trustServerInString) {
              if (syntax.isClassNameString) {
                // Keep color/class suggestions
              } else {
                suggestions = suggestions.filter((item: any) => {
                  if (item.kind === monaco.languages.CompletionItemKind.Snippet) return false;
                  if (item.kind === monaco.languages.CompletionItemKind.Keyword) return false;
                  if (item.kind === monaco.languages.CompletionItemKind.Class) return false;
                  if (item.kind === monaco.languages.CompletionItemKind.Function) return false;
                  if (item.kind === monaco.languages.CompletionItemKind.Method) return false;
                  if (item.kind === monaco.languages.CompletionItemKind.Interface) return false;
                  if (item.kind === monaco.languages.CompletionItemKind.Module) return false;
                  if (item.kind === monaco.languages.CompletionItemKind.Struct) return false;
                  if ((item.kind === monaco.languages.CompletionItemKind.File || item.kind === monaco.languages.CompletionItemKind.Folder) && !syntax.isPathString) {
                    return false;
                  }
                  return true;
                });
              }
            }

            // Suggest JSX / HTML attributes (className, onClick, style, etc.) when typing inside an opening tag
            const isJsTsHtml = ['typescript', 'javascript', 'typescriptreact', 'javascriptreact', 'html', 'xml'].includes(lang) ||
              /\.(tsx|jsx|html)$/i.test(filePath);
            if (isJsTsHtml && (data.source !== 'lsp' || suggestions.length === 0) && !syntax.insideString && !syntax.insideComment && /<[A-Za-z0-9_\-]+(?:\s+[^>]*?)?$/.test(prefix)) {
              const dynamicProps = await jsxAttributes();
              const commonProps = dynamicProps.length
                ? dynamicProps.map((p) => {
                    const isHandler = /^on[A-Z]/.test(p);
                    const isObj = p === 'style';
                    const isBool = p === 'disabled' || p === 'readOnly' || p === 'checked' || p === 'autoFocus' || p === 'required';
                    const insertText = isObj ? `${p}={{ $1 }}` : isHandler ? `${p}={$1}` : isBool ? p : `${p}="$1"`;
                    return { label: p, insertText, detail: `${p} prop` };
                  })
                : [
                    { label: 'className', insertText: 'className="$1"', detail: 'React CSS class attribute' },
                    { label: 'style', insertText: 'style={{ $1 }}', detail: 'Inline CSS styles object' },
                    { label: 'id', insertText: 'id="$1"', detail: 'Element ID attribute' },
                    { label: 'key', insertText: 'key={$1}', detail: 'React key attribute' },
                    { label: 'ref', insertText: 'ref={$1}', detail: 'React ref attribute' },
                    { label: 'onClick', insertText: 'onClick={$1}', detail: 'Click event handler' },
                    { label: 'onChange', insertText: 'onChange={$1}', detail: 'Change event handler' },
                    { label: 'onSubmit', insertText: 'onSubmit={$1}', detail: 'Submit event handler' },
                    { label: 'onKeyDown', insertText: 'onKeyDown={$1}', detail: 'Keyboard event handler' },
                    { label: 'type', insertText: 'type="$1"', detail: 'Element type attribute' },
                    { label: 'value', insertText: 'value={$1}', detail: 'Form value attribute' },
                    { label: 'placeholder', insertText: 'placeholder="$1"', detail: 'Placeholder text' },
                    { label: 'disabled', insertText: 'disabled', detail: 'Disabled attribute' },
                    { label: 'children', insertText: 'children', detail: 'React children prop' },
                    { label: 'title', insertText: 'title="$1"', detail: 'Title attribute' },
                    { label: 'src', insertText: 'src="$1"', detail: 'Source URL attribute' },
                    { label: 'href', insertText: 'href="$1"', detail: 'Hyperlink URL attribute' },
                    { label: 'alt', insertText: 'alt="$1"', detail: 'Alt text attribute' },
                  ];
              const seen = new Set(suggestions.map(s => s.label.toString().toLowerCase()));
              for (const p of commonProps) {
                if (!seen.has(p.label.toLowerCase())) {
                  seen.add(p.label.toLowerCase());
                  suggestions.unshift({
                    label: p.label,
                    kind: monaco.languages.CompletionItemKind.Property,
                    detail: p.detail,
                    insertText: p.insertText,
                    insertTextRules: p.insertText.includes('$')
                      ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                      : undefined,
                    sortText: '9_' + p.label,
                    range: wordRange(line, wordInfo.startColumn, wordInfo.endColumn),
                  });
                }
              }
            }

            // Supplementary Python builtins and decorators when not completing after a dot AND not inside string or comment
            if (lang === 'python' && !prefix.endsWith('.') && !syntax.insideString && !syntax.insideComment) {
              const pyBuiltins = data.source === 'lsp' ? [] : await pythonBuiltins();
              for (const b of pyBuiltins) {
                const isDec = b.kind === 27;
                suggestions.push({
                  label: b.name,
                  kind: isDec ? monaco.languages.CompletionItemKind.Class : (b.kind || monaco.languages.CompletionItemKind.Function),
                  detail: b.detail,
                  documentation: { value: b.doc },
                  insertText: isDec ? `@${b.name}` : b.name,
                  filterText: b.name,
                  sortText: '2_' + b.name,
                  range: (isDec && trigger.kind !== 'none' && trigger.startColumn < wordInfo.endColumn)
                    ? wordRange(line, trigger.startColumn, wordInfo.endColumn)
                    : wordRange(line, wordInfo.startColumn, wordInfo.endColumn),
                });
              }
            }

            // Universal Block Snippets (if, for, while, struct, class, etc. with square snippet icon) for all languages
            if (!prefix.endsWith('.') && !syntax.insideString && !syntax.insideComment) {
              const taken = new Set(
                suggestions
                  .filter((s) => s.kind === monaco.languages.CompletionItemKind.Snippet)
                  .map((s) => (typeof s.label === 'string' ? s.label : s.label.label))
              );
              suggestions.push(...blockSnippetSuggestions(monaco, lang, line, wordInfo, taken));
            }

            if (!suggestions.length && data.isIncomplete) (window as any).__jetide_pending_suggest = Date.now();
            // Inside an unclosed `Type<` never let Monaco filter an old list client-side: re-ask the server on every keystroke,
            // so `List<Str|>` is answered for "Str" and not for the stale `List<>` answer.
            const inTypeArgs = GENERIC_LANGS.has(lang) && /\b[A-Z][\w$.]*\s*<[\w$.,?\s&\[\]]*$/.test(prefix);
            return { suggestions, incomplete: !!data.isIncomplete || inTypeArgs };
          }
        } catch (e) {
          if (!(e instanceof TypeError)) console.error(`${lang} LSP completion error`, e);
        }

        (window as any).__jetide_pending_suggest = Date.now();
        // server cold / backend offline: block snippets still work; incomplete => Monaco re-asks and the real items replace these
        const offline = !prefix.endsWith('.') && !syntax.insideString && !syntax.insideComment
          ? blockSnippetSuggestions(monaco, lang, line, wordInfo, new Set())
          : [];
        return { suggestions: offline, incomplete: true };
      },
      async resolveCompletionItem(item) {
        const hasDoc = typeof item.documentation === 'string'
          ? item.documentation.trim().length > 0
          : Boolean(item.documentation?.value?.trim());
        if (hasDoc && item.additionalTextEdits && item.additionalTextEdits.length > 0) return item;
        if (!(item as any).__rawItem) return item;
        try {
          const res = await fetch('/api/lsp/resolve', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              language: lang,
              filePath: (item as any).__filePath,
              workspacePath: getGlobalWorkspacePath(),
              item: (item as any).__rawItem || item,
            }),
          });
          const data = await res.json();
          if (data.success && data.item) {
            const resolved = data.item;
            if (resolved.documentation) {
              item.documentation = typeof resolved.documentation === 'string'
                ? resolved.documentation
                : { value: resolved.documentation.value || '' };
            }
            if (resolved.detail) {
              item.detail = resolved.detail;
            }
            if (resolved.additionalTextEdits && (!item.additionalTextEdits || item.additionalTextEdits.length === 0)) {
              item.additionalTextEdits = resolved.additionalTextEdits.map((e: any) => ({
                range: {
                  startLineNumber: (e.range?.start?.line ?? 0) + 1,
                  startColumn: (e.range?.start?.character ?? 0) + 1,
                  endLineNumber: (e.range?.end?.line ?? 0) + 1,
                  endColumn: (e.range?.end?.character ?? 0) + 1,
                },
                text: e.newText || '',
              }));
            }
          }
        } catch {}
        return item;
      },
    });
    completionRegs.set(lang, { sig, d });
  };

  // Offline defaults first; then the REAL trigger characters of each running server replace them.
  for (const l of LSP_LANG_LIST) if (l !== 'tailwindcss') registerUniversalLanguageCompletion(l);

  const refreshTriggers = async () => {
    try {
      const d = await (await fetch('/api/lsp/triggers')).json();
      if (!d?.success) return;
      for (const l of LSP_LANG_LIST) {
        if (l === 'tailwindcss') continue;
        const fromServer: string[] | undefined = d.triggers?.[serverKeyOf(l)];
        if (fromServer?.length) registerUniversalLanguageCompletion(l, mergeTriggers(l, fromServer));
      }
    } catch {}
  };
  let runningSig = '';
  window.addEventListener('lsp-status-push', (e) => {
    const s = (((e as CustomEvent).detail || []) as Array<{ language: string; status: string }>)
      .filter((x) => x.status === 'running').map((x) => x.language).sort().join(',');
    if (s !== runningSig) { runningSig = s; void refreshTriggers(); }     // a server just came up: it now knows its triggers
  });
  void waitForBackend().then(refreshTriggers);
}
