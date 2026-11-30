import { pathToFileURL, fileURLToPath } from 'url';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { resolveDesktopDir } from '../platform/platform';
import { BoundedMap } from '../platform/boundedMap';
import { EXTRA_SERVERS, EXTRA_BY_LANG, type ExtraServer } from './lspExtraServers';
import { IS_WIN } from './types';

/** The one registry of language servers: status panel, restart-all and warm-up all derive from it. */
export const LSP_LANGUAGES: Array<{ lang: string; name: string }> = [
  { lang: 'java', name: 'Eclipse JDT.LS (Java)' },
  { lang: 'typescript', name: 'TypeScript Language Server' },
  { lang: 'python', name: 'Pyright Language Server' },
  { lang: 'rust', name: 'rust-analyzer' },
  { lang: 'go', name: 'gopls' },
  { lang: 'csharp', name: 'csharp-ls' },
  { lang: 'html', name: 'HTML Language Server' },
  { lang: 'css', name: 'CSS Language Server' },
  { lang: 'json', name: 'JSON Language Server' },
  { lang: 'tailwindcss', name: 'Tailwind CSS Language Server' },
  { lang: 'cpp', name: 'Clangd (C/C++)' },
  { lang: 'yaml', name: 'YAML Language Server' },
  { lang: 'shell', name: 'Bash Language Server' },
  { lang: 'kotlin', name: 'Kotlin Language Server' },
  { lang: 'lua', name: 'Lua Language Server' },
  { lang: 'ruby', name: 'Solargraph (Ruby)' },
  { lang: 'php', name: 'Intelephense (PHP)' },
  { lang: 'swift', name: 'SourceKit-LSP (Swift)' },
  { lang: 'dart', name: 'Dart Analysis Server' },
  ...EXTRA_SERVERS.map((s) => ({ lang: s.lang, name: s.name })),   // svelte, vue, angular, prisma, dockerfile, sql: see lspExtraServers.ts
];

export const EDITOR_IDS: Record<string, string[]> = {
  typescript: ['typescript', 'javascript', 'typescriptreact', 'javascriptreact'],
  cpp: ['cpp', 'c'],
  css: ['css', 'scss', 'less'],
  ...Object.fromEntries(EXTRA_SERVERS.map((s) => [s.lang, s.editorIds])),
};
const EXTRA_ALIASES: Record<string, string> = { 'c++': 'cpp', h: 'cpp', hpp: 'cpp', tailwind: 'tailwindcss', bash: 'shell' };
export const ALIASES: Record<string, string> = {
  ...EXTRA_ALIASES,
  ...Object.fromEntries(LSP_LANGUAGES.flatMap((l) => (EDITOR_IDS[l.lang] ?? [l.lang]).map((id) => [id, l.lang]))),
};

export const lspEditorLanguages = (): string[] => [...new Set(LSP_LANGUAGES.flatMap((l) => EDITOR_IDS[l.lang] ?? [l.lang]))];
export const lspLanguageAliases = (): Record<string, string> => ({ ...ALIASES });
/** User-defined languages: the editor registers them with Monaco so files get a language id (the server supplies the colours). */
export const lspCustomLanguages = (): Array<{ id: string; extensions: string[]; filenames: string[] }> =>
  EXTRA_SERVERS.filter((s) => s.custom).flatMap((s) => s.editorIds.map((id) => ({ id, ...s.custom! })));

export const extraFor = (l: string): ExtraServer | undefined => {
  const k = (l || '').toLowerCase();
  return EXTRA_BY_LANG.get(ALIASES[k] ?? k);
};

export function getServerKey(language: string, workspacePath: string): string {
  const l = language.toLowerCase();
  const lang = ALIASES[l] ?? l;
  const root = canonicalFsPath(workspacePath);
  return `${lang}:${IS_WIN ? root.toLowerCase() : root}`;
}

export const langKeyOf = (language: string) => getServerKey(language, '').split(':')[0];

const TRUST_FILE = path.join(os.homedir(), '.jetide', 'trusted-workspaces.json');
let trustCache: { t: number; set: Set<string> } | null = null;

