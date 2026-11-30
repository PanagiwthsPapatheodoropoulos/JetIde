import * as fs from 'fs';
import * as path from 'path';
import type { RouteContext } from '../routeContext';
import {
  defaultDesktopDir,
  activeGitOps,
  excludePatched,
  broadcastDiag,
  insidePath,
  findGitRoot,
  realGitDir,
} from '../../core/state';
import { assertWritable, assertReadable, assertTrustedRepo } from '../../core/security';
import { exists } from '../../core/fsHelpers';
import {
  assertRef,
  type GitResult,
  runGitWithInput,
  runGitResult,
  runGitBuffer,
  runGitWithPathspec,
  runGit,
  execGit,
  blameCache,
  userNameCache,
  parseGitBlamePorcelain,
  parseGitStatus,
} from '../../services/gitService';
import { killProcessTree } from '../../platform/platform';
import { isExcludedDir } from '../../fs/excludes';
import { secretOk, askClient, answerPrompt } from '../../security/gitAuth';
import { looksBinary, readTextFile } from '../../fs/fileIO';
import { RAW_MIME_TYPES } from '../fs/fileIoRoutes';
import { snapshotExisting } from '../../fs/localHistory';
import { refreshDiskDocs, notifyWatchedFiles } from '../../lsp/lspManager';
import { moveToTrash } from '../../core/fsHelpers';

/** In-flight blame requests keyed by `gitDir:relPath`. Coalesces concurrent requests for the same file. */
const blameInflight = new Map<string, Promise<any>>();

