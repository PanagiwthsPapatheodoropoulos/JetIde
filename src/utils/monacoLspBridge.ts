import type * as Monaco from 'monaco-editor';
import { cursorContext } from './cursorContext';
import { reportBackendFailure, waitForBackend } from './backend';
import { LSP_LANG_LIST, serverKeyOf } from './lspLanguages';
import { backoff, whenVisible } from './backoff';
import { notifyDiagnosticsChanged } from './diagnostics';

class BoundedMap<K, V> extends Map<K, V> {
  constructor(private max: number) { super(); }
  set(k: K, v: V): this {
    if (this.size >= this.max && !this.has(k)) this.delete(this.keys().next().value!);
    return super.set(k, v);
  }
}

// Common void/self-closing HTML tags
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

let globalGetWorkspacePath: () => string = () => '';

async function fetchFact(kind: string): Promise<any> {
  try {
    const ws = globalGetWorkspacePath();
    const res = await fetch(`/api/dev/facts?kind=${encodeURIComponent(kind)}&workspacePath=${encodeURIComponent(ws)}`);
    if (res.ok) {
      const data = await res.json();
      if (data.success) return data.value;
    }
  } catch {}
  return null;
}

let pyBuiltinsCache: Array<{ name: string; kind: number; detail: string; doc: string }> | null = null;
async function pythonBuiltins(): Promise<Array<{ name: string; kind: number; detail: string; doc: string }>> {
  if (pyBuiltinsCache) return pyBuiltinsCache;
  const list = await fetchFact('pyBuiltins');
  if (Array.isArray(list) && list.length) {
    pyBuiltinsCache = list.map((item: any) => ({
      name: item.name || item.label || item,
      kind: item.kind ?? 2,
      detail: item.detail || item.name || '',
      doc: item.doc || item.documentation || '',
    }));
    return pyBuiltinsCache;
  }
  return [];
}

let mavenTagsCache: string[] | null = null;
async function mavenTags(): Promise<string[]> {
  if (mavenTagsCache) return mavenTagsCache;
  const list = await fetchFact('mavenTags');
  if (Array.isArray(list) && list.length) {
    mavenTagsCache = list;
    return mavenTagsCache;
  }
  return [];
}

let jsxAttrsCache: string[] | null = null;
async function jsxAttributes(): Promise<string[]> {
  if (jsxAttrsCache) return jsxAttrsCache;
  const list = await fetchFact('jsxAttrs');
  if (Array.isArray(list) && list.length) {
    jsxAttrsCache = list;
    return jsxAttrsCache;
  }
  return [];
}

let tagNames: string[] | null = null;
let tagNamesAt = 0;
async function htmlTagNames(): Promise<string[] | null> {
  if (tagNames) return tagNames;
  if (Date.now() - tagNamesAt < 3000) return null;
  tagNamesAt = Date.now();
  try {
    const ws = globalGetWorkspacePath();
    const res = await fetch('/api/lsp/completion', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ language: 'html', code: '<', line: 1, column: 2, filePath: `${ws || '.'}/.jetide/virtual-tags.html`, workspacePath: ws }),
    });
    const d = await res.json();
    if (d?.source === 'lsp' && Array.isArray(d.completions)) {
      const names = [...new Set<string>(d.completions.map((c: any) => String(c.rawItem?.label ?? c.label)).filter((n: string) => /^[a-z][\w-]*$/i.test(n)))];
      if (names.length) { tagNames = names; return tagNames; }
    }
  } catch {}
  const fromDev = await fetchFact('htmlTags');
  if (Array.isArray(fromDev) && fromDev.length) { tagNames = fromDev; return tagNames; }
  return null;
}

const PYTHON_SNIPPETS = [
  { label: 'class', detail: 'class Definition', insertText: 'class ${1:ClassName}:\n    """${2:Docstring}"""\n    def __init__(self${3}):\n        $0' },
  { label: 'def', detail: 'def Function', insertText: 'def ${1:function_name}(${2:self}):\n    """${3:Docstring}"""\n    $0' },
  { label: 'main', detail: 'if __name__ == "__main__":', insertText: 'if __name__ == "__main__":\n    ${1:main()}' },
  { label: 'dataclass', detail: '@dataclass class', insertText: '@dataclass\nclass ${1:ClassName}:\n    ${2:field}: ${3:str}\n    $0' },
];

let isRegistered = false;

