import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { listFilesAsync } from './languageDefinitionEngine';
import { resolveNpmPackageDir, detectPythonInterpreter } from '../lspBootstrap/lspBootstrap';
import { fetchText } from '../extensions/themeManager';
import { BoundedMap } from '../platform/boundedMap';
import { contentEpoch } from '../fs/fsEpoch';

export type Family = 'java' | 'js' | 'py';
const EXTS: Record<Family, string[]> = { java: ['.java'], js: ['.ts', '.tsx', '.js', '.jsx', '.mjs'], py: ['.py'] };

// ------------------------------------------------------------------ how THIS project imports names
interface Idx { t: number; epoch: number; byName: Map<string, Set<string>> }
const idx = new Map<string, Idx>();
const fileImports = new BoundedMap<string, { m: number; items: Array<[Family, string, string]> }>(8000);   // per-file result, keyed by mtime
const building = new Set<string>();

/** import statements already used somewhere in the project for `name` (Spring / Lombok / JPA / react hooks ... all learned from the code itself). */
export function importCandidates(ws: string, family: Family, name: string): string[] {
  if (!ws) return [];
  const hit = idx.get(ws);
  const age = hit ? Date.now() - hit.t : Infinity;
  if ((!hit || (hit.epoch !== contentEpoch() && age > 5000) || age > 300_000) && !building.has(ws)) {
    building.add(ws);
    void buildIdx(ws).catch(() => {}).finally(() => building.delete(ws));
  }
  return [...(hit?.byName.get(`${family}:${name}`) ?? [])].slice(0, 6);
}

async function buildIdx(ws: string): Promise<void> {
  const epoch = contentEpoch();
  const byName = new Map<string, Set<string>>();
  const add = (family: Family, name: string, stmt: string) => {
    const k = `${family}:${name}`;
    (byName.get(k) ?? byName.set(k, new Set()).get(k)!).add(stmt);
  };
  let n = 0;
  for (const file of await listFilesAsync(ws)) {
    const ext = path.extname(file).toLowerCase();
    const family = (Object.keys(EXTS) as Family[]).find((f) => EXTS[f].includes(ext));
    if (!family) continue;
    let st: fs.Stats;
    try { st = await fs.promises.stat(file); } catch { continue; }
    if (st.size > 300_000) continue;
    let entry = fileImports.get(file);
    if (!entry || entry.m !== st.mtimeMs) {          // only changed files are re-read
      let text = '';
      try { text = await fs.promises.readFile(file, 'utf8'); } catch { continue; }
      const items: Array<[Family, string, string]> = [];
      scan(family, text, (f, nm, s) => items.push([f, nm, s]));
      entry = { m: st.mtimeMs, items };
      fileImports.set(file, entry);
    }
    for (const [f, nm, s] of entry.items) add(f, nm, s);
    if ((++n & 31) === 0) await new Promise((r) => setImmediate(r));
    if (n > 5000) break;
  }
  idx.set(ws, { t: Date.now(), epoch, byName });
}

