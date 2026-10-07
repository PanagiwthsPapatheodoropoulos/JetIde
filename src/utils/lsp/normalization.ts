import type * as Monaco from 'monaco-editor';
import { BoundedMap, GENERIC_LANGS, escapeRegex, lspToRange, wordRange } from './shared';

const typeArity = new BoundedMap<string, number>(2000);       // `${lang}|${name}` -> number of type parameters (positive results only)

/** Counts the type parameters in a declaration like `public interface List<E> extends ...`. 0 = not generic / not found. */
export function countTypeParams(text: string, name: string): number {
  const m = new RegExp(`\\b(?:class|interface|struct|enum|trait|record|type|typealias|object|protocol)\\s+(?:[\\w$.]+\\.)?${escapeRegex(name)}\\s*<`).exec(text);
  if (!m) return 0;
  let depth = 1, count = 1;
  for (let i = m.index + m[0].length; i < text.length && depth > 0; i++) {
    const c = text[i];
    if (c === '<') depth++;
    else if (c === '>' && text[i - 1] !== '-') depth--;
    else if (c === ',' && depth === 1) count++;
    else if (c === '\n') return 0;
  }
  return depth === 0 ? count : 0;
}

void typeArity;

/** Makes accepting a class/interface/struct completion run the `<>` command. */
export function attachGenericCommand(item: Monaco.languages.CompletionItem, lang: string, lineContent: string): void {
  if (!GENERIC_LANGS.has(lang) || item.command) return;
  const k = item.kind as number;
  if (k !== 5 && k !== 6 && k !== 7) return;                       // Class / Struct / Interface
  if (/^\s*(?:import|package|using|use|from)\b/.test(lineContent)) return;
  const raw = typeof item.label === 'string' ? item.label : item.label.label;
  if (raw.startsWith('@')) return;
  const name = raw.split(/[\s(<]/)[0];
  if (!/^[A-Za-z_$][\w$]*$/.test(name)) return;
  if (typeof item.insertText === 'string' && /[<(]/.test(item.insertText)) return;     // server already inserted args
  item.command = { id: 'jetide.genericTypeArgs', title: 'Type arguments', arguments: [lang, name] };
}

// ============================================================================
// UNIVERSAL ANNOTATION / DECORATOR / ATTRIBUTE INTELISENSE NORMALIZATION
// ============================================================================
//
// Monaco treats `@`, `#` and `[` as word *separators*, so when the user types
// `@NoArgsC` the suggest widget filters candidates by the word `NoArgsC` while our
// backend returns labels such as `@NoArgsConstructor`.
//
// Old behaviour produced low quality (or, for `[` / `#` triggers, empty) suggestion
// lists because label/filterText contained the trigger symbol the user had already
// typed ("@NoArgsConstructor" vs "NoArgsC" -> weak fuzzy score, `[HttpGet]` vs
// `HttpG` -> no match at all, `#[derive(Debug)]` vs `derive` -> no match at all).
//
// The fix applies one language agnostic normalization to every suggestion:
//   1. label      keeps the trigger symbol  -> JetBrains-like display
//   2. filterText is the *bare* name        -> always matches the typed word
//   3. range      spans trigger -> caret    -> no duplicated `@` / `[` / `#`
//   4. insertText is the complete attribute -> `@NoArgsConstructor`, `[HttpGet]`, `#[derive(Debug)]`
// ============================================================================

export type TriggerKind = 'at' | 'hash' | 'bracket' | 'none';

export interface TriggerInfo {
  kind: TriggerKind;
  /** 1-based column where the replacement range starts. */
  startColumn: number;
  /** false inside import lists etc. (functions there must not get "()"). */
  allowParens?: boolean;
}

/** Which trigger symbols make sense for each language (prevents false positives). */
export const LANGUAGE_TRIGGERS: Record<string, TriggerKind[]> = {
  java: ['at'],
  python: ['at'],
  typescript: ['at'],
  javascript: ['at'],
  typescriptreact: ['at'],
  javascriptreact: ['at'],
  csharp: ['at', 'bracket'],
  rust: ['at', 'hash'],
  kotlin: ['at'], swift: ['at'], dart: ['at'],
  ruby: [], lua: [], php: [],
};

/** Trigger characters Monaco should re-query on, per language. */
export const LANGUAGE_TRIGGER_CHARACTERS: Record<string, string[]> = {
  typescript: ['.', '(', '"', "'", '@', '<', '/'],
  javascript: ['.', '(', '"', "'", '@', '<', '/'],
  typescriptreact: ['.', '(', '"', "'", '@', '<', '/', ' '],
  javascriptreact: ['.', '(', '"', "'", '@', '<', '/', ' '],
  java: ['.', ':', '@', '(', '<'],
  python: ['.', '(', '"', "'", '@'],
  csharp: ['.', '@', '[', '<'],
  rust: ['.', ':', '#', '@', '<'],
  go: ['.', ':', '@', '<'],
  html: ['<', '/', '>', ':', '.', '!', ' ', '"', "'", '='],
  css: [':', '.', '#', '@', ' ', '(', '"', "'"],
  scss: [':', '.', '#', '@', ' ', '(', '"', "'", '$'],
  less: [':', '.', '#', '@', ' ', '(', '"', "'", '@'],
  json: ['"', ':', ' '],
  cpp: ['.', ':', '>', '<', '"', '/', '@'],
  c: ['.', ':', '>', '<', '"', '/', '@'],
  kotlin: ['.', ':', '@'], swift: ['.', '@'], dart: ['.', '@', '('], lua: ['.', ':'],
  ruby: ['.', ':'], php: ['>', ':', '$', '\\', '('],
};

const ANNOTATION_CHARS: Record<TriggerKind, string> = { at: '@', hash: '#', bracket: '[', none: '' };
const WHITESPACE_OK = new Set(['html', 'css', 'scss', 'less', 'typescriptreact', 'javascriptreact']);

/** Server characters, minus noisy whitespace triggers (a request per space) where they make no sense,
 *  plus the symbols detectTrigger() needs for annotation / attribute completion. */
export const mergeTriggers = (lang: string, fromServer: string[]): string[] => {
  const out = new Set(fromServer.filter((c) => !/\s/.test(c) || WHITESPACE_OK.has(lang)));
  for (const kind of LANGUAGE_TRIGGERS[lang] ?? ['at']) if (ANNOTATION_CHARS[kind]) out.add(ANNOTATION_CHARS[kind]);
  return out.size ? [...out] : (LANGUAGE_TRIGGER_CHARACTERS[lang] ?? ['.']);
};

/**
 * Detects the annotation trigger symbol that sits immediately before the word being
 * typed (`@`, `[` or `#`). Only a symbol directly adjacent to the word counts, so
 * `arr[0]` or `a # b` never turn into attribute completions.
 */
export function detectTrigger(
  language: string,
  prefix: string,
  wordLength: number,
  cursorColumn: number
): TriggerInfo {
  const allowed = LANGUAGE_TRIGGERS[language] || ['at'];
  const adjacent = (index: number, strict = true) =>
    index !== -1 &&
    index >= prefix.length - wordLength - 1 &&
    (!strict || !/[A-Za-z0-9_)\]=]\s*$/.test(prefix.slice(0, index)));   // "arr[i", "x = [1" are not attributes; "@" is only an operator in Python

  if (allowed.includes('hash')) {
    const hashIdx = prefix.lastIndexOf('#');
    if (adjacent(hashIdx)) return { kind: 'hash', startColumn: hashIdx + 1 };
  }

  if (allowed.includes('bracket')) {
    const bracketIdx = prefix.lastIndexOf('[');
    if (adjacent(bracketIdx)) return { kind: 'bracket', startColumn: bracketIdx + 1 };
  }

  if (allowed.includes('at')) {
    const atIdx = prefix.lastIndexOf('@');
    if (adjacent(atIdx, language === 'python')) return { kind: 'at', startColumn: atIdx + 1 };
  }

  return { kind: 'none', startColumn: cursorColumn };
}

