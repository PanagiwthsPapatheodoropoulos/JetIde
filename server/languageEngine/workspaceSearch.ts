import { execFile, spawn } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as path from 'path';
import { SCAN_SKIP } from '../fs/ignore';
import { ALWAYS_HIDDEN, isBinaryExt, isExcludedDir, userExcludeNames, isUserExcludedPath } from '../fs/excludes';
import { regexIsSafe } from '../security/safeRegex';
import { BoundedMap } from '../platform/boundedMap';
import { structureEpoch } from '../fs/fsEpoch';

const FILE_BUDGET_MS = 400;     // per file, JS fallback only
const MAX_LINE = 10_000;        // a bounded line bounds the backtracking too
const GREP_SKIP_DIRS = SCAN_SKIP;

const listFilesCache = new BoundedMap<string, { t: number; epoch: number; files: string[] }>(20);

/** Cached until a file is created / deleted / renamed / a git operation ran (safety expiry: 30s). Saves don't invalidate it. */
export async function listFilesAsync(root: string): Promise<string[]> {
  const hit = listFilesCache.get(root);
  if (hit && hit.epoch === structureEpoch() && Date.now() - hit.t < 30_000) return hit.files;
  const epoch = structureEpoch();
  const files = await listFilesUncached(root);
  listFilesCache.set(root, { t: Date.now(), epoch, files });
  return files;
}

function gitList(root: string, args: string[]): Promise<string[] | null> {
  return new Promise((resolve) =>
    execFile(process.env.JETIDE_GIT_PATH || 'git', ['-c', 'core.quotePath=false', 'ls-files', '-z', ...args],
      { cwd: root, maxBuffer: 256 * 1024 * 1024, windowsHide: true, timeout: 20000 },
      (err, so) => resolve(err ? null : String(so).split('\0').filter(Boolean))));
}

/** Git repo: ask git (honours .gitignore, nested ignores, global excludes). Otherwise walk the tree. */
async function listFilesUncached(root: string): Promise<string[]> {
  const [tracked, deleted] = await Promise.all([
    gitList(root, ['--cached', '--others', '--exclude-standard']),
    gitList(root, ['--deleted']),
  ]);
  if (tracked) {
    const gone = new Set(deleted ?? []);
    const out: string[] = [];
    for (const rel of tracked) {
      if (gone.has(rel) || isBinaryExt(path.extname(rel)) || /(^|\/)\.jetide\//.test(rel) || isUserExcludedPath(rel) || rel.split(/[\\/]/).some((part) => ALWAYS_HIDDEN.has(part))) continue;
      out.push(path.join(root, rel));
    }
    return out;
  }
  return walkFiles(root);
}

async function walkFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const stack = [root];
  let n = 0;
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!isExcludedDir(e.name, dir) && !ALWAYS_HIDDEN.has(e.name)) stack.push(path.join(dir, e.name));
      } else if (e.isFile() && !isBinaryExt(path.extname(e.name)) && !ALWAYS_HIDDEN.has(e.name)) {
        out.push(path.join(dir, e.name));
      }
    }
    if ((++n & 63) === 0) await new Promise((r) => setImmediate(r));   // let LSP / terminal traffic through
  }
  return out;
}

let RG: string | null = null;
try {
  RG = (createRequire(import.meta.url)('@vscode/ripgrep') as { rgPath: string }).rgPath;
  RG = RG.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');       // a binary cannot be executed from inside an asar
  if (!fs.existsSync(RG)) RG = null;
} catch { RG = null; }

type GrepHit = { filePath: string; relPath: string; line: number; column: number; lineContent: string };