/** Languages whose declarations show `<T>` in the language server's hover text. */
const GENERIC_LANGS = new Set(['java', 'typescript', 'typescriptreact', 'csharp', 'rust', 'kotlin', 'swift', 'dart']);
const typeArity = new BoundedMap<string, number>(2000);       // `${lang}|${name}` -> number of type parameters (positive results only)

/** Counts the type parameters in a declaration like `public interface List<E> extends ...`. 0 = not generic / not found. */
function countTypeParams(text: string, name: string): number {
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

/** Makes accepting a class/interface/struct completion run the `<>` command. */
function attachGenericCommand(item: Monaco.languages.CompletionItem, lang: string, lineContent: string): void {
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

// Does this file's project really use Tailwind? (tailwind.config.* or a tailwindcss dependency, found by the backend.)
// Re-checked every 30s so installing Tailwind mid-session is picked up.
const tailwindProbe = new Map<string, Promise<boolean>>();
function usesTailwind(filePath: string): Promise<boolean> {
  const dir = filePath.replace(/[\\/][^\\/]*$/, '');
  const key = `${globalGetWorkspacePath()}|${dir}|${Math.floor(Date.now() / 30000)}`;
  let p = tailwindProbe.get(key);
  if (!p) {
    p = fetch(`/api/lsp/uses-tailwind?filePath=${encodeURIComponent(filePath)}&workspacePath=${encodeURIComponent(globalGetWorkspacePath())}`)
      .then((r) => r.json())
      .then((d) => !!d.usesTailwind)
      .catch(() => false);
    if (tailwindProbe.size > 200) tailwindProbe.clear();
    tailwindProbe.set(key, p);
  }
  return p;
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

type TriggerKind = 'at' | 'hash' | 'bracket' | 'none';

interface TriggerInfo {
  kind: TriggerKind;
  /** 1-based column where the replacement range starts. */
  startColumn: number;
  /** false inside import lists etc. (functions there must not get "()"). */
  allowParens?: boolean;
}

/** Which trigger symbols make sense for each language (prevents false positives). */
const LANGUAGE_TRIGGERS: Record<string, TriggerKind[]> = {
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
const LANGUAGE_TRIGGER_CHARACTERS: Record<string, string[]> = {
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
  cpp: ['.', ':', '>', '<', '@'],
  c: ['.', ':', '>', '<'],
  kotlin: ['.', ':', '@'], swift: ['.', '@'], dart: ['.', '@', '('], lua: ['.', ':'],
  ruby: ['.', ':'], php: ['>', ':', '$', '\\', '('],
};

/**
 * Detects the annotation trigger symbol that sits immediately before the word being
 * typed (`@`, `[` or `#`). Only a symbol directly adjacent to the word counts, so
 * `arr[0]` or `a # b` never turn into attribute completions.
 */
function detectTrigger(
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

/** Monaco silently IGNORES items whose range is not a single line on the cursor line. */
function hasValidRange(item: Monaco.languages.CompletionItem, line: number): boolean {
  const r: any = item.range;
  const ranges = r && 'insert' in r ? [r.insert, r.replace] : [r];
  return ranges.every((x: any) => x && x.startLineNumber === line && x.endLineNumber === line);
}

/** Single line replacement range used for every suggestion. */
function wordRange(line: number, startColumn: number, endColumn: number): Monaco.IRange {
  return {
    startLineNumber: line,
    endLineNumber: line,
    startColumn: startColumn < 1 ? 1 : startColumn,
    endColumn,
  };
}

/**
 * Converts one backend completion into a Monaco completion with normalized
 * filter text, replacement range and insert text. Works for every language.
 */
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
  if (lineContent.charAt(wordInfo.endColumn - 1) === '(') return;            // call already typed
  if (/::\s*$/.test(lineContent.slice(0, wordInfo.startColumn - 1))) return; // method reference
  if (/=\s*\{\s*$/.test(lineContent.slice(0, wordInfo.startColumn - 1))) return; // JSX callback attribute (onClick={handler})
  const alreadySnippet = item.insertTextRules === monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
  item.insertText = `${alreadySnippet ? text : text.replace(/\$/g, '\\$')}($0)`;
  item.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
}

function normalizeSuggestion(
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
  return item;
}

const lspToRange = (r: any): Monaco.IRange => ({
  startLineNumber: r.start.line + 1, startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1, endColumn: r.end.character + 1,
});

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

  const item: Monaco.languages.CompletionItem = {
    label,
    kind: c.kind,                                   // already a Monaco kind (mapped once, on the server)
    detail: detailLines[0],
    documentation: docValue ? { value: docValue } : undefined,
    insertText: te?.newText ?? raw.insertText ?? rawLabel,
    insertTextRules: raw.insertTextFormat === 2 ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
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

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Calculate exact 1-based line number where a new import should be inserted. */
export function calculateImportInsertPosition(code: string, language: string): number {
  const lines = code.split('\n');
  let lastImportLine = -1;
  let packageLine = -1;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (language === 'java') {
      if (/^import\s+/.test(trimmed)) lastImportLine = i + 1;
      else if (/^package\s+/.test(trimmed)) packageLine = i + 1;
    } else if (language === 'python') {
      if (/^(?:import|from)\s+/.test(trimmed)) lastImportLine = i + 1;
    } else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
      if (/^import\s+/.test(trimmed)) lastImportLine = i + 1;
    } else if (language === 'csharp') {
      if (/^using\s+/.test(trimmed)) lastImportLine = i + 1;
      else if (/^namespace\s+/.test(trimmed)) packageLine = i + 1;
    } else if (language === 'rust') {
      if (/^use\s+/.test(trimmed)) lastImportLine = i + 1;
    } else if (language === 'go') {
      if (/^import\s+/.test(trimmed)) lastImportLine = i + 1;
      else if (/^package\s+/.test(trimmed)) packageLine = i + 1;
    }
  }

  if (lastImportLine > 0) return lastImportLine + 1;
  if (packageLine > 0) return packageLine + 1;
  return 1;
}

/** Shared auto-import text edit across all languages (Java, React/TSX, Python, C#, Rust, Go). */
export function buildImportEdit(
  candidate: any,
  code: string,
  language: string = 'java'
): Monaco.languages.TextEdit[] | undefined {
  let importStatement: string | undefined = candidate.importStatement;

  // Dynamic import derivation for Java from candidate detail / label:
  if (!importStatement && language === 'java') {
    let qualifiedPath = '';
    const detail = typeof candidate.detail === 'string' ? candidate.detail.trim() : '';
    const label = typeof candidate.label === 'string' ? candidate.label.trim() : (candidate.label?.label || '');

    // 1. If detail is a fully-qualified class path: e.g. "org.springframework.http.ResponseEntity"
    if (/^[a-zA-Z_$][a-zA-Z0-9_$]*(?:\.[a-zA-Z_$][a-zA-Z0-9_$]*)+$/.test(detail)) {
      qualifiedPath = detail;
    } else {
      // 2. Or if label has the form "ClassName - package.name":
      const dashMatch = label.match(/^([a-zA-Z0-9_$]+)\s*-\s*([a-zA-Z0-9_$.]+)$/);
      if (dashMatch) {
        qualifiedPath = `${dashMatch[2]}.${dashMatch[1]}`;
      }
    }

    // Never generate import for java.lang.* or classes in the current package
    if (qualifiedPath && !qualifiedPath.startsWith('java.lang.')) {
      const currentPkgMatch = code.match(/^\s*package\s+([a-zA-Z0-9_.]+)\s*;/m);
      const classPkg = qualifiedPath.substring(0, qualifiedPath.lastIndexOf('.'));
      if (!currentPkgMatch || currentPkgMatch[1] !== classPkg) {
        importStatement = `import ${qualifiedPath};`;
      }
    }
  }

  if (!importStatement || !importStatement.trim()) return undefined;
  const trimmedStmt = importStatement.trim();

  // If import statement already exists verbatim, don't re-add
  if (code.includes(trimmedStmt)) return undefined;

  // Check language-specific already-imported rules
  const rawSymbol = typeof candidate.label === 'string' ? candidate.label : (candidate.label?.label || '');
  const candidateSymbol = rawSymbol.replace(/^[@#]/, '').split(/\s*-\s*/)[0].trim();
  if (candidateSymbol) {
    if (language === 'java') {
      // Check wildcard import (e.g. import java.util.*;)
      const m = trimmedStmt.match(/^import\s+([a-zA-Z0-9_.]+)\.([a-zA-Z0-9_]+);/);
      if (m && code.includes(`import ${m[1]}.*;`)) return undefined;
    } else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
      const lines = code.split('\n');
      for (const l of lines) {
        if (/^\s*import\s+/.test(l) && new RegExp(`\\b${escapeRegex(candidateSymbol)}\\b`).test(l)) {
          return undefined;
        }
      }
    }
  }

  const lines = code.split('\n');
  const lineCount = lines.length;
  const insertLine = calculateImportInsertPosition(code, language);

  if (insertLine > lineCount) {
    const lastLineLen = lines[lineCount - 1].length;
    return [
      {
        range: {
          startLineNumber: lineCount,
          startColumn: lastLineLen + 1,
          endLineNumber: lineCount,
          endColumn: lastLineLen + 1,
        },
        text: `\n${trimmedStmt}\n`,
      },
    ];
  }

  return [
    {
      range: {
        startLineNumber: insertLine,
        startColumn: 1,
        endLineNumber: insertLine,
        endColumn: 1,
      },
      text: `${trimmedStmt}\n`,
    },
  ];
}

export interface UnresolvedOccurrence {
  symbol: string;
  line: number;
  startColumn: number;
  endColumn: number;
  candidates: Array<{ label: string; importStatement: string }>;
}

// In-memory cache of unresolved symbol occurrences per model URI
const modelUnresolvedMap = new BoundedMap<string, UnresolvedOccurrence[]>(200);
const lspActiveUntil = new Map<string, number>();     // language -> don't bother the regex scanner until then

/**
 * Scans editor model for unresolved symbols (Java, React/TS, Python) and sets Monaco warning markers.
 */
export async function scanModelUnresolvedSymbols(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  workspacePath: string
): Promise<void> {
  if (!model || model.isDisposed()) return;
  const uri = model.uri.toString();
  const lang = model.getLanguageId();
  const code = model.getValue();
  const filePath = model.uri.fsPath || model.uri.path;

  if (!['java', 'typescript', 'javascript', 'typescriptreact', 'javascriptreact', 'python'].includes(lang)) {
    modelUnresolvedMap.delete(uri);
    monaco.editor.setModelMarkers(model, 'jetide-unresolved', []);
    return;
  }

  if ((lspActiveUntil.get(lang) ?? 0) > Date.now()) return;
  try {
    const res = await fetch('/api/lsp/unresolved', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        language: lang,
        code,
        filePath,
        workspacePath,
      }),
    });

    if (!res.ok) return;
    const data = await res.json();
    if (model.isDisposed()) return;
    if (data.lspActive) {
      lspActiveUntil.set(lang, Date.now() + 30_000);
      modelUnresolvedMap.delete(uri);
      monaco.editor.setModelMarkers(model, 'jetide-unresolved', []);
      return;
    }

    if (data.success && Array.isArray(data.unresolved)) {
      modelUnresolvedMap.set(uri, data.unresolved);
      const markers: Monaco.editor.IMarkerData[] = data.unresolved.map((u: any) => ({
        severity: monaco.MarkerSeverity.Warning,
        message: `Cannot resolve symbol '${u.symbol}' (Alt+Enter to import)`,
        startLineNumber: u.line,
        startColumn: u.startColumn,
        endLineNumber: u.line,
        endColumn: u.endColumn,
        code: 'unresolved-symbol',
        source: 'JetIDE',
      }));
      monaco.editor.setModelMarkers(model, 'jetide-unresolved', markers);
    } else {
      modelUnresolvedMap.delete(uri);
      monaco.editor.setModelMarkers(model, 'jetide-unresolved', []);
    }
  } catch (e) {
    if (!(e instanceof TypeError)) console.error('Error scanning unresolved symbols', e);   // TypeError = backend offline, the watchdog handles it
  }
}

/**
 * IntelliJ-style Optimize Imports (Ctrl+Alt+O):
 * Removes unreferenced imports, sorts and groups imports cleanly per language standards.
 */
export function optimizeImports(code: string, language: string): string {
  if (!code || !language) return code;

  // 1. JAVA
  if (language === 'java') {
    const lines = code.split('\n');
    let packageLineIndex = -1;
    let packageText = '';
    const headerLines: string[] = [];
    const importLines: string[] = [];
    const bodyLines: string[] = [];
    let pastPackage = false;

    // Locate package line
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (!pastPackage && trimmed.startsWith('package ') && trimmed.endsWith(';')) {
        packageLineIndex = i;
        packageText = trimmed;
        pastPackage = true;
      } else if (!pastPackage && (trimmed.startsWith('/*') || trimmed.startsWith('//') || trimmed.startsWith('*'))) {
        headerLines.push(lines[i]);
      } else if (trimmed.startsWith('import ') && trimmed.endsWith(';')) {
        pastPackage = true;
        importLines.push(trimmed);
      } else {
        if (trimmed.length > 0) pastPackage = true;
        bodyLines.push(lines[i]);
      }
    }

    if (importLines.length === 0) return code;

    const body = bodyLines.join('\n');
    const keptImports: string[] = [];

    for (const imp of importLines) {
      if (imp.includes('.*')) {
        keptImports.push(imp);
        continue;
      }
      const match = imp.match(/import\s+(?:static\s+)?(?:[a-zA-Z0-9_.]+\.)([a-zA-Z0-9_]+);/);
      if (match) {
        const simpleName = match[1];
        if (new RegExp(`\\b${escapeRegex(simpleName)}\\b`).test(body)) {
          keptImports.push(imp);
        }
      } else {
        keptImports.push(imp);
      }
    }

    const getGroup = (stmt: string): number => {
      if (stmt.startsWith('import static ')) return 4;
      if (stmt.startsWith('import java.') || stmt.startsWith('import javax.')) return 1;
      if (stmt.startsWith('import org.') || stmt.startsWith('import com.')) return 2;
      return 3;
    };

    const g1 = keptImports.filter(s => getGroup(s) === 1).sort();
    const g2 = keptImports.filter(s => getGroup(s) === 2).sort();
    const g3 = keptImports.filter(s => getGroup(s) === 3).sort();
    const g4 = keptImports.filter(s => getGroup(s) === 4).sort();

    const importSections: string[] = [];
    if (g1.length) importSections.push(g1.join('\n'));
    if (g2.length) importSections.push(g2.join('\n'));
    if (g3.length) importSections.push(g3.join('\n'));
    if (g4.length) importSections.push(g4.join('\n'));

    const formattedImports = importSections.join('\n\n');

    let firstBodyIdx = 0;
    while (firstBodyIdx < bodyLines.length && bodyLines[firstBodyIdx].trim() === '') {
      firstBodyIdx++;
    }
    const cleanBody = bodyLines.slice(firstBodyIdx).join('\n');

    let result = '';
    if (headerLines.length > 0) {
      result += headerLines.join('\n').trim() + '\n\n';
    }
    if (packageText) {
      result += packageText + '\n\n';
    }
    if (formattedImports) {
      result += formattedImports + '\n\n';
    }
    result += cleanBody;
    return result;
  }

  // 2. TYPESCRIPT / JAVASCRIPT / REACT
  if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(language)) {
    const lines = code.split('\n');
    const importEntries: Array<{ raw: string; isSideEffect?: boolean }> = [];
    const nonImportLines: string[] = [];

    const singleImportRegex = /^\s*import\s+(?:(\*\s+as\s+[a-zA-Z0-9_]+)|([a-zA-Z0-9_]+)(?:\s*,\s*\{([^}]*)\})?|\{([^}]*)\})\s+from\s+['"]([^'"]+)['"];?/;
    const sideEffectRegex = /^\s*import\s+['"]([^'"]+)['"];?/;

    let inMultilineImport = false;
    let multilineAccum = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();

      if (inMultilineImport) {
        multilineAccum += ' ' + trimmed;
        if (trimmed.includes('from ') || trimmed.includes(';')) {
          inMultilineImport = false;
          importEntries.push({ raw: multilineAccum });
          multilineAccum = '';
        }
        continue;
      }

      if (/^\s*import\s+/.test(trimmed) && !trimmed.includes('from ') && !sideEffectRegex.test(trimmed)) {
        inMultilineImport = true;
        multilineAccum = trimmed;
        continue;
      }

      if (sideEffectRegex.test(trimmed)) {
        importEntries.push({ raw: trimmed, isSideEffect: true });
      } else if (singleImportRegex.test(trimmed)) {
        importEntries.push({ raw: trimmed });
      } else {
        nonImportLines.push(line);
      }
    }

    if (importEntries.length === 0) return code;

    const body = nonImportLines.join('\n');
    const keptImports: string[] = [];

    for (const entry of importEntries) {
      if (entry.isSideEffect) {
        keptImports.push(entry.raw);
        continue;
      }

      const match = entry.raw.match(singleImportRegex);
      if (!match) {
        keptImports.push(entry.raw);
        continue;
      }

      const namespaceImport = match[1];
      const defaultImport = match[2];
      const namedImports1 = match[3];
      const namedImports2 = match[4];
      const source = match[5];

      if (namespaceImport) {
        const name = namespaceImport.replace(/\*\s+as\s+/, '').trim();
        if (new RegExp(`\\b${escapeRegex(name)}\\b`).test(body)) {
          keptImports.push(entry.raw);
        }
        continue;
      }

      let keptDefault: string | null = null;
      if (defaultImport) {
        if (new RegExp(`\\b${escapeRegex(defaultImport)}\\b`).test(body)) {
          keptDefault = defaultImport;
        }
      }

      const rawNamed = (namedImports1 || namedImports2 || '').trim();
      const keptNamed: string[] = [];
      if (rawNamed) {
        const specifiers = rawNamed.split(',').map(s => s.trim()).filter(Boolean);
        for (const spec of specifiers) {
          const parts = spec.split(/\s+as\s+/);
          const usedIdentifier = parts[parts.length - 1].trim();
          if (new RegExp(`\\b${escapeRegex(usedIdentifier)}\\b`).test(body)) {
            keptNamed.push(spec);
          }
        }
      }

      if (!keptDefault && keptNamed.length === 0) {
        continue;
      }

      let rebuilt = 'import ';
      if (keptDefault && keptNamed.length > 0) {
        rebuilt += `${keptDefault}, { ${keptNamed.join(', ')} } from '${source}';`;
      } else if (keptDefault) {
        rebuilt += `${keptDefault} from '${source}';`;
      } else {
        rebuilt += `{ ${keptNamed.join(', ')} } from '${source}';`;
      }
      keptImports.push(rebuilt);
    }

    const isRelative = (stmt: string) => /from\s+['"]\.\.?\//.test(stmt) || /import\s+['"]\.\.?\//.test(stmt);
    const thirdParty = keptImports.filter(s => !isRelative(s)).sort();
    const relative = keptImports.filter(s => isRelative(s)).sort();

    const sections: string[] = [];
    if (thirdParty.length) sections.push(thirdParty.join('\n'));
    if (relative.length) sections.push(relative.join('\n'));

    const formattedImports = sections.join('\n\n');

    let firstNonEmpty = 0;
    while (firstNonEmpty < nonImportLines.length && nonImportLines[firstNonEmpty].trim() === '') {
      firstNonEmpty++;
    }
    const cleanBody = nonImportLines.slice(firstNonEmpty).join('\n');

    return (formattedImports ? formattedImports + '\n\n' : '') + cleanBody;
  }

  // 3. PYTHON
  if (language === 'python') {
    const lines = code.split('\n');
    const importLines: string[] = [];
    const nonImportLines: string[] = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const trimmed = line.trim();
      if (/^(?:import\s+[a-zA-Z0-9_.]+|from\s+[a-zA-Z0-9_.]+\s+import\s+)/.test(trimmed)) {
        importLines.push(trimmed);
      } else {
        nonImportLines.push(line);
      }
    }

    if (importLines.length === 0) return code;

    const body = nonImportLines.join('\n');
    const keptImports: string[] = [];

    for (const imp of importLines) {
      if (/^from\s+([a-zA-Z0-9_.]+)\s+import\s+(.+)$/.test(imp)) {
        const match = imp.match(/^from\s+([a-zA-Z0-9_.]+)\s+import\s+(.+)$/);
        if (!match) continue;
        const mod = match[1];
        const rawNames = match[2];
        if (rawNames.trim() === '*') {
          keptImports.push(imp);
          continue;
        }
        const names = rawNames.split(',').map(n => n.trim()).filter(Boolean);
        const usedNames: string[] = [];
        for (const n of names) {
          const aliasMatch = n.match(/([a-zA-Z0-9_]+)\s+as\s+([a-zA-Z0-9_]+)/);
          const checkSymbol = aliasMatch ? aliasMatch[2] : n;
          if (new RegExp(`\\b${escapeRegex(checkSymbol)}\\b`).test(body)) {
            usedNames.push(n);
          }
        }
        if (usedNames.length > 0) {
          keptImports.push(`from ${mod} import ${usedNames.join(', ')}`);
        }
      } else if (/^import\s+([a-zA-Z0-9_.]+(?:\s+as\s+([a-zA-Z0-9_]+))?)/.test(imp)) {
        const match = imp.match(/^import\s+([a-zA-Z0-9_.]+(?:\s+as\s+([a-zA-Z0-9_]+))?)/);
        if (!match) continue;
        const checkSymbol = match[2] || match[1].split('.')[0];
        if (new RegExp(`\\b${escapeRegex(checkSymbol)}\\b`).test(body)) {
          keptImports.push(imp);
        }
      } else {
        keptImports.push(imp);
      }
    }

    const isLocal = (s: string) => s.includes('from .') || s.startsWith('import .');
    const standardOrThird = keptImports.filter(s => !isLocal(s)).sort();
    const local = keptImports.filter(s => isLocal(s)).sort();

    const sections: string[] = [];
    if (standardOrThird.length) sections.push(standardOrThird.join('\n'));
    if (local.length) sections.push(local.join('\n'));

    const formattedImports = sections.join('\n');

    let firstBodyIdx = 0;
    while (firstBodyIdx < nonImportLines.length && nonImportLines[firstBodyIdx].trim() === '') {
      firstBodyIdx++;
    }
    const cleanBody = nonImportLines.slice(firstBodyIdx).join('\n');

    return (formattedImports ? formattedImports + '\n\n' : '') + cleanBody;
  }

  return code;
}