/** True for annotations (`@Foo`), C# attributes (`[Foo]`) and Rust attributes (`#[foo]`). */
function isAnnotationSuggestion(candidate: any, trigger?: TriggerInfo): boolean {
  if (trigger && (trigger.kind === 'at' || trigger.kind === 'hash' || trigger.kind === 'bracket')) {
    return true;
  }
  if (candidate.isAnnotation) return true;
  const label = typeof candidate.label === 'string'
    ? candidate.label
    : (typeof candidate.label?.label === 'string' ? candidate.label.label : '');
  if (label.startsWith('@') || label.startsWith('#') || label.startsWith('[')) {
    return true;
  }
  const detail = candidate.detail || candidate.rawItem?.detail;
  if (typeof detail === 'string' && /(?:annotation|decorator|attribute)/i.test(detail)) {
    return true;
  }
  return typeof candidate.insertText === 'string' && /^[@#[]/.test(candidate.insertText);
}

/** Bare name (no trigger symbol) - used for `filterText` so Monaco matches the typed word. */
function annotationFilterName(candidate: any): string {
  let label: string = typeof candidate.label === 'string' ? candidate.label : (candidate.label?.label || '');
  const dashIdx = label.indexOf(' - ');
  if (dashIdx > 0) label = label.substring(0, dashIdx).trim();
  if (label.startsWith('@')) return label.substring(1);
  if (label.startsWith('#')) return label.replace(/^#\[?/, '');
  if (label.startsWith('[')) return label.substring(1).replace(/\]$/, '');
  return label;
}

/** Complete text that lands in the editor when the suggestion is accepted. */
function annotationInsertText(candidate: any): string {
  let ins = candidate.insertText || (typeof candidate.label === 'string' ? candidate.label : candidate.label?.label) || '';
  const dashIdx = ins.indexOf(' - ');
  if (dashIdx > 0) ins = ins.substring(0, dashIdx).trim();
  if (typeof ins === 'string' && /^[@#[]/.test(ins)) {
    return ins;
  }
  return `@${ins.replace(/^@/, '')}`;
}

/** Map backend completion kinds to valid Monaco CompletionItemKind enums (0..27) */
function mapCompletionKind(candidate: any, annotation: boolean): number {
  if (annotation) return 5;                                   // Monaco Class
  return typeof candidate.kind === 'number' ? candidate.kind : 5;   // already normalised on the server
}

/** Methods/functions/constructors always insert "(...)" - unless the call already exists, it is a
 *  method reference (Foo::bar) or we are inside an import list. */
function ensureCallParens(
  item: Monaco.languages.CompletionItem,
  monaco: typeof Monaco,
  lineContent: string,
  wordInfo: { startColumn: number; endColumn: number },
  allowParens: boolean
): void {
  const k = item.kind as number;
  if (!allowParens || (k !== 0 && k !== 1 && k !== 2)) return;              // Method / Function / Constructor
  const text = typeof item.insertText === 'string' ? item.insertText : '';
  if (!text || text.includes('(')) return;
  if (lineContent.slice(wordInfo.endColumn - 1).trimStart().startsWith('(')) return;            // call already typed
  if (/::\s*$/.test(lineContent.slice(0, wordInfo.startColumn - 1))) return; // method reference
  if (/=\s*\{\s*$/.test(lineContent.slice(0, wordInfo.startColumn - 1))) return; // JSX callback attribute (onClick={handler})
  const alreadySnippet = item.insertTextRules === monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  item.insertText = `${alreadySnippet ? text : text.replace(/\$/g, '\\$')}($0)`;
  item.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
}

const OPENER_OF: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' };

/** Does the snippet contain a closing delimiter with no opener before it? Quotes: an odd count. Tab stops are dropped, placeholder defaults kept. */
function hasUnbalancedCloser(snippet: string, closer: string): boolean {
  const text = snippet.replace(/\$\{\d+:([^}]*)\}|\$\d+/g, (_m, d?: string) => d ?? '');
  if (closer === '"' || closer === "'" || closer === '`') {
    let n = 0;
    for (const ch of text) if (ch === closer) n++;
    return n % 2 === 1;
  }
  const open = OPENER_OF[closer];
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === open) depth++;
    else if (ch === closer) {
      if (closer === '>' && (text[i - 1] === '-' || text[i - 1] === '=')) continue;   // `->` and `=>` are operators
      if (depth === 0) return true;
      depth--;
    }
  }
  return false;
}

