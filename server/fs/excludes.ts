import * as fs from 'fs';
import * as path from 'path';

/** Hidden from the project tree entirely (matches IntelliJ default ignored files & folders). */
export const ALWAYS_HIDDEN = new Set([
  'node_modules', '.git', '.jetide', '.cache', 'dist-electron', '__pycache__', '.pytest_cache', '.DS_Store',
  '.classpath', '.project', '.settings', '.factorypath',
]);

/** Never useful to scan, whatever the project looks like. */
const ALWAYS_HEAVY = new Set([
  'node_modules', 'dist', 'dist-electron', 'coverage', '__pycache__', 'site-packages',
  '.git', '.svn', '.hg', '.jetide', '.idea', '.gradle', '.venv', '.cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '.angular',
  '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.m2', '.settings',
]);

const dirNames = new Map<string, { t: number; names: string[] }>();
function namesOf(dir: string): string[] {
  const hit = dirNames.get(dir);
  if (hit && Date.now() - hit.t < 5000) return hit.names;
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch {}
  if (dirNames.size > 500) dirNames.clear();
  dirNames.set(dir, { t: Date.now(), names });
  return names;
}
const sibling = (dir: string, re: RegExp) => namesOf(dir).some((n) => re.test(n));
const venvAt = (self: string) => fs.existsSync(path.join(self, 'pyvenv.cfg'));

/** Names that are build OUTPUT in one ecosystem and ordinary source in another. A Map: `AMBIGUOUS['constructor']` must stay undefined. */
const AMBIGUOUS = new Map<string, (parent: string, self: string) => boolean>([
  ['bin', (p) => sibling(p, /^(.+\.(cs|fs|vb)proj|.+\.sln|pom\.xml|build\.gradle(\.kts)?)$/i)],
  ['obj', (p) => sibling(p, /^(.+\.(cs|fs|vb)proj|.+\.sln)$/i)],
  ['build', (p) => sibling(p, /^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|CMakeLists\.txt|package\.json|Cargo\.toml|setup\.py|pyproject\.toml|meson\.build)$/i)],
  ['out', (p) => sibling(p, /^(tsconfig[^/]*\.json|pom\.xml|build\.gradle(\.kts)?|CMakeLists\.txt|package\.json|.+\.iml|\.idea)$/i)],
  ['target', (p) => sibling(p, /^(pom\.xml|Cargo\.toml|build\.sbt)$/i)],
  ['env', (_p, self) => venvAt(self)],
  ['venv', (_p, self) => venvAt(self)],
  ['vendor', (p) => sibling(p, /^(composer\.json|Gemfile)$/)],     // Go vendor/ stays searchable; add it to "Excluded folders" if you do not want it
]);

/** Union kept for the callers that only know a name (lazy tree expansion). */
export const HEAVY_DIRS = new Set<string>([...ALWAYS_HEAVY, ...AMBIGUOUS.keys()]);

export const BINARY_EXT = new Set(['.bin', '.exe', '.dll', '.so', '.dylib', '.class', '.jar', '.war', '.ear', '.zip', '.tar', '.gz', '.7z', '.rar', '.iso',
  '.png', '.jpg', '.jpeg', '.gif', '.ico', '.webp', '.bmp', '.tiff', '.mp3', '.wav', '.ogg', '.mp4', '.avi', '.mov', '.mkv', '.pdf',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.woff', '.woff2', '.ttf', '.eot', '.otf', '.pyc', '.pyd', '.pyo', '.wasm', '.dat', '.db', '.sqlite']);

let rawPatterns: string[] = [];
let nameRes: RegExp[] = [];
let pathRes: RegExp[] = [];
const toRe = (g: string) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]') + '$', 'i');

/** Settings > "Excluded folders": "dist, *.generated, src/legacy". */
export function setUserExcludes(list: string[]): void {
  rawPatterns = list.map((s) => s.trim()).filter(Boolean).slice(0, 50);
  nameRes = rawPatterns.filter((g) => !g.includes('/')).map(toRe);
  pathRes = rawPatterns.filter((g) => g.includes('/')).map((g) => toRe(g.replace(/^\/+|\/+$/g, '')));
}
export const userExcludeNames = (): string[] => rawPatterns;
export const isUserExcluded = (name: string): boolean => nameRes.some((re) => re.test(name));

/** Pass `parent` (the folder that CONTAINS `name`) to get the context-aware answer; without it the old, conservative answer is returned. */
export function isExcludedDir(name: string, parent?: string): boolean {
  if (ALWAYS_HEAVY.has(name) || isUserExcluded(name)) return true;
  const probe = AMBIGUOUS.get(name);
  if (!probe) return false;
  return parent === undefined ? true : probe(parent, path.join(parent, name));
}

/** Only the patterns from Settings (the git file list already honours .gitignore, so HEAVY_DIRS must not apply there). */
export function isUserExcludedPath(rel: string): boolean {
  if (!rawPatterns.length) return false;
  const n = rel.replace(/\\/g, '/');
  return n.split('/').some(isUserExcluded) || pathRes.some((re) => re.test(n));
}
export const isBinaryExt = (ext: string): boolean => BINARY_EXT.has(ext.toLowerCase());

export function isExcludedPath(rel: string, root?: string): boolean {
  const n = rel.replace(/\\/g, '/');
  let cur = root;
  for (const part of n.split('/')) {
    if (isExcludedDir(part, cur) || ALWAYS_HIDDEN.has(part)) return true;
    if (cur) cur = path.join(cur, part);
  }
  return pathRes.some((re) => re.test(n));
}
export const baseName = (p: string) => path.basename(p);
