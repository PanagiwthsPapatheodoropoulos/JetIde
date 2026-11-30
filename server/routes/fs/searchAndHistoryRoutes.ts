import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as zlib from 'zlib';
import { promisify } from 'util';
const gzipAsync = promisify(zlib.gzip);
import type { RouteContext } from '../routeContext';
import {
  defaultDesktopDir,
  fileListCache,
  findRows,
  getRecentProjectsCache,
  setRecentProjectsCache,
  insidePath,
} from '../../core/state';
import {
  isBroadRoot,
  isSensitiveLocation,
  grantRoot,
  loadRecent,
  assertTrusted,
  assertWritable,
  assertReadable,
  markOpened,
  grantAllowed,
} from '../../core/security';
import {
  mapLimit,
  isDirAsync,
  writeFileSerial,
  detectProjectType,
  openNativeFolderPicker,
  openNativeFilePicker,
} from '../../core/fsHelpers';
import { isExcludedDir } from '../../fs/excludes';
import { normPathKey, allowRead } from '../../security/trustStore';
import { readTextFile } from '../../fs/fileIO';
import { recordSnapshot, snapshotExisting, listSnapshots, readSnapshot, labelSnapshot } from '../../fs/localHistory';
import { watchRoot } from '../../fs/workspaceWatch';
import { notifyWatchedFiles, lspWorkspaceSymbols } from '../../lsp/lspManager';
import { searchWorkspaceFiles, listFilesAsync, indexWorkspaceSymbols } from '../../languageEngine/languageDefinitionEngine';
import { fuzzyScore } from '../../platform/fuzzy';
import { revealInFileManager } from '../../platform/platform';
import { regexIsSafe } from '../../security/safeRegex';
import { RegexRunner } from '../../platform/regexWorker';