/** Multi-threaded ripgrep search. Resolves null when rg cannot handle the request, so the JS engine takes over. */
function rgSearch(root: string, query: string, caseSensitive: boolean, isRegex: boolean, fileMask: string | undefined, limit: number, shouldCancel: () => boolean): Promise<GrepHit[] | null> {
  return new Promise((resolve) => {
    const args = ['--json', '--hidden', '--max-filesize', '2M', ...[...GREP_SKIP_DIRS, ...ALWAYS_HIDDEN, ...userExcludeNames()].flatMap((d) => ['-g', `!${d}`]), caseSensitive ? '-s' : '-i'];
    if (!isRegex) args.push('-F');
    for (const m of (fileMask || '').split(',').map((s) => s.trim()).filter(Boolean)) args.push('-g', /[*?]/.test(m) ? m : `*${m}`);
    args.push('-e', query, '--', '.');

    let proc: ReturnType<typeof spawn>;
    try { proc = spawn(RG!, args, { cwd: root, windowsHide: true }); } catch { resolve(null); return; }
    const out: GrepHit[] = [];
    let buf = '';
    let done = false;
    const tick = setInterval(() => { if (shouldCancel()) finish(); }, 50);
    const finish = (value: GrepHit[] | null = out) => {
      if (done) return;
      done = true;
      clearInterval(tick);
      try { proc.kill(); } catch {}
      resolve(value);
    };

    proc.stdout!.setEncoding('utf8');
    proc.stdout!.on('data', (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.startsWith('{"type":"match"')) continue;
        try {
          const d = JSON.parse(line).data;
          const rel = String(d.path?.text ?? '').replace(/^\.[\\/]/, '');
          out.push({
            filePath: path.join(root, rel),
            relPath: rel.replace(/\\/g, '/'),
            line: d.line_number,
            column: Buffer.from(String(d.lines?.text ?? ''), 'utf8').subarray(0, d.submatches?.[0]?.start ?? 0).toString('utf8').length + 1,
            lineContent: String(d.lines?.text ?? '').replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, ' ').trim().slice(0, 400),
          });
        } catch {}
        if (out.length >= limit) { finish(); return; }
      }
    });
    proc.on('error', () => finish(null));
    proc.on('close', (code) => { if (code === 2 && !out.length) finish(null); else finish(); });   // 2 = pattern rg cannot parse
  });
}

export async function searchWorkspaceFiles(
  workspacePath: string,
  query: string,
  caseSensitive = false,
  isRegex = false,
  fileMask?: string,
  limit = 250,
  shouldCancel: () => boolean = () => false
): Promise<Array<{ filePath: string; relPath: string; line: number; column: number; lineContent: string }>> {
  const results: Array<{ filePath: string; relPath: string; line: number; column: number; lineContent: string }> = [];
  if (!query || !workspacePath || !fs.existsSync(workspacePath)) return results;

  if (RG) {
    const fast = await rgSearch(workspacePath, query, caseSensitive, isRegex, fileMask, limit, shouldCancel);
    if (fast) return fast;
  }
  if (isRegex && !regexIsSafe(query)) return results;     // JS engine only: nested quantifiers can backtrack for minutes

  let matcher: RegExp;
  try {
    const flags = caseSensitive ? 'gm' : 'gim';
    matcher = isRegex ? new RegExp(query, flags) : new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
  } catch { return results; }

  const masks = (fileMask || '').split(',').map((m) => m.trim().toLowerCase()).filter(Boolean).map((m) =>
    /[*?]/.test(m)
      ? new RegExp('^' + m.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$')
      : new RegExp(m.replace(/[.+^${}()|[\]\\*?]/g, '\\$&') + '$')
  );

  let scanned = 0;
  for (const filePath of await listFilesAsync(workspacePath)) {
    if (shouldCancel()) return results;
    if (masks.length && !masks.some((re) => re.test(path.basename(filePath).toLowerCase()))) continue;
    let content: string;
    try {
      const st = await fs.promises.stat(filePath);
      if (st.size > 2 * 1024 * 1024) continue;
      content = await fs.promises.readFile(filePath, 'utf-8');
    } catch { continue; }
    if (content.includes('\0')) continue;
    if ((++scanned & 31) === 0) await new Promise((r) => setImmediate(r));

    // literal search: cheap substring pre-check; regex search: no whole-file exec() (one bad exec would freeze the backend)
    if (!isRegex && !(caseSensitive ? content.includes(query) : content.toLowerCase().includes(query.toLowerCase()))) continue;
    const lines = content.split('\n');
    const relPath = path.relative(workspacePath, filePath).replace(/\\/g, '/');
    const t0 = Date.now();
    for (let i = 0; i < lines.length; i++) {
      if ((i & 15) === 0 && (shouldCancel() || Date.now() - t0 > FILE_BUDGET_MS)) break;
      matcher.lastIndex = 0;
      const m = matcher.exec(lines[i].length > MAX_LINE ? lines[i].slice(0, MAX_LINE) : lines[i]);
      if (!m) continue;
      results.push({
        filePath, relPath, line: i + 1, column: m.index + 1,
        lineContent: lines[i].replace(/[\x00-\x09\x0B-\x1F\x7F-\x9F]/g, ' ').trim().slice(0, 400),
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}
