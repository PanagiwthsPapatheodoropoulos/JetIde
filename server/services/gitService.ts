import { execFile, spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  userSettings,
  opStore,
  activeGitOps,
  getBackendPort,
  broadcastDiag,
} from '../core/state';
import { parseCommandLine } from '../core/fsHelpers';
import { killProcessTree } from '../platform/platform';
import { askpassFiles, ASKPASS_SECRET } from '../security/gitAuth';
import { refreshDiskDocs } from '../lsp/lspManager';
import { BoundedMap } from '../platform/boundedMap';

const SAFE_REF = /^(?!-)[\w.\/@^~{}+-]+$/;
export function assertRef(ref: unknown): string {
  if (typeof ref !== 'string' || !SAFE_REF.test(ref)) throw new Error(`Invalid git ref: ${String(ref)}`);
  return ref;
}

const SAFE_REMOTE = /^[A-Za-z0-9_][\w.-]*$/;
export function assertRemote(n: unknown): string {
  if (typeof n !== 'string' || !SAFE_REMOTE.test(n)) throw new Error(`Invalid remote name: ${String(n)}`);
  return n;
}
export function assertRepoUrl(u: unknown): string {
  if (typeof u !== 'string' || u.startsWith('-') || !/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(u)) throw new Error('Unsupported repository URL');
  if (/^https?:\/\/[^/@\s]*:[^/@\s]*@/i.test(u)) throw new Error('Do not put a password or token in the URL: git will ask for it (askpass dialog)');
  return u;
}

/** These git routes work without a repository (they are called by the askpass helper / the prompt dialog). */
export const GIT_NO_REPO = new Set(['/api/git/clone', '/api/git/askpass', '/api/git/prompt-answer', '/api/git/cancel']);

// GIT_EDITOR=true accepts the default message instead of opening an editor nobody can see
const gitBaseEnv = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_MESSAGES: 'C', GIT_EDITOR: 'true', GIT_MERGE_AUTOEDIT: 'no' });

export interface GitResult { ok: boolean; out: string; err: string; code: number }