function scan(family: Family, text: string, add: (f: Family, n: string, s: string) => void): void {
  if (family === 'java') {
    for (const m of text.matchAll(/^\s*import\s+(static\s+)?([\w.]+)\.(\w+)\s*;/gm)) add('java', m[3], `import ${m[1] ?? ''}${m[2]}.${m[3]};`);
  } else if (family === 'py') {
    for (const m of text.matchAll(/^\s*from\s+([\w.]+)\s+import\s+([\w ,]+)$/gm)) {
      for (const part of m[2].split(',')) {
        const [orig, alias] = part.trim().split(/\s+as\s+/);
        if (/^\w+$/.test(orig)) add('py', alias ?? orig, `from ${m[1]} import ${part.trim()}`);
      }
    }
    for (const m of text.matchAll(/^\s*import\s+([\w.]+)(?:\s+as\s+(\w+))?\s*$/gm)) {
      add('py', m[2] ?? m[1].split('.')[0], m[2] ? `import ${m[1]} as ${m[2]}` : `import ${m[1]}`);
    }
  } else {
    for (const m of text.matchAll(/import\s+(?:type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"]([^'"]+)['"]/g)) {
      const mod = m[3];
      if (mod.startsWith('.') || mod.startsWith('@/') || mod.startsWith('~')) continue;      // relative paths are not reusable from another file
      if (m[1]) add('js', m[1], `import ${m[1]} from '${mod}';`);
      for (const part of (m[2] ?? '').split(',')) {
        const p = part.trim().replace(/^type\s+/, '');
        const local = p.split(/\s+as\s+/).pop()?.trim() ?? '';
        if (/^[\w$]+$/.test(local)) add('js', local, `import { ${p} } from '${mod}';`);
      }
    }
  }
}

// ------------------------------------------------------------------ TypeScript globals + @types exports, read from the real .d.ts files
const globalsCache = new Map<string, Set<string>>();
const DECL = /^(?:declare\s+)?(?:var|let|const|function|class|interface|type|namespace|enum)\s+([A-Za-z_$][\w$]*)/gm;

export function tsGlobalNames(ws: string): Set<string> {
  let s = globalsCache.get(ws);
  if (s) return s;
  s = new Set();
  globalsCache.set(ws, s);
  const dirs = [path.join(ws, 'node_modules', 'typescript', 'lib'), path.join(resolveNpmPackageDir('typescript') ?? '', 'lib')];
  for (const d of dirs) {
    let files: string[] = [];
    try { files = fs.readdirSync(d).filter((f) => /^lib\.(?:dom|es[\w.]*|esnext[\w.]*|webworker)\.d\.ts$/.test(f) && !f.includes('.full.')); } catch { continue; }
    for (const f of files) {
      try { for (const m of fs.readFileSync(path.join(d, f), 'utf8').matchAll(DECL)) s.add(m[1]); } catch {}
    }
    if (files.length) break;
  }
  for (const f of ['globals.d.ts', 'index.d.ts']) {                       // process, Buffer, require ...
    try { for (const m of fs.readFileSync(path.join(ws, 'node_modules', '@types', 'node', f), 'utf8').matchAll(DECL)) s.add(m[1]); } catch {}
  }
  return s;
}

const typesCache = new Map<string, Set<string>>();
/** names a package's @types declares (react: hooks + FC, ReactNode, Dispatch ...). */
export function typesExportNames(ws: string, pkg: string): Set<string> {
  const k = `${ws}|${pkg}`;
  let s = typesCache.get(k);
  if (s) return s;
  s = new Set();
  typesCache.set(k, s);
  try {
    const text = fs.readFileSync(path.join(ws, 'node_modules', '@types', pkg, 'index.d.ts'), 'utf8');
    for (const m of text.matchAll(/^\s{0,8}(?:export\s+)?(?:declare\s+)?(?:function|const|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm)) s.add(m[1]);
  } catch {}
  return s;
}

// ------------------------------------------------------------------ Python facts from the real interpreter
const pyCache = new Map<string, { builtins: Set<string>; stdlib: Set<string> }>();
export function pythonFactsFor(ws: string): { builtins: Set<string>; stdlib: Set<string> } {
  let e = pyCache.get(ws);
  if (e) return e;
  const entry = (e = { builtins: new Set(['self', 'cls']), stdlib: new Set<string>() });
  pyCache.set(ws, entry);
  void (async () => {
    const py = (await detectPythonInterpreter(ws)) ?? 'python3';
    execFile(py, ['-c', 'import sys,builtins,json;print(json.dumps({"b":dir(builtins),"s":sorted(getattr(sys,"stdlib_module_names",()))}))'],
      { timeout: 8000, windowsHide: true }, (err, so) => {
        if (err) { setTimeout(() => pyCache.delete(ws), 30_000); return; }
        try {
          const j = JSON.parse(String(so));
          j.b.forEach((n: string) => entry.builtins.add(n));
          j.s.forEach((n: string) => entry.stdlib.add(n));
        } catch {}
      });
  })();
  return entry;
}

const PY_SCRIPT = [
  'import builtins as b, inspect as i, json',
  'out = []',
  'for n in dir(b):',
  '    if n.startswith("_"): continue',
  '    o = getattr(b, n)',
  '    try: sig = str(i.signature(o))',
  '    except Exception: sig = ""',
  '    d = (i.getdoc(o) or "").split("\\n\\n")[0]',
  '    out.append({"name": n, "kind": "class" if i.isclass(o) else "function" if callable(o) else "constant", "sig": sig, "doc": d, "deco": n in ("property", "staticmethod", "classmethod")})',
  'print(json.dumps(out))',
].join('\n');
const pyBuiltinsCache = new Map<string, any[]>();
/** builtins + docstrings + signatures straight from the interpreter (completion fallback when pyright is not up). */
export async function pythonBuiltinsInfo(ws: string): Promise<any[]> {
  const py = (await detectPythonInterpreter(ws)) ?? 'python3';
  const hit = pyBuiltinsCache.get(py);
  if (hit) return hit;
  const items = await new Promise<any[]>((resolve) =>
    execFile(py, ['-c', PY_SCRIPT], { timeout: 10_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, so) => {
      try { resolve(err ? [] : JSON.parse(String(so))); } catch { resolve([]); }
    }));
  if (items.length) pyBuiltinsCache.set(py, items);
  return items;
}

// ------------------------------------------------------------------ markup tag lists
/** HTML tag names from TypeScript's own lib.dom.d.ts (HTMLElementTagNameMap). */
export function htmlTagNamesFromTypes(ws: string): string[] {
  const dirs = [path.join(ws, 'node_modules', 'typescript', 'lib'), path.join(resolveNpmPackageDir('typescript') ?? '', 'lib')];
  for (const d of dirs) {
    try {
      const text = fs.readFileSync(path.join(d, 'lib.dom.d.ts'), 'utf8');
      const m = /interface HTMLElementTagNameMap \{([\s\S]*?)\n\}/.exec(text);
      if (m) return [...m[1].matchAll(/^\s*"([a-z][\w-]*)":/gm)].map((x) => x[1]);
    } catch {}
  }
  return [];
}

/** pom.xml element names from Maven's own XSD (cached 30 days); offline: the elements this project's poms already use. */
export async function mavenTagNames(ws: string): Promise<string[]> {
  const file = path.join(os.homedir(), '.jetide', 'cache', 'maven-tags.json');
  try { if (Date.now() - fs.statSync(file).mtimeMs < 30 * 86_400_000) return JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  try {
    const xsd = await fetchText('https://maven.apache.org/xsd/maven-4.0.0.xsd');
    const names = [...new Set([...xsd.matchAll(/<xs:element\s+name="([A-Za-z]\w*)"/g)].map((m) => m[1]))];
    if (names.length) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(names));
      return names;
    }
  } catch {}
  const used = new Set<string>();
  for (const f of (await listFilesAsync(ws)).filter((p) => /(^|[\\/])pom\.xml$/.test(p)).slice(0, 40)) {
    try { for (const m of fs.readFileSync(f, 'utf8').matchAll(/<([A-Za-z]\w*)[\s>/]/g)) used.add(m[1]); } catch {}
  }
  return [...used];
}

/** JSX attribute names from @types/react (HTMLAttributes + SVGAttributes). */
export function jsxAttributeNames(ws: string): string[] {
  const file = path.join(ws, 'node_modules', '@types', 'react', 'index.d.ts');
  try {
    const text = fs.readFileSync(file, 'utf8');
    const names = new Set<string>();
    for (const block of text.matchAll(/interface\s+(?:HTMLAttributes|SVGAttributes|DOMAttributes)<[^>]+>\s*(?:extends[^{]+)?\{([\s\S]*?)\n\s*\}/g)) {
      for (const m of block[1].matchAll(/^\s*([A-Za-z][A-Za-z0-9_-]*)\??\s*:/gm)) names.add(m[1]);
    }
    if (names.size) return [...names];
  } catch {}
  return [];
}

