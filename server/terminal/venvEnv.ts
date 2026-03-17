import * as fs from 'fs';
import * as path from 'path';
import { findProjectVenvPython, storedPythonFor } from '../lspBootstrap/lspBootstrap';

const IS_WIN = process.platform === 'win32';
const same = (a: string, b: string) => (IS_WIN ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));

/** Puts the project's virtualenv in front of PATH (the interpreter picked in the status bar wins over a discovered .venv). */
export function withProjectVenv<T extends Record<string, string | undefined>>(env: T, cwd?: string): T {
  if (!cwd) return env;
  let py: string | null | undefined;
  try { py = storedPythonFor(cwd) || findProjectVenvPython(cwd); } catch { return env; }
  if (!py) return env;
  const binDir = path.dirname(py);
  const root = path.dirname(binDir);
  if (!fs.existsSync(path.join(root, 'pyvenv.cfg'))) return env;      // a system python is not a venv: leave PATH alone
  const out: Record<string, string | undefined> = { ...env };
  const key = Object.keys(out).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';   // "Path" on Windows
  const parts = String(out[key] ?? '').split(path.delimiter).filter(Boolean);
  if (!parts.some((p) => same(p, binDir))) out[key] = [binDir, ...parts].join(path.delimiter);
  out.VIRTUAL_ENV = root;
  delete out.PYTHONHOME;
  return out as T;
}
