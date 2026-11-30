import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import type { RouteContext } from '../routeContext';
import { getActiveWorkspace, setActiveWorkspace, insidePath, workspaceOf } from '../../core/state';
import {
  isBroadRoot,
  rememberWorkspace,
  pushRecent,
  trustedRoots,
  assertTrusted,
  assertWritable,
  assertReadable,
  markOpened,
} from '../../core/security';
import {
  exists,
  writeFileSerial,
  applyLspTextEdits,
  readDirectoryTree,
  editorConfigFor,
} from '../../core/fsHelpers';
import { readTextFile, decodeBuffer } from '../../fs/fileIO';
import { openPreviewFile } from '../../platform/platform';
import { recordSnapshot, ensureBaseline } from '../../fs/localHistory';
import { watchRoot, watchDirectory } from '../../fs/workspaceWatch';
import { warmupWorkspace, notifyWatchedFiles, notifyDocumentSaved, updateJavaProjectConfig } from '../../lsp/lspManager';

export const RAW_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.pdf': 'application/pdf',
};

export async function handleFsFileIoRoutes({ res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  // Filesystem Endpoints
  if (pathname === '/api/fs/tree') {
    const rootPath = url.searchParams.get('path') || '';
    assertTrusted(rootPath, 'list');         // the client calls /api/fs/grant first; the tree can no longer whitelist any path itself
    if (fs.existsSync(rootPath) && !isBroadRoot(rootPath)) {
      pushRecent(rootPath);
      watchRoot(rootPath);
    }
    if (rootPath && rootPath !== getActiveWorkspace() && !isBroadRoot(rootPath) && fs.existsSync(rootPath)) {
      setActiveWorkspace(rootPath);
      rememberWorkspace(rootPath);
      warmupWorkspace(rootPath, true);        // boot the servers now, before the first keystroke (spawns are de-duplicated)
    }
    const maxDepth = Math.min(3, Math.max(0, parseInt(url.searchParams.get('depth') || '1', 10) || 1));   // deeper levels are fetched lazily via /api/fs/children
    const expand = new Set(url.searchParams.getAll('expand').slice(0, 60).filter((p) => insidePath(rootPath, p)));
    const tree = await readDirectoryTree(rootPath, maxDepth, 0, expand);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, tree }));
    return true;
  }

  if (pathname === '/api/fs/children') {
    const folderPath = url.searchParams.get('path') || '';
    if (!folderPath || !fs.existsSync(folderPath)) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, children: [] }));
      return true;
    }
    assertTrusted(folderPath, 'list');
    watchDirectory(folderPath);
    const children = await readDirectoryTree(folderPath, 0, 0);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, children }));
    return true;
  }

  if (pathname === '/api/fs/read') {
    const filePath = url.searchParams.get('path');
    if (filePath) assertReadable(filePath);          // trust first: no existence oracle for paths outside the project
    if (!filePath || !(await exists(filePath))) {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, error: 'File not found' }));
      return true;
    }
    const stat = await fs.promises.stat(filePath);
    const maxBytes = (Number(process.env.JETIDE_MAX_FILE_MB) || 5) * 1024 * 1024;
    if (stat.isDirectory() || stat.size > maxBytes) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, tooLarge: true, error: `File is too large to edit (${(stat.size / 1048576).toFixed(1)} MB)` }));
      return true;
    }
    const buf = await fs.promises.readFile(filePath);
    const dec = decodeBuffer(buf, url.searchParams.get('encoding') || undefined);
    if ('binary' in dec) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, binary: true, error: 'Binary file - not shown in the editor' }));
      return true;
    }
    if ('error' in dec) {
      res.writeHead(200);
      res.end(JSON.stringify({ success: false, error: dec.error }));
      return true;
    }
    if (trustedRoots().some((r) => insidePath(r, filePath))) {
      markOpened(filePath);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, content: dec.text, mtimeMs: stat.mtimeMs, encoding: dec.encoding, bom: dec.bom }));
    return true;
  }

  if (pathname === '/api/fs/raw') {
    const filePath = url.searchParams.get('path');
    if (filePath) assertReadable(filePath);          // trust first: no existence oracle for paths outside the project
    if (!filePath || !(await exists(filePath))) {
      res.writeHead(404);
      res.end('File not found');
      return true;
    }
    const stat = await fs.promises.stat(filePath);
    if (stat.isDirectory()) {
      res.writeHead(400);
      res.end('Path is a directory');
      return true;
    }
    const ext = path.extname(filePath).toLowerCase();
    const contentType = RAW_MIME_TYPES[ext];
    if (!contentType) {
      res.writeHead(403);
      res.end('Only image and PDF preview is supported on raw endpoint');
      return true;
    }
    const headers: Record<string, string | number> = {
      'Content-Type': contentType,
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
      'Content-Security-Policy':
        ext === '.pdf'
          ? "default-src 'self' 'unsafe-inline' blob: data:; object-src 'self' blob:"
          : "default-src 'none'; style-src 'unsafe-inline'",
    };
    res.writeHead(200, headers);
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => { try { res.destroy(); } catch {} });
    res.on('close', () => { try { stream.destroy(); } catch {} });
    stream.pipe(res);
    return true;
  }

  if (pathname === '/api/fs/open-external') {
    const body = await getBody();
    const filePath = typeof body.path === 'string' ? body.path : '';
    if (!filePath) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'path is required' }));
      return true;
    }
    assertReadable(filePath);
    if (!(await exists(filePath))) {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, error: 'File not found' }));
      return true;
    }
    const stat = await fs.promises.stat(filePath);
    const ext = path.extname(filePath).toLowerCase();
    if (stat.isDirectory() || !RAW_MIME_TYPES[ext]) {
      res.writeHead(403);
      res.end(JSON.stringify({ success: false, error: 'Only previewable document and image files can be opened externally' }));
      return true;
    }
    openPreviewFile(filePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/fs/write') {
    const body = await getBody();
    const { filePath, content, baseMtime, force, encoding, bom } = body;
    if (typeof filePath !== 'string' || !filePath || typeof content !== 'string') {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'filePath and content are required' }));
      return true;
    }
    assertWritable(filePath);
    const diskStat: fs.Stats | null = await fs.promises.stat(filePath).catch(() => null);
    const existedBefore = !!diskStat;
    if (!diskStat && !force && typeof baseMtime === 'number') {   // the editor knew this file; it was deleted outside
      res.writeHead(409);
      res.end(JSON.stringify({ success: false, conflict: true, deleted: true }));
      return true;
    }
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    if (diskStat && !force && typeof baseMtime === 'number' && diskStat.mtimeMs > baseMtime + 2 && diskStat.size < 8 * 1024 * 1024) {
      // changed on disk since the editor read it: only a conflict when the content really differs
      const onDisk = await readTextFile(filePath);
      if (!onDisk || onDisk.text !== content) {
        res.writeHead(409);
        res.end(JSON.stringify({ success: false, conflict: true, mtimeMs: diskStat.mtimeMs }));
        return true;
      }
    }
    markOpened(filePath);
    if (existedBefore) await ensureBaseline(filePath);        // what is on disk BEFORE the first overwrite (not on every read)
    await recordSnapshot(filePath, content);
    await writeFileSerial(filePath, content, {
      encoding: typeof encoding === 'string' && encoding ? encoding : undefined,
      bom: typeof bom === 'boolean' ? bom : undefined,
    });
    if (typeof content === 'string') notifyDocumentSaved(filePath, content);
    const isBuildFile = /^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|package\.json|tsconfig.*\.json|jsconfig\.json|cargo\.toml|go\.(mod|sum)|pyproject\.toml|requirements\.txt|tailwind\.config\.\w+)$/i.test(path.basename(filePath));
    if (!existedBefore || isBuildFile) notifyWatchedFiles([{ path: filePath, type: existedBefore ? 2 : 1 }]);
    // pom.xml / build.gradle changed: make JDT.LS re-resolve the classpath (no restart, no red imports)
    if (/^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?)$/i.test(path.basename(filePath))) updateJavaProjectConfig(workspaceOf(filePath), filePath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, mtimeMs: (await fs.promises.stat(filePath)).mtimeMs }));
    return true;
  }

  if (pathname === '/api/fs/mtimes') {
    const { paths } = await getBody();
    const mtimes: Record<string, number | null> = {};
    for (const p of Array.isArray(paths) ? paths.slice(0, 500) : []) {
      try {
        assertReadable(String(p));
        mtimes[String(p)] = (await fs.promises.stat(String(p))).mtimeMs;
      } catch {
        mtimes[String(p)] = null;
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, mtimes }));
    return true;
  }

  if (pathname === '/api/fs/editorconfig') {
    const file = url.searchParams.get('file');
    if (!file) { res.writeHead(400); res.end('{"success":false}'); return true; }
    const cfg = await editorConfigFor(file);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, config: cfg }));
    return true;
  }

  if (pathname === '/api/fs/apply-text-edits') {
    const { changes } = await getBody();
    const written: string[] = [];
    for (const [uri, edits] of Object.entries<any[]>(changes || {})) {
      let fp = '';
      try { fp = fileURLToPath(uri); assertWritable(fp); } catch { continue; }
      if (!fs.existsSync(fp)) continue;
      const tf = await readTextFile(fp);
      if (!tf) continue;
      await writeFileSerial(fp, applyLspTextEdits(tf.text, edits), { encoding: tf.encoding, bom: tf.bom });
      written.push(fp);
    }
    notifyWatchedFiles(written.map((p) => ({ path: p, type: 2 as const })));
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, files: written }));
    return true;
  }

  return false;
}
