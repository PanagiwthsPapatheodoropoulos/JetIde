import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'crypto';
import type { RouteContext } from '../routeContext';
import {
  defaultDesktopDir,
  getActiveWorkspace,
  grantedPaths,
  windowWs,
  insidePath,
  isSameFile,
  workspaceOf,
} from '../../core/state';
import {
  isBroadRoot,
  assertSafeNewDir,
  grantRoot,
  assertTrusted,
  assertWritable,
  assertReadable,
} from '../../core/security';
import {
  exists,
  writeFileSerial,
  moveSync,
  moveToTrash,
  uniqueDest,
  moveWithRefactor,
  newFileTemplate,
  detectJavaPackageForPath,
} from '../../core/fsHelpers';
import { readTextFile } from '../../fs/fileIO';
import { snapshotExisting } from '../../fs/localHistory';
import { planMove, makeMapper } from '../../refactor/refactorEngine';
import { ensureCfr, findJavaRuntime } from '../../lspBootstrap/lspBootstrap';
import { notifyWatchedFiles } from '../../lsp/lspManager';
import { syncToHost } from '../../platform/hostSync';

export async function handleFsMutationRoutes({ res, url, pathname, getBody }: RouteContext): Promise<boolean> {
  // Decompile an arbitrary .class file with CFR (downloaded once from Maven Central, checksum-verified)
  if (pathname === '/api/java/decompile') {
    const file = assertReadable(url.searchParams.get('path') || '');
    const ws = assertTrusted(url.searchParams.get('workspace'), 'decompile into');
    const fail = (error: string, status = 200) => { res.writeHead(status); res.end(JSON.stringify({ success: false, error })); return true; };
    if (!/\.class$/i.test(file) || !(await exists(file))) return fail('Not a .class file', 404);
    const [jar, rt] = await Promise.all([ensureCfr(), findJavaRuntime(8)]);
    if (!jar) return fail('Could not download the CFR decompiler (offline / proxy?)');
    if (!rt) return fail('A JDK/JRE 8+ is required to run the decompiler');
    let text = '';
    try {
      text = await new Promise<string>((resolve, reject) =>
        execFile(rt.bin, ['-jar', jar, file, '--silent', 'true', '--comments', 'false'],
          { timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true },
          (e, so, se) => (String(so).trim() ? resolve(String(so)) : reject(new Error(String(se || e?.message || 'decompiler failed').slice(0, 300))))));
    } catch (e: any) { return fail(e.message); }
    const base = path.basename(file).replace(/\.class$/i, '');
    const outDir = path.join(ws, '.jetide', 'libraries', 'decompiled', 'classfiles', createHash('sha1').update(file).digest('hex').slice(0, 10));
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, `${base}.java`);
    fs.writeFileSync(outFile, text, 'utf8');
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, filePath: outFile, name: `${base}.java` }));
    return true;
  }

  if (pathname === '/api/fs/create') {
    const body = await getBody();
    const { targetPath, isDir } = body;
    const resolved = assertTrusted(targetPath, 'create');
    if (isDir) {
      fs.mkdirSync(resolved, { recursive: true });
    } else {
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      if (!fs.existsSync(resolved)) {
        fs.writeFileSync(resolved, newFileTemplate(resolved), 'utf-8');
        notifyWatchedFiles([{ path: resolved, type: 1 }]);
      }
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: resolved }));
    return true;
  }

  if (pathname === '/api/fs/scratch') {
    const body = await getBody().catch(() => ({}));
    const rawExt = typeof body.ext === 'string' ? body.ext.trim() : '';
    const ext = /^\.?[A-Za-z0-9_+-]{1,16}$/.test(rawExt) ? (rawExt.startsWith('.') ? rawExt : `.${rawExt}`) : '.txt';
    const dir = path.join(os.homedir(), '.jetide', 'scratches');
    fs.mkdirSync(dir, { recursive: true });
    let n = 1;
    let target = path.join(dir, `scratch${ext}`);
    while (fs.existsSync(target)) {
      target = path.join(dir, `scratch_${n}${ext}`);
      n++;
    }
    fs.writeFileSync(target, '', 'utf8');
    grantRoot(target);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: target, name: path.basename(target) }));
    return true;
  }

  if (pathname === '/api/fs/delete') {
    const body = await getBody();
    const { targetPath } = body;
    const isWorkspaceRoot = (w: string) => isSameFile(targetPath, w);
    const isWindowWs = [...windowWs.values()].some((w) => isWorkspaceRoot(w.ws));
    const activeWorkspace = getActiveWorkspace();
    if (typeof targetPath !== 'string' || !targetPath || isBroadRoot(targetPath) ||
        (activeWorkspace && isWorkspaceRoot(activeWorkspace)) || isWindowWs) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Refusing to delete the active workspace root or system directory' }));
      return true;
    }
    assertTrusted(targetPath, 'delete');
    if (fs.existsSync(targetPath)) {
      try {
        const st = fs.statSync(targetPath);
        if (!st.isDirectory()) await snapshotExisting(targetPath, 'Before delete');
      } catch {}
      await moveToTrash(targetPath);
      for (const gp of [...grantedPaths]) {
        if (isSameFile(targetPath, gp) || insidePath(targetPath, gp)) {
          grantedPaths.delete(gp);
        }
      }
      syncToHost('revoke', targetPath);
      notifyWatchedFiles([{ path: targetPath, type: 3 }]);
    }
    res.writeHead(200);
    res.end(JSON.stringify({ success: true }));
    return true;
  }

  if (pathname === '/api/fs/rename') {
    const body = await getBody();
    const { oldPath, newPath, newName } = body;
    if (!newPath && (!newName || /[\\/]/.test(newName) || newName === '.' || newName === '..')) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Invalid name' }));
      return true;
    }
    const targetNewPath = newPath || path.join(path.dirname(oldPath), newName);
    assertTrusted(oldPath, 'rename');
    assertTrusted(targetNewPath, 'rename to');
    if (fs.existsSync(oldPath) && fs.existsSync(targetNewPath) && !isSameFile(oldPath, targetNewPath)) {
      res.writeHead(409);
      res.end(JSON.stringify({ success: false, error: `'${path.basename(targetNewPath)}' already exists` }));
    } else if (fs.existsSync(oldPath)) {
      const mapped = await moveWithRefactor(oldPath, targetNewPath, body.updateImports !== false);
      notifyWatchedFiles([{ path: oldPath, type: 3 }, { path: targetNewPath, type: 1 }, ...mapped.map((p) => ({ path: p, type: 2 as const }))]);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, newPath: targetNewPath, updatedFiles: mapped }));
    } else {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, error: 'Source file not found' }));
    }
    return true;
  }

  // Drag & drop / F6 "Move": rewrites imports (TS/JS, Python, Java packages) and moves the file or folder
  if (pathname === '/api/fs/move-refactor') {
    const b = await getBody();
    const bad = (status: number, error: string) => { res.writeHead(status); res.end(JSON.stringify({ success: false, error })); return true; };
    const srcPath = assertTrusted(b.srcPath, 'move');
    const destDir = assertTrusted(b.destDir, 'move into');
    const updateImports = b.updateImports !== false;
    const updatePackages = b.updatePackages !== false;

    if (!fs.existsSync(srcPath)) return bad(404, 'Source not found');
    const isWorkspaceRoot = (w: string) => isSameFile(srcPath, w);
    const isWindowWs = [...windowWs.values()].some((w) => isWorkspaceRoot(w.ws));
    const activeWorkspace = getActiveWorkspace();
    if (isBroadRoot(srcPath) || (activeWorkspace && isWorkspaceRoot(activeWorkspace)) || isWindowWs) return bad(400, 'Refusing to move the active workspace root or system directory');
    if (fs.existsSync(destDir) && !fs.statSync(destDir).isDirectory()) return bad(400, 'Target is not a directory');
    if (insidePath(srcPath, destDir)) return bad(400, 'Cannot move a folder into itself');
    const dest = path.join(destDir, path.basename(srcPath));
    if (isSameFile(srcPath, dest)) return bad(400, 'Already in this directory');
    if (fs.existsSync(dest)) return bad(409, `'${path.basename(dest)}' already exists in the target directory`);

    fs.mkdirSync(destDir, { recursive: true });
    const ws = b.workspace ? assertTrusted(b.workspace, 'workspace') : workspaceOf(srcPath);
    let mapped: string[] = [];

    if (updateImports || updatePackages) {
      const plan = await planMove(ws, srcPath, dest, { imports: updateImports, packages: updatePackages });
      for (const f of [...plan.keys()]) { try { assertWritable(f); } catch { plan.delete(f); } }
      if (plan.size) {
        const originals = new Map<string, { text: string; encoding: string; bom: boolean }>();
        try {
          for (const [f, e] of plan) {
            const cur = await readTextFile(f);
            if (cur) originals.set(f, cur);
            await snapshotExisting(f, 'Before move refactoring');       // Local History = undo
            await writeFileSerial(f, e.text, { encoding: e.encoding, bom: e.bom });
          }
          moveSync(srcPath, dest);
        } catch (err) {                                                 // roll the rewritten files back
          for (const [f, o] of originals) await writeFileSerial(f, o.text, { encoding: o.encoding, bom: o.bom }).catch(() => {});
          throw err;
        }
        const map = makeMapper(srcPath, dest);
        mapped = [...plan.keys()].map(map);
      } else if (updateImports) {
        mapped = await moveWithRefactor(srcPath, dest, true);           // nothing of ours to rewrite: let the language servers try
      } else {
        moveSync(srcPath, dest);
      }
    } else {
      moveSync(srcPath, dest);
    }

    notifyWatchedFiles([{ path: srcPath, type: 3 }, { path: dest, type: 1 }, ...mapped.map((p) => ({ path: p, type: 2 as const }))]);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, oldPath: srcPath, newPath: dest, updatedFiles: mapped }));
    return true;
  }

  if (pathname === '/api/fs/copy') {
    const body = await getBody();
    const { srcPath, destPath } = body;
    assertTrusted(destPath, 'copy to');
    assertTrusted(srcPath, 'copy from');
    if (fs.existsSync(destPath)) {
      res.writeHead(409);
      res.end(JSON.stringify({ success: false, error: 'Destination already exists' }));
      return true;
    }
    if (fs.existsSync(srcPath)) {
      fs.cpSync(srcPath, destPath, { recursive: true, errorOnExist: true, force: false });
      notifyWatchedFiles([{ path: destPath, type: 1 }]);
      res.writeHead(200);
      res.end(JSON.stringify({ success: true, destPath }));
    } else {
      res.writeHead(404);
      res.end(JSON.stringify({ success: false, error: 'Source path not found' }));
    }
    return true;
  }

  if (pathname === '/api/fs/create-project') {
    const { parentDir, name } = await getBody();
    const n = typeof name === 'string' ? name.trim() : '';
    const bad = (status: number, error: string) => { res.writeHead(status); res.end(JSON.stringify({ success: false, error })); return true; };
    if (!n || n === '.' || n === '..' || /[\\/:*?"<>|]/.test(n)) return bad(400, 'Invalid project name');
    const parent = path.resolve(String(parentDir || defaultDesktopDir));
    if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) return bad(400, 'Parent folder does not exist');
    const dest = path.join(parent, n);
    assertSafeNewDir(dest);
    if (fs.existsSync(dest) && fs.readdirSync(dest).length > 0) return bad(409, `'${dest}' already exists and is not empty`);
    fs.mkdirSync(dest, { recursive: true });
    grantRoot(dest);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: dest }));
    return true;
  }

  // Java Package Detection
  if (pathname === '/api/java/detect-package') {
    const targetDir = url.searchParams.get('dir') || '';
    const pkg = detectJavaPackageForPath(targetDir);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, package: pkg }));
    return true;
  }

  // Java Class / Interface / Record / Enum / Annotation Creation
  if (pathname === '/api/java/create-class') {
    const body = await getBody();
    const { targetDir, name, kind, customPackage } = body;
    if (!targetDir || !name) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'targetDir and name are required' }));
      return true;
    }

    // Handle dotted names like 'com.example.Foo' or 'nested.Foo'
    const parts = name.trim().split('.');
    const className = parts.pop()!;
    const subPackage = parts.join('/');

    const isIdent = (s: string) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s);
    if (!isIdent(className) || !parts.every(isIdent)) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: `'${name}' is not a valid Java name` }));
      return true;
    }
    const finalDir = assertTrusted(subPackage ? path.join(targetDir, subPackage) : targetDir, 'create a class');
    if (fs.existsSync(path.join(finalDir, `${className}.java`))) {
      res.writeHead(409);
      res.end(JSON.stringify({ success: false, error: `${className}.java already exists` }));
      return true;
    }
    fs.mkdirSync(finalDir, { recursive: true });

    const detectedPkg = customPackage !== undefined
      ? [String(customPackage), ...parts].filter(Boolean).join('.')     // sub-packages from "a.b.Name" extend the parent package
      : detectJavaPackageForPath(finalDir);
    const pkgLine = detectedPkg ? `package ${detectedPkg};\n\n` : '';

    let template = '';
    switch (kind) {
      case 'interface':
        template = `${pkgLine}public interface ${className} {\n\n}\n`;
        break;
      case 'record':
        template = `${pkgLine}public record ${className}() {\n\n}\n`;
        break;
      case 'enum':
        template = `${pkgLine}public enum ${className} {\n\n}\n`;
        break;
      case 'annotation':
        template = `${pkgLine}public @interface ${className} {\n\n}\n`;
        break;
      case 'class':
      default:
        template = `${pkgLine}public class ${className} {\n\n}\n`;
        break;
    }

    const filePath = path.join(finalDir, `${className}.java`);
    fs.writeFileSync(filePath, template, 'utf-8');

    res.writeHead(200);
    res.end(JSON.stringify({ success: true, filePath, name: `${className}.java` }));
    return true;
  }

  // Create Package (nested directories from dot-separated name)
  if (pathname === '/api/fs/create-package') {
    const body = await getBody();
    const { targetDir, packageName } = body;
    if (!targetDir || !packageName) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'targetDir and packageName required' }));
      return true;
    }

    const relativeParts = packageName.trim().split('.').filter(Boolean);
    const fullPackageDir = assertTrusted(path.join(targetDir, ...relativeParts), 'create a package');
    fs.mkdirSync(fullPackageDir, { recursive: true });

    res.writeHead(200);
    res.end(JSON.stringify({ success: true, path: fullPackageDir }));
    return true;
  }

  // ---------------- File tree cut / copy / paste ----------------
  if (pathname === '/api/fs/paste') {
    const { sources, targetDir, mode } = await getBody();
    if (!Array.isArray(sources) || typeof targetDir !== 'string' || !fs.existsSync(targetDir) ||
        !fs.statSync(targetDir).isDirectory() || (mode !== 'copy' && mode !== 'cut')) {
      res.writeHead(400);
      res.end(JSON.stringify({ success: false, error: 'Invalid paste request' }));
      return true;
    }
    assertTrusted(targetDir, 'paste into');
    for (const s of sources as string[]) {
      if (mode === 'cut') assertTrusted(String(s), 'move'); else assertReadable(String(s));
    }
    const results: Array<{ from: string; to: string }> = [];
    const skipped: string[] = [];
    const updatedFiles: string[] = [];
    for (const src of sources as string[]) {
      if (!src || !fs.existsSync(src) || isBroadRoot(src)) { skipped.push(String(src)); continue; }
      if (mode === 'cut' && isSameFile(path.dirname(path.resolve(src)), targetDir)) continue;   // already there
      if (insidePath(src, targetDir)) { skipped.push(`${path.basename(src)} (cannot paste a folder into itself)`); continue; }
      const dest = uniqueDest(targetDir, path.basename(src), fs.statSync(src).isDirectory());
      if (mode === 'cut') {
        const up = await moveWithRefactor(src, dest, true);
        updatedFiles.push(...up);
      } else {
        fs.cpSync(src, dest, { recursive: true, errorOnExist: true, force: false });
      }
      results.push({ from: src, to: dest });
    }
    notifyWatchedFiles([
      ...results.flatMap((r) =>
        mode === 'cut'
          ? [{ path: r.from, type: 3 as const }, { path: r.to, type: 1 as const }]
          : [{ path: r.to, type: 1 as const }]),
      ...updatedFiles.map((p) => ({ path: p, type: 2 as const })),
    ]);
    res.writeHead(200);
    res.end(JSON.stringify({ success: true, results, skipped, updatedFiles }));
    return true;
  }

  return false;
}
