import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BoundedMap } from '../platform/boundedMap';

export interface ExtraCtx { root: string; tsLib: string }
export interface ExtraServer {
  lang: string;                 // server key (status panel, process map)
  name: string;
  editorIds: string[];          // Monaco language ids served ([] = reached only through `route`)
  exts: string[];               // entry-file extensions used by warm-up
  pkg: string;                  // npm package shipping the server
  bin: string;                  // key in that package's "bin" field
  spec?: string;                // version range / dist-tag for the managed install
  localOk?: (version: string) => boolean;   // may the project's own copy be used?
  rootMarkers: string[];
  workspaceWide?: boolean;      // one server per workspace
  lightweight?: boolean;        // never started eagerly
  heavy?: boolean;
  heapMb?: number;
  detect: (dir: string, names: string[]) => boolean;
  route?: (language: string, filePath: string, workspace: string) => boolean;
  languageId?: (filePath: string) => string;
  args: (c: ExtraCtx) => string[];
  initOptions?: (c: ExtraCtx) => Record<string, any>;
  command?: string;             // user-defined servers: an executable (PATH or absolute) instead of an npm package
  custom?: { extensions: string[]; filenames: string[] };   // lets the editor register the language with Monaco
}

const has = (names: string[], ...f: string[]) => f.some((x) => names.includes(x));
const depOf = (dir: string, dep: string): boolean => {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return !!({ ...p.dependencies, ...p.devDependencies, ...p.peerDependencies } as Record<string, string>)[dep];
  } catch { return false; }
};

// Angular: any .html below an angular.json (cached 30 s: this runs for every completion / hover)
const ngCache = new BoundedMap<string, { v: boolean; t: number }>(300);
function inAngularProject(file: string, ws: string): boolean {
  const dir = path.dirname(file);
  const k = `${dir}|${ws}`;
  const hit = ngCache.get(k);
  if (hit && Date.now() - hit.t < 30_000) return hit.v;
  const stop = (ws ? path.resolve(ws) : path.parse(dir).root).toLowerCase();
  let v = false;
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'angular.json'))) { v = true; break; }
    if (d.toLowerCase() === stop || path.dirname(d) === d) break;
  }
  ngCache.set(k, { v, t: Date.now() });
  return v;
}

// The Database tool owns the connections; it registers itself here (devTools.ts), so there is no import cycle.
let sqlProvider: (root: string) => Array<Record<string, unknown>> = () => [];
export const setSqlConnectionProvider = (fn: typeof sqlProvider): void => { sqlProvider = fn; };

export const EXTRA_SERVERS: ExtraServer[] = [
  {
    lang: 'svelte', name: 'Svelte Language Server', editorIds: ['svelte'], exts: ['.svelte'],
    pkg: 'svelte-language-server', bin: 'svelteserver', heavy: true, heapMb: 1024,
    rootMarkers: ['svelte.config.js', 'svelte.config.mjs', 'svelte.config.cjs', 'svelte.config.ts', 'package.json'],
    detect: (dir, n) => has(n, 'svelte.config.js', 'svelte.config.mjs', 'svelte.config.cjs', 'svelte.config.ts') || depOf(dir, 'svelte'),
    args: () => ['--stdio'],
  },
  {
    lang: 'vue', name: 'Vue Language Server (Volar)', editorIds: ['vue'], exts: ['.vue'],
    pkg: '@vue/language-server', bin: 'vue-language-server', spec: '2', heavy: true, heapMb: 1536,
    localOk: (v) => parseInt(v, 10) <= 2,
    rootMarkers: ['package.json'],
    detect: (dir) => depOf(dir, 'vue'),
    args: () => ['--stdio'],
    initOptions: (c) => ({ typescript: { tsdk: c.tsLib }, vue: { hybridMode: false } }),
  },
  {
    lang: 'angular', name: 'Angular Language Service', editorIds: [], exts: ['.ts'],
    pkg: '@angular/language-server', bin: 'ngserver', heavy: true, heapMb: 1536,
    rootMarkers: ['angular.json'],
    detect: (_d, n) => has(n, 'angular.json'),
    route: (lang, file, ws) => lang === 'html' && /\.html?$/i.test(file) && inAngularProject(file, ws),
    languageId: (f) => (/\.html?$/i.test(f) ? 'html' : 'typescript'),
    args: (c) => ['--stdio', '--tsProbeLocations', c.root, '--ngProbeLocations', c.root],
  },
  {
    lang: 'prisma', name: 'Prisma Language Server', editorIds: ['prisma'], exts: ['.prisma'],
    pkg: '@prisma/language-server', bin: 'prisma-language-server', workspaceWide: true, lightweight: true,
    rootMarkers: ['schema.prisma'],
    detect: (dir, n) => has(n, 'schema.prisma') || (n.includes('prisma') && fs.existsSync(path.join(dir, 'prisma', 'schema.prisma'))),
    args: () => ['--stdio'],
  },
  {
    lang: 'dockerfile', name: 'Dockerfile Language Server', editorIds: ['dockerfile'], exts: [],
    pkg: 'dockerfile-language-server-nodejs', bin: 'docker-langserver', workspaceWide: true, lightweight: true,
    rootMarkers: ['Dockerfile'],
    detect: (_d, n) => n.some((x) => /^(dockerfile(\..+)?|.+\.dockerfile)$/i.test(x)),
    args: () => ['--stdio'],
  },
  {
    lang: 'sql', name: 'SQL Language Server', editorIds: ['sql', 'mysql', 'pgsql'], exts: ['.sql'],
    pkg: 'sql-language-server', bin: 'sql-language-server', workspaceWide: true, lightweight: true,
    rootMarkers: ['package.json'],
    detect: (_d, n) => n.some((x) => /\.sql$/i.test(x)),
    languageId: () => 'sql',
    args: () => ['up', '--method', 'stdio'],
    initOptions: (c) => ({ sqlLanguageServer: { connections: sqlProvider(c.root) } }),
  },
  {
    lang: 'eslint', name: 'ESLint Language Server', editorIds: [], exts: ['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs'],
    pkg: 'vscode-langservers-extracted', bin: 'vscode-eslint-language-server', lightweight: true,
    rootMarkers: ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', 'eslint.config.ts', 'eslint.config.mts', 'eslint.config.cts', '.eslintrc.js', '.eslintrc.cjs', '.eslintrc.yaml', '.eslintrc.yml', '.eslintrc.json', '.eslintrc', 'package.json'],
    detect: (dir, n) => n.some((x) => /^eslint\.config\./i.test(x) || /^\.eslintrc/i.test(x)) || depOf(dir, 'eslint'),
    args: () => ['--stdio'],
    initOptions: () => ({
      validate: 'on',
      run: 'onType',
      workingDirectory: { mode: 'auto' },
      nodePath: null,
      codeAction: { disableRuleComment: { enable: true }, showDocumentation: { enable: true } },
    }),
  },
];

