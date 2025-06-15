import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { fileURLToPath } from 'url';
import { BoundedMap } from '../platform/boundedMap';
import { readTextFile, encodeText, atomicWrite } from '../fs/fileIO';
import { noteOwnWrite } from '../fs/workspaceWatch';
import { lspWillRenameFiles } from '../lsp/lspManager';
import { trashPath, pickPath } from '../platform/platform';
import { ALWAYS_HIDDEN, isExcludedDir } from '../fs/excludes';
import { assertWritable } from './security';

export interface FileNode {
  id: string;
  name: string;
  path: string;
  isDir: boolean;
  size?: number;
  extension?: string;
  javaKind?: string;
  children?: FileNode[];
}

const javaKindCache = new BoundedMap<string, { m: number; k: string }>(20000);
/** class | interface | enum | record | annotation, read from the file itself (cached by mtime). */
export async function javaKindOf(fullPath: string): Promise<string | undefined> {
  try {
    const st = await fs.promises.stat(fullPath);
    const hit = javaKindCache.get(fullPath);
    if (hit && hit.m === st.mtimeMs) return hit.k || undefined;
    const fh = await fs.promises.open(fullPath, 'r');
    let text = '';
    try {
      const buf = Buffer.alloc(Math.min(st.size, 16384));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      text = buf.toString('utf8', 0, bytesRead);
    } finally { await fh.close(); }
    const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    const base = path.basename(fullPath, '.java').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`\\b(@interface|interface|enum|record|class)\\s+${base}\\b`).exec(code);
    const k = m ? (m[1] === '@interface' ? 'annotation' : m[1]) : '';
    javaKindCache.set(fullPath, { m: st.mtimeMs, k });
    return k || undefined;
  } catch { return undefined; }
}

export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}
export const exists = (p: string) => fs.promises.access(p).then(() => true, () => false);
export const isDirAsync = (p: string) => fs.promises.stat(p).then((s) => s.isDirectory(), () => false);

/** Async writes to the same path are chained, so two overlapping autosaves can never interleave and corrupt the file. */
const writeQueues = new Map<string, Promise<void>>();
/** Without `opts` the file keeps the encoding / BOM it has on disk (git conflict resolve, history restore, diff hunks...). */
export function writeFileSerial(p: string, content: string, opts: { encoding?: string; bom?: boolean } = {}): Promise<void> {
  const prev = writeQueues.get(p) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    let enc = opts.encoding, bom = opts.bom;
    if (enc === undefined) {
      const cur = await readTextFile(p);
      if (cur) { enc = cur.encoding; bom = cur.bom; }
    }
    const data = encodeText(content, enc || 'utf8', !!bom);
    noteOwnWrite(p);
    await atomicWrite(p, data);
    noteOwnWrite(p);
  });
  writeQueues.set(p, next);
  next.then(() => {}, () => {}).then(() => { if (writeQueues.get(p) === next) writeQueues.delete(p); });
  return next;
}

export function wholeDocumentEdit(code: string, text: string) {
  const lines = code.split('\n');
  return { range: { start: { line: 1, character: 1 }, end: { line: lines.length, character: lines[lines.length - 1].length + 1 } }, newText: text };
}

/** rename() fails across drives (EXDEV): fall back to copy + delete. */
export function moveSync(src: string, dest: string): void {
  try { fs.renameSync(src, dest); }
  catch (e: any) {
    if (e?.code !== 'EXDEV') throw e;
    fs.cpSync(src, dest, { recursive: true, errorOnExist: true, force: false });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

export async function moveToTrash(targetPath: string): Promise<void> {
  if (await trashPath(targetPath)) return;
  const trashDir = path.join(os.homedir(), '.jetide', 'trash');
  fs.mkdirSync(trashDir, { recursive: true });
  // copy+delete across drives; if even that fails the error surfaces and NOTHING is deleted
  moveSync(targetPath, path.join(trashDir, `${Date.now()}_${path.basename(targetPath)}`));
}

/** "a.txt" -> "a copy.txt" -> "a copy 2.txt" */
export function uniqueDest(dir: string, base: string, isDir: boolean): string {
  let dest = path.join(dir, base);
  if (!fs.existsSync(dest)) return dest;
  const ext = isDir ? '' : path.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  for (let i = 1; i < 1000; i++) {
    dest = path.join(dir, `${stem} copy${i > 1 ? ` ${i}` : ''}${ext}`);
    if (!fs.existsSync(dest)) return dest;
  }
  throw new Error('Could not find a free name');
}

export function applyLspTextEdits(
  text: string,
  edits: Array<{ range: { start: { line: number; character: number }; end: { line: number; character: number } }; newText: string }>
): string {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) starts.push(i + 1);
  }
  const off = (p: { line: number; character: number }) => {
    if (p.line < 0) return 0;
    if (p.line >= starts.length) return text.length;
    return Math.min(text.length, starts[p.line] + Math.max(0, p.character));
  };
  const sorted = edits
    .map((e, i) => ({ s: off(e.range.start), e: off(e.range.end), t: e.newText, i }))
    .sort((a, b) => b.s - a.s || b.e - a.e || b.i - a.i);
  let out = text;
  for (const x of sorted) out = out.slice(0, x.s) + x.t + out.slice(x.e);
  return out;
}

