import type { RouteContext } from './routeContext';
import { handleFsFileIoRoutes } from './fs/fileIoRoutes';
import { handleFsMutationRoutes } from './fs/mutationRoutes';
import { handleFsSearchAndHistoryRoutes } from './fs/searchAndHistoryRoutes';

export async function handleFsRoutes(ctx: RouteContext): Promise<boolean> {
  const { pathname } = ctx;
  if (!pathname.startsWith('/api/fs/') && !pathname.startsWith('/api/java/') && !pathname.startsWith('/api/history/')) {
    return false;
  }

  if (await handleFsFileIoRoutes(ctx)) return true;
  if (await handleFsMutationRoutes(ctx)) return true;
  if (await handleFsSearchAndHistoryRoutes(ctx)) return true;

  return false;
}