// Ids owned by the built-in servers: a user entry may not shadow them.
const RESERVED = new Set(['java', 'typescript', 'javascript', 'typescriptreact', 'javascriptreact', 'eslint', 'python', 'rust', 'go', 'csharp', 'html', 'css', 'scss', 'less', 'json', 'yaml', 'shell', 'bash', 'cpp', 'c', 'tailwindcss', 'kotlin', 'lua', 'ruby', 'php', 'swift', 'dart', 'plaintext']);
const ID_RE = /^[a-z][\w-]{0,30}$/;
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

/** ~/.jetide/language-servers.json: any LSP server without a code change. Invalid entries are skipped with a warning. */
function loadCustomServers(): ExtraServer[] {
  let raw: any;
  try { raw = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.jetide', 'language-servers.json'), 'utf8')); } catch { return []; }
  const list: any[] = Array.isArray(raw) ? raw : Array.isArray(raw?.servers) ? raw.servers : [];
  const out: ExtraServer[] = [];
  for (const c of list.slice(0, 40)) {
    const id = String(c?.id ?? '');
    const langs = (c?.languages === undefined ? [id] : strs(c.languages)).filter((l) => ID_RE.test(l));
    const command = typeof c?.command === 'string' ? c.command.trim() : '';
    const PKG_RE = /^(?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i;
    const VER_RE = /^[a-zA-Z0-9^~.*<>=| -]{1,50}$/;
    const BIN_RE = /^[a-zA-Z0-9_.-]{1,60}$/;
    const npm = c?.npm && typeof c.npm.package === 'string' && PKG_RE.test(c.npm.package) && typeof c.npm.bin === 'string' && BIN_RE.test(c.npm.bin)
      ? { package: c.npm.package, bin: c.npm.bin, version: typeof c.npm.version === 'string' && VER_RE.test(c.npm.version) ? c.npm.version : undefined }
      : null;
    const clash = RESERVED.has(id) || langs.some((l) => RESERVED.has(l)) || EXTRA_SERVERS.some((s) => s.lang === id) || out.some((s) => s.lang === id);
    if (!ID_RE.test(id) || clash || !langs.length || (!command && !npm)) { console.warn(`[language-servers] skipped entry "${id}": invalid id/languages, name clash, or no command / npm`); continue; }
    const exts = strs(c.extensions).filter((e) => /^\.?[\w.+-]{1,20}$/.test(e)).map((e) => (e.startsWith('.') ? e : `.${e}`).toLowerCase());
    const filenames = strs(c.filenames).filter((f) => /^[\w.+-]{1,60}$/.test(f));
    const markers = strs(c.rootMarkers).filter((m) => /^[\w.*+-]{1,60}$/.test(m));
    const args = strs(c.args);
    const initOptions = c.initializationOptions && typeof c.initializationOptions === 'object' ? c.initializationOptions : undefined;
    out.push({
      lang: id, name: String(c.name || id).slice(0, 60), editorIds: langs, exts,
      pkg: npm?.package ?? '', bin: npm?.bin ?? '', spec: npm?.version, command: command || undefined,
      rootMarkers: markers, workspaceWide: c.workspaceWide !== false, lightweight: c.eager !== true,
      detect: (_d, n) => n.some((x) => markers.includes(x) || filenames.includes(x) || exts.some((e) => x.toLowerCase().endsWith(e))),
      args: () => args,
      initOptions: initOptions ? () => initOptions : undefined,
      custom: { extensions: exts, filenames },
    });
  }
  return out;
}
EXTRA_SERVERS.push(...loadCustomServers());      // before lspManager derives its language tables from this array

export const EXTRA_BY_LANG = new Map(EXTRA_SERVERS.map((s) => [s.lang, s]));
