// Single source of truth lives in ./excludes. This file only keeps the names other modules already import.
import { ALWAYS_HIDDEN, HEAVY_DIRS } from './excludes';

export const HIDDEN_IN_TREE = ALWAYS_HIDDEN;
export const LAZY_IN_TREE = new Set(['target', 'build', 'dist', 'out', 'bin', 'obj', '.venv', 'venv', '.gradle', '.idea']);
export const SCAN_SKIP = HEAVY_DIRS;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Matches a relative path that passes through any skipped directory. */
export const SKIP_PATH_RE = new RegExp(`(^|[\\\\/])(${[...SCAN_SKIP].map(escapeRe).join('|')})([\\\\/]|$)`);
