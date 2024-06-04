import * as path from 'path';

/** Hidden from the project tree entirely. */
export const ALWAYS_HIDDEN = new Set(['node_modules', '.git', '.jetide', '.cache', 'dist-electron', '__pycache__', '.pytest_cache', '.DS_Store']);

/** Never scanned by search / symbol index / language-server warm-up / watcher. */
export const HEAVY_DIRS = new Set([
  'node_modules', 'dist', 'dist-electron', 'target', 'build', 'bin', 'obj', 'out', 'coverage', '__pycache__', 'venv', 'env', 'site-packages', 'vendor',
  '.git', '.svn', '.hg', '.jetide', '.idea', '.gradle', '.venv', '.cache', '.next', '.nuxt', '.turbo', '.parcel-cache', '.angular',
  '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.m2',
]);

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
export const isExcludedDir = (name: string): boolean => HEAVY_DIRS.has(name) || isUserExcluded(name);
/** Only the patterns from Settings (the git file list already honours .gitignore, so HEAVY_DIRS must not apply there). */
export function isUserExcludedPath(rel: string): boolean {
  if (!rawPatterns.length) return false;
  const n = rel.replace(/\\/g, '/');
  return n.split('/').some(isUserExcluded) || pathRes.some((re) => re.test(n));
}
export const isBinaryExt = (ext: string): boolean => BINARY_EXT.has(ext.toLowerCase());
export function isExcludedPath(rel: string): boolean {
  const n = rel.replace(/\\/g, '/');
  return n.split('/').some(isExcludedDir) || pathRes.some((re) => re.test(n));
}
export const baseName = (p: string) => path.basename(p);