/** Monaco change events: every change of ONE event is expressed against the text before that event, so apply back-to-front. */
export function applyOffsetBatches(base: string, batches: unknown[]): string | null {
  let text = base;
  for (const batch of batches) {
    if (!Array.isArray(batch)) return null;
    const sorted = [...batch].sort((a: any, b: any) => b.o - a.o);
    for (const c of sorted as Array<{ o: number; l: number; t: string }>) {
      if (!Number.isInteger(c.o) || !Number.isInteger(c.l) || c.o < 0 || c.l < 0 || c.o + c.l > text.length || typeof c.t !== 'string') return null;
      text = text.slice(0, c.o) + c.t + text.slice(c.o + c.l);
    }
  }
  return text;
}

function collectJavaFiles(dir: string): string[] {
  const res: string[] = [];
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'target' || e.name === 'build' || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) res.push(...collectJavaFiles(full));
      else if (e.name.endsWith('.java')) res.push(full);
    }
  } catch {}
  return res;
}

export function javaPackageFromSourceRoot(filePath: string): string {
  const norm = filePath.replace(/\\/g, '/');
  const srcRootMarkers = ['/src/main/java/', '/src/test/java/', '/src/java/'];
  for (const marker of srcRootMarkers) {
    const idx = norm.lastIndexOf(marker);
    if (idx !== -1) {
      const dir = norm.substring(idx + marker.length);
      const parts = dir.split('/').filter(Boolean);
      parts.pop(); // remove file name if present
      return parts.join('.');
    }
  }
  return '';
}

export function detectJavaPackageForPath(dirPath: string): string {
  if (!dirPath) return '';
  if (fs.existsSync(dirPath)) {
    try {
      const entries = fs.readdirSync(dirPath);
      for (const entry of entries) {
        if (entry.endsWith('.java')) {
          const content = fs.readFileSync(path.join(dirPath, entry), 'utf-8');
          const pkgMatch = content.match(/package\s+([a-zA-Z0-9_.]+)\s*;/);
          if (pkgMatch) return pkgMatch[1];
        }
      }
    } catch {}
  }
  return javaPackageFromSourceRoot(path.join(dirPath, 'Dummy.java'));
}

async function fixJavaPackagesAfterMove(_oldPath: string, newPath: string, updatedFiles: string[]): Promise<void> {
  const isDir = fs.existsSync(newPath) && fs.statSync(newPath).isDirectory();
  const javaFiles = isDir ? collectJavaFiles(newPath) : (newPath.endsWith('.java') ? [newPath] : []);
  for (const jf of javaFiles) {
    const pkg = javaPackageFromSourceRoot(jf) || detectJavaPackageForPath(path.dirname(jf));
    if (!pkg) continue;
    const cur = await readTextFile(jf);
    if (!cur) continue;
    let text = cur.text;
    const hasPkg = /^\s*package\s+[\w.]+\s*;/m.test(text);
    if (hasPkg) {
      text = text.replace(/^\s*package\s+[\w.]+\s*;/m, `package ${pkg};`);
    } else {
      text = `package ${pkg};\n\n` + text;
    }
    if (text !== cur.text) {
      await writeFileSerial(jf, text, { encoding: cur.encoding, bom: cur.bom });
      updatedFiles.push(jf);
    }
  }
}

