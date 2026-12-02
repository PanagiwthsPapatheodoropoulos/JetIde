import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronRight, Play, Trash2, FilePlus, Search, Replace, ExternalLink, Copy, Scissors, FileText, Folder,
  Terminal, RefreshCw, GitBranch, GitCompare, History, Bookmark, Undo2, Plus, FileCode,
} from 'lucide-react';
import { useIDE } from '../../../context/IDEContext';
import { ideActions } from '../../../store/ideStore';
import { fileClipboard, useFileClipboard } from '../../../store/clipboardStore';
import { JavaClassIcon, PackageFolderIcon } from '../../icons/FileIcons';
import { detectLanguage } from '../../../utils/language';
import { LSP_LANGS } from '../../../utils/lspLanguages';
import { dirname } from '../../../utils/paths';
import { getRevealLabel, revealInFileManager } from '../../../utils/reveal';
import { effectiveCombo, useKeymapVersion } from '../../../utils/keymap';
import { copyText, createIn, deleteNode, duplicateNode, pasteInto, relativeTo, renameNode, compareWithClipboard, requestMove } from './fileActions';

type Item = 'sep' | {
  label: string; shortcut?: string; icon?: React.ReactNode; disabled?: boolean; hidden?: boolean; danger?: boolean;
  run?: () => void | Promise<void>; sub?: Item[];
};

export interface ContextTarget { path: string; name: string; isDir: boolean; isRoot?: boolean }
interface Props {
  target: ContextTarget; x: number; y: number; onClose: () => void;
  onNewJava: (dir: string) => void; onNewPackage: (dir: string) => void;
}

const IMAGE_EXT = /^(png|jpe?g|gif|webp|bmp|ico|avif|svg)$/i;
const JAVA_SRC = /[\\/]src[\\/](main|test)[\\/](java|kotlin|scala)([\\/]|$)/i;
const JAVA_BUILD = /^(pom\.xml|build\.gradle(\.kts)?)$/i;
const ANY_BUILD = /^(pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|Cargo\.toml|go\.mod|package\.json)$/i;
const norm = (p: string) => p.replace(/\\/g, '/');
const ico = 'w-3.5 h-3.5 text-jb-textMuted';
const fire = (name: string, detail?: unknown): void => { window.dispatchEvent(new CustomEvent(name, { detail })); };

