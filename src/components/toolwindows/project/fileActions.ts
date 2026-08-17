import { ideActions, ideStore } from '../../../store/ideStore';
import { tabStore } from '../../../store/tabStore';
import { getExpanded } from './expandedCache';
import { fileClipboard } from '../../../store/clipboardStore';
import { promptDialog, confirmDialog } from '../../../utils/dialogs';
import { dirname, joinPath } from '../../../utils/paths';
import { postJson } from '../../../utils/api';

export interface NodeRef { path: string; name: string; isDir: boolean }

const fail = (what: string, e: unknown) => ideActions.notify(`✗ ${what}: ${(e as Error)?.message ?? e}`);

export function relativeTo(root: string, p: string): string {
  const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const f = p.replace(/\\/g, '/');
  if (f.toLowerCase() === r.toLowerCase()) return '.';
  return f.toLowerCase().startsWith(r.toLowerCase() + '/') ? f.slice(r.length + 1) : p;
}

export const copyText = (text: string, msg: string) =>
  navigator.clipboard.writeText(text).then(() => ideActions.notify(msg)).catch(() => ideActions.notify('✗ Clipboard is not available'));

export async function createIn(dir: string, isDir: boolean) {
  const name = (await promptDialog(isDir ? 'New directory name:' : 'New file name (e.g. App.tsx, script.py):'))?.trim();
  if (!name) return;
  const targetPath = joinPath(dir, name);
  try { await postJson('/api/fs/create', { targetPath, isDir }); } catch (e) { fail(`Could not create '${name}'`, e); return; }
  await ideActions.refreshTree();
  if (!isDir) await ideActions.openFile(targetPath, name.split(/[\\/]/).pop() || name);
}

export async function renameNode(n: NodeRef) {
  const newName = (await promptDialog(`Rename '${n.name}' to:`, n.name))?.trim();
  if (!newName || newName === n.name) return;
  try {
    await ideActions.flushAutoSaves();            // the language server must see saved text before it rewrites imports
    const d = await postJson<{ newPath: string; updatedFiles?: string[] }>('/api/fs/rename', { oldPath: n.path, newName });
    ideActions.handlePathRenamed(n.path, d.newPath);
    if (d.updatedFiles?.length) await ideActions.reloadTabsFromDisk(d.updatedFiles);
    await ideActions.refreshTree();
  } catch (e) { fail('Rename failed', e); }
}

export async function duplicateNode(n: NodeRef) {
  const dot = n.name.lastIndexOf('.');
  const suggested = dot > 0 ? `${n.name.slice(0, dot)}_copy${n.name.slice(dot)}` : `${n.name}_copy`;
  const name = (await promptDialog(`Duplicate '${n.name}' as:`, suggested))?.trim();
  if (!name) return;
  try {
    await postJson('/api/fs/copy', { srcPath: n.path, destPath: joinPath(dirname(n.path), name) });
    await ideActions.refreshTree();
  } catch (e) { fail('Duplicate failed', e); }
}

