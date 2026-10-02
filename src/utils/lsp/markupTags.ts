import type * as Monaco from 'monaco-editor';
import { cursorContext } from '../cursorContext';
import { VOID_TAGS, htmlTagNames, mavenTags } from './shared';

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

const tagSnippet = (tag: string): string =>
  tag === 'a' ? '<a href="$1">$0</a>'
  : tag === 'img' ? '<img src="$1" alt="$2" />$0'
  : VOID_TAGS.has(tag) ? `<${tag} $0/>`
  : `<${tag}>$0</${tag}>`;

export function registerMarkupTagProviders(monaco: typeof Monaco): void {
  // 3. HTML, XML & JSX DYNAMIC TAG AUTOCOMPLETION (h1 -> <h1></h1>, input -> <input />)
  const registerMarkupTagCompletion = (lang: string) => {
    monaco.languages.registerCompletionItemProvider(lang, {
      triggerCharacters: ['<', '/', '>', ':', '.', '!', ' '],
      async provideCompletionItems(model, position) {
        const line = position.lineNumber;
        const column = position.column;

        const syntax = cursorContext(monaco, model, position);
        if (syntax.insideString || syntax.insideComment) {
          return { suggestions: [] };
        }

        const lineContent = model.getLineContent(line);
        const prefix = lineContent.substring(0, column - 1);
        const wordInfo = model.getWordUntilPosition(position);

        const filePath = model.uri.fsPath || model.uri.path || '';
        const isJsx = filePath.endsWith('.tsx') || filePath.endsWith('.jsx');
        if (!isJsx && (lang === 'typescript' || lang === 'javascript')) {
          return { suggestions: [] };
        }

        const suggestions: Monaco.languages.CompletionItem[] = [];

        // 1. If typed '</', find unclosed tag before cursor and suggest closing
        if (prefix.trimEnd().endsWith('</')) {
          const textBefore = model.getValueInRange({
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: line,
            endColumn: column,
          });

          const unclosed = findLastUnclosedTag(textBefore);
          if (unclosed) {
            suggestions.push({
              label: `${unclosed}>`,
              kind: monaco.languages.CompletionItemKind.Property,
              detail: `Close </${unclosed}>`,
              insertText: `${unclosed}>`,
              range: {
                startLineNumber: line,
                startColumn: wordInfo.startColumn,
                endLineNumber: line,
                endColumn: wordInfo.endColumn,
              },
              sortText: '0000',
            });
          }
          return { suggestions };
        }

        // 2. Determine if an opening '<' was already typed before the current word
        const textBeforeWord = lineContent.substring(0, wordInfo.startColumn - 1);
        // A tag can only start at "<" right before the word - and not inside a generic (Array<T>) or comparison (a<b).
        const lt = textBeforeWord.endsWith('<') ? textBeforeWord.length - 1 : -1;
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