/**
 * Prevents swallowing or duplicating closing delimiter pairs (<>, "", '', ``, (), [], {})
 * when accepting completions.
 */
function reconcileClosingDelimiters(
  item: Monaco.languages.CompletionItem,
  lineContent: string,
  _wordInfo: { startColumn: number; endColumn: number }
): void {
  if (!item || !lineContent) return;
  const insertText = typeof item.insertText === 'string' ? item.insertText : '';
  if (!insertText) return;

  const CLOSING_CHARS = new Set(['>', '"', "'", '`', ')', ']', '}']);

  let targetRange: Monaco.IRange | null = null;
  const isInsertReplace = item.range && typeof item.range === 'object' && 'replace' in item.range;
  if (isInsertReplace) {
    targetRange = (item.range as { insert: Monaco.IRange; replace: Monaco.IRange }).replace;
  } else if (item.range && typeof item.range === 'object' && 'startColumn' in item.range) {
    targetRange = item.range as Monaco.IRange;
  }
  if (!targetRange) return;

  const charAfterRange = lineContent.charAt(targetRange.endColumn - 1);
  const charAtEndOfRange = targetRange.endColumn > targetRange.startColumn
    ? lineContent.charAt(targetRange.endColumn - 2)
    : '';

  let newEndColumn = targetRange.endColumn;

  // A closing character may only be swallowed when the inserted text really brings an UNMATCHED closer of its own.
  // `foo($0)` is balanced: in `bar(fo|)` the `)` after the cursor belongs to bar(...) and must stay.
  // `stdio.h>` is not balanced: it needs the existing `>` to be consumed instead of duplicated.
  if (CLOSING_CHARS.has(charAtEndOfRange) && !hasUnbalancedCloser(insertText, charAtEndOfRange)) {
    newEndColumn = targetRange.endColumn - 1;            // the range ate a delimiter the insert does not replace: give it back
  }
  if (CLOSING_CHARS.has(charAfterRange) && hasUnbalancedCloser(insertText, charAfterRange)) {
    newEndColumn = targetRange.endColumn + 1;            // the insert ends with a delimiter that is already in the document
  }

  if (newEndColumn !== targetRange.endColumn) {
    if (isInsertReplace) {
      const ir = item.range as { insert: Monaco.IRange; replace: Monaco.IRange };
      item.range = {
        insert: { ...ir.insert, endColumn: Math.min(ir.insert.endColumn, newEndColumn) },
        replace: { ...ir.replace, endColumn: newEndColumn },
      };
    } else {
      item.range = { ...targetRange, endColumn: newEndColumn };
    }
  }
}

