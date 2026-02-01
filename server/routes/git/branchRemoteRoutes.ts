import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { RouteContext } from '../routeContext';
import { defaultDesktopDir, insidePath, findGitRoot } from '../../core/state';
import { isBroadRoot, assertSafeNewDir, grantRoot, assertTrusted } from '../../core/security';
import { assertRef, assertRemote, assertRepoUrl, type GitResult, runGitResult } from '../../services/gitService';

export async function handleGitBranchRemoteRoutes({ req, res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  if (pathname === '/api/git/branches') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ isGit: false, current: null, local: [], remote: [], recent: [] }));
      return true;
    }
    const [curR, refsR, headR, reflogR] = await Promise.all([
      runGitResult(['branch', '--show-current'], gitDir),
      runGitResult(['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes'], gitDir),
      runGitResult(['rev-parse', '--short', 'HEAD'], gitDir),
      runGitResult(['reflog', '-n', '60', '--pretty=format:%gs'], gitDir),
    ]);
    const refs = refsR.out.split(/\r?\n/).filter(Boolean);
    const local = refs.filter((r) => r.startsWith('refs/heads/')).map((r) => r.slice('refs/heads/'.length));
    const remote = refs
      .filter((r) => r.startsWith('refs/remotes/') && !r.endsWith('/HEAD'))
      .map((r) => r.slice('refs/remotes/'.length));
    const current = curR.out.trim() || (headR.ok ? `(detached ${headR.out.trim()})` : null);

    const recentSet = new Set<string>();
    for (const rLine of reflogR.out.split('\n')) {
      const m = rLine.match(/checkout: moving from (\S+) to (\S+)/);
      if (!m) continue;
      for (const b of [m[2], m[1]]) if (local.includes(b)) recentSet.add(b);
    }
    const recent = Array.from(recentSet).slice(0, 5);

    res.writeHead(200);
    res.end(JSON.stringify({ isGit: true, current, local, remote, recent }));
    return true;
  }

  if (pathname === '/api/git/pull') {
    const b = req.method === 'POST' ? await getBody() : {};
    const repoPath = b.path || url.searchParams.get('path') || defaultDesktopDir;
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, error: 'Not a git repository' }));
      return true;
    }
    const pullRemote = b.remote || url.searchParams.get('remote');
    const pullBranch = b.branch || url.searchParams.get('branch');
    const pullMode = b.mode || url.searchParams.get('mode');
    const pullArgs = ['pull', ...(pullMode === 'rebase' ? ['--rebase'] : pullMode === 'merge' ? ['--no-rebase'] : pullMode === 'ff-only' ? ['--ff-only'] : [])];
    if (pullRemote) { pullArgs.push(assertRemote(pullRemote)); if (pullBranch) pullArgs.push(assertRef(pullBranch)); }
    const r = await runGitResult(pullArgs, gitDir, { timeoutMs: 120_000 });
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/push') {
    const b = req.method === 'POST' ? await getBody() : {};
    const repoPath = b.path || url.searchParams.get('path') || defaultDesktopDir;
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, error: 'Not a git repository' }));
      return true;
    }
    const pRemote = b.remote || url.searchParams.get('remote');
    const pBranch = b.branch || url.searchParams.get('branch');
    const tagMode = b.tags || url.searchParams.get('tags');
    const forceFlag = b.force === true || b.force === '1' || url.searchParams.get('force') === '1';
    const hooksFlag = b.hooks === false || b.hooks === '0' || url.searchParams.get('hooks') === '0';
    const flags = [
      ...(forceFlag ? ['--force-with-lease'] : []),
      ...(tagMode === 'all' ? ['--tags'] : tagMode === 'current' || tagMode === '1' ? ['--follow-tags'] : []),
      ...(hooksFlag ? ['--no-verify'] : []),     // "Run Git hooks" unticked
    ];
    let r: GitResult;
    if (pRemote && pBranch) {
      const hasUpstream = (await runGitResult(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], gitDir)).ok;
      r = await runGitResult(
        ['push', ...flags, ...(hasUpstream ? [] : ['--set-upstream']), assertRemote(pRemote), `HEAD:refs/heads/${assertRef(pBranch)}`],
        gitDir, { timeoutMs: 120_000 });
    } else {
      r = await runGitResult(['push', ...flags], gitDir, { timeoutMs: 120_000 });
      if (!r.ok && /no upstream branch|--set-upstream/i.test(r.err)) {
        const remote = (await runGitResult(['remote'], gitDir)).out.split(/\r?\n/).filter(Boolean)[0];
        if (remote) r = await runGitResult(['push', ...flags, '--set-upstream', remote, 'HEAD'], gitDir, { timeoutMs: 120_000 });
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/push-preview') {
    const gitDir = findGitRoot(url.searchParams.get('path') || defaultDesktopDir);
    if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
    const [curR, upR, remR, refsR] = await Promise.all([
      runGitResult(['branch', '--show-current'], gitDir),
      runGitResult(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], gitDir),
      runGitResult(['remote'], gitDir),
      runGitResult(['for-each-ref', '--format=%(refname:short)', 'refs/remotes'], gitDir),
    ]);
    const branch = curR.out.trim();
    if (!branch) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'HEAD is detached - check out a branch to push' })); return true; }
    const remotes = remR.out.split(/\r?\n/).filter(Boolean);
    const upstream = upR.ok ? upR.out.trim() : '';
    const remoteBranches = refsR.out.split(/\r?\n/).filter((x) => x && !x.endsWith('/HEAD'));
    const wantRemote = url.searchParams.get('remote') || '';
    const against = url.searchParams.get('against') || '';           // "origin/main": compare with THIS remote branch
    const upRemote = remotes.find((x) => upstream.startsWith(x + '/'));
    const remote = remotes.includes(wantRemote) ? wantRemote : (upRemote || (remotes.includes('origin') ? 'origin' : remotes[0] || ''));
    const targetBranch = upRemote && remote === upRemote ? upstream.slice(upRemote.length + 1) : branch;
    const fmt = '--pretty=format:%H%x1f%h%x1f%an%x1f%ar%x1f%s%x1e';
    let logArgs: string[];
    if (against && remoteBranches.includes(against)) logArgs = ['log', `${against}..HEAD`, '-n300', fmt];
    else if (upstream && !wantRemote) logArgs = ['log', '@{u}..HEAD', '-n300', fmt];
    else logArgs = ['log', 'HEAD', '--not', remote ? `--remotes=${remote}` : '--remotes', '-n300', fmt];
    const logR = await runGitResult(logArgs, gitDir);
    const commits = logR.out.split('\x1e').map((s) => s.trim()).filter(Boolean).map((rec) => {
      const [hash, shortHash, author, date, message] = rec.split('\x1f');
      return { hash, shortHash, author, date, message };
    });
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, repoPath: gitDir, branch, upstream, remote, remotes, remoteBranches, targetBranch, commits }));
    return true;
  }

  if (pathname === '/api/git/checkout') {
    const body = await getBody();
    const { repoPath, branch, createFromRemote } = body;
    const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
    if (!gitDir) { res.writeHead(400); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
    assertRef(branch);
    const remotes = (await runGitResult(['remote'], gitDir)).out.split(/\r?\n/).filter(Boolean);
    const remoteName = remotes.find((r) => String(branch).startsWith(r + '/'));
    let r: GitResult;
    if (createFromRemote && remoteName) {
      const localName = String(branch).slice(remoteName.length + 1);
      const existsLocal = (await runGitResult(['rev-parse', '--verify', '--quiet', `refs/heads/${localName}`], gitDir)).ok;
      r = existsLocal
        ? await runGitResult(['checkout', localName], gitDir)
        : await runGitResult(['checkout', '-b', localName, '--track', branch], gitDir);
    } else {
      r = await runGitResult(['checkout', branch], gitDir);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/delete-branch') {
    const body = await getBody();
    const { repoPath, branchName, force } = body;
    assertRef(branchName);
    const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
    const r = await runGitResult(['branch', force ? '-D' : '-d', branchName], gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/create-branch') {
    const body = await getBody();
    const { repoPath, branchName, checkout = true, from } = body;
    assertRef(branchName);
    const startPoint = from ? [assertRef(from)] : [];          // "New Branch from Here" (commit / tag / branch)
    const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
    const r = await runGitResult(checkout ? ['checkout', '-b', branchName, ...startPoint] : ['branch', branchName, ...startPoint], gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/rename-branch') {
    const { repoPath, oldName, newName } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    const r = await runGitResult(['branch', '-m', assertRef(oldName), assertRef(newName)], gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/fetch') {
    const b = req.method === 'POST' ? await getBody() : {};
    const gitDir = findGitRoot(b.path || url.searchParams.get('path') || defaultDesktopDir);
    if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
    const remote = b.remote || url.searchParams.get('remote');
    const isBg = b.background === true || b.background === '1' || url.searchParams.get('background') === '1';
    const r = await runGitResult(remote ? ['fetch', '--prune', assertRemote(remote)] : ['fetch', '--all', '--prune'], gitDir,
      { timeoutMs: 120_000, background: isBg });
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/tag') {
    const { repoPath, name, ref, message } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    assertRef(name);
    const args = ['tag', ...(message ? ['-a', name, '-m', String(message)] : [name]), ...(ref ? [assertRef(ref)] : [])];
    const r = await runGitResult(args, gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/remotes') {
    const gitDir = findGitRoot(url.searchParams.get('path') || '');
    const map = new Map<string, { name: string; fetchUrl: string; pushUrl: string }>();
    if (gitDir) {
      const r = await runGitResult(['remote', '-v'], gitDir);
      for (const l of r.out.split(/\r?\n/)) {
        const m = l.match(/^(\S+)\s+(.+?)\s+\((fetch|push)\)$/);
        if (!m) continue;
        const e = map.get(m[1]) ?? { name: m[1], fetchUrl: '', pushUrl: '' };
        if (m[3] === 'fetch') e.fetchUrl = m[2]; else e.pushUrl = m[2];
        map.set(m[1], e);
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, remotes: [...map.values()] }));
    return true;
  }

  if (pathname === '/api/git/remote') {
    const { repoPath, action, name, url: remoteUrl, newName } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    let args: string[];
    if (action === 'add') args = ['remote', 'add', assertRemote(name), assertRepoUrl(remoteUrl)];
    else if (action === 'set-url') args = ['remote', 'set-url', assertRemote(name), assertRepoUrl(remoteUrl)];
    else if (action === 'remove') args = ['remote', 'remove', assertRemote(name)];
    else if (action === 'rename') args = ['remote', 'rename', assertRemote(name), assertRemote(newName)];
    else throw new Error('Unknown remote action');
    const r = await runGitResult(args, gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/clone') {
    const { url: repoUrl, parentDir, name } = await getBody();
    if (typeof repoUrl !== 'string' || repoUrl.startsWith('-') || !/^(https?:\/\/|ssh:\/\/|git@|file:\/\/)/.test(repoUrl)) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Unsupported repository URL' }));
      return true;
    }
    const folder = String(name || repoUrl.split('/').pop() || 'repo').replace(/\.git$/, '').replace(/[<>:"|?*\\/]/g, '_').trim();
    if (!folder || /^\.+$/.test(folder)) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Invalid folder name' }));
      return true;
    }
    const parent = path.resolve(String(parentDir || os.homedir()));
    const dest = path.join(parent, folder);
    if (!insidePath(parent, dest)) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Invalid clone target' }));
      return true;
    }
    if (isBroadRoot(dest)) {
      res.writeHead(403);
      res.end(JSON.stringify({ success: false, error: 'Refusing to clone into a sensitive or system folder' }));
      return true;
    }
    assertSafeNewDir(dest);
    // outside your home folder a clone may only land in a folder you already opened / granted
    if (!insidePath(os.homedir(), dest)) assertTrusted(dest, 'clone into');
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) {
      res.writeHead(409);
      res.end(JSON.stringify({ success: false, error: `'${dest}' already exists and is not empty` }));
      return true;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const r = await runGitResult(['clone', '--', repoUrl, dest], path.dirname(dest), { timeoutMs: 10 * 60_000 });
    res.writeHead(200);
    if (r.ok) grantRoot(dest);
    res.end(JSON.stringify({ success: r.ok, path: dest, output: (r.out + r.err).trim() }));
    return true;
  }

  return false;
}