export async function deleteNode(n: NodeRef) {
  const ok = await confirmDialog({
    title: n.isDir ? 'Delete Directory' : 'Delete File',
    message: `Move '${n.name}' to the trash?`,
    okText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  await ideActions.deleteFileAndTabs(n.path);
}

export async function pasteInto(dir: string) {
  const c = fileClipboard.get();
  if (!c) return;
  try {
    if (c.mode === 'cut') await ideActions.flushAutoSaves();
    const d = await postJson<{ results: Array<{ from: string; to: string }>; skipped?: string[]; updatedFiles?: string[] }>(
      '/api/fs/paste', { sources: c.paths, targetDir: dir, mode: c.mode });
    if (c.mode === 'cut') {                         // keep open tabs pointing at the moved files
      for (const r of d.results) ideActions.handlePathRenamed(r.from, r.to);
      fileClipboard.set(null);
    }
    if (d.updatedFiles?.length) await ideActions.reloadTabsFromDisk(d.updatedFiles);
    if (d.skipped?.length) ideActions.notify(`Skipped: ${d.skipped.join(', ')}`);
    await ideActions.refreshTree();
    window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
  } catch (e) { fail('Paste failed', e); }
}

const readFile = async (p: string): Promise<{ content: string }> => {
  const d = await (await fetch(`/api/fs/read?path=${encodeURIComponent(p)}`)).json().catch(() => null);
  if (!d?.success) throw new Error(d?.error || `Cannot read ${p}`);
  return d;
};

export async function compareWithClipboard(node: NodeRef) {
  try {
    const clipText = await navigator.clipboard.readText();
    const res = await readFile(node.path);
    window.dispatchEvent(new CustomEvent('jetide:compare', {
      detail: {
        originalTitle: 'Clipboard',
        originalText: clipText,
        modifiedTitle: node.name,
        modifiedText: res.content || '',
        filePath: node.path,
      }
    }));
  } catch (e) { fail('Compare failed', e); }
}

export async function compareFiles(file1: string, file2: string) {
  try {
    const res1 = await readFile(file1);
    const res2 = await readFile(file2);
    window.dispatchEvent(new CustomEvent('jetide:compare', {
      detail: {
        originalTitle: file1.split(/[\\/]/).pop() || file1,
        originalText: res1.content || '',
        modifiedTitle: file2.split(/[\\/]/).pop() || file2,
        modifiedText: res2.content || '',
        filePath: file2,
      }
    }));
  } catch (e) { fail('Compare failed', e); }
}

// ===================== Move refactoring (drag & drop / F6) =====================
const nk = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** The node being dragged (dragover cannot read dataTransfer data, so it lives here) + which folder is highlighted. */
export const dragState: { src: NodeRef | null; over: string | null } = { src: null, over: null };
const overSubs = new Set<(p: string | null) => void>();
export const subscribeDragOver = (fn: (p: string | null) => void) => { overSubs.add(fn); return () => { overSubs.delete(fn); }; };
export function setDragOver(p: string | null) {
  if (dragState.over === p) return;
  dragState.over = p;
  overSubs.forEach((f) => f(p));
}
export function endDrag() { dragState.src = null; setDragOver(null); }

export function canDropOn(src: NodeRef, targetDir: string): boolean {
  const s = nk(src.path), t = nk(targetDir);
  if (!s || !t || s === t) return false;
  if (nk(dirname(src.path)) === t) return false;           // already there
  if (src.isDir && t.startsWith(s + '/')) return false;    // folder into itself / its own subfolder
  return true;
}

/** Opens the Move dialog (hosted in App.tsx). */
export const requestMove = (n: NodeRef, destDir?: string) =>
  window.dispatchEvent(new CustomEvent('jetide:move-refactor', { detail: { path: n.path, name: n.name, isDir: n.isDir, destDir } }));

function expandInTree(ws: string, dir: string): string[] {
  const paths: string[] = [];
  try {
    const set = getExpanded(ws);
    const root = nk(ws);
    let cur = dir;
    while (cur && nk(cur).startsWith(root + '/')) {
      set.add(cur); paths.push(cur);
      const up = dirname(cur);
      if (up === cur) break;
      cur = up;
    }
    localStorage.setItem(`jetide_expanded_${ws}`, JSON.stringify([...set]));
  } catch {}
  return paths;
}

export async function moveNode(
  srcPath: string, name: string, destDir: string,
  opts: { updateImports: boolean; updatePackages: boolean },
): Promise<boolean> {
  try {
    // dirty tabs are written first so rewritten imports never overwrite unsaved edits (and vice versa)
    await ideActions.flushAutoSaves();
    for (const t of ideStore.get().tabs) if (!t.isReadOnly && tabStore.isModified(t.id)) await ideActions.saveFile(t.id);

    const d = await postJson<{ oldPath: string; newPath: string; updatedFiles?: string[] }>(
      '/api/fs/move-refactor', { srcPath, destDir, workspace: ideStore.get().workspacePath, ...opts });

    ideActions.handlePathRenamed(d.oldPath, d.newPath);                       // tabs follow the file, cursor + undo stay
    if (d.updatedFiles?.length) await ideActions.reloadTabsFromDisk(d.updatedFiles);
    const expanded = expandInTree(ideStore.get().workspacePath, dirname(d.newPath));
    await ideActions.refreshTree();
    window.dispatchEvent(new CustomEvent('jetide:expand-paths', { detail: { paths: expanded } }));
    window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
    const n = d.updatedFiles?.length ?? 0;
    ideActions.notify(`✓ Moved ${name} to ${destDir.split(/[\\/]/).filter(Boolean).pop() || destDir} (updated ${n} file${n === 1 ? '' : 's'})`);
    return true;
  } catch (e) { fail('Move failed', e); return false; }
}
