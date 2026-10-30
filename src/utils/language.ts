const FALLBACK: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  py: 'python', pyw: 'python', java: 'java', rs: 'rust', go: 'go', cs: 'csharp',
  c: 'c', h: 'cpp', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp',
  json: 'json', jsonc: 'json', md: 'markdown', html: 'html', htm: 'html',
  css: 'css', scss: 'scss', less: 'less', sql: 'sql', sh: 'shell', bash: 'shell',
  yaml: 'yaml', yml: 'yaml', xml: 'xml', svg: 'xml', kt: 'kotlin', php: 'php', rb: 'ruby', swift: 'swift',
  kts: 'kotlin', scala: 'scala', lua: 'lua', r: 'r', pl: 'perl', pm: 'perl',
  ps1: 'powershell', psm1: 'powershell', bat: 'bat', cmd: 'bat',
  ini: 'ini', toml: 'toml', properties: 'ini', conf: 'ini', cfg: 'ini', env: 'ini',
  graphql: 'graphql', gql: 'graphql', vue: 'vue', svelte: 'svelte', prisma: 'prisma', mdx: 'markdown', txt: 'plaintext',
  dart: 'dart', gradle: 'groovy', tf: 'hcl', proto: 'protobuf', ex: 'elixir', exs: 'elixir', clj: 'clojure', jl: 'julia',
};

let tables: { ext: Map<string, string>; names: Map<string, string>; size: number } | null = null;

/** Extensions / filenames registered with Monaco (built-ins + anything an extension adds); rebuilt only when the language list grows. */
function monacoTables() {
  const langs: any[] | undefined = (window as any).monaco?.languages?.getLanguages?.();
  if (!langs) return null;
  if (tables && tables.size === langs.length) return tables;
  const ext = new Map<string, string>();
  const names = new Map<string, string>();
  for (const l of langs) {
    for (const e of l.extensions ?? []) if (!ext.has(e.toLowerCase())) ext.set(e.toLowerCase(), l.id);
    for (const n of l.filenames ?? []) names.set(n.toLowerCase(), l.id);
  }
  return (tables = { ext, names, size: langs.length });
}

export function detectLanguage(fileName: string): string {
  if (/^dockerfile(\..+)?$/i.test(fileName)) return 'dockerfile';
  const lower = fileName.toLowerCase();
  const t = monacoTables();
  const byName = t?.names.get(lower);                              // Makefile, .gitignore, CMakeLists.txt ...
  if (byName) return byName;
  if (lower === '.env' || lower.startsWith('.env.')) return 'ini';
  const dot = lower.lastIndexOf('.');
  const ext = dot >= 0 ? lower.slice(dot + 1) : '';
  return FALLBACK[ext] ?? t?.ext.get('.' + ext) ?? 'plaintext';
}

/** class | interface | enum | record | annotation, read from the source (same rule as the backend). */
export function javaKindOfText(name: string, text: string): string | undefined {
  const base = name.replace(/\.java$/i, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const code = text.slice(0, 16384).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  const m = new RegExp(`\\b(@interface|interface|enum|record|class)\\s+${base}\\b`).exec(code);
  return m ? (m[1] === '@interface' ? 'annotation' : m[1]) : undefined;
}
