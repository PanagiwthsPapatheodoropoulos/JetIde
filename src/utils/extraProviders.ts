import type * as Monaco from 'monaco-editor';

class BoundedMap<K, V> extends Map<K, V> {
  constructor(private max: number) { super(); }
  set(k: K, v: V): this {
    if (this.size >= this.max && !this.has(k)) this.delete(this.keys().next().value!);
    return super.set(k, v);
  }
}
const twCache = new BoundedMap<string, { v: boolean; t: number }>(200);
async function usesTailwind(filePath: string, ws: string): Promise<boolean> {
  const k = filePath.replace(/[\\/][^\\/]*$/, '') + '|' + ws;
  const hit = twCache.get(k);
  if (hit && Date.now() - hit.t < 30_000) return hit.v;
  let v = false;
  try {
    v = !!(await (await fetch(`/api/lsp/uses-tailwind?filePath=${encodeURIComponent(filePath)}&workspacePath=${encodeURIComponent(ws)}`)).json()).usesTailwind;
  } catch {}
  twCache.set(k, { v, t: Date.now() });
  return v;
}

interface CrateDep { crate: string; line: number; current: string }
function parseCargoDeps(text: string): CrateDep[] {
  const deps: CrateDep[] = [];
  const depSec = /^(?:workspace\.)?(?:dev-|build-)?dependencies$|^target\..+\.(?:dev-|build-)?dependencies$/;
  const tableSec = /^(?:workspace\.)?(?:dev-|build-)?dependencies\.([\w-]+)$|^target\..+\.(?:dev-|build-)?dependencies\.([\w-]+)$/;
  let section = '';
  let table: { crate: string; line: number; ver: string } | null = null;
  const flush = () => { if (table && table.ver) deps.push({ crate: table.crate, line: table.line, current: table.ver }); table = null; };
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*$/, '').trim();
    const h = /^\[\[?([^\]]+)\]\]?$/.exec(line);
    if (h) {
      flush();
      section = h[1].trim();
      const t = tableSec.exec(section);
      if (t) table = { crate: t[1] || t[2], line: 0, ver: '' };
      return;
    }
    if (table) {
      const cur = table as { crate: string; line: number; ver: string };
      const v = /^version\s*=\s*"([^"]*)"/.exec(line);
      if (v) { cur.line = i + 1; cur.ver = v[1]; }
      const p = /^package\s*=\s*"([^"]+)"/.exec(line);
      if (p) cur.crate = p[1];
      return;
    }
    if (!depSec.test(section)) return;
    const m = /^([\w-]+)\s*=\s*(.+)$/.exec(line);
    if (!m) return;
    let crate = m[1]; let ver = '';
    const val = m[2].trim();
    const s = /^"([^"]*)"$/.exec(val);
    if (s) ver = s[1];
    else if (val.startsWith('{')) {
      const v = /version\s*=\s*"([^"]*)"/.exec(val);
      const p = /package\s*=\s*"([^"]+)"/.exec(val);
      if (p) crate = p[1];
      if (v) ver = v[1];
    }
    if (ver) deps.push({ crate, line: i + 1, current: ver });
  });
  flush();
  return deps;
}

let isExtraRegistered = false;

export function registerExtraProviders(monaco: typeof Monaco, getWorkspace: () => string): void {
  if (isExtraRegistered) return;
  isExtraRegistered = true;

  // Tailwind colour swatches: ask the real tailwindcss-language-server (reads the project's own config / theme)
  for (const lang of ['typescript', 'javascript', 'html']) {
    monaco.languages.registerColorProvider(lang, {
      async provideDocumentColors(model) {
        const text = model.getValue();
        const filePath = model.uri.fsPath || model.uri.path;
        if (!/class/.test(text) || !(await usesTailwind(filePath, getWorkspace()))) return [];
        try {
          const res = await fetch('/api/lsp/documentColor', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ filePath, code: text, workspacePath: getWorkspace() }),
          });
          const d = await res.json();
          return ((d.colors || []) as any[]).map((c) => ({
            range: new monaco.Range(c.range.start.line + 1, c.range.start.character + 1, c.range.end.line + 1, c.range.end.character + 1),
            color: c.color,
          }));
        } catch { return []; }
      },
      provideColorPresentations: () => [],
    });
  }

  // Cargo.toml: latest crates.io version above every dependency, click to update
  monaco.editor.registerCommand('jetide.setCrateVersion', (_a: unknown, uri: string, line: number, version: string) => {
    const model = monaco.editor.getModel(monaco.Uri.parse(uri));
    if (!model) return;
    const text = model.getLineContent(line);
    const next = /version\s*=\s*"/.test(text)
      ? text.replace(/(version\s*=\s*")([^"]*)(")/, `$1${version}$3`)
      : text.replace(/(=\s*")([^"]*)(")/, `$1${version}$3`);
    if (next !== text) model.pushEditOperations([], [{ range: new monaco.Range(line, 1, line, text.length + 1), text: next }], () => null);
  });
  for (const lang of ['toml', 'ini']) monaco.languages.registerCodeLensProvider(lang, {
    async provideCodeLenses(model) {
      const none = { lenses: [] as Monaco.languages.CodeLens[], dispose() {} };
      if (!/Cargo\.toml$/i.test(model.uri.path)) return none;
      const deps = parseCargoDeps(model.getValue());
      if (!deps.length) return none;
      try {
        const names = [...new Set(deps.map((d) => d.crate))];
        const d = await (await fetch(`/api/dev/crates/latest?names=${encodeURIComponent(names.join(','))}`)).json();
        const versions: Record<string, string | null> = d.versions || {};
        const lenses: Monaco.languages.CodeLens[] = [];
        for (const dep of deps) {
          const latest = versions[dep.crate];
          if (!latest) continue;
          const bare = dep.current.replace(/^[\^~=<>\s]+/, '');
          const ok = latest === bare || latest.startsWith(bare + '.');
          lenses.push({
            range: new monaco.Range(dep.line, 1, dep.line, 1),
            command: ok
              ? { id: '', title: `✓ latest ${latest}` }
              : { id: 'jetide.setCrateVersion', title: `↑ ${latest} available (click to update)`, arguments: [model.uri.toString(), dep.line, latest] },
          });
        }
        return { lenses, dispose() {} };
      } catch { return none; }
    },
  });
}