export async function handleFsSearchAndHistoryRoutes({ req, res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  if (pathname === '/api/fs/recent-projects') {
    const recentProjectsCache = getRecentProjectsCache();
    if (recentProjectsCache && Date.now() - recentProjectsCache.t < 10_000) {
      res.writeHead(200); res.end(recentProjectsCache.body); return true;
    }
    const extra = String(process.env.JETIDE_PROJECT_ROOTS || '').split(path.delimiter).filter(Boolean);
    const recents = loadRecent().filter((r) => fs.existsSync(r));
    // scan the folders YOU keep projects in (parents of recent workspaces), not a guessed list of names
    const roots = [...new Set([defaultDesktopDir, ...extra, ...recents.map((r) => path.dirname(r))])].filter((r) => fs.existsSync(r));
    const projects: any[] = [];
    const seenProj = new Set<string>();
    for (const root of roots) {
      const isDesktop = root === defaultDesktopDir;
      let entries: fs.Dirent[] = [];
      try { entries = await fs.promises.readdir(root, { withFileTypes: true }); } catch { continue; }
      const dirs = entries.filter((ent) => ent.isDirectory() && !ent.name.startsWith('.') && !isExcludedDir(ent.name, root) && ent.name !== '$RECYCLE.BIN');
      const found = await mapLimit(dirs, 16, async (ent) => {
        const fullPath = path.join(root, ent.name);
        const desc = await detectProjectType(fullPath);
        if (!isDesktop && desc === 'Project Folder') return null;
        const st = await fs.promises.stat(fullPath).catch(() => null);
        return st ? { name: ent.name, path: fullPath, desc, mtime: st.mtimeMs } : null;
      });
      for (const p of found) {
        if (!p) continue;
        const k = p.path.toLowerCase();
        if (seenProj.has(k)) continue;
        seenProj.add(k);
        projects.push(p);
      }
    }
    projects.sort((a, b) => b.mtime - a.mtime);
    const body = JSON.stringify({ success: true, projects: projects.slice(0, 60) });
    setRecentProjectsCache({ t: Date.now(), body });
    res.writeHead(200);
    res.end(body);
    return true;
  }

  if (pathname === '/api/fs/browse') {
    const home = os.homedir();
    const roots: Array<{ name: string; path: string }> = [{ name: 'Home', path: home }];
    const seenRoots = new Set<string>([normPathKey(home)]);
    const addRoot = async (name: string, p: string) => {
      const k = normPathKey(p);
      if (seenRoots.has(k) || !(await isDirAsync(p))) return;
      seenRoots.add(k);
      roots.push({ name, path: p });
    };
    await addRoot('Desktop', defaultDesktopDir);
    for (const d of ['Documents', 'Downloads']) await addRoot(d, path.join(home, d));
    // the folders YOU keep projects in: parents of recently opened workspaces
    for (const r of loadRecent().slice(0, 8)) await addRoot(path.basename(path.dirname(r)) || path.dirname(r), path.dirname(r));
    if (process.platform === 'win32') {
      const letters = Array.from({ length: 24 }, (_, i) => `${String.fromCharCode(67 + i)}:\\`);
      const present = await Promise.all(letters.map((d) => isDirAsync(d)));
      letters.forEach((d, i) => { if (present[i]) roots.push({ name: d, path: d }); });
    } else roots.push({ name: '/', path: '/' });

    let target = path.resolve(url.searchParams.get('path') || home);
    while (!(await isDirAsync(target)) && path.dirname(target) !== target) target = path.dirname(target);   // deleted folder: nearest existing parent
    if (!(await isDirAsync(target))) target = home;
    if (isSensitiveLocation(target)) {
      res.writeHead(403);
      res.end(JSON.stringify({ success: false, error: 'Access to sensitive system or credential directory is denied' }));
      return true;
    }

    let dirents: fs.Dirent[] = [];
    try { dirents = await fs.promises.readdir(target, { withFileTypes: true }); } catch {}
    const HIDE = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information']);
    const MARKERS: string[][] = [['.git', 'Git'], ['pom.xml', 'Maven'], ['build.gradle', 'Gradle'], ['package.json', 'Node'], ['Cargo.toml', 'Rust'], ['go.mod', 'Go'], ['pyproject.toml', 'Python'], ['requirements.txt', 'Python']];
    const showFiles = url.searchParams.get('files') === '1' || url.searchParams.get('all') === '1';
    const entries = await mapLimit(
      dirents
        .filter((e) => (e.isDirectory() || (showFiles && e.isFile())) && !e.name.startsWith('.') && !HIDE.has(e.name))
        .sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
          return a.name.localeCompare(b.name);
        })
        .slice(0, 500),
      24,
      async (e) => {
        const isDir = e.isDirectory();
        const full = path.join(target, e.name);
        let project: string | undefined;
        if (isDir) {
          const names = new Set(await fs.promises.readdir(full).catch(() => [] as string[]));
          const kinds = [...new Set(MARKERS.filter(([f]) => names.has(f)).map(([, label]) => label))];
          project = kinds.slice(0, 2).join(' · ') || undefined;
        }
        return { name: e.name, path: full, isDir, project };
      });
    const parent = path.dirname(target) !== target ? path.dirname(target) : null;
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: target, parent, roots, entries }));
    return true;
  }

  if (pathname === '/api/fs/suggest') {
    const home = os.homedir();
    let raw = (url.searchParams.get('prefix') || '').trim();
    const cwdParam = (url.searchParams.get('cwd') || '').trim();
    if (raw.startsWith('~')) raw = path.join(home, raw.slice(1));

    // If prefix is empty but cwd is valid, suggest contents of cwd
    if (!raw && cwdParam && (await isDirAsync(cwdParam))) {
      raw = cwdParam;
    }

    if (!raw) {
      const places: Array<{ name: string; path: string; isDir: boolean }> = [
        { name: 'Desktop', path: defaultDesktopDir, isDir: true },
        { name: 'Home', path: home, isDir: true },
        { name: 'Documents', path: path.join(home, 'Documents'), isDir: true },
        { name: 'Downloads', path: path.join(home, 'Downloads'), isDir: true },
      ];
      if (process.platform === 'win32') {
        const letters = Array.from({ length: 24 }, (_, i) => `${String.fromCharCode(67 + i)}:\\`);
        for (const l of letters) {
          if (await isDirAsync(l)) places.push({ name: l, path: l, isDir: true });
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, dir: '', token: '', suggestions: places }));
      return true;
    }

    // If raw is relative and cwd is provided, resolve against cwd
    if (cwdParam && !path.isAbsolute(raw) && !/^[a-zA-Z]:/.test(raw) && (await isDirAsync(cwdParam))) {
      raw = path.resolve(cwdParam, raw);
    }

    let dir = raw;
    let token = '';
    if (/[\\/]$/.test(raw)) {
      dir = raw;
      token = '';
    } else if (cwdParam && raw.toLowerCase() === cwdParam.toLowerCase()) {
      dir = raw;
      token = '';
    } else {
      dir = path.dirname(raw);
      token = path.basename(raw).toLowerCase();
    }

    if (process.platform === 'win32' && /^[a-zA-Z]:$/.test(raw)) {
      dir = raw + '\\';
      token = '';
    }

    if (!(await isDirAsync(dir))) {
      if (await isDirAsync(raw)) {
        dir = raw;
        token = '';
      } else {
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, dir, token, suggestions: [] }));
        return true;
      }
    }
    if (isSensitiveLocation(dir)) {
      res.writeHead(403);
      res.end(JSON.stringify({ success: false, error: 'Access to sensitive system or credential directory is denied' }));
      return true;
    }

    const HIDE = new Set(['node_modules', '$RECYCLE.BIN', 'System Volume Information', '.git']);
    let dirents: fs.Dirent[] = [];
    try { dirents = await fs.promises.readdir(dir, { withFileTypes: true }); } catch {}

    const sep = dir.includes('/') && !dir.includes('\\') ? '/' : '\\';
    const cleanDir = dir.endsWith(sep) ? dir : dir + sep;

    const matched = dirents
      .filter((d) => !HIDE.has(d.name) && !d.name.startsWith('.') && (!token || d.name.toLowerCase().includes(token)))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        const aStarts = a.name.toLowerCase().startsWith(token);
        const bStarts = b.name.toLowerCase().startsWith(token);
        if (aStarts !== bStarts) return aStarts ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
      .slice(0, 30)
      .map((d) => ({
        name: d.name,
        path: cleanDir + d.name + (d.isDirectory() ? sep : ''),
        isDir: d.isDirectory(),
        ext: d.name.split('.').pop()?.toLowerCase() || '',
      }));

    res.writeHead(200);
    res.end(JSON.stringify({ success: true, dir, token, suggestions: matched }));
    return true;
  }

  if (pathname === '/api/fs/grant') {
    const { path: p } = await getBody();
    const abs = typeof p === 'string' && p ? path.resolve(p) : '';
    let stat: fs.Stats | null = null;
    try { stat = abs ? fs.statSync(abs) : null; } catch {}
    if (!stat || isBroadRoot(abs)) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Choose a project folder or file (not a drive root, your home or Desktop folder)' }));
      return true;
    }
    if (!(await grantAllowed(abs))) {
      res.writeHead(403);
      res.end(JSON.stringify({ success: false, error: 'Access to this location was not approved' }));
      return true;
    }
    if (stat.isDirectory()) {
      grantRoot(abs);
      watchRoot(abs);
    } else {
      markOpened(abs);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: abs }));
    return true;
  }

  if (pathname === '/api/fs/pick-folder') {
    const selectedPath = await openNativeFolderPicker();
    if (selectedPath) {
      const abs = path.resolve(selectedPath);
      if (!isBroadRoot(abs)) {
        grantRoot(abs);
        watchRoot(abs);
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: selectedPath }));
    return true;
  }

  if (pathname === '/api/fs/pick-file') {
    const selectedPath = await openNativeFilePicker();
    if (selectedPath) markOpened(selectedPath);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: selectedPath }));
    return true;
  }

  if (pathname === '/api/fs/reveal') {
    const b = req.method === 'POST' ? await getBody() : {};
    const targetPath = b.path || url.searchParams.get('path') || '';
    if (targetPath) {
      assertReadable(targetPath);          // the API error handler answers 403
      revealInFileManager(targetPath);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/history/list') {
    const file = url.searchParams.get('file');
    if (!file) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file is required' })); return true; }
    assertReadable(file);
    const snapshots = await listSnapshots(file);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, snapshots }));
    return true;
  }

  if (pathname === '/api/history/get') {
    const file = url.searchParams.get('file');
    const id = url.searchParams.get('id');
    if (!file || !id) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file and id are required' })); return true; }
    assertReadable(file);
    const buf = await readSnapshot(file, id);
    if (!buf) {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, error: 'Snapshot not found' }));
      return true;
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, content: buf.toString('utf8') }));
    return true;
  }

  if (pathname === '/api/history/label') {
    const { file, id, label } = await getBody();
    if (!file || !id) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file and id are required' })); return true; }
    assertWritable(file);
    const ok = await labelSnapshot(file, String(id), typeof label === 'string' ? label.slice(0, 120) : undefined);
    res.writeHead(ok ? 200 : 404);
    res.end(JSON.stringify({ success: ok }));
    return true;
  }

  if (pathname === '/api/history/snapshot') {
    const { file, content, label } = await getBody();
    if (!file || typeof content !== 'string') { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file and content are required' })); return true; }
    assertWritable(file);
    await recordSnapshot(file, content, typeof label === 'string' ? label.slice(0, 120) : 'Snapshot');
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/history/restore') {
    const { file, id } = await getBody();
    if (!file || !id) { res.writeHead(400); res.end(JSON.stringify({ success: false, error: 'file and id are required' })); return true; }
    assertWritable(file);
    const buf = await readSnapshot(file, id);
    if (!buf) {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, error: 'Snapshot not found' }));
      return true;
    }
    await snapshotExisting(file, 'Before rollback');
    await writeFileSerial(file, buf.toString('utf8'));
    notifyWatchedFiles([{ path: path.resolve(file), type: 2 }]);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/fs/symbols') {
    const root = url.searchParams.get('path') || '';
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const out: Array<{ name: string; kind: string; filePath: string; line: number; column: number; rank: number }> = [];
    if (root) {
      assertTrusted(root, 'search symbols in');
      if (q && fs.existsSync(root) && !isBroadRoot(root)) {
      const rank = (n: string) => { const l = n.toLowerCase(); return l === q ? 0 : l.startsWith(q) ? 1 : l.includes(q) ? 2 : -1; };
      const seen = new Set<string>();
      // 1) real servers (any language that has one)
      for (const s of await lspWorkspaceSymbols(root, url.searchParams.get('q') || '')) {
        const r = rank(s.name);
        if (r < 0) continue;
        seen.add(`${s.filePath.toLowerCase()}:${s.line}:${s.name}`);
        out.push({ name: s.name, kind: s.kind, filePath: s.filePath, line: s.line, column: s.column, rank: r });
        allowRead(s.filePath);
      }
      // 2) cold index fills the rest (servers still booting / languages without a server)
      for (const [name, defs] of indexWorkspaceSymbols(root).symbols) {
        const r = rank(name);
        if (r < 0) continue;
        for (const d of defs) {
          if (seen.has(`${d.filePath.toLowerCase()}:${d.line}:${name}`)) continue;
          out.push({ name, kind: d.kind, filePath: d.filePath, line: d.line, column: d.column, rank: r + 3 });
          allowRead(d.filePath);
        }
        if (out.length > 400) break;
      }
      out.sort((a, b) => a.rank - b.rank || a.name.length - b.name.length);
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, symbols: out.slice(0, 50) }));
    return true;
  }

  if (pathname === '/api/fs/find-files') {
    const root = url.searchParams.get('path') || '';
    const q = (url.searchParams.get('q') || '').trim();
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    let out: Array<{ name: string; path: string }> = [];
    if (root) {
      assertTrusted(root, 'list files in');
      if (fs.existsSync(root) && !isBroadRoot(root)) {
      const files = await listFilesAsync(root);
      let rows = findRows.get(root);
      if (!rows || rows.src !== files) {
        rows = { src: files, items: files.map((p) => { const nm = path.basename(p); return { name: nm, nameL: nm.toLowerCase(), path: p, pathL: p.toLowerCase() }; }) };
        findRows.set(root, rows);
      }
      const items = rows.items;
      if (!q) out = items.slice(0, limit).map((r) => ({ name: r.name, path: r.path }));
      else {
        const ql = q.toLowerCase();
        const hits: Array<{ i: number; s: number }> = [];
        for (let i = 0; i < items.length; i++) {
          const r = items[i];
          const s = Math.max(fuzzyScore(q, r.name, ql, r.nameL) * 2, fuzzyScore(q, r.path, ql, r.pathL));
          if (s >= 0) hits.push({ i, s });
        }
        hits.sort((a, b) => b.s - a.s || items[a.i].name.localeCompare(items[b.i].name));
        out = hits.slice(0, limit).map(({ i }) => ({ name: items[i].name, path: items[i].path }));
      }
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, files: out }));
    return true;
  }

  if (pathname === '/api/fs/list-files') {
    const root = url.searchParams.get('path') || '';
    let files: string[] = [];
    if (root) {
      assertTrusted(root, 'list files in');
      if (fs.existsSync(root) && !isBroadRoot(root)) {
      const hit = fileListCache.get(root);
      if (hit && Date.now() - hit.t < 3_000) files = hit.files;
      else {
        files = (await listFilesAsync(root)).slice(0, 50000);
        if (fileListCache.size > 20) fileListCache.clear();
        fileListCache.set(root, { t: Date.now(), files });
      }
      }
    }
    const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
    const limit = Math.min(50000, Math.max(1, Number(url.searchParams.get('limit')) || 20000));
    const page = files.slice(offset, offset + limit).map((f) => ({ name: path.basename(f), path: f }));
    const body = Buffer.from(JSON.stringify({ success: true, files: page, total: files.length, hasMore: offset + limit < files.length }));
    if (body.length > 8192 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      res.writeHead(200, { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
      res.end(await gzipAsync(body));
    } else {
      res.writeHead(200);
      res.end(body);
    }
    return true;
  }

  // Find in Files (Ctrl+Shift+F)
  if (pathname === '/api/fs/grep') {
    const body = await getBody();
    const { workspacePath, query, isRegex, fileMask } = body;
    assertTrusted(workspacePath, 'search in');
    if (isRegex && (typeof query !== 'string' || !regexIsSafe(query))) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'This regular expression can backtrack catastrophically (nested quantifiers). Simplify it.' }));
      return true;
    }
    const caseSensitive = body.caseSensitive ?? body.isCaseSensitive ?? false;
    let aborted = false;                                  // client typed another character: stop scanning
    res.on('close', () => { if (!res.writableFinished) aborted = true; });
    const limit = Math.min(5000, Math.max(1, Number(body.limit) || 250));
    const matches = isBroadRoot(workspacePath || '') ? [] : await searchWorkspaceFiles(workspacePath, query, caseSensitive, isRegex, fileMask, limit, () => aborted);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, matches }));
    return true;
  }

  // Replace in Files (Ctrl+Shift+R)
  if (pathname === '/api/fs/replace-in-files') {
    const body = await getBody();
    const { workspacePath, query, replacement = '', isRegex, fileMask, filePaths, dryRun } = body;
    const caseSensitive = body.caseSensitive ?? body.isCaseSensitive ?? false;
    assertTrusted(workspacePath, 'replace in');
    const flags = caseSensitive ? 'gm' : 'gim';
    try {
      new RegExp(isRegex ? query : String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
    } catch (e: any) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: `Invalid regular expression: ${e.message}` }));
      return true;
    }
    if (isRegex && !regexIsSafe(String(query))) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'This regular expression can backtrack catastrophically (nested quantifiers). Simplify it.' }));
      return true;
    }
    const explicitTargets = Array.isArray(filePaths) && filePaths.length > 0;
    const matches = (dryRun === true || !explicitTargets) && !isBroadRoot(workspacePath || '')
      ? await searchWorkspaceFiles(workspacePath, query, caseSensitive, isRegex, fileMask, 1_000_000)
      : [];
    const runner = new RegexRunner(isRegex ? String(query) : String(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags, String(replacement), !isRegex);
    res.on('close', () => runner.close());
    if (dryRun === true) {                       // preview: nothing is written
      const byFile = new Map<string, { filePath: string; relPath: string; count: number; samples: Array<{ line: number; before: string; after: string }> }>();
      for (const m of matches) {
        let f = byFile.get(m.filePath);
        if (!f) { f = { filePath: m.filePath, relPath: m.relPath, count: 0, samples: [] }; byFile.set(m.filePath, f); }
        f.count++;
        if (f.samples.length < 3) {
          const before = m.lineContent.slice(0, 2000);
          const out = await runner.run(before);
          f.samples.push({ line: m.line, before, after: out ? out.next : '(preview unavailable: pattern too slow)' });
        }
      }
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, files: [...byFile.values()].slice(0, 2000), total: matches.length }));
      return true;
    }
    const targets = Array.isArray(filePaths) && filePaths.length
      ? new Set<string>((filePaths as string[]).filter((f) => insidePath(workspacePath, f)))
      : new Set<string>(matches.map(m => m.filePath));
    const changedFiles: string[] = [];
    const skipped: string[] = [];
    let totalReplacements = 0;
    for (const fp of targets) {
      try {
        assertWritable(fp);
        const st = await fs.promises.stat(fp);
        if (!st.isFile() || st.size > 8 * 1024 * 1024) continue;
        const tf = await readTextFile(fp);
        if (!tf) continue;                    // binary / not decodable: never touch it
        const content = tf.text;
        const out = await runner.run(content);                 // worker thread, killed after 2.5 s
        if (!out) { skipped.push(fp); continue; }
        const { count, next } = out;
        if (!count || next === content) continue;
        if ((await fs.promises.stat(fp)).mtimeMs !== st.mtimeMs) { skipped.push(fp); continue; }   // changed meanwhile: never clobber it
        await snapshotExisting(fp, 'Before replace in files');          // Local History is the undo for a project-wide replace
        await writeFileSerial(fp, next, { encoding: tf.encoding, bom: tf.bom });
        changedFiles.push(fp);
        totalReplacements += count;
      } catch { skipped.push(fp); }
    }
    notifyWatchedFiles(changedFiles.map(p => ({ path: p, type: 2 })));
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, filesModified: changedFiles.length, totalReplacements, changedFiles, skipped }));
    return true;
  }

  return false;
}