const bmKey = (ws: string) => `jetide_bookmarks_${ws}`;
const readBookmarks = (ws: string): any[] => {
  try { const v = JSON.parse(localStorage.getItem(bmKey(ws)) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; }
};
function toggleBookmark(ws: string, filePath: string, name: string): void {
  const list = readBookmarks(ws);
  const has = list.some((b) => b.filePath === filePath);
  const next = has
    ? list.filter((b) => b.filePath !== filePath)
    : [...list, { id: Date.now().toString(), filePath, fileName: name, line: 1, description: `Line 1 in ${name}` }];
  try { localStorage.setItem(bmKey(ws), JSON.stringify(next)); } catch {}
  window.dispatchEvent(new Event('jetide:bookmarks-changed'));
}

/** drops hidden items and collapses leading / double / trailing separators */
function tidy(list: Item[]): Item[] {
  const out: Item[] = [];
  for (const it of list) {
    if (it !== 'sep' && it.hidden) continue;
    if (it === 'sep' && (out.length === 0 || out[out.length - 1] === 'sep')) continue;
    out.push(it);
  }
  while (out[out.length - 1] === 'sep') out.pop();
  return out;
}

export const ProjectContextMenu: React.FC<Props> = ({ target, x, y, onClose, onNewJava, onNewPackage }) => {
  useKeymapVersion();
  const { workspacePath, workspaceTree, gitStatus, getGitFileStatus } = useIDE();
  const clip = useFileClipboard();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const [openSub, setOpenSub] = useState<number | null>(null);
  const [test, setTest] = useState<{ framework: string; root: string } | null>(null);
  const A = ideActions;

  const isFile = !target.isDir;
  const isRoot = !!target.isRoot;
  const dir = target.isDir ? target.path : dirname(target.path);
  const ext = target.name.includes('.') ? target.name.split('.').pop()!.toLowerCase() : '';
  const hasServer = isFile && LSP_LANGS.has(detectLanguage(target.name));
  const isImage = isFile && IMAGE_EXT.test(ext);
  const isPdf = isFile && ext === 'pdf';

  const javaCtx = useMemo(
    () => JAVA_SRC.test(dir) || ext === 'java' || workspaceTree.some((n) => !n.isDir && JAVA_BUILD.test(n.name)),
    [dir, ext, workspaceTree]);
  const buildCtx = useMemo(() => workspaceTree.some((n) => !n.isDir && ANY_BUILD.test(n.name)), [workspaceTree]);

  // ---- git facts (all derived from the live status) ----
  const gitOn = !!gitStatus?.isGit;
  const gitState = isFile ? getGitFileStatus(target.path) : null;
  const repoRoot = norm(gitStatus?.repoPath || workspacePath).replace(/\/+$/, '');
  const rel = norm(target.path).toLowerCase().startsWith(repoRoot.toLowerCase() + '/') ? norm(target.path).slice(repoRoot.length + 1) : '';
  const prefix = rel ? rel + '/' : '';
  const under = (list: string[] = []) => list.filter((f) => norm(f).startsWith(prefix));
  const changedUnder = isFile ? (rel ? [rel] : []) : [...under(gitStatus?.changes), ...under(gitStatus?.unversioned)];
  const untrackedUnder = isFile
    ? (gitState === 'untracked' && rel ? [rel] : [])
    : (under(gitStatus?.unversioned).length ? under(gitStatus?.unversioned) : (gitState === 'untracked' && rel ? [rel] : []));
  const bookmarked = isFile && readBookmarks(workspacePath).some((b) => b.filePath === target.path);

  // does this file / folder have runnable tests? (backend decides from the real project files)
  useEffect(() => {
    let alive = true;
    fetch(`/api/dev/test/resolve?path=${encodeURIComponent(target.path)}`).then((r) => r.json())
      .then((d) => { if (alive && d.success && d.runnable) setTest({ framework: d.framework, root: d.root }); })
      .catch(() => {});
    return () => { alive = false; };
  }, [target.path]);

  useEffect(() => {
    const down = (e: Event) => { if (!(e.target as HTMLElement)?.closest?.('[data-ctx-menu]')) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('contextmenu', down, true);
    window.addEventListener('keydown', key);
    window.addEventListener('blur', onClose);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('jetide:close-context-menus', onClose);
    return () => {
      window.removeEventListener('mousedown', down, true);
      window.removeEventListener('contextmenu', down, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', onClose);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('jetide:close-context-menus', onClose);
    };
  }, [onClose]);

  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
    });
  }, [x, y, test]);

  const withEditor = async (event: string) => {
    await A.openFile(target.path, target.name);
    setTimeout(() => fire(event), 450);            // let the editor mount / take focus first
  };
  const showHistory = (file: string | null) => {
    A.setActiveBottomTab('git'); A.setBottomWindowOpen(true);
    setTimeout(() => fire('jetide:git-history', { file }), 150);   // GitLogView only listens once it is mounted
  };

  const items: Item[] = [
    { label: 'New', icon: <FilePlus className={ico} />, sub: [
      { label: 'Java Class / Enum…', icon: <JavaClassIcon className="w-4 h-4" />, hidden: !javaCtx, run: () => onNewJava(dir) },
      { label: 'Package…', icon: <PackageFolderIcon className="w-4 h-4" />, hidden: !javaCtx, run: () => onNewPackage(dir) },
      'sep',
      { label: 'File…', icon: <FileText className={ico} />, run: () => createIn(dir, false) },
      { label: 'Directory…', icon: <Folder className={ico} />, run: () => createIn(dir, true) },
    ] },
    'sep',
    { label: 'Cut', icon: <Scissors className={ico} />, shortcut: 'Ctrl+X', hidden: isRoot, run: () => fileClipboard.set({ paths: [target.path], mode: 'cut' }) },
    { label: 'Copy', icon: <Copy className={ico} />, shortcut: 'Ctrl+C', hidden: isRoot, run: () => fileClipboard.set({ paths: [target.path], mode: 'copy' }) },
    { label: 'Copy Path', icon: <Copy className={ico} />, run: () => copyText(target.path, 'Path copied') },
    { label: 'Copy Relative Path', icon: <Copy className={ico} />, run: () => copyText(relativeTo(workspacePath, target.path), 'Relative path copied') },
    { label: `Paste${clip ? ` (${clip.mode})` : ''}`, icon: <FilePlus className={ico} />, shortcut: 'Ctrl+V', disabled: !clip, run: () => pasteInto(dir) },
    'sep',
    { label: 'Find in Files…', icon: <Search className={ico} />, shortcut: effectiveCombo('findInFiles'), run: () => fire('jetide:open-find-in-files', { scope: isRoot ? null : dir, mode: 'find' }) },
    { label: 'Replace in Files…', icon: <Replace className={ico} />, shortcut: effectiveCombo('replaceInFiles'), run: () => fire('jetide:open-find-in-files', { scope: isRoot ? null : dir, mode: 'replace' }) },
    'sep',
    { label: `Run '${target.name}'`, icon: <Play className="w-3.5 h-3.5 text-jb-green fill-jb-green" />, shortcut: 'Ctrl+Shift+F10', hidden: !isFile, run: () => A.executeRun(target.path) },
    { label: `Run Tests in '${target.name}'`, icon: <Play className="w-3.5 h-3.5 text-jb-green fill-jb-green" />, hidden: !test,
      run: () => fire('jetide:run-tests', { target: target.path, framework: test!.framework, root: test!.root }) },
    'sep',
    { label: 'Reformat Code', icon: <FileCode className={ico} />, shortcut: 'Ctrl+Alt+L', hidden: !hasServer, run: () => withEditor('jetide:format-code') },
    { label: 'Optimize Imports', icon: <FileCode className={ico} />, shortcut: 'Ctrl+Alt+O', hidden: !hasServer, run: () => withEditor('jetide:optimize-imports') },
    'sep',
    { label: 'Rename…', shortcut: 'Shift+F6', hidden: isRoot, run: () => renameNode(target) },
    { label: 'Move…', shortcut: 'F6', hidden: isRoot, run: () => { requestMove(target); } },
    { label: 'Duplicate…', shortcut: 'Ctrl+D', hidden: isRoot, run: () => duplicateNode(target) },
    { label: 'Compare with Clipboard', icon: <GitCompare className={ico} />, hidden: !isFile, run: () => compareWithClipboard(target) },
    'sep',
    { label: 'Bookmarks', icon: <Bookmark className={ico} />, hidden: !isFile, sub: [
      { label: bookmarked ? 'Remove Bookmark' : 'Add Bookmark', run: () => toggleBookmark(workspacePath, target.path, target.name) },
      { label: 'Show Bookmarks', run: () => A.setActiveToolWindow('bookmarks') },
    ] },
    { label: 'Local History', icon: <History className={ico} />, hidden: !isFile, run: () => fire('jetide:local-history', { file: target.path }) },
    { label: 'Git', icon: <GitBranch className={ico} />, hidden: !gitOn, sub: [
      { label: 'Commit…', shortcut: effectiveCombo('commit'), run: () => A.setActiveToolWindow('commit') },
      { label: 'Add to VCS', icon: <Plus className={ico} />, hidden: !untrackedUnder.length, run: () => A.addToVcs(untrackedUnder) },
      { label: 'Show Diff', icon: <GitCompare className={ico} />, hidden: !isFile || gitState === 'ignored', run: () => fire('jetide:show-diff', { file: target.path, ref: 'HEAD' }) },
      { label: isFile ? 'Show History' : 'Show Git Log', icon: <History className={ico} />, run: () => showHistory(isFile ? target.path : null) },
      { label: 'Annotate with Git Blame', hidden: !isFile, run: () => withEditor('jetide:toggle-annotate') },
      'sep',
      { label: 'Rollback…', icon: <Undo2 className={ico} />, shortcut: effectiveCombo('rollback'),
        disabled: !isRoot && changedUnder.length === 0, run: () => A.openRollbackModal(changedUnder) },
    ] },
    'sep',
    { label: 'Open in Integrated Terminal', icon: <Terminal className={ico} />, run: () => fire('jetide:open-terminal', { cwd: dir }) },
    { label: getRevealLabel(), icon: <ExternalLink className={ico} />, run: () => revealInFileManager(target.path) },
    { label: 'Open in Image Viewer', hidden: !isImage, run: () => A.openFile(target.path, target.name) },
    { label: 'Open in PDF Viewer', hidden: !isPdf, run: () => A.openFile(target.path, target.name) },
    { label: 'Build Tools', hidden: !buildCtx, run: () => A.setActiveToolWindow('buildtools') },
    { label: 'Reload from Disk', icon: <RefreshCw className={ico} />,
      run: async () => {
        if (isFile) await A.reloadTabsFromDisk([target.path]);
        else { await A.refreshTree(); await A.refreshGit({ statusOnly: true }); }
        A.notify(isFile ? `Reloaded ${target.name}` : 'Project refreshed');
      } },
    'sep',
    { label: 'Delete…', icon: <Trash2 className="w-3.5 h-3.5" />, shortcut: 'Del', danger: true, hidden: isRoot, run: () => deleteNode(target) },
  ];

  const flip = pos.left + 240 + 240 > window.innerWidth;
  const render = (list: Item[], top: boolean): React.ReactNode =>
    list.map((it, i) => it === 'sep' ? (
      <div key={`s${i}`} className="my-1 border-t border-jb-border/70" />
    ) : (
      <div key={`${it.label}${i}`} className="relative" onMouseEnter={() => { if (top) setOpenSub(it.sub ? i : null); }}>
        <button
          disabled={it.disabled}
          onClick={() => { if (it.sub) return; onClose(); void it.run?.(); }}
          className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-4 disabled:opacity-40 disabled:hover:bg-transparent ${
            it.danger ? 'text-jb-textDim hover:bg-jb-hover hover:text-jb-red' : 'text-jb-text hover:bg-jb-selection hover:text-white'}`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <span className="w-4 flex items-center justify-center shrink-0">{it.icon}</span>
            <span className="truncate">{it.label}</span>
          </span>
          {it.sub ? <ChevronRight className="w-3 h-3 text-jb-textDim shrink-0" />
            : it.shortcut && <span className="text-[10px] text-jb-textDim font-mono shrink-0">{it.shortcut}</span>}
        </button>
        {it.sub && openSub === i && !it.disabled && (
          <div className={`absolute top-0 ${flip ? 'right-full -mr-1' : 'left-full -ml-1'} w-60 jb-menu-panel py-1 z-10`}>
            {render(tidy(it.sub), false)}
          </div>
        )}
      </div>
    ));

  return createPortal(
    <div
      ref={ref}
      data-ctx-menu
      className="fixed z-[9999] w-60 jb-menu-panel py-1 text-[12px] font-sans select-none"
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onClick={(e) => e.stopPropagation()}
    >
      {render(tidy(items), true)}
    </div>,
    document.body
  );
};