/**
 * Converts one backend completion into a Monaco completion with normalized
 * filter text, replacement range and insert text. Works for every language.
 */
export function normalizeSuggestion(
  monaco: typeof Monaco,
  candidate: any,
  trigger: TriggerInfo,
  line: number,
  wordInfo: { startColumn: number; endColumn: number },
  lineContent: string = ''
): Monaco.languages.CompletionItem {
  const item = candidate.rawItem
    ? normalizeLspSuggestion(monaco, candidate, line, wordInfo)
    : normalizeLocalSuggestion(monaco, candidate, trigger, line, wordInfo, lineContent);
  ensureCallParens(item, monaco, lineContent, wordInfo, trigger.allowParens !== false);
  reconcileClosingDelimiters(item, lineContent, wordInfo);
  return item;
}

/** Real language-server items: pass the server's edit/range/filter/sort through untouched. */
function normalizeLspSuggestion(
  monaco: typeof Monaco,
  c: any,
  line: number,
  wordInfo: { startColumn: number; endColumn: number }
): Monaco.languages.CompletionItem {
  const raw = c.rawItem || {};
  const te = raw.textEdit;
  const rawLabel: string = typeof raw.label === 'string' ? raw.label : (raw.label?.label ?? c.label ?? '');
  const ld = raw.labelDetails || (typeof raw.label === 'object' ? raw.label : undefined);
  const dash = rawLabel.match(/^([\w$]+(?:<[^>]*>)?)\s+-\s+(.+)$/);     // JDT.LS: "List - java.util" or "List<E> - java.util"
  const stripGenerics = (s: string) => s.replace(/<.*$/, '');
  const filterText =
    dash && (!raw.filterText || / - |</.test(raw.filterText)) ? stripGenerics(dash[1])   // Monaco must filter on what the user types: "List"
    : raw.filterText && /^[\w$]+</.test(raw.filterText) ? stripGenerics(raw.filterText)
    : (raw.filterText || undefined);
  const label = dash
    ? { label: dash[1], description: dash[2] }
    : ld && (ld.detail || ld.description) ? { label: rawLabel, detail: ld.detail, description: ld.description } : rawLabel;

  const range = te?.range ? lspToRange(te.range)
    : te?.replace ? { insert: lspToRange(te.insert), replace: lspToRange(te.replace) }
    : wordRange(line, wordInfo.startColumn, wordInfo.endColumn);

  const detailLines = String(raw.detail ?? '').split(/\r?\n/).filter(Boolean);
  let docValue = '';
  const d = raw.documentation;
  if (d) docValue = typeof d === 'string' ? d : (d.value || '');
  if (detailLines.length > 1) docValue = '```\n' + detailLines.join('\n') + '\n```' + (docValue ? '\n\n' + docValue : '');

  let insertText = te?.newText ?? raw.insertText ?? rawLabel;
  let insertTextRules = raw.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined;

  // Clean function / method calls:
  // If an LSP completion for a function/method (kind 0, 1, 2) has a snippet containing raw signature types,
  // compiler attributes like `_Nonnull`, `const char *`, etc. (e.g. `printf(${1:const char *const  _Nonnull Format, ...})`):
  // Clean it up so it just inserts `funcName($0)` placing the cursor cleanly between parens without dumping junk into the source code!
  if ((c.kind === 0 || c.kind === 1 || c.kind === 2) && typeof insertText === 'string') {
    const fnMatch = insertText.match(/^([A-Za-z0-9_$]+)\s*\(([\s\S]*)\)$/);
    if (fnMatch) {
      insertText = `${fnMatch[1]}($0)`;
      insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
    }
  }

  const item: Monaco.languages.CompletionItem = {
    label,
    kind: c.kind,                                   // already a Monaco kind (mapped once, on the server)
    detail: detailLines[0],
    documentation: docValue ? { value: docValue } : undefined,
    insertText,
    insertTextRules,
    filterText,
    sortText: c.sortText ?? raw.sortText,
    preselect: raw.preselect,
    commitCharacters: raw.commitCharacters,
    tags: raw.deprecated || raw.tags?.includes?.(1) ? [1 as any] : undefined,
    range,
  };
  if (Array.isArray(raw.additionalTextEdits) && raw.additionalTextEdits.length) {
    item.additionalTextEdits = raw.additionalTextEdits.map((e: any) => ({ range: lspToRange(e.range), text: e.newText || '' }));
  }
  if (raw.command?.command?.startsWith?.('editor.action.')) {          // e.g. re-open parameter hints after a method
    item.command = { id: raw.command.command, title: raw.command.title || '', arguments: raw.command.arguments };
  } else if (c.kind === 0 || c.kind === 1 || c.kind === 2) {
    item.command = { id: 'editor.action.triggerParameterHints', title: 'Trigger Parameter Hints' };
  }
  return item;
}