export async function moveWithRefactor(oldPath: string, targetNewPath: string, updateImports = true): Promise<string[]> {
  const edits = updateImports === false ? undefined : await lspWillRenameFiles(oldPath, targetNewPath).catch(() => undefined);
  const updated: string[] = [];
  if (edits) {
    for (const [uri, list] of Object.entries(edits)) {
      let fp = '';
      try { fp = fileURLToPath(uri); assertWritable(fp); } catch { continue; }
      const tf = await readTextFile(fp);
      if (!tf) continue;
      await writeFileSerial(fp, applyLspTextEdits(tf.text, list), { encoding: tf.encoding, bom: tf.bom });
      updated.push(fp);
    }
  }
  moveSync(oldPath, targetNewPath);
  const mapped = updated.map((f) => {
    const rel = path.relative(oldPath, f);
    return !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(targetNewPath, rel) : f;
  });
  await fixJavaPackagesAfterMove(oldPath, targetNewPath, mapped);
  return mapped;
}

export function newFileTemplate(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const baseName = path.basename(filePath, ext);
  if (ext === '.java') {
    const pkg = javaPackageFromSourceRoot(filePath) || detectJavaPackageForPath(path.dirname(filePath));
    const pkgHeader = pkg ? `package ${pkg};\n\n` : '';
    return `${pkgHeader}public class ${baseName} {\n\n}\n`;
  }
  return '';
}

export async function readDirectoryTree(dirPath: string, maxDepth: number, currentDepth = 0, expand?: Set<string>): Promise<FileNode[]> {
  if (currentDepth > maxDepth && !expand?.has(dirPath)) return [];
  let entries: fs.Dirent[];
  try { entries = await fs.promises.readdir(dirPath, { withFileTypes: true }); } catch { return []; }

  const filtered = entries.filter((e) => !ALWAYS_HIDDEN.has(e.name) && !e.name.endsWith('.pyc') && !e.name.endsWith('.pyo'));
  const nodes = await mapLimit(
    filtered,
    32,
    async (entry): Promise<FileNode> => {
      const fullPath = path.join(dirPath, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) { try { isDir = (await fs.promises.stat(fullPath)).isDirectory(); } catch {} }
      const node: FileNode = {
        id: fullPath, name: entry.name, path: fullPath, isDir,
        extension: isDir ? undefined : path.extname(entry.name).toLowerCase(),
      };
      if (isDir && ((currentDepth < maxDepth && !isExcludedDir(entry.name, dirPath)) || expand?.has(fullPath))) {
        node.children = await readDirectoryTree(fullPath, maxDepth, currentDepth + 1, expand);
      }
      if (!isDir && entry.name.endsWith('.java')) node.javaKind = await javaKindOf(fullPath);
      return node;
    }
  );

  return nodes.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
}

export function parseCommandLine(cmd: string): string[] {
  const args: string[] = [];
  let current = '';
  let inQuotes = false;
  let quoteChar = '';

  for (let i = 0; i < cmd.length; i++) {
    const char = cmd[i];
    if ((char === '"' || char === "'") && (!inQuotes || quoteChar === char)) {
      inQuotes = !inQuotes;
      quoteChar = inQuotes ? char : '';
    } else if (/\s/.test(char) && !inQuotes) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
    } else {
      current += char;
    }
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}

function ecRegex(glob: string): RegExp {
  let s = '^';
  let i = 0;
  while (i < glob.length) {
    const c = glob[i++];
    if (c === '*') {
      if (glob[i] === '*') { i++; if (glob[i] === '/') { i++; s += '(?:.*/)?'; } else s += '.*'; } else s += '[^/]*';
    } else if (c === '?') s += '[^/]';
    else if (c === '{') {
      let depth = 1, opts = '';
      while (i < glob.length && depth > 0) {
        const ch = glob[i++];
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) break; }
        opts += ch;
      }
      s += '(' + opts.split(',').map((p) => ecRegex(p).source.slice(1, -1)).join('|') + ')';
    } else if (c === '[') {
      let cls = '';
      while (i < glob.length && glob[i] !== ']') cls += glob[i++];
      i++;
      s += '[' + cls + ']';
    } else if (/[.+^$()|{}]/.test(c)) s += '\\' + c;
    else s += c;
  }
  return new RegExp(s + '$');
}