/** Like runGitResult, but feeds `input` to stdin (git apply, ...). */
export function runGitWithInput(args: string[], cwd: string, input: string, timeoutMs = 60_000): Promise<GitResult> {
  return new Promise((resolve) => {
    const child = execFile(
      userSettings.gitPath || 'git',
      ['-c', 'core.quotePath=false', ...args],
      { cwd, maxBuffer: 64 * 1024 * 1024, env: gitBaseEnv(), timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        if (!err) refreshDiskDocs();
        resolve({ ok: !err, out: String(stdout), err: String(stderr), code: err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0 });
      }
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

const NETWORK_CMDS = new Set(['pull', 'push', 'fetch', 'clone', 'ls-remote']);
const PROGRESS_LINE = /^(?:remote:\s*)?([A-Za-z][A-Za-z ]*?):\s+(\d{1,3})%/;
const MAX_ERR = 256 * 1024;

const GIT_HINTS: Array<[RegExp, string]> = [
  [/Authentication failed|could not read (Username|Password)|Invalid username or password|HTTP Basic: Access denied|Support for password authentication was removed/i, 'Check your credentials. Hosts like GitHub need a personal access token instead of your account password.'],
  [/Permission denied \(publickey/i, 'The SSH key was not accepted. Add your public key to the host, or switch the remote to HTTPS (Git > Manage Remotes).'],
  [/Host key verification failed/i, 'Trust the host once from a terminal (ssh -T git@<host>), then retry.'],
  [/non-fast-forward|Updates were rejected because|failed to push some refs|fetch first/i, 'The remote has newer commits. Pull first (Ctrl+T), or use Force push only if you really intend to overwrite them.'],
  [/refusing to merge unrelated histories/i, 'The two branches share no history. Merge with --allow-unrelated-histories from a terminal if that is intended.'],
  [/would be overwritten by (merge|checkout)|Please commit your changes or stash them/i, 'Commit, stash or roll back your local changes first.'],
  [/CONFLICT|Automatic merge failed|fix conflicts/i, 'Resolve the conflicts in the Commit window, then commit.'],
  [/index\.lock/i, 'Another git process is running or crashed. If none is running, delete .git/index.lock.'],
  [/Could not resolve host|unable to access|Failed to connect|Connection timed out|Connection refused|Network is unreachable/i, 'Network problem: check your connection or proxy settings.'],
  [/no upstream branch|has no upstream/i, 'This branch has no remote branch yet. Use Push and choose the target branch once.'],
  [/Please tell me who you are|unable to auto-detect email address|empty ident name/i, 'Set your identity: git config --global user.name "Your Name" and user.email "you@example.com".'],
  [/hook (declined|failed)|pre-(commit|push) hook/i, 'A git hook rejected this. Fix what it reports, or untick "Run Git hooks" in the Push dialog.'],
  [/not a git repository/i, 'This folder is not a git repository (use "Enable VCS" in the toolbar).'],
  [/detached HEAD/i, 'You are on a detached HEAD: create a branch before committing, or the commits can get lost.'],
];
function gitHint(text: string): string | undefined {
  for (const [re, hint] of GIT_HINTS) if (re.test(text)) return hint;
  return undefined;
}
const withHint = (err: string): string => {
  const h = gitHint(err);
  return h ? `${err.trimEnd()}\nHint: ${h}\n` : err;
};

/** Network commands may ask for credentials: git/ssh call the askpass helper, which asks the open IDE window. Background fetches never prompt. */
function gitEnvFor(op: string, interactive: boolean): NodeJS.ProcessEnv {
  const base = gitBaseEnv();
  if (!interactive) return base;
  try {
    const f = askpassFiles();
    return {
      ...base,
      GIT_ASKPASS: f.sh, SSH_ASKPASS: f.sh, SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || ':0',
      JETIDE_ASKPASS_NODE: f.node, JETIDE_ASKPASS_MAIN: f.main, JETIDE_ASKPASS_SECRET: ASKPASS_SECRET,
      JETIDE_ASKPASS_PORT: String(getBackendPort() || Number(process.env.JETIDE_PORT) || 5174), JETIDE_OP: op,
    };
  } catch { return base; }
}

const GIT_HARDEN = ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never'];

/** pull / push / fetch / clone: streams stderr so `--progress` output becomes live progress; cancellable by operation id. */
function runGitStreaming(args: string[], cwd: string, opts: { timeoutMs?: number; background?: boolean }): Promise<GitResult> {
  return new Promise((resolve) => {
    const op = opStore.getStore()?.op || '';
    const full = args[0] !== 'ls-remote' && !args.includes('--progress') ? [args[0], '--progress', ...args.slice(1)] : args;
    let child: ChildProcess;
    try {
      child = spawn(userSettings.gitPath || 'git', [...GIT_HARDEN, ...full], {
        cwd,
        env: gitEnvFor(op, !opts.background),
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e: any) { resolve({ ok: false, out: '', err: withHint(String(e.message)), code: 1 }); return; }
    const entry = { child, cancelled: false };
    if (op) activeGitOps.set(op, entry);
    let out = '', err = '', tail = '', timedOut = false, lastSent = 0, done = false;
    const clip = (s: string) => (s.length > MAX_ERR ? s.slice(-MAX_ERR) : s);
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => { out = clip(out + d); });
    const onLine = (line: string) => {
      const m = PROGRESS_LINE.exec(line.trim());
      if (m) {
        const now = Date.now();
        if (op && now - lastSent > 150) { lastSent = now; broadcastDiag({ type: 'git-progress', op, label: m[1].trim(), percent: Number(m[2]) }); }
        return;                                           // progress is not an error message
      }
      if (line.trim()) err = clip(err + line + '\n');
    };
    child.stderr?.on('data', (d: string) => {
      tail += d;
      const parts = tail.split(/[\r\n]+/);
      tail = parts.pop() || '';
      parts.forEach(onLine);
    });
    const timer = setTimeout(() => { timedOut = true; killProcessTree(child.pid); }, opts.timeoutMs ?? 10 * 60_000);
    const finish = (code: number | null, spawnErr?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (tail) onLine(tail);
      if (op) activeGitOps.delete(op);
      if (spawnErr) err += spawnErr.message + '\n';
      if (entry.cancelled) err += 'Cancelled by user\n';
      else if (timedOut) err += 'git timed out\n';
      const ok = code === 0 && !spawnErr && !entry.cancelled && !timedOut;
      if (ok) refreshDiskDocs();
      resolve({ ok, out, err: ok ? err : withHint(err), code: code ?? 1 });
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  });
}

export function runGitResult(args: string[], cwd: string, opts: { timeoutMs?: number; background?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<GitResult> {
  const cleanArgs = args.filter((a) => a !== undefined && a !== null && a !== '');
  if (NETWORK_CMDS.has(cleanArgs[0] || '')) {
    return runGitStreaming(cleanArgs, cwd, { ...opts, timeoutMs: Math.max(opts.timeoutMs ?? 0, 10 * 60_000) });
  }
  return new Promise((resolve) => {
    execFile(
      userSettings.gitPath || 'git',
      [...GIT_HARDEN, ...cleanArgs],
      { cwd, maxBuffer: 64 * 1024 * 1024, env: { ...gitBaseEnv(), ...opts.env }, timeout: opts.timeoutMs ?? 30_000, windowsHide: true },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0;
        if (/^(pull|checkout|merge|reset|rebase|stash|cherry-pick|revert)$/.test(cleanArgs[0] || '')) refreshDiskDocs();   // a CONFLICTED merge / rebase also rewrites files
        resolve({ ok: !err, out: String(stdout), err: err ? withHint(String(stderr)) : String(stderr), code });
      }
    );
  });
}

/** Runs a non-network git command and returns raw stdout bytes (used for binary blobs like PDFs/images). */
export function runGitBuffer(args: string[], cwd: string, timeoutMs = 30_000): Promise<{ ok: boolean; buf: Buffer; err: string }> {
  const cleanArgs = args.filter((a) => a !== undefined && a !== null && a !== '');
  return new Promise((resolve) => {
    execFile(
      userSettings.gitPath || 'git',
      [...GIT_HARDEN, ...cleanArgs],
      { cwd, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer', env: gitBaseEnv(), timeout: timeoutMs, windowsHide: true },
      (err, stdout, stderr) => {
        const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '');
        resolve({ ok: !err, buf, err: stderr ? Buffer.from(stderr).toString('utf8') : '' });
      }
    );
  });
}

/** Runs git commands with a list of file paths. Uses --pathspec-from-file to avoid Windows cmdline length limits (32k chars). */
export async function runGitWithPathspec(
  baseArgs: string[],
  files: string[],
  gitDir: string,
  opts: { timeoutMs?: number; background?: boolean; env?: NodeJS.ProcessEnv } = {}
): Promise<GitResult> {
  const list = (files || []).filter(Boolean);
  if (list.length === 0) return runGitResult(baseArgs, gitDir, opts);
  const totalLength = list.reduce((acc, f) => acc + f.length + 1, 0);
  if (list.length <= 25 && totalLength < 2000) {
    return runGitResult([...baseArgs, '--', ...list], gitDir, opts);
  }
  const tmpDir = path.join(os.homedir(), '.jetide', 'tmp', 'git');
  try { await fs.promises.mkdir(tmpDir, { recursive: true, mode: 0o700 }); } catch {}
  const tmpFile = path.join(tmpDir, `pathspec-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
  try {
    await fs.promises.writeFile(tmpFile, list.join('\0'), 'utf8');
    return await runGitResult([...baseArgs, `--pathspec-from-file=${tmpFile}`, '--pathspec-file-nul'], gitDir, opts);
  } finally {
    try { await fs.promises.unlink(tmpFile); } catch {}
  }
}

/** Legacy string API kept for the read-only callers. */
export function runGit(args: string[], cwd: string): Promise<string> {
  return runGitResult(args, cwd).then((r) => (r.ok ? r.out : r.err || r.out));
}

// Safe wrapper that parses command string into argument vector
export function execGit(cmd: string, cwd: string): Promise<string> {
  return runGit(parseCommandLine(cmd.trim()), cwd);
}

export interface GitBlameLine {
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  authorMail: string;
  authorTime: number;
  relativeTime: string;
  dateStr: string;
  summary: string;
}

export const blameCache = new BoundedMap<string, { mtimeMs: number; head: string; lines: GitBlameLine[]; content: string }>(200);
export const userNameCache = new BoundedMap<string, string>(50);

function formatRelativeTime(epochSeconds: number): string {
  if (!epochSeconds) return '';
  const now = Math.floor(Date.now() / 1000);
  const diffSec = Math.max(0, now - epochSeconds);
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return 'yesterday';
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMonth = Math.floor(diffDay / 30);
  if (diffMonth < 12) return `${diffMonth}mo ago`;
  const diffYear = Math.floor(diffDay / 365);
  return `${diffYear}y ago`;
}

export function parseGitBlamePorcelain(raw: string): GitBlameLine[] {
  const lines: GitBlameLine[] = [];
  const rawLines = raw.split(/\r?\n/);
  let i = 0;
  const commitMeta = new Map<string, { author: string; authorMail: string; authorTime: number; summary: string }>();

  while (i < rawLines.length) {
    const headerLine = rawLines[i];
    if (!headerLine.trim()) {
      i++;
      continue;
    }

    const headerMatch = headerLine.match(/^([0-9a-fA-F]{40,64})\s+(\d+)\s+(\d+)/);
    if (!headerMatch) {
      i++;
      continue;
    }

    const hash = headerMatch[1];
    const finalLine = parseInt(headerMatch[3], 10);
    let author = 'Unknown';
    let authorMail = '';
    let authorTime = 0;
    let summary = '';

    i++;
    while (i < rawLines.length && !rawLines[i].startsWith('\t')) {
      const line = rawLines[i];
      if (line.startsWith('author ')) {
        author = line.substring(7).trim();
      } else if (line.startsWith('author-mail ')) {
        authorMail = line.substring(12).replace(/[<>]/g, '').trim();
      } else if (line.startsWith('author-time ')) {
        authorTime = parseInt(line.substring(12).trim(), 10) || 0;
      } else if (line.startsWith('summary ')) {
        summary = line.substring(8).trim();
      }
      i++;
    }

    if (i < rawLines.length && rawLines[i].startsWith('\t')) {
      i++;
    }

    if (/^0+$/.test(hash)) {
      author = 'Uncommitted changes';
      summary = 'Not committed';
      authorTime = 0;
    } else if (author === 'Unknown' && commitMeta.has(hash)) {
      const cached = commitMeta.get(hash)!;
      author = cached.author;
      authorMail = cached.authorMail;
      authorTime = cached.authorTime;
      summary = cached.summary;
    } else {
      commitMeta.set(hash, { author, authorMail, authorTime, summary });
    }

    lines.push({
      line: finalLine,
      hash,
      shortHash: hash.substring(0, 7),
      author,
      authorMail,
      authorTime,
      relativeTime: formatRelativeTime(authorTime),
      dateStr: authorTime ? new Date(authorTime * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '',
      summary,
    });
  }

  return lines;
}

function readGitRemotesFromConfig(gitDir: string): Array<{ name: string; url: string; fetchUrl: string; pushUrl: string }> {
  try {
    let dotGit = path.join(gitDir, '.git');
    if (fs.existsSync(dotGit)) {
      const st = fs.statSync(dotGit);
      if (st.isFile()) {
        const txt = fs.readFileSync(dotGit, 'utf8').trim();
        const m = txt.match(/^gitdir:\s*(.+)$/i);
        if (m) dotGit = path.resolve(gitDir, m[1].trim());
      }
    }
    const configPath = path.join(dotGit, 'config');
    if (!fs.existsSync(configPath)) return [];
    const text = fs.readFileSync(configPath, 'utf8');
    const remotesMap = new Map<string, { name: string; url: string; fetchUrl: string; pushUrl: string }>();
    const lines = text.split(/\r?\n/);
    let curRemote = '';
    for (const line of lines) {
      const header = line.match(/^\s*\[remote\s+"([^"]+)"\]\s*$/);
      if (header) {
        curRemote = header[1];
        if (!remotesMap.has(curRemote)) {
          remotesMap.set(curRemote, { name: curRemote, url: '', fetchUrl: '', pushUrl: '' });
        }
        continue;
      }
      if (line.match(/^\s*\[/)) {
        curRemote = '';
        continue;
      }
      if (curRemote) {
        const u = line.match(/^\s*url\s*=\s*(.+?)\s*$/);
        if (u) {
          const entry = remotesMap.get(curRemote)!;
          entry.url = u[1];
          if (!entry.fetchUrl) entry.fetchUrl = u[1];
          if (!entry.pushUrl) entry.pushUrl = u[1];
          continue;
        }
        const push = line.match(/^\s*pushurl\s*=\s*(.+?)\s*$/);
        if (push) {
          const entry = remotesMap.get(curRemote)!;
          entry.pushUrl = push[1];
        }
      }
    }
    return [...remotesMap.values()];
  } catch {
    return [];
  }
}

export function parseGitStatus(statusOutput: string, _branchesOutput: string, gitDir: string) {
  type St = 'untracked' | 'modified' | 'added' | 'deleted' | 'ignored' | 'conflicted';
  let branch = 'main';
  let ahead = 0, behind = 0, upstream = '';
  const staged = new Set<string>();
  const unstaged = new Set<string>();
  const changes = new Set<string>();
  const conflicted = new Set<string>();
  const unversioned = new Set<string>();
  const renames: Record<string, string> = {};
  const fileStatuses: Record<string, St> = {};
  const isInternal = (p: string) => { const n = p.replace(/\\/g, '/'); return n === '.jetide/libraries' || n.startsWith('.jetide/libraries/'); };

  const mark = (rawPath: string, status: St) => {
    const normRel = rawPath.replace(/\\/g, '/');
    const absPath = path.resolve(gitDir, rawPath);
    const normAbs = absPath.replace(/\\/g, '/');
    const winAbs = absPath.replace(/\//g, '\\');
    fileStatuses[normRel] = status;
    fileStatuses[normAbs] = status;
    fileStatuses[winAbs] = status;
    if (status === 'ignored' || normRel.endsWith('/')) {     // folders are listed as one entry: children inherit it
      fileStatuses[normRel.replace(/\/$/, '')] = status;
      fileStatuses[normAbs.replace(/\/$/, '')] = status;
      fileStatuses[winAbs.replace(/\\$/, '')] = status;
    }
  };

  const tokens = statusOutput.split('\0');          // -z: NUL separated, never quoted; renames are "XY new\0old\0"
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry) continue;
    if (entry.startsWith('##')) {
      const m = entry.match(/^##\s+(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.(\S+))?(?:\s+\[(.*)\])?$/);
      if (m) {
        branch = m[1].startsWith('HEAD (no branch)') ? 'HEAD' : m[1];
        upstream = m[2] || '';
        ahead = Number(/ahead (\d+)/.exec(m[3] || '')?.[1] ?? 0);
        behind = Number(/behind (\d+)/.exec(m[3] || '')?.[1] ?? 0);
      }
      continue;
    }
    if (!/^[ MADRCU?!]{2} /.test(entry)) continue;
    const x = entry[0];
    const y = entry[1];
    const rawPath = entry.slice(3).replace(/[\\/]+$/, '');
    const origPath = (x === 'R' || x === 'C' || y === 'R' || y === 'C' ? tokens[++i] || '' : '').replace(/[\\/]+$/, '');

    const isConflicted = /^(DD|AU|UD|UA|DU|AA|UU)$/.test(x + y);
    if (isConflicted) conflicted.add(rawPath);
    if (isInternal(rawPath)) continue;

    let status: St = isConflicted ? 'conflicted' : 'modified';
    if (x === '?' || y === '?') status = 'untracked';
    else if (x === '!' || y === '!') status = 'ignored';
    else if (x === 'A' || y === 'A' || x === 'R' || x === 'C') status = 'added';
    else if (x === 'D' || y === 'D') status = 'deleted';

    if (status === 'untracked') unversioned.add(rawPath);
    else if (status !== 'ignored') changes.add(rawPath);

    if (x !== ' ' && x !== '?' && x !== '!') staged.add(rawPath);
    if (y !== ' ' && y !== '!') unstaged.add(rawPath);
    else if (x === '?') unstaged.add(rawPath);

    mark(rawPath, status);
    if (origPath && x !== 'C' && y !== 'C') {          // a rename also deletes the old path: list it so it can be committed / rolled back too
      renames[rawPath] = origPath;
      if (!isInternal(origPath)) { changes.add(origPath); staged.add(origPath); mark(origPath, 'deleted'); }
    }
  }

  return {
    branch,
    repoName: path.basename(gitDir),
    repoPath: gitDir,
    staged: [...staged],
    unstaged: [...unstaged],
    changes: [...changes],
    unversioned: [...unversioned],
    conflicted: [...conflicted],
    renames,
    fileStatuses,
    ahead,
    behind,
    upstream,
    remotes: readGitRemotesFromConfig(gitDir),
    hasChanges: staged.size > 0 || unstaged.size > 0 || unversioned.size > 0,
  };
}