/** Items from the offline fallback engine (no rawItem): keep the old annotation/dot handling. */
function normalizeLocalSuggestion(
  monaco: typeof Monaco,
  candidate: any,
  trigger: TriggerInfo,
  line: number,
  wordInfo: { startColumn: number; endColumn: number },
  lineContent: string = ''
): Monaco.languages.CompletionItem {
  const annotation = isAnnotationSuggestion(candidate, trigger);
  const triggerTyped = trigger.kind !== 'none';
  const replaceFromTrigger = annotation && triggerTyped && trigger.startColumn < wordInfo.endColumn;

  // Extract clean identifier name and package suffix (e.g. from JDT.LS "Autowired - org.springframework...")
  let rawLabel = typeof candidate.label === 'string' ? candidate.label : (candidate.label?.label || '');
  let cleanName = rawLabel;
  let packageDesc = '';
  const dashMatch = rawLabel.match(/^([a-zA-Z0-9_$]+)\s*-\s*(.+)$/);
  if (dashMatch) {
    cleanName = dashMatch[1];
    packageDesc = dashMatch[2];
  }

  let insertText: string = annotation
    ? annotationInsertText(candidate)
    : (candidate.insertText || cleanName);

  // 1. Determine replacement range:
  // When completing an annotation triggered by '@' (or '#' or '['), we replace from the trigger symbol
  // so the entire token including the trigger symbol is cleanly replaced without duplicate '@'.
  let targetRange: Monaco.IRange;
  const rawEdit = candidate.textEdit || candidate.rawItem?.textEdit;

  if (replaceFromTrigger) {
    targetRange = wordRange(line, trigger.startColumn, wordInfo.endColumn);
  } else if (rawEdit?.range) {
    targetRange = {
      startLineNumber: (rawEdit.range.start.line ?? 0) + 1,
      startColumn: (rawEdit.range.start.character ?? 0) + 1,
      endLineNumber: (rawEdit.range.end.line ?? 0) + 1,
      endColumn: (rawEdit.range.end.character ?? 0) + 1,
    };
    if (rawEdit.newText) {
      insertText = rawEdit.newText;
    }
  } else if (rawEdit?.replace) {
    targetRange = {
      startLineNumber: (rawEdit.replace.start.line ?? 0) + 1,
      startColumn: (rawEdit.replace.start.character ?? 0) + 1,
      endLineNumber: (rawEdit.replace.end.line ?? 0) + 1,
      endColumn: (rawEdit.replace.end.character ?? 0) + 1,
    };
    if (rawEdit.newText) {
      insertText = rawEdit.newText;
    }
  } else {
    targetRange = wordRange(line, wordInfo.startColumn, wordInfo.endColumn);
  }

  // 2. Ironclad Double-Dot Prevention & Range Normalization:
  // When completing after a dot (e.g. `test.` or `entries.stream().filt`),
  // if target range starts on or before the dot, advance startColumn past the dot
  // so Monaco never compares '.filt' against 'filter' and never overwrites the dot.
  if (lineContent) {
    // If target range begins on an existing dot
    if (targetRange.startColumn > 0 && lineContent.charAt(targetRange.startColumn - 1) === '.') {
      if (insertText.startsWith('.')) {
        targetRange = { ...targetRange, startColumn: targetRange.startColumn + 1 };
        insertText = insertText.replace(/^\.+/, '');
      } else {
        // Advance past the dot so targetRange covers the word being typed
        targetRange = { ...targetRange, startColumn: targetRange.startColumn + 1 };
      }
    }

    // If target range starts before wordInfo.startColumn and text between them contains a dot
    if (wordInfo.startColumn > targetRange.startColumn) {
      const sliceBetween = lineContent.substring(targetRange.startColumn - 1, wordInfo.startColumn - 1);
      if (sliceBetween.includes('.')) {
        targetRange = { ...targetRange, startColumn: wordInfo.startColumn };
      }
    }

    // If target range begins after the existing dot (e.g. col 6 in 'test.')
    const charBeforeStart = targetRange.startColumn > 1 ? lineContent.charAt(targetRange.startColumn - 2) : '';
    if (charBeforeStart === '.' && insertText.startsWith('.')) {
      insertText = insertText.replace(/^\.+/, '');
    }

    const textBefore = lineContent.substring(0, targetRange.startColumn - 1);
    if (textBefore.endsWith('.') && insertText.startsWith('.')) {
      insertText = insertText.replace(/^\.+/, '');
    }
  } else if (insertText.startsWith('.')) {
    insertText = insertText.replace(/^\.+/, '');
  }

  // Ensure endColumn is at least wordInfo.endColumn
  if (wordInfo.endColumn > targetRange.endColumn) {
    targetRange = { ...targetRange, endColumn: wordInfo.endColumn };
  }

  // 3. Filter text logic:
  // Monaco compares typed text inside targetRange against filterText.
  // When targetRange begins with '@', filterText MUST begin with '@'.
  let filterText: string | undefined = undefined;
  if (annotation) {
    if (replaceFromTrigger) {
      filterText = `@${annotationFilterName(candidate)}`;
    } else {
      filterText = annotationFilterName(candidate);
    }
  } else {
    const rawFilter = candidate.filterText || candidate.rawItem?.filterText;
    if (rawFilter) {
      filterText = rawFilter.startsWith('.') ? rawFilter.replace(/^\.+/, '') : rawFilter;
    } else {
      // Extract bare identifier from signature (e.g. "filter(...) : Stream" -> "filter")
      const bareMatch = cleanName.match(/^([a-zA-Z0-9_$]+)/);
      filterText = bareMatch ? bareMatch[1] : (cleanName.startsWith('.') ? cleanName.replace(/^\.+/, '') : cleanName);
    }
  }

  // 4. Clean and format detail and documentation
  let rawDetail = typeof candidate.detail === 'string' ? candidate.detail.trim() : '';
  let cleanDetail = rawDetail || packageDesc || '';
  let fullSignatureLines: string[] = [];

  if (rawDetail.includes('\n') || rawDetail.includes('\r')) {
    // Multi-line signatures from LSP (e.g. TypeScript interface + constructor)
    fullSignatureLines = rawDetail
      .split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter(Boolean);
    if (fullSignatureLines.length > 0) {
      cleanDetail = fullSignatureLines.length > 1
        ? fullSignatureLines.join('  ·  ')
        : fullSignatureLines[0];
      if (cleanDetail.length > 70) {
        cleanDetail = fullSignatureLines[0];
      }
    }
  }

  // Format documentation with markdown
  let docValue = '';
  if (typeof candidate.documentation === 'string') {
    docValue = candidate.documentation.trim();
  } else if (candidate.documentation?.value) {
    docValue = candidate.documentation.value.trim();
  }

  if (fullSignatureLines.length > 1) {
    const codeBlock = '```\n' + fullSignatureLines.join('\n') + '\n```';
    docValue = docValue ? `${codeBlock}\n\n${docValue}` : codeBlock;
  }

  // 5. Formatted UI label: show simple class/method name on left, package or return type on right
  let displayLabel: any = candidate.label;
  if (packageDesc) {
    displayLabel = { label: cleanName, description: packageDesc };
  } else if (typeof rawLabel === 'string') {
    // Match JDT.LS method pattern: "filter(Predicate...): Stream<...>"
    const methodSigMatch = rawLabel.match(/^([a-zA-Z0-9_$]+(?:\([^)]*\))?)\s*:\s*(.+)$/);
    if (methodSigMatch) {
      displayLabel = { label: methodSigMatch[1], description: methodSigMatch[2] };
    }
  }

  const item: Monaco.languages.CompletionItem = {
    label: displayLabel,
    kind: mapCompletionKind(candidate, annotation) as Monaco.languages.CompletionItemKind,
    detail: cleanDetail,
    documentation: docValue ? { value: docValue } : undefined,
    insertText,
    filterText,
    sortText: candidate.sortText || `1_${cleanName}`,
    range: targetRange,
  };

  // Support snippets from LSP (insertTextFormat: 2) or raw snippets
  if (candidate.insertTextFormat === 2) {
    item.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  }

  // Preserve real LSP auto-import additionalTextEdits
  const addEdits = candidate.additionalTextEdits || candidate.rawItem?.additionalTextEdits;
  if (Array.isArray(addEdits) && addEdits.length > 0) {
    item.additionalTextEdits = addEdits.map((e: any) => ({
      range: {
        startLineNumber: (e.range?.start?.line ?? 0) + 1,
        startColumn: (e.range?.start?.character ?? 0) + 1,
        endLineNumber: (e.range?.end?.line ?? 0) + 1,
        endColumn: (e.range?.end?.character ?? 0) + 1,
      },
      text: e.newText || '',
    }));
  }

  return item;
}
