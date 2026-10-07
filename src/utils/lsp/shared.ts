import type * as Monaco from 'monaco-editor';

export class BoundedMap<K, V> extends Map<K, V> {
  constructor(private max: number) { super(); }
  set(k: K, v: V): this {
    if (this.size >= this.max && !this.has(k)) this.delete(this.keys().next().value!);
    return super.set(k, v);
  }
}

// Common void/self-closing HTML tags
export const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Languages whose declarations show `<T>` in the language server's hover text. */
export const GENERIC_LANGS = new Set(['java', 'typescript', 'typescriptreact', 'csharp', 'rust', 'kotlin', 'swift', 'dart']);

let globalGetWorkspacePath: () => string = () => '';

export function setGlobalWorkspacePath(fn: () => string): void {
  globalGetWorkspacePath = fn;
}

export function getGlobalWorkspacePath(): string {
  return globalGetWorkspacePath();
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const lspToRange = (r: any): Monaco.IRange => ({
  startLineNumber: r.start.line + 1,
  startColumn: r.start.character + 1,
  endLineNumber: r.end.line + 1,
  endColumn: r.end.character + 1,
});

/** Single line replacement range used for every suggestion. */
export function wordRange(line: number, startColumn: number, endColumn: number): Monaco.IRange {
  return {
    startLineNumber: line,
    endLineNumber: line,
    startColumn: startColumn < 1 ? 1 : startColumn,
    endColumn,
  };
}

/** Monaco silently IGNORES items whose range is not a single line on the cursor line. */
export function hasValidRange(item: Monaco.languages.CompletionItem, line: number): boolean {
  const r: any = item.range;
  const ranges = r && 'insert' in r ? [r.insert, r.replace] : [r];
  return ranges.every((x: any) => x && x.startLineNumber === line && x.endLineNumber === line);
}

export async function fetchFact(kind: string): Promise<any> {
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
export async function pythonBuiltins(): Promise<Array<{ name: string; kind: number; detail: string; doc: string }>> {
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
export async function mavenTags(): Promise<string[]> {
  if (mavenTagsCache) return mavenTagsCache;
  const list = await fetchFact('mavenTags');
  if (Array.isArray(list) && list.length) {
    mavenTagsCache = list;
    return mavenTagsCache;
  }
  return [];
}

let jsxAttrsCache: string[] | null = null;
export async function jsxAttributes(): Promise<string[]> {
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
export async function htmlTagNames(): Promise<string[] | null> {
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

// Does this file's project really use Tailwind? (tailwind.config.* or a tailwindcss dependency, found by the backend.)
// Re-checked every 30s so installing Tailwind mid-session is picked up.
const tailwindProbe = new Map<string, Promise<boolean>>();
export function usesTailwind(filePath: string): Promise<boolean> {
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
