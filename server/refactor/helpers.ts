import * as fs from 'fs';
import * as path from 'path';
import { listFilesAsync } from '../languageEngine/languageDefinitionEngine';
import { readTextFile } from '../fs/fileIO';

export interface MoveOptions { imports: boolean; packages: boolean }
export interface PlannedEdit { text: string; encoding: string; bom: boolean }
/** keyed by the path BEFORE the move */
export type MovePlan = Map<string, PlannedEdit>;

const IC = process.platform === 'win32';
export const k = (p: string) => { const r = path.resolve(p); return IC ? r.toLowerCase() : r; };
export const isInside = (parent: string, child: string): boolean => {
  const a = k(parent), b = k(child);
  return b === a || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
};
export const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const posix = (p: string) => p.split(path.sep).join('/');
export const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

/** old absolute path -> new absolute path (identity for everything outside the moved file / folder) */
export function makeMapper(src: string, dest: string) {
  const s = path.resolve(src), d = path.resolve(dest);
  return (p: string): string => {
    const r = path.resolve(p);
    if (k(r) === k(s)) return d;
    return isInside(s, r) ? path.join(d, path.relative(s, r)) : r;
  };
}

export async function readSmall(f: string) {
  try { if (fs.statSync(f).size > 1_500_000) return null; } catch { return null; }
  return readTextFile(f);
}

export async function getWorkspaceFiles(ws: string): Promise<string[]> {
  const fromEngine = await listFilesAsync(ws).catch(() => []);
  if (fromEngine && fromEngine.length > 0) return fromEngine.map((f) => path.resolve(f));
  const results: string[] = [];
  async function walk(dir: string, depth = 0) {
    if (depth > 10) return;
    let entries: fs.Dirent[] = [];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === 'dist' || e.name === 'dist-server') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full, depth + 1);
      else if (e.isFile()) results.push(path.resolve(full));
    }
  }
  await walk(ws);
  return results;
}
