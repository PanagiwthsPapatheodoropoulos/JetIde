import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveOnPathAsync, detectPythonInterpreter } from '../lspBootstrap/lspBootstrap';
import { IS_WIN, PY_STORE, SKIP, STORE_DIR, exec, wsKey } from './common';

// ============================ Python interpreters ============================
export const readPyStore = (): Record<string, string> => {
  try { return JSON.parse(fs.readFileSync(PY_STORE, 'utf8')); } catch { return {}; }
};

export function saveSelectedPython(ws: string, interpreterPath: string): void {
  const store = readPyStore();
  if (interpreterPath) store[wsKey(ws)] = interpreterPath; else delete store[wsKey(ws)];
  fs.mkdirSync(STORE_DIR, { recursive: true });
  fs.writeFileSync(PY_STORE, JSON.stringify(store));
}

export function selectedPython(ws: string): string | undefined {
  if (!ws) return undefined;
  const v = readPyStore()[wsKey(ws)];
  return v && fs.existsSync(v) ? v : undefined;
}

export async function probePython(p: string, cwd: string): Promise<{ version: string; venv: boolean } | null> {
  const r = await exec(p, ['-c', "import sys;print('.'.join(map(str,sys.version_info[:3])));print(int(sys.prefix!=getattr(sys,'base_prefix',sys.prefix)))"], cwd, 8000);
  if (!r.ok) return null;
  const [version, venv] = r.out.trim().split(/\r?\n/);
  return { version, venv: venv === '1' };
}

export async function listPythons(ws: string) {
  const cands = new Map<string, { path: string; kind: string }>();
  const key = (p: string) => (IS_WIN ? path.resolve(p).toLowerCase() : path.resolve(p));
  const add = (p: string | null | undefined, kind: string) => {
    if (!p || !fs.existsSync(p) || (IS_WIN && /[\\/]WindowsApps[\\/]/i.test(p)) || cands.has(key(p))) return;
    cands.set(key(p), { path: p, kind });
  };
  const exe = (d: string) => (IS_WIN ? path.join(d, 'Scripts', 'python.exe') : path.join(d, 'bin', 'python'));
  const rootExe = (d: string) => (IS_WIN ? path.join(d, 'python.exe') : path.join(d, 'bin', 'python'));
  const home = os.homedir();

  const venvParents = [ws, ...(() => { try { return fs.readdirSync(ws, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP.has(e.name) && e.name !== '.git').map((e) => path.join(ws, e.name)); } catch { return []; } })()];
  for (const d of venvParents) if (fs.existsSync(path.join(d, 'pyvenv.cfg'))) add(exe(d), 'workspace venv');
  for (const root of [path.join(home, '.virtualenvs'), path.join(home, '.local', 'share', 'virtualenvs'), path.join(home, '.cache', 'pypoetry', 'virtualenvs'), path.join(home, 'AppData', 'Local', 'pypoetry', 'Cache', 'virtualenvs')]) {
    try { for (const e of fs.readdirSync(root)) if (fs.existsSync(path.join(root, e, 'pyvenv.cfg'))) add(exe(path.join(root, e)), 'virtualenv'); } catch {}
  }
  add(await detectPythonInterpreter(ws), 'detected');
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    let names: string[] = []; try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) if (/^python(\d+(\.\d+)*)?(\.exe)?$/i.test(n)) add(path.join(d, n), 'system');
  }
  if (IS_WIN) {
    const py = await resolveOnPathAsync('py');
    if (py) for (const m of (await exec(py, ['-0p'], ws, 8000)).out.matchAll(/([A-Za-z]:\\[^\r\n]*?python\.exe)/g)) add(m[1], 'py launcher');
    const la = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Python');
    if (la) try { for (const e of fs.readdirSync(la)) add(path.join(la, e, 'python.exe'), 'installed'); } catch {}
  }
  for (const root of [path.join(home, '.pyenv', 'versions'), path.join(home, '.pyenv', 'pyenv-win', 'versions')]) {
    try { for (const e of fs.readdirSync(root)) add(IS_WIN ? path.join(root, e, 'python.exe') : path.join(root, e, 'bin', 'python'), 'pyenv'); } catch {}
  }
  const conda = await resolveOnPathAsync('conda');
  if (conda) try { for (const e of JSON.parse((await exec(conda, ['env', 'list', '--json'], ws, 15_000)).out).envs || []) add(rootExe(e), 'conda'); } catch {}

  const selected = selectedPython(ws) || null;
  if (selected) add(selected, 'selected');
  const list = [...cands.values()].slice(0, 40);
  const probed: Array<{ path: string; kind: string; version: string; venv: boolean } | null> = new Array(list.length).fill(null);
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {      // 4 probes at a time, not 40 processes at once
    while (next < list.length) {
      const i = next++;
      const p = await probePython(list[i].path, ws);
      probed[i] = p ? { path: list[i].path, kind: list[i].kind, ...p } : null;
    }
  }));
  const rank = (i: { path: string; kind: string }) => (i.path === selected ? 0 : i.kind === 'workspace venv' ? 1 : 2);
  const verNum = (v: string) => v.split('.').reduce((a, n) => a * 1000 + (parseInt(n, 10) || 0), 0);
  const interpreters = probed.filter(Boolean).sort((a: any, b: any) => rank(a) - rank(b) || verNum(b.version) - verNum(a.version));
  return { interpreters, selected };
}