function loadTrustedFolders(): Set<string> {
  if (trustCache && Date.now() - trustCache.t < 2000) return trustCache.set;
  try {
    const list = JSON.parse(fs.readFileSync(TRUST_FILE, 'utf8'));
    if (Array.isArray(list)) {
      const set = new Set(list.map((p: string) => path.resolve(p)));
      trustCache = { t: Date.now(), set };
      return set;
    }
  } catch {}
  return new Set();
}
export function isFolderTrusted(wsPath?: string): boolean {
  if (!wsPath) return true;
  if (process.env.JETIDE_TRUST_ALL === '1') return true;
  const p = path.resolve(wsPath);
  return loadTrustedFolders().has(p);
}
export function setFolderTrusted(wsPath: string, trusted = true): void {
  const p = path.resolve(wsPath);
  trustCache = null;
  const current = loadTrustedFolders();
  if (trusted) current.add(p); else current.delete(p);
  try {
    fs.mkdirSync(path.dirname(TRUST_FILE), { recursive: true });
    fs.writeFileSync(TRUST_FILE, JSON.stringify([...current], null, 2), 'utf8');
    trustCache = { t: Date.now(), set: current };
  } catch {}
}

/** Which server really owns this file (an Angular project's templates go to the Angular server, not the plain HTML one). */
export function routeLanguage(language: string, filePath: string, workspacePath: string): string {
  if (!language || !filePath) return language;
  const l = language.toLowerCase();
  for (const s of EXTRA_SERVERS) if (s.route?.(l, filePath, workspacePath)) return s.lang;
  return language;
}

/** Monaco hands us "c:\x", the IDE tree uses "C:\x". Normalise the drive letter so URIs and server keys agree. */
export function canonicalFsPath(p: string): string {
  if (!p) return p;
  const out = path.resolve(p);
  return IS_WIN && /^[a-z]:/.test(out) ? out[0].toUpperCase() + out.slice(1) : out;
}

export function filePathToUri(filePath: string): string {
  return pathToFileURL(canonicalFsPath(filePath)).toString();
}

export function uriToFilePath(uri: string): string {
  if (!uri.startsWith('file:')) return uri;
  try {
    return fileURLToPath(uri);
  } catch {
    return uri;
  }
}

/**
 * Stable key for the diagnostics / lookup maps. Windows paths are
 * case-insensitive, so drive-letter and folder case differences between the
 * client (Monaco) and the language server must not produce cache misses.
 */
export const fsKey = (p: string): string => {
  try {
    return process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
  } catch {
    return process.platform === 'win32' ? p.toLowerCase() : p;
  }
};

export const isInside = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// Servers that are not project scoped: ONE per workspace, so warm-up and requests can never disagree
const WORKSPACE_WIDE = new Set(['html', 'css', 'scss', 'less', 'json', 'yaml', 'shell', 'bash']);
for (const s of EXTRA_SERVERS) if (s.workspaceWide) WORKSPACE_WIDE.add(s.lang);

