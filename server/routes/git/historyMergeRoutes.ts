import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { RouteContext } from '../routeContext';
import { defaultDesktopDir, insidePath, findGitRoot, realGitDir, findGitDir } from '../../core/state';
import { assertWritable } from '../../core/security';
import { mapLimit, writeFileSerial } from '../../core/fsHelpers';
import { assertRef, runGitWithInput, runGitResult } from '../../services/gitService';
import { readTextFile } from '../../fs/fileIO';

export async function handleGitHistoryMergeRoutes({ res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  // Compare two refs: commits only on either side + the files that differ between the two tips
  if (pathname === '/api/git/compare') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
    const base = assertRef(url.searchParams.get('base'));
    const target = assertRef(url.searchParams.get('target'));
    const fmt = '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1e';
    const commitsOf = (out: string) => out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
      const [hash, shortHash, author, date, message] = rec.split('\x1f');
      return { hash, shortHash, author, date, message };
    });
    const [ahead, behind, names, stat] = await Promise.all([
      runGitResult(['log', `${base}..${target}`, '-n300', fmt, '--'], gitDir),
      runGitResult(['log', `${target}..${base}`, '-n300', fmt, '--'], gitDir),
      runGitResult(['diff', '--name-status', '-M', base, target, '--'], gitDir),
      runGitResult(['diff', '--shortstat', base, target, '--'], gitDir),
    ]);
    if (!names.ok) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: (names.err || names.out).trim() })); return true; }
    const files = names.out.split(/\r?\n/).filter(Boolean).map((l) => {
      const p = l.split('\t');
      const status = p[0][0];
      return { status, path: p[p.length - 1], oldPath: status === 'R' || status === 'C' ? p[1] : undefined };
    });
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, ahead: commitsOf(ahead.out), behind: commitsOf(behind.out), files, stat: stat.out.trim() }));
    return true;
  }

  if (pathname === '/api/git/merge') {
    const body = await getBody();
    const { repoPath, targetBranch } = body;
    assertRef(targetBranch);
    const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
    const r = await runGitResult(['merge', targetBranch], gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/merge-abort') {
    const body = await getBody();
    const { repoPath } = body;
    const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
    const has = async (h: string) => (await runGitResult(['rev-parse', '-q', '--verify', h], gitDir)).ok;
    const abortArgs = (await has('CHERRY_PICK_HEAD')) ? ['cherry-pick', '--abort']
      : (await has('REVERT_HEAD')) ? ['revert', '--abort']
      : (await has('MERGE_HEAD')) ? ['merge', '--abort']
      : ['rebase', '--abort'];
    const r = await runGitResult(abortArgs, gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/log') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ commits: [] }));
      return true;
    }
    const q = url.searchParams;
    const limit = Math.min(1000, Math.max(1, parseInt(q.get('limit') || '200', 10) || 200));
    const skip = Math.max(0, parseInt(q.get('skip') || '0', 10) || 0);
    const fileParam = q.get('file');
    const pathArgs = fileParam ? [fileParam] : q.getAll('paths');
    const candHist = pathArgs[0] && path.isAbsolute(pathArgs[0]) ? findGitRoot(path.dirname(pathArgs[0])) : null;
    const histDir = candHist && (candHist === gitDir || insidePath(gitDir, candHist)) ? candHist : gitDir;
    const branch = q.get('branch');
    const author = q.get('author');
    const grep = q.get('grep');
    const rx = !!grep && q.get('regex') === '1';
    const logR = await runGitResult([
      'log', `-n${limit}`, `--skip=${skip}`, '--date=relative', '--date-order',
      '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%ad%x1f%aI%x1f%P%x1f%D%x1f%s%x1e',
      ...(branch ? [assertRef(branch)] : fileParam ? [] : ['--branches', '--remotes', '--tags', 'HEAD']),
      ...(author || grep ? [rx ? '--extended-regexp' : '--fixed-strings'] : []),
      ...(author ? [`--author=${author}`] : []),
      ...(grep ? [`--grep=${grep}`, ...(q.get('case') === '1' ? [] : ['--regexp-ignore-case'])] : []),
      ...(q.get('since') ? [`--since=${q.get('since')}`] : []),
      ...(q.get('until') ? [`--until=${q.get('until')}`] : []),
      ...(fileParam ? ['--follow'] : []),
      ...(pathArgs.length ? ['--', ...pathArgs] : []),
    ], histDir);
    const commits = logR.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
      const [hash, shortHash, author, email, date, iso, parents, refs, message] = rec.split('\x1f');
      return {
        hash, shortHash, author, email, date, iso, message,
        parents: parents ? parents.split(' ') : [],
        refs: refs ? refs.split(', ').filter(Boolean) : [],
      };
    });

    res.writeHead(200);
    res.end(JSON.stringify({ commits }));
    return true;
  }

  if (pathname === '/api/git/log-meta') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    let tags: string[] = [];
    let authors: string[] = [];
    if (gitDir) {
      const [t, a] = await Promise.all([
        runGitResult(['tag', '--sort=-creatordate'], gitDir),
        runGitResult(['shortlog', '-sn', '--branches', '--remotes', 'HEAD'], gitDir),
      ]);
      tags = t.out.split(/\r?\n/).filter(Boolean);
      authors = a.out.split(/\r?\n/).map((l) => l.replace(/^\s*\d+\s+/, '').trim()).filter(Boolean);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, tags, authors }));
    return true;
  }

  if (pathname === '/api/git/commit-details') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const commitHash = url.searchParams.get('hash') || 'HEAD';
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, files: [], stat: '' }));
      return true;
    }
    assertRef(commitHash);
    const namesR = await runGitResult(['diff-tree', '--no-commit-id', '--name-status', '-r', '-M', '--root', commitHash], gitDir);
    const parseNames = (out: string) => out.split(/\r?\n/).filter(Boolean).map((l) => {
      const p = l.split('\t');
      const status = p[0][0];
      return { status, path: p[p.length - 1], oldPath: status === 'R' || status === 'C' ? p[1] : undefined };
    });
    let files = parseNames(namesR.out);
    let statSummary = '';
    if (files.length === 0) {                 // merge commit: compare with the first parent
      const m = await runGitResult(['diff', '--name-status', '-M', `${commitHash}^1`, commitHash], gitDir);
      if (m.ok) {
        files = parseNames(m.out);
        statSummary = (await runGitResult(['diff', '--shortstat', `${commitHash}^1`, commitHash], gitDir)).out.trim();
      }
    }
    if (!statSummary) statSummary = (await runGitResult(['show', '--shortstat', '--format=', commitHash], gitDir)).out.trim();
    const parentR = await runGitResult(['rev-parse', '--verify', `${commitHash}^`], gitDir);
    const parent = parentR.ok ? parentR.out.trim() : null;

    res.writeHead(200);
    res.end(JSON.stringify({ success: true, files, stat: statSummary, parent }));
    return true;
  }

  // ---------------- Git stash ----------------
  if (pathname === '/api/git/stash/list') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: true, stashes: [] })); return true; }
    const r = await runGitResult(['stash', 'list', '--pretty=format:%gd%x1f%s%x1f%ar%x1e'], gitDir);
    const stashes = r.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
      const [ref, message, date] = rec.split('\x1f');
      return { index: Number((ref.match(/\{(\d+)\}/) || [])[1]), ref, message, date };
    });
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, stashes }));
    return true;
  }

  if (/^\/api\/git\/stash\/(push|apply|pop|drop)$/.test(pathname)) {
    const { repoPath, index, message, includeUntracked } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    const op = pathname.split('/').pop()!;
    let args: string[];
    if (op === 'push') {
      args = ['stash', 'push', ...(includeUntracked ? ['-u'] : []), ...(message ? ['-m', String(message)] : [])];
    } else {
      const n = Number(index);
      if (!Number.isInteger(n) || n < 0) throw new Error('Invalid stash index');
      args = ['stash', op, `stash@{${n}}`];
    }
    const r = await runGitResult(args, gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  // ---------------- Merge conflicts ----------------
  if (pathname === '/api/git/conflict-file') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    const file = url.searchParams.get('file') || '';
    const abs = gitDir ? path.resolve(gitDir, file) : '';
    if (!gitDir || !insidePath(gitDir, abs) || !fs.existsSync(abs)) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, error: 'File not found (deleted on one side?)' }));
      return true;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, content: (await readTextFile(abs))?.text ?? '' }));
    return true;
  }

  if (pathname === '/api/git/resolve') {
    const { repoPath, file, content, side } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    const abs = path.resolve(gitDir, String(file || ''));
    if (!insidePath(gitDir, abs) || abs === path.resolve(gitDir)) throw new Error('Invalid file');
    if (side === 'ours' || side === 'theirs') {
      const c = await runGitResult(['checkout', `--${side}`, '--', file], gitDir);
      if (!c.ok) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: (c.out + c.err).trim() })); return true; }
    } else if (typeof content === 'string') {
      assertWritable(abs);
      await writeFileSerial(abs, content);
    } else throw new Error('content or side required');
    const r = await runGitResult(['add', '-A', '--', file], gitDir);          // marks it resolved
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  // ---------------- 3-way merge: the three stages of a conflicted file ----------------
  if (pathname === '/api/git/conflict-versions') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    const abs = gitDir ? path.resolve(gitDir, url.searchParams.get('file') || '') : '';
    if (!gitDir || !insidePath(gitDir, abs) || abs === path.resolve(gitDir)) {
      res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'Invalid file' })); return true;
    }
    const rel = path.relative(gitDir, abs).replace(/\\/g, '/');
    const [base, ours, theirs] = await Promise.all([1, 2, 3].map((n) => runGitResult(['show', `:${n}:${rel}`], gitDir)));
    const gd = realGitDir(gitDir);
    const rebasing = !!gd && (fs.existsSync(path.join(gd, 'rebase-merge')) || fs.existsSync(path.join(gd, 'rebase-apply')));
    // diff3-style markers (with the BASE section) regardless of the user's merge.conflictStyle
    let diff3: string | null = null;
    if (ours.ok && theirs.ok && ours.out.length + theirs.out.length + (base.ok ? base.out.length : 0) < 6_000_000) {
      const tmp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'jetide-m3-'));
      try {
        const put = async (n: string, s: string) => { const f = path.join(tmp, n); await fs.promises.writeFile(f, s); return f; };
        const [fo, fb, ft] = await Promise.all([put('ours', ours.out), put('base', base.ok ? base.out : ''), put('theirs', theirs.out)]);
        // exit code = number of conflicts (non-zero is normal); the merged text is still on stdout
        const m = await runGitResult(['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs', fo, fb, ft], gitDir);
        diff3 = m.out || null;
      } catch { diff3 = null; }
      finally { fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => {}); }
    }
    res.writeHead(200);
    res.end(JSON.stringify({
      success: true,
      diff3,
      // a missing stage = the file was added / deleted on that side
      base: base.ok ? base.out : null, ours: ours.ok ? ours.out : null, theirs: theirs.ok ? theirs.out : null,
      result: (await readTextFile(abs))?.text ?? '',
      // during a rebase git swaps the roles: "ours" is the branch you rebase ONTO
      oursLabel: rebasing ? 'Upstream (rebase target)' : 'Local changes',
      theirsLabel: rebasing ? 'Your commit being replayed' : 'Incoming changes',
    }));
    return true;
  }

  // ---------------- Stash inspection ----------------
  if (pathname === '/api/git/stash/show') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    const n = Number(url.searchParams.get('index'));
    if (!gitDir || !Number.isInteger(n) || n < 0) { res.writeHead(400); res.end(JSON.stringify({ success: false, output: 'Invalid stash' })); return true; }
    const ref = `stash@{${n}}`;
    let flags = ['--include-untracked'];                       // git >= 2.32; older versions retry without it
    let names = await runGitResult(['stash', 'show', '--name-status', '-M', ...flags, ref], gitDir);
    if (!names.ok) { flags = []; names = await runGitResult(['stash', 'show', '--name-status', '-M', ref], gitDir); }
    const patch = await runGitResult(['stash', 'show', '-p', '--no-color', ...flags, ref], gitDir, { timeoutMs: 60_000 });
    const files = names.out.split(/\r?\n/).filter(Boolean).map((l) => {
      const p = l.split('\t');
      return { status: p[0][0], path: p[p.length - 1], oldPath: p[0][0] === 'R' || p[0][0] === 'C' ? p[1] : undefined };
    });
    res.writeHead(200);
    res.end(JSON.stringify({ success: names.ok, files, patch: patch.out.slice(0, 5_000_000), output: names.ok ? '' : (names.err || names.out).trim() }));
    return true;
  }

  if (pathname === '/api/git/cherry-pick') {
    const { repoPath, hash, action, mainline } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    let args: string[];
    if (action === 'abort' || action === 'continue') args = ['cherry-pick', `--${action}`];
    else if (action === 'revert') args = ['revert', '--no-edit', ...(mainline ? ['-m', '1'] : []), assertRef(hash)];
    else args = ['cherry-pick', ...(mainline ? ['-m', '1'] : []), assertRef(hash)];
    const r = await runGitResult(args, gitDir, { timeoutMs: 120_000 });
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/rebase') {
    const { repoPath, onto, action } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    // --autostash: a dirty working tree no longer makes the rebase fail (IntelliJ does the same)
    const args = action === 'abort' || action === 'continue' || action === 'skip' ? ['rebase', `--${action}`] : ['rebase', '--autostash', assertRef(onto)];
    const r = await runGitResult(args, gitDir, { timeoutMs: 120_000 });
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  // ---------------- Interactive rebase ----------------
  if (pathname === '/api/git/rebase-todo') {
    const done = (payload: object) => { res.writeHead(200); res.end(JSON.stringify(payload)); return true; };
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    if (!gitDir) return done({ success: false, output: 'Not a git repository' });
    const onto = assertRef(url.searchParams.get('onto'));
    if (!(await runGitResult(['merge-base', '--is-ancestor', onto, 'HEAD'], gitDir)).ok) return done({ success: false, output: `'${onto}' is not an ancestor of HEAD` });
    const fmt = '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1e';
    const [logR, mergesR, upR] = await Promise.all([
      runGitResult(['log', '--reverse', '--no-merges', '--topo-order', `${onto}..HEAD`, fmt, '--'], gitDir),
      runGitResult(['rev-list', '--count', '--merges', `${onto}..HEAD`], gitDir),
      runGitResult(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], gitDir),
    ]);
    const upstream = upR.ok ? upR.out.trim() : '';
    const unpushed = new Set(upstream ? (await runGitResult(['rev-list', `${upstream}..HEAD`], gitDir)).out.split(/\r?\n/).filter(Boolean) : []);
    const commits = logR.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
      const [hash, shortHash, author, date, message] = rec.split('\x1f');
      return { hash, shortHash, author, date, message, pushed: !!upstream && !unpushed.has(hash) };
    });
    if (!commits.length) return done({ success: false, output: 'There are no commits to rebase' });
    if (commits.length > 300) return done({ success: false, output: `${commits.length} commits is too many for the interactive editor. Choose a closer base commit.` });
    return done({ success: true, commits, merges: Number(mergesR.out.trim()) || 0, upstream });
  }

  if (pathname === '/api/git/rebase-interactive') {
    const { repoPath, onto, todo } = await getBody();
    const fail = (output: string) => { res.writeHead(200); res.end(JSON.stringify({ success: false, output })); return true; };
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    assertRef(onto);
    const ACTIONS = new Set(['pick', 'reword', 'squash', 'fixup', 'drop']);
    if (!Array.isArray(todo) || !todo.length || todo.length > 500) return fail('Nothing to rebase');
    for (const t of todo) if (!t || !ACTIONS.has(t.action) || !/^[0-9a-f]{40,64}$/i.test(String(t.hash))) return fail('Invalid rebase plan');
    // the plan must hold exactly the commits git would replay: a missing line would silently DROP a commit
    const current = (await runGitResult(['rev-list', '--reverse', '--no-merges', '--topo-order', `${onto}..HEAD`], gitDir)).out.split(/\r?\n/).filter(Boolean);
    const planned = new Set<string>(todo.map((t: any) => String(t.hash).toLowerCase()));
    if (current.length !== todo.length || planned.size !== todo.length || !current.every((h) => planned.has(h.toLowerCase()))) {
      return fail('The commit list changed since the dialog was opened. Reopen it.');
    }
    const planDir = path.join(findGitDir(gitDir) || path.join(gitDir, '.git'), 'jetide-rebase');
    fs.rmSync(planDir, { recursive: true, force: true });
    fs.mkdirSync(planDir, { recursive: true });
    const q = (p: string) => `'${p.replace(/\\/g, '/').replace(/'/g, `'\\''`)}'`;
    const melds = (a: string) => a === 'squash' || a === 'fixup';
    const lines: string[] = [];
    todo.forEach((t: any, i: number) => {
      lines.push(`${t.action === 'reword' ? 'pick' : t.action} ${t.hash}`);
      if (t.action === 'drop') return;
      let n = i + 1;
      while (todo[n]?.action === 'drop') n++;
      if (todo[n] && melds(todo[n].action)) return;                       // the group continues
      let h = i;
      while (h > 0 && (melds(todo[h].action) || todo[h].action === 'drop')) h--;
      const msg = typeof todo[h].message === 'string' ? todo[h].message.trim() : '';
      if (!msg) return;                                                   // group message = head + squashed messages (git default)
      const f = path.join(planDir, `msg${i}.txt`);
      fs.writeFileSync(f, msg + '\n', 'utf8');
      lines.push(`exec git commit --amend --no-verify -q -F ${q(f)}`);
    });
    const planFile = path.join(planDir, 'todo.txt');
    fs.writeFileSync(planFile, lines.join('\n') + '\n', 'utf8');

    // git runs `cp "$JETIDE_REBASE_TODO" "<its todo file>"` through its own sh: no helper script, same on every OS
    const r = await runGitResult(['rebase', '-i', '--autostash', onto], gitDir, {
      timeoutMs: 120_000,
      env: { GIT_SEQUENCE_EDITOR: 'cp "$JETIDE_REBASE_TODO"', JETIDE_REBASE_TODO: planFile.replace(/\\/g, '/') },
    });
    if (r.ok) fs.rmSync(planDir, { recursive: true, force: true });
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/reset') {
    const { repoPath, mode, to } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    if (!['soft', 'mixed', 'hard', 'keep'].includes(mode)) throw new Error('Invalid reset mode');
    const r = await runGitResult(['reset', `--${mode}`, assertRef(to || 'HEAD')], gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/patch') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
    const files = url.searchParams.getAll('file');
    const tail = files.length ? ['--', ...files] : [];
    let r = await runGitResult(['diff', 'HEAD', '--binary', '--no-color', ...tail], gitDir, { timeoutMs: 60_000 });
    if (!r.ok) r = await runGitResult(['diff', '--cached', '--binary', '--no-color', ...tail], gitDir, { timeoutMs: 60_000 });   // repository without commits
    res.writeHead(200);
    // `git diff HEAD` never lists untracked files: append each one as a "new file" diff (--no-index leaves the real index untouched)
    const untracked = (await runGitResult(['ls-files', '--others', '--exclude-standard', '-z', ...tail], gitDir)).out
      .split('\0').filter((f) => f && !/(^|\/)\.jetide\//.test(f)).slice(0, 300);
    const chunks = await mapLimit(untracked, 8, async (f) =>
      (await runGitResult(['diff', '--no-index', '--binary', '--no-color', '--', '/dev/null', f], gitDir)).out);   // exit 1 = "differs": the diff is still on stdout
    let patch = r.out;
    for (const c of chunks) if (c) patch += (patch && !patch.endsWith('\n') ? '\n' : '') + c;
    res.end(JSON.stringify({ success: r.ok || chunks.some(Boolean), patch, output: r.err.trim() }));
    return true;
  }

  if (pathname === '/api/git/apply-patch') {
    const { repoPath, patch } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    if (typeof patch !== 'string' || !patch.trim()) { res.writeHead(400); res.end(JSON.stringify({ success: false, output: 'Empty patch' })); return true; }
    const r = await runGitWithInput(['apply', '--whitespace=nowarn'], gitDir, patch.endsWith('\n') ? patch : patch + '\n');
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  return false;
}