export async function handleGitBasicRoutes({ req, res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  // Git credential prompts (askpass), answers and cancel
  if (pathname === '/api/git/askpass') {
    const b = await getBody();
    if (!secretOk(b.secret)) { res.writeHead(403); res.end('{"success":false}'); return true; }
    const r = await askClient(String(b.prompt || '').slice(0, 300), String(b.op || ''), broadcastDiag);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, ...r }));
    return true;
  }
  if (pathname === '/api/git/prompt-answer') {
    const b = await getBody();
    const ok = answerPrompt(String(b.id || ''), typeof b.value === 'string' ? b.value : undefined, b.cancelled === true);
    res.writeHead(200);
    res.end(JSON.stringify({ success: ok }));
    return true;
  }
  if (pathname === '/api/git/cancel') {
    const b = await getBody();
    const a = activeGitOps.get(String(b.op || ''));
    if (a) { a.cancelled = true; killProcessTree(a.child.pid); }
    res.writeHead(200);
    res.end(JSON.stringify({ success: !!a }));
    return true;
  }

  // Git Endpoints
  if (pathname === '/api/git/init') {
    const body = await getBody();
    const repoPath = body.repoPath || url.searchParams.get('path') || defaultDesktopDir;
    const output = await execGit('init', repoPath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, output }));
    return true;
  }

  if (pathname === '/api/git/status') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ isGit: false }));
      return true;
    }

    // Ensure .jetide/ is in .git/info/exclude so git ignores it silently
    if (!excludePatched.has(gitDir)) {
      excludePatched.add(gitDir);
      try {
        const excludePath = path.join(gitDir, '.git', 'info', 'exclude');
        if (fs.existsSync(excludePath)) {
          const content = fs.readFileSync(excludePath, 'utf8');
          // old versions hid ALL of .jetide, which made .jetide/settings.json and runConfigurations.json impossible to commit
          const LEGACY = '\n.jetide/\n.jetide\n';
          let cur = content;
          if (cur.endsWith(LEGACY)) { cur = cur.slice(0, -LEGACY.length); fs.writeFileSync(excludePath, cur); }
          if (!/^\.jetide\/libraries\/?$/m.test(cur)) fs.appendFileSync(excludePath, `${cur && !cur.endsWith('\n') ? '\n' : ''}.jetide/libraries/\n`);
        }
      } catch {}
    }

    const ignoredFlag = url.searchParams.get('ignored') === '0' ? '--ignored=no' : '--ignored=matching';
    const st = await runGitResult(['status', '--porcelain=v1', '-z', '-b', '-uall', ignoredFlag], gitDir);
    if (!st.ok) {
      res.writeHead(500);
      res.end(JSON.stringify({ isGit: false, error: st.err || 'Git status failed' }));
      return true;
    }
    const parsed = parseGitStatus(st.out, '', gitDir);
    const gd = realGitDir(gitDir);
    const has = (n: string) => !!gd && fs.existsSync(path.join(gd, n));
    const operation = has('rebase-merge') || has('rebase-apply') ? 'rebase' : has('MERGE_HEAD') ? 'merge'
      : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : null;
    res.writeHead(200);
    res.end(JSON.stringify({ isGit: true, ...parsed, operation }));
    return true;
  }

  if (pathname === '/api/git/repos') {
    const root = path.resolve(url.searchParams.get('path') || defaultDesktopDir);
    const found = new Set<string>();
    const top = findGitRoot(root);
    if (top) found.add(path.resolve(top));
    // repositories below the workspace (monorepo packages, submodules, sibling checkouts)
    const queue: Array<[string, number]> = [[root, 0]];
    let budget = 4000;
    while (queue.length && budget > 0) {
      const [dir, depth] = queue.shift()!;
      let ents: fs.Dirent[] = [];
      try { ents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
      budget -= ents.length;
      if (ents.some((e) => e.name === '.git')) found.add(path.resolve(dir));
      if (depth >= 4) continue;
      for (const e of ents) {
        if (e.isDirectory() && !e.name.startsWith('.') && !isExcludedDir(e.name, dir)) queue.push([path.join(dir, e.name), depth + 1]);
      }
    }
    const repos = [...found].map((p) => ({ path: p, name: path.basename(p), rel: path.relative(root, p).replace(/\\/g, '/') }));
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, repos }));
    return true;
  }

  if (pathname === '/api/git/head-message') {
    const gitDir = findGitRoot(url.searchParams.get('path') || defaultDesktopDir);
    if (!gitDir) { res.writeHead(200); res.end(JSON.stringify({ success: false, message: '' })); return true; }
    const r = await runGitResult(['log', '-1', '--pretty=format:%B'], gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, message: r.ok ? r.out : '' }));
    return true;
  }

  if (pathname === '/api/git/commit') {
    const body = await getBody();
    const { repoPath, message, amend, stageAll, files } = body;
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    const list: string[] = Array.isArray(files) ? files : [];
    const msg = String(message ?? '').trim();
    if (!amend && !msg) { res.writeHead(200); res.end(JSON.stringify({ success: false, output: 'Commit message is empty' })); return true; }
    if (!gitDir) { res.writeHead(400); res.end(JSON.stringify({ success: false, output: 'Not a git repository' })); return true; }
    if (amend) {
      const hasHead = (await runGitResult(['rev-parse', '--verify', '-q', 'HEAD'], gitDir)).ok;
      if (!hasHead) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: false, output: 'Cannot amend: repository has no commits yet.' }));
        return true;
      }
    }
    if (!amend && list.length === 0 && stageAll !== true) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, output: 'No files selected' }));
      return true;
    }
    const addR = stageAll === true && list.length === 0
      ? await runGitResult(['add', '-A'], gitDir)
      : list.length > 0 ? await runGitWithPathspec(['add', '-A'], list, gitDir) : null;
    if (addR && !addR.ok) {      // staging failed: committing now would silently commit the wrong set of files
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, output: (addR.out + addR.err).trim() || 'git add failed' }));
      return true;
    }

    // git refuses "-- paths" while a merge / cherry-pick / revert is in progress (partial commit): commit the index instead
    const midOp = (await Promise.all(['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']
      .map((h) => runGitResult(['rev-parse', '-q', '--verify', h], gitDir)))).some((r) => r.ok);
    const args = ['commit', ...(amend ? ['--amend'] : []), ...(msg ? ['-m', msg] : ['--no-edit'])];
    const r = (list.length > 0 && !midOp)
      ? await runGitWithPathspec(args, list, gitDir)
      : await runGitResult(args, gitDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  if (pathname === '/api/git/diff') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const filePath = url.searchParams.get('file') || '';
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ diff: '' }));
      return true;
    }

    const hasHead = (await runGitResult(['rev-parse', '--verify', '-q', 'HEAD'], gitDir)).ok;
    const diffOutput = hasHead
      ? await runGit(['diff', 'HEAD', '--', filePath], gitDir)
      : (await runGitResult(['diff', '--', filePath], gitDir)).out;
    res.writeHead(200);
    res.end(JSON.stringify({ diff: diffOutput }));
    return true;
  }

  // Add to VCS (git add)
  if (pathname === '/api/git/add') {
    const body = await getBody();
    const { repoPath, files } = body;
    const gitDir = findGitRoot(repoPath || defaultDesktopDir) || repoPath;
    const list = Array.isArray(files) && files.length ? files : ['.'];
    const addR = await runGitWithPathspec(['add', '-A'], list, gitDir);
    if (!addR.ok) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, output: (addR.out + addR.err).trim() }));
      return true;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  // Rollback / Discard changes (git checkout / reset / clean)
  if (pathname === '/api/git/rollback') {
    const body = await getBody();
    const { repoPath, files, deleteLocalCopies = false } = body;
    const gitDir = findGitRoot(assertTrustedRepo(repoPath, 'roll back changes in')) || repoPath;
    const failures: string[] = [];
    const track = (r: GitResult, f: string) => { if (!r.ok) failures.push(`${f}: ${(r.err || r.out).trim().split('\n').pop()}`); };
    const entries = new Map<string, { x: string; y: string; orig?: string }>();
    const renamedFrom = new Map<string, string>();          // old path -> new path
    const handled = new Set<string>();
    if (files && files.length > 0) {
      const tok = (await runGit(['status', '--porcelain=v1', '-z', '-uall'], gitDir)).split('\0');
      for (let i = 0; i < tok.length; i++) {
        const t = tok[i];
        if (t.length < 4 || t[2] !== ' ') continue;
        const x = t[0], y = t[1];
        const p = t.slice(3).replace(/\/$/, '');
        let orig: string | undefined;
        if (x === 'R' || x === 'C') orig = (tok[++i] || '').replace(/\/$/, '');
        entries.set(p, { x, y, orig });
        if (orig && x === 'R') renamedFrom.set(orig, p);
      }
      for (const file of files) {
        const absPath = path.isAbsolute(file) ? file : path.resolve(gitDir, file);
        const relToRepo = path.relative(gitDir, absPath);
        if (!relToRepo || relToRepo.startsWith('..') || path.isAbsolute(relToRepo)) continue;   // never touch the repo root or anything outside it
        const gitFileArg = relToRepo.replace(/\\/g, '/');
        if (handled.has(gitFileArg)) continue;
        const e = entries.get(gitFileArg.replace(/\/$/, ''));
        const movedTo = !e ? renamedFrom.get(gitFileArg) : undefined;
        if ((e && e.x === 'R' && e.orig) || movedTo) {
          // rolling back either half of a rename restores the old file and removes the new one
          const oldRel = e ? (e.orig as string) : gitFileArg;
          const newRel = e ? gitFileArg : (movedTo as string);
          track(await runGitResult(['reset', '-q', 'HEAD', '--', newRel, oldRel], gitDir), newRel);
          track(await runGitResult(['checkout', 'HEAD', '--', oldRel], gitDir), oldRel);
          const newAbs = path.resolve(gitDir, newRel);
          if (insidePath(gitDir, newAbs) && newAbs !== path.resolve(gitDir) && fs.existsSync(newAbs)) {
            await snapshotExisting(newAbs, 'Before rollback');
            await moveToTrash(newAbs);
          }
          handled.add(oldRel);
          handled.add(newRel);
          continue;
        }
        if (!e) continue;                                     // already clean: nothing to roll back
        const trimmedSt = e.x === '?' ? '??' : e.x === ' ' ? e.y : e.x;

        if (trimmedSt.startsWith('??')) {
          // Untracked: only delete if deleteLocalCopies is true
          if (deleteLocalCopies && fs.existsSync(absPath)) {
            await snapshotExisting(absPath, 'Before rollback');
            await moveToTrash(absPath);
          }
        } else if (trimmedSt.startsWith('A')) {
          // Staged newly added file: reset from index, optionally delete local copy
          track(await runGitResult(['reset', 'HEAD', '--', gitFileArg], gitDir), gitFileArg);
          if (deleteLocalCopies && fs.existsSync(absPath)) {
            await snapshotExisting(absPath, 'Before rollback');
            await moveToTrash(absPath);
          }
        } else {
          // Modified or deleted: checkout from HEAD
          if (fs.existsSync(absPath)) await snapshotExisting(absPath, 'Before rollback');
          track(await runGitResult(['checkout', 'HEAD', '--', gitFileArg], gitDir), gitFileArg);
        }
      }
    }
    refreshDiskDocs();
    res.writeHead(200);
    res.end(JSON.stringify({ success: failures.length === 0, output: failures.join('\n') }));
    return true;
  }

  if (pathname === '/api/git/file-at-head') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const filePath = url.searchParams.get('file') || '';
    const ref = url.searchParams.get('ref') || 'HEAD';
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, existsInHead: false, content: '' }));
      return true;
    }

    let relPath = path.isAbsolute(filePath) ? path.relative(gitDir, filePath) : filePath;
    relPath = relPath.replace(/\\/g, '/');

    try {
      assertRef(ref);
      const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(gitDir, relPath);
      const ext = path.extname(relPath).toLowerCase();
      const headBufR = await runGitBuffer(['show', `${ref}:${relPath}`], gitDir);
      const existsInHead = headBufR.ok;
      const headIsBinary = existsInHead && (Boolean(RAW_MIME_TYPES[ext]) || looksBinary(headBufR.buf));

      let localBuf: Buffer | null = null;
      let localExists = false;
      try {
        if (await exists(absPath)) {
          const st = await fs.promises.stat(absPath);
          if (st.isFile()) {
            localExists = true;
            localBuf = await fs.promises.readFile(absPath);
          }
        }
      } catch {}
      const localIsBinary = Boolean(localBuf && (Boolean(RAW_MIME_TYPES[ext]) || looksBinary(localBuf)));

      if (headIsBinary || localIsBinary) {
        const hasDiff = !existsInHead || !localBuf || Buffer.compare(headBufR.buf, localBuf) !== 0;
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          existsInHead,
          isBinary: true,
          localExists,
          headBytes: existsInHead ? headBufR.buf.length : 0,
          localBytes: localBuf ? localBuf.length : 0,
          content: '',
          hasDiff,
        }));
        return true;
      }

      const cleanHeadContent = existsInHead ? headBufR.buf.toString('utf8') : '';
      const localContent = (await readTextFile(absPath))?.text ?? '';
      const hasDiff = !existsInHead || (cleanHeadContent !== localContent);

      res.writeHead(200);
      res.end(JSON.stringify({
        success: true,
        existsInHead,
        localExists,
        isBinary: false,
        content: cleanHeadContent,
        hasDiff,
      }));
    } catch (err: any) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, existsInHead: false, content: '', error: err.message }));
    }
    return true;
  }

  if (pathname === '/api/git/raw-at-head') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const filePath = url.searchParams.get('file') || '';
    const ref = url.searchParams.get('ref') || 'HEAD';
    const gitDir = findGitRoot(repoPath);
    if (!gitDir) {
      res.writeHead(404);
      res.end('Repository not found');
      return true;
    }
    assertTrustedRepo(gitDir, 'preview revision in');
    let relPath = path.isAbsolute(filePath) ? path.relative(gitDir, filePath) : filePath;
    relPath = relPath.replace(/\\/g, '/');
    const absCheck = path.resolve(gitDir, relPath);
    if (!insidePath(gitDir, absCheck) || absCheck === path.resolve(gitDir)) {
      res.writeHead(403);
      res.end('Forbidden path');
      return true;
    }
    const ext = path.extname(relPath).toLowerCase();
    const contentType = RAW_MIME_TYPES[ext];
    if (!contentType) {
      res.writeHead(403);
      res.end('Unsupported binary preview format');
      return true;
    }
    try {
      assertRef(ref);
      const headBufR = await runGitBuffer(['show', `${ref}:${relPath}`], gitDir);
      if (!headBufR.ok) {
        res.writeHead(404);
        res.end('Revision not found');
        return true;
      }
      res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': headBufR.buf.length,
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Disposition': 'inline',
        'Content-Security-Policy':
          ext === '.pdf'
            ? "default-src 'self' 'unsafe-inline' blob: data:; object-src 'self' blob:"
            : "default-src 'none'; style-src 'unsafe-inline'",
      });
      res.end(headBufR.buf);
    } catch {
      res.writeHead(400);
      res.end('Invalid git ref');
    }
    return true;
  }

  // Git Blame / Annotate endpoint (Full line-porcelain parsing with caching)
  if (pathname === '/api/git/blame') {
    const repoPath = url.searchParams.get('path') || defaultDesktopDir;
    const filePath = url.searchParams.get('file') || '';
    const gitDir = findGitRoot(repoPath) || (filePath ? findGitRoot(path.dirname(filePath)) : null);
    if (!gitDir) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, isGit: false, lines: [] }));
      return true;
    }

    let relPath = path.isAbsolute(filePath) ? path.relative(gitDir, filePath) : filePath;
    relPath = relPath.replace(/\\/g, '/');
    const absPath = path.isAbsolute(filePath) ? filePath : path.resolve(gitDir, relPath);
    assertReadable(absPath);
    if (!insidePath(gitDir, absPath)) {
      res.writeHead(403);
      res.end(JSON.stringify({ success: false, error: 'File outside repository' }));
      return true;
    }

    if (!(await exists(absPath))) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, isGit: true, untracked: true, lines: [] }));
      return true;
    }

    try {
      const stat = await fs.promises.stat(absPath);
      const [headR, userR] = await Promise.all([
        runGitResult(['rev-parse', 'HEAD'], gitDir),
        userNameCache.has(gitDir) ? Promise.resolve(null) : runGitResult(['config', 'user.name'], gitDir),
      ]);
      const head = headR.out.trim();
      if (userR) userNameCache.set(gitDir, userR.out.trim());
      const userName = userNameCache.get(gitDir) ?? '';
      const cacheKey = `${gitDir}:${relPath}`;
      const cached = blameCache.get(cacheKey);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.head === head) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, isGit: true, lines: cached.lines, content: cached.content, userName }));
        return true;
      }

      // Deduplicate concurrent requests for the same file (rapid tab-switching fires multiple
      // simultaneous blame requests; coalesce them into a single git blame process).
      const inflightKey = cacheKey;
      let work = blameInflight.get(inflightKey);
      if (!work) {
        work = (async () => {
          const contentBefore = (await readTextFile(absPath))?.text ?? '';
          let r = await runGitResult(['blame', '--line-porcelain', '--', relPath], gitDir);
          if (!r.ok) r = await runGitResult(['blame', '--line-porcelain', 'HEAD', '--', relPath], gitDir);
          return { contentBefore, r };
        })().finally(() => blameInflight.delete(inflightKey));
        blameInflight.set(inflightKey, work);
      }
      const { contentBefore, r } = await work;
      if (!r.ok) {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, isGit: true, untracked: true, lines: [] }));
        return true;
      }
      const lines = parseGitBlamePorcelain(r.out);
      if (((await readTextFile(absPath))?.text ?? '') === contentBefore) {
        blameCache.set(cacheKey, { mtimeMs: stat.mtimeMs, head, lines, content: contentBefore });
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, isGit: true, lines, content: contentBefore, userName }));
    } catch (err: any) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, isGit: true, lines: [], error: err.message }));
    }
    return true;
  }

  // ---------------- Hunk stage / unstage / revert (the hunk containing `line`) ----------------
  if (pathname === '/api/git/hunk') {
    const { repoPath, file, line, action } = await getBody();
    const gitDir = findGitRoot(repoPath || '') || repoPath;
    const fail = (status: number, output: string) => { res.writeHead(status); res.end(JSON.stringify({ success: false, output })); return true; };
    if (!gitDir || !['stage', 'unstage', 'revert'].includes(action) || !Number.isInteger(line) || line < 1) return fail(400, 'Invalid request');
    const abs = path.resolve(gitDir, String(file || ''));
    if (!insidePath(gitDir, abs) || abs === path.resolve(gitDir)) return fail(400, 'Invalid file');
    assertWritable(abs);
    const rel = path.relative(gitDir, abs).replace(/\\/g, '/');
    const diff = await runGitResult(['diff', '-U0', '--no-color', '--no-ext-diff', ...(action === 'unstage' ? ['--cached'] : []), '--', rel], gitDir);
    if (!diff.ok) return fail(200, (diff.err || diff.out).trim() || 'git diff failed');
    const at = diff.out.indexOf('\n@@');
    if (at < 0) return fail(200, action === 'unstage' ? 'No staged changes in this file' : 'No unstaged changes in this file (add untracked files first)');
    const header = diff.out.slice(0, at + 1);
    const hit = diff.out.slice(at + 1).split(/^(?=@@ )/m).find((h) => {
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(h);
      if (!m) return false;
      const start = Number(m[1]), len = m[2] === undefined ? 1 : Number(m[2]);
      return len === 0 ? (line === start || line === start + 1) : (line >= start && line < start + len);
    });
    if (!hit) return fail(200, 'No change at the cursor line');
    const patch = header + (hit.endsWith('\n') ? hit : hit + '\n');
    const args = action === 'stage' ? ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn']
      : action === 'unstage' ? ['apply', '-R', '--cached', '--unidiff-zero', '--whitespace=nowarn']
      : ['apply', '-R', '--unidiff-zero', '--whitespace=nowarn'];
    if (action === 'revert') await snapshotExisting(abs, 'Before revert hunk');   // Local History = undo
    const r = await runGitWithInput(args, gitDir, patch);
    if (r.ok && action === 'revert') notifyWatchedFiles([{ path: abs, type: 2 }]);
    res.writeHead(200);
    res.end(JSON.stringify({ success: r.ok, output: (r.out + r.err).trim() }));
    return true;
  }

  return false;
}