const syncedVersions = new Map<string, number>();
export const noteSynced = (uri: string, version: number) => { syncedVersions.set(uri, version); };
export const isSynced = (uri: string, version: number) => syncedVersions.get(uri) === version;
export const resetSynced = () => { syncedVersions.clear(); };
if (typeof window !== 'undefined') window.addEventListener('jetide:backend-up', () => syncedVersions.clear());

/** POST an LSP request, sending the document text only when the server doesn't already have this exact version. */
export async function lspPost(url: string, model: Monaco.editor.ITextModel, body: Record<string, any>): Promise<any> {
  if (model.uri.scheme !== 'file') return {};     // diff-editor / in-memory models have no server document
  const uri = model.uri.toString();
  const send = async (withCode: boolean) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(withCode ? { ...body, code: model.getValue() } : { ...body, noCode: true }),
    });
    return res.json().catch(() => ({}));
  };
  const known = syncedVersions.get(uri) === model.getVersionId();
  let data = await send(!known);
  if (known && data?.needCode) data = await send(true);
  return data;
}

export function registerDynamicLspProviders(monaco: typeof Monaco, getWorkspacePath: () => string) {
  globalGetWorkspacePath = getWorkspacePath;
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
          workspacePath: globalGetWorkspacePath(),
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
            language: lang, line, column, filePath, ctx, workspacePath: globalGetWorkspacePath(),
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

        const syntax = cursorContext(monaco, model, position);      // real tokenizer, 120-line window
        if (syntax.insideComment) return { suggestions: [] };
        const ctx = syntax.isClassNameString ? 'classname' : syntax.insideString ? 'string' : 'code';

        const lineContent = model.getLineContent(line);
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

            // Supplementary Python builtins, snippets, and decorators when not completing after a dot AND not inside string or comment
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
              for (const s of PYTHON_SNIPPETS) {
                suggestions.push({
                  label: s.label,
                  kind: monaco.languages.CompletionItemKind.Snippet,
                  detail: s.detail,
                  insertText: s.insertText,
                  insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                  sortText: '0_' + s.label,
                  range: wordRange(line, wordInfo.startColumn, wordInfo.endColumn),
                });
              }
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
        return { suggestions: [], incomplete: true };      // never let Monaco cache an empty answer from a cold/offline server
      },
      async resolveCompletionItem(item, token) {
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
              workspacePath: globalGetWorkspacePath(),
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

  const ANNOTATION_CHARS: Record<TriggerKind, string> = { at: '@', hash: '#', bracket: '[', none: '' };
  const WHITESPACE_OK = new Set(['html', 'css', 'scss', 'less', 'typescriptreact', 'javascriptreact']);
  /** Server characters, minus noisy whitespace triggers (a request per space) where they make no sense,
   *  plus the symbols detectTrigger() needs for annotation / attribute completion. */
  const mergeTriggers = (lang: string, fromServer: string[]): string[] => {
    const out = new Set(fromServer.filter((c) => !/\s/.test(c) || WHITESPACE_OK.has(lang)));
    for (const kind of LANGUAGE_TRIGGERS[lang] ?? ['at']) if (ANNOTATION_CHARS[kind]) out.add(ANNOTATION_CHARS[kind]);
    return out.size ? [...out] : (LANGUAGE_TRIGGER_CHARACTERS[lang] ?? ['.']);
  };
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