/** Marker check with `*.ext` wildcard support (.sln / .csproj have no fixed name). */
function hasMarker(dir: string, marker: string): boolean {
  if (!marker.includes('*')) return fs.existsSync(path.join(dir, marker));
  const re = new RegExp('^' + marker.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
  try { return fs.readdirSync(dir).some((n) => re.test(n)); } catch { return false; }
}

export const rootCache = new BoundedMap<string, { v: string; t: number }>(500);
export function findProjectRoot(filePath: string, workspacePath?: string, language?: string): string {
  const k = `${(language || '').toLowerCase()}|${workspacePath || ''}|${filePath || ''}`;
  const hit = rootCache.get(k);
  if (hit && Date.now() - hit.t < 5000) return hit.v;       // hot path: every completion / hover used to walk the disk
  const v = canonicalFsPath(findProjectRootRaw(filePath, workspacePath, language));
  rootCache.set(k, { v, t: Date.now() });
  return v;
}

function findProjectRootRaw(filePath: string, workspacePath?: string, language?: string): string {
  if (!filePath) return workspacePath || process.cwd();

  let targetDir = '';
  try {
    if (fs.existsSync(filePath)) {
      targetDir = fs.statSync(filePath).isDirectory() ? filePath : path.dirname(filePath);
    } else {
      targetDir = path.dirname(filePath);
    }
  } catch {
    targetDir = path.dirname(filePath);
  }

  const lang = extraFor(language || '')?.lang ?? (language || '').toLowerCase();

  const home = os.homedir().toLowerCase();
  const desktop = resolveDesktopDir().toLowerCase();
  const isBroadDir = (p: string) => {
    try {
      const norm = path.resolve(p).toLowerCase();
      return norm === home || norm === desktop || norm === path.parse(norm).root.toLowerCase();
    } catch {
      return false;
    }
  };

  if (WORKSPACE_WIDE.has(lang) && workspacePath && fs.existsSync(workspacePath) && !isBroadDir(workspacePath)) {
    return path.resolve(workspacePath);
  }

  // Java: one JDT.LS per workspace. JDT.LS discovers nested Maven/Gradle modules
  // itself, so picking the nearest pom.xml would spawn one ~1GB JVM per module.
  if (lang === 'java' && workspacePath && fs.existsSync(workspacePath) && !isBroadDir(workspacePath)) {
    return path.resolve(workspacePath);
  }

  let rootMarkers: string[] = [];
  if (lang === 'java') {
    rootMarkers = ['pom.xml', 'build.gradle', 'build.gradle.kts', '.project'];
  } else if (['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang)) {
    rootMarkers = ['tsconfig.json', 'jsconfig.json', 'package.json'];
  } else if (lang === 'python') {
    rootMarkers = ['pyproject.toml', 'requirements.txt', 'Pipfile', 'setup.py', 'poetry.lock'];
  } else if (lang === 'rust') {
    rootMarkers = ['Cargo.toml'];
  } else if (lang === 'go') {
    rootMarkers = ['go.mod'];
  } else if (lang === 'csharp') {
    rootMarkers = ['*.sln', '*.csproj', '*.fsproj', 'global.json'];
  } else if (lang === 'kotlin') {
    rootMarkers = ['build.gradle.kts', 'build.gradle', 'settings.gradle.kts', 'pom.xml'];
  } else if (lang === 'ruby') {
    rootMarkers = ['Gemfile', '.solargraph.yml'];
  } else if (lang === 'php') {
    rootMarkers = ['composer.json'];
  } else if (lang === 'swift') {
    rootMarkers = ['Package.swift'];
  } else if (lang === 'dart') {
    rootMarkers = ['pubspec.yaml'];
  } else if (lang === 'lua') {
    rootMarkers = ['.luarc.json', '.luarc.jsonc', '.git'];
  } else if (['c', 'cpp', 'c++', 'h', 'hpp'].includes(lang)) {
    rootMarkers = ['compile_commands.json', 'CMakeLists.txt', '*.sln', '*.vcxproj', 'CppProperties.json', 'Makefile', 'meson.build', '.clangd'];
  } else if (EXTRA_BY_LANG.has(lang)) {
    rootMarkers = EXTRA_BY_LANG.get(lang)!.rootMarkers;
  } else {
    rootMarkers = ['pom.xml', 'build.gradle', 'package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'requirements.txt'];
  }

  let curr = path.resolve(targetDir);
  const rootLimit = workspacePath ? path.resolve(workspacePath) : path.parse(curr).root;
  const preferOutermost = ['typescript', 'javascript', 'typescriptreact', 'javascriptreact'].includes(lang);
  let outermost: string | null = null;

  while (curr) {
    for (const marker of rootMarkers) {
      if (hasMarker(curr, marker)) {
        if (!preferOutermost) return curr;
        outermost = curr;            // keep walking up to the workspace: matches what warmup booted
        break;
      }
    }
    if (preferOutermost && outermost && curr.toLowerCase() === outermost.toLowerCase() && curr.toLowerCase() === rootLimit.toLowerCase()) break;
    if (workspacePath && curr.toLowerCase() === rootLimit.toLowerCase()) {
      break;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }

  if (outermost) return outermost;

  if (workspacePath && fs.existsSync(workspacePath)) {
    for (const marker of rootMarkers) {
      if (hasMarker(workspacePath, marker)) {
        return workspacePath;
      }
    }
  }

  // Guard: if language is Java and no build markers were found in workspacePath or targetDir,
  // do NOT default to the user's entire Desktop or Home directory as a project root!
  // Doing so causes JDT.LS to recursively scan the entire OS user directory or Desktop
  // and import unrelated projects. Confine standalone Java files to their containing directory.
  if (lang === 'java') {
    if (workspacePath && !isBroadDir(workspacePath)) return workspacePath;
    return targetDir;
  }

  return workspacePath || targetDir;
}

export function findEslintRoot(filePath: string, workspacePath?: string): string | null {
  const s = EXTRA_BY_LANG.get('eslint');
  if (!s) return null;
  let curr = path.dirname(path.resolve(filePath));
  const limit = workspacePath ? path.resolve(workspacePath) : path.parse(curr).root;
  while (curr) {
    try {
      const names = fs.readdirSync(curr);
      if (s.detect(curr, names)) return curr;
    } catch {}
    if (curr === limit || path.dirname(curr) === curr) break;
    curr = path.dirname(curr);
  }
  return null;
}

export function hasTailwindDep(dir: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return !!({ ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>)['tailwindcss'];
  } catch { return false; }
}

export function findTailwindRoot(filePath: string, workspacePath?: string): string {
  const limit = workspacePath ? path.resolve(workspacePath) : '';
  let cur = filePath ? path.dirname(path.resolve(filePath)) : (limit || process.cwd());
  while (true) {
    try {
      if (fs.readdirSync(cur).some((n) => /^tailwind\.config\.(?:c|m)?[jt]s$/.test(n)) || hasTailwindDep(cur)) return cur;
    } catch {}
    if (limit && cur.toLowerCase() === limit.toLowerCase()) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return limit || (filePath ? path.dirname(filePath) : process.cwd());
}

const twProbe = new BoundedMap<string, { v: boolean; t: number }>(500);
export function projectUsesTailwind(filePath: string, workspacePath?: string): boolean {
  const key = `${path.dirname(filePath || '')}|${workspacePath || ''}`;
  const hit = twProbe.get(key);
  if (hit && Date.now() - hit.t < 10_000) return hit.v;
  const v = projectUsesTailwindUncached(filePath, workspacePath);
  twProbe.set(key, { v, t: Date.now() });
  return v;
}

function projectUsesTailwindUncached(filePath: string, workspacePath?: string): boolean {
  const limit = workspacePath ? path.resolve(workspacePath) : '';
  let cur = filePath ? path.dirname(path.resolve(filePath)) : (limit || process.cwd());
  while (true) {
    try {
      if (fs.readdirSync(cur).some((n) => /^tailwind\.config\.(?:c|m)?[jt]s$/.test(n)) || hasTailwindDep(cur)) return true;
    } catch {}
    if (limit && cur.toLowerCase() === limit.toLowerCase()) return false;
    const parent = path.dirname(cur);
    if (parent === cur) return false;
    cur = parent;
  }
}

const JSONC_FILE = /(^|[\\/])(tsconfig[^\\/]*\.json|jsconfig[^\\/]*\.json|\.eslintrc(\.json)?|\.babelrc|settings\.json|launch\.json|tasks\.json|extensions\.json|devcontainer\.json|[^\\/]+\.jsonc)$/i;

export function languageIdForLang(language: string, filePath?: string): string {
  const extra = extraFor(language);
  if (extra?.languageId && filePath) return extra.languageId(filePath);
  if (filePath) {
    const ext = path.extname(filePath).toLowerCase();
    if (ext === '.tsx') return 'typescriptreact';
    if (ext === '.jsx') return 'javascriptreact';
    if (language.toLowerCase() === 'json' && JSONC_FILE.test(filePath)) return 'jsonc';
  }
  switch (language.toLowerCase()) {
    case 'typescript': return 'typescript';
    case 'typescriptreact': return 'typescriptreact';
    case 'javascript': return 'javascript';
    case 'javascriptreact': return 'javascriptreact';
    case 'python': return 'python';
    case 'java': return 'java';
    case 'rust': return 'rust';
    case 'go': return 'go';
    case 'html': return 'html';
    case 'css': return 'css';
    case 'scss': return 'scss';
    case 'less': return 'less';
    case 'json': return 'json';
    case 'c':
      if (filePath && /\.(hpp|hh|hxx|h)$/i.test(filePath)) return 'cpp';
      return 'c';
    case 'cpp': return 'cpp';
    case 'shell': return 'shellscript';     // LSP id differs from Monaco's
    default: return language;
  }
}
