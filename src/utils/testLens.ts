import type * as Monaco from 'monaco-editor';
import { ideActions } from '../store/ideStore';

interface Hit { line: number; name: string; kind: 'test' | 'suite'; cls?: string }
const MAX_LINES = 8000;
let registered = false;

const IS_TEST_FILE: Record<string, (p: string) => boolean> = {
  js: (p) => /\.(test|spec)\.[cm]?[jt]sx?$/i.test(p),
  py: (p) => /(^|[\\/])(test_[^\\/]*|[^\\/]*_test)\.py$/i.test(p),
  java: (p) => /[\\/]src[\\/]test[\\/]/i.test(p) || /(Test|Tests|IT)\.java$/.test(p),
  go: (p) => /_test\.go$/.test(p),
  rs: (p) => /\.rs$/.test(p),
};

function scan(lang: string, lines: string[]): Hit[] {
  const hits: Hit[] = [];
  const n = Math.min(lines.length, MAX_LINES);
  if (lang === 'js') {
    const re = /^\s*(it|test|describe)(?:\.(?:only|skip|concurrent|todo|fails))?\(\s*(['"`])((?:\\.|(?!\2).)+)\2/;
    for (let i = 0; i < n; i++) {
      const m = re.exec(lines[i]);
      if (m && !m[3].includes('${')) hits.push({ line: i + 1, name: m[3], kind: m[1] === 'describe' ? 'suite' : 'test' });
    }
  } else if (lang === 'py') {
    for (let i = 0; i < n; i++) {
      const c = /^class\s+(Test\w*)/.exec(lines[i]);
      if (c) { hits.push({ line: i + 1, name: c[1], kind: 'suite' }); continue; }
      const f = /^\s*(?:async\s+)?def\s+(test_\w*)\s*\(/.exec(lines[i]);
      if (f) hits.push({ line: i + 1, name: f[1], kind: 'test' });
    }
  } else if (lang === 'java') {
    let cls = '';
    let pending = false;
    for (let i = 0; i < n; i++) {
      const l = lines[i];
      const c = /\bclass\s+([A-Z]\w*)/.exec(l);
      if (c && !cls) { cls = c[1]; hits.push({ line: i + 1, name: cls, kind: 'suite', cls }); }
      if (/^\s*@(?:Test|ParameterizedTest|RepeatedTest|TestFactory)\b/.test(l)) { pending = true; continue; }
      if (pending) {
        const m = /\b(\w+)\s*\(/.exec(l);
        if (m && !/^\s*@/.test(l)) { hits.push({ line: i + 1, name: m[1], kind: 'test', cls }); pending = false; }
      }
    }
  } else if (lang === 'go') {
    for (let i = 0; i < n; i++) {
      const m = /^func\s+(Test\w+)\s*\(\s*\w+\s+\*testing\.T\s*\)/.exec(lines[i]);
      if (m) hits.push({ line: i + 1, name: m[1], kind: 'test' });
    }
  } else if (lang === 'rs') {
    let pending = false;
    for (let i = 0; i < n; i++) {
      if (/^\s*#\[(?:tokio::|async_std::)?test\b/.test(lines[i])) { pending = true; continue; }
      if (pending) {
        const m = /\bfn\s+(\w+)/.exec(lines[i]);
        if (m) { hits.push({ line: i + 1, name: m[1], kind: 'test' }); pending = false; }
      }
    }
  }
  return hits;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Framework-specific "run just this one" filter, in the form the backend test runner passes to the tool. */
function filterFor(framework: string, h: { name: string; kind: string; cls?: string }): string {
  switch (framework) {
    case 'pytest': return h.name;
    case 'jest': case 'vitest': return escapeRe(h.name);               // -t takes a regular expression
    case 'go': return `^${h.name}$`;                                    // -run
    case 'cargo': return h.name;
    case 'maven': return h.kind === 'suite' ? (h.cls || h.name) : `${h.cls}#${h.name}`;
    case 'gradle': return h.kind === 'suite' ? `*${h.cls || h.name}` : `*${h.cls}.${h.name}`;
    default: return h.name;
  }
}

export function registerTestLens(monaco: typeof Monaco): void {
  if (registered) return;
  registered = true;

  monaco.editor.registerCommand('jetide.runTest', async (_a: unknown, filePath: string, name: string, kind: string, cls: string) => {
    try {
      const d = await (await fetch(`/api/dev/test/resolve?path=${encodeURIComponent(filePath)}`)).json();
      if (!d?.success || !d.runnable) { ideActions.notify('✗ No test framework detected for this file'); return; }
      window.dispatchEvent(new CustomEvent('jetide:run-tests', {
        detail: { target: filePath, framework: d.framework, root: d.root, filter: filterFor(d.framework, { name, kind, cls }) },
      }));
    } catch (e: any) { ideActions.notify(`✗ ${e?.message ?? e}`); }
  });

  const groups: Array<[string, string[]]> = [
    ['js', ['typescript', 'javascript', 'typescriptreact', 'javascriptreact']],
    ['py', ['python']], ['java', ['java']], ['go', ['go']], ['rs', ['rust']],
  ];
  for (const [key, langs] of groups) {
    for (const lang of langs) {
      monaco.languages.registerCodeLensProvider(lang, {
        provideCodeLenses(model) {
          const none = { lenses: [] as Monaco.languages.CodeLens[], dispose() {} };
          const filePath = model.uri.fsPath || model.uri.path;
          if (!IS_TEST_FILE[key](filePath)) return none;
          const text = model.getValue();
          if (key === 'rs' && !/#\[(?:tokio::|async_std::)?test\b/.test(text)) return none;
          const hits = scan(key, text.split('\n'));
          return {
            lenses: hits.map((h) => ({
              range: new monaco.Range(h.line, 1, h.line, 1),
              command: {
                id: 'jetide.runTest',
                title: h.kind === 'suite' ? '▶ Run Tests' : '▶ Run Test',
                arguments: [filePath, h.name, h.kind, h.cls ?? ''],
              },
            })),
            dispose() {},
          };
        },
      });
    }
  }
}
