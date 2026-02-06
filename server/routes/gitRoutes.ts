import type { RouteContext } from './routeContext';
import { assertTrustedRepo } from '../core/security';
import { GIT_NO_REPO } from '../services/gitService';
import { handleGitBasicRoutes } from './git/basicRoutes';
import { handleGitBranchRemoteRoutes } from './git/branchRemoteRoutes';
import { handleGitHistoryMergeRoutes } from './git/historyMergeRoutes';

export async function handleGitRoutes(ctx: RouteContext): Promise<boolean> {
  const { req, res, url, pathname, getBody } = ctx;
  if (!pathname.startsWith('/api/git/')) {
    return false;
  }

  // every git endpoint operates on a folder the user opened (clone creates its own target)
  if (!GIT_NO_REPO.has(pathname)) {
    const body = req.method === 'POST' ? await getBody() : undefined;
    const bodyTarget = body?.repoPath;
    const queryTarget = url.searchParams.get('path');
    const okStr = (t: unknown): t is string => typeof t === 'string' && !!t;
    const targets = [bodyTarget, body?.path, queryTarget].filter(okStr);
    if (!targets.length || [bodyTarget, body?.path].some((t) => t !== undefined && !okStr(t))) {   // no path used to mean "skip the check, run on the Desktop"
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, output: 'repoPath is required', error: 'repoPath is required' }));
      return true;
    }
    for (const t of targets) assertTrustedRepo(t, 'run git commands in');        // handlers read either source: validate both
  }

  if (await handleGitBasicRoutes(ctx)) return true;
  if (await handleGitBranchRemoteRoutes(ctx)) return true;
  if (await handleGitHistoryMergeRoutes(ctx)) return true;

  return false;
}
