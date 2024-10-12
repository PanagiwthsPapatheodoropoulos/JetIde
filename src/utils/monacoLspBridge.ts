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