export async function editorConfigFor(targetFile: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const configs: Array<{ dir: string; content: string }> = [];
  let cur = path.dirname(path.resolve(targetFile));
  while (cur && cur !== path.dirname(cur)) {
    const p = path.join(cur, '.editorconfig');
    if (await exists(p)) {
      try {
        const text = await fs.promises.readFile(p, 'utf-8');
        configs.unshift({ dir: cur, content: text });
        if (/^\s*root\s*=\s*true/im.test(text)) break;
      } catch {}
    }
    cur = path.dirname(cur);
  }
  for (const { dir, content } of configs) {
    const rel = path.relative(dir, targetFile).replace(/\\/g, '/');
    let sectionApplies = false;
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.replace(/^[;#].*$/, '').trim();
      if (!line) continue;
      const sec = line.match(/^\[(.*)\]$/);
      if (sec) {
        const pat = sec[1].trim();
        // spec: no "/" => the file name at any depth; with "/" => relative to the folder of this .editorconfig
        sectionApplies = pat.includes('/')
          ? ecRegex(pat.replace(/^\//, '')).test(rel)
          : ecRegex(pat).test(path.basename(targetFile));
        continue;
      }
      if (sectionApplies) {
        const kv = line.match(/^([\w.-]+)\s*=\s*(.+)$/);
        if (kv) result[kv[1].toLowerCase()] = kv[2].trim().toLowerCase();
      }
    }
  }
  return result;
}

export async function detectProjectType(dirPath: string): Promise<string> {
  const parts: string[] = [];
  try {
    const files = await fs.promises.readdir(dirPath).catch(() => [] as string[]);
    const fileSet = new Set(files.map((f) => f.toLowerCase()));
    if (fileSet.has('pom.xml')) {
      const pom = await fs.promises.readFile(path.join(dirPath, 'pom.xml'), 'utf-8').catch(() => '');
      if (/quarkus/i.test(pom)) parts.push('Maven / Quarkus');
      else parts.push(/spring-boot/.test(pom) ? 'Maven / Spring Boot' : 'Maven');
    }
    if (fileSet.has('build.gradle') || fileSet.has('build.gradle.kts')) {
      const grad = await fs.promises.readFile(path.join(dirPath, fileSet.has('build.gradle.kts') ? 'build.gradle.kts' : 'build.gradle'), 'utf-8').catch(() => '');
      parts.push(/spring-boot|springframework\.boot/.test(grad) ? 'Gradle / Spring Boot' : 'Gradle');
    }
    if (fileSet.has('package.json')) {
      try {
        const pkg = JSON.parse(await fs.promises.readFile(path.join(dirPath, 'package.json'), 'utf-8'));
        const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
        if (deps['next']) parts.push('Next.js');
        else if (deps['@angular/core']) parts.push('Angular');
        else if (deps['svelte']) parts.push('Svelte');
        else if (deps['vue']) parts.push('Vue');
        else if (deps['react']) parts.push('React');
        else if (deps['electron']) parts.push('Electron');
        else if (deps['express']) parts.push('Express / Node');
        else parts.push('Node.js');
      } catch {
        parts.push('Node.js');
      }
    }
    if (fileSet.has('cargo.toml')) parts.push('Rust');
    if (fileSet.has('requirements.txt') || fileSet.has('pyproject.toml') || fileSet.has('setup.py') || files.some((f) => f.endsWith('.py'))) parts.push('Python');
    if (fileSet.has('go.mod')) parts.push('Go');
    if (files.some((f) => f.endsWith('.sln') || f.endsWith('.csproj'))) parts.push('.NET / C#');
    if (fileSet.has('docker-compose.yml') || fileSet.has('docker-compose.yaml') || fileSet.has('dockerfile')) parts.push('Docker');
    if (fileSet.has('.git')) parts.push('Git');
  } catch {}

  return parts.length > 0 ? parts.join(', ') : 'Project Folder';
}

export const openNativeFolderPicker = (title = 'Select Project Folder') => pickPath('folder', title);
export const openNativeFilePicker = (title = 'Select File') => pickPath('file', title);
