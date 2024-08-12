import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { DiffEditor } from '@monaco-editor/react';
import { useIDE } from '../../context/IDEContext';
import {
  X,
  GitCommit,
  GitMerge,
  Split,
  Columns,
  RefreshCw,
  Info,
  FilePlus,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  AlertTriangle,
  Check,
} from 'lucide-react';
import { getFileIcon } from '../icons/FileIcons';
import { GitBlameGutter } from './GitBlameGutter';
import { GitBlameLine } from '../../types/ide';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { joinPath, isAbsolute } from '../../utils/paths';
import { detectLanguage } from '../../utils/language';
import { useTabContent, tabStore } from '../../store/tabStore';
import { MONACO_THEME } from '../../theme/themeManager';
import { safeWrite } from '../../utils/safeWrite';

export interface DiffViewerModalProps {
  isOpen: boolean;
  onClose: () => void;
  filePath: string | null;
  fileList?: string[];
  onNavigateFile?: (filePath: string) => void;
  repoPath?: string;
  refName?: string;
  /** When set, the right-hand side is this revision instead of the working copy (commit view: refName = "<hash>^", rightRef = "<hash>"). */
  rightRef?: string;
}

export interface ChangeBlock {
  originalStartLineNumber: number;
  originalEndLineNumber: number;
  modifiedStartLineNumber: number;
  modifiedEndLineNumber: number;
}

export interface ConflictSegment {
  t: 'text' | 'c';
  lines?: string[];
  ours?: string[];
  theirs?: string[];
  oursLabel?: string;
  theirsLabel?: string;
  choice?: 'ours' | 'theirs' | 'both' | 'custom' | null;
  custom?: string;
}

/** Applies a single diff hunk from originalText into modifiedText. */
export function applyHunkToModified(
  originalText: string,
  modifiedText: string,
  change: ChangeBlock
): string {
  const isCrlf = modifiedText.includes('\r\n');
  const origNormalized = originalText.replace(/\r\n/g, '\n');
  const modNormalized = modifiedText.replace(/\r\n/g, '\n');

  const origLines = origNormalized.split('\n');
  const modLines = modNormalized.split('\n');

  const origStart = change.originalStartLineNumber;
  const origEnd = change.originalEndLineNumber;
  const modStart = change.modifiedStartLineNumber;
  const modEnd = change.modifiedEndLineNumber;

  const replacementLines: string[] =
    origEnd > 0 ? origLines.slice(origStart - 1, origEnd) : [];

  let newLines: string[];
  if (modEnd === 0) {
    const insertIdx = Math.min(modLines.length, Math.max(0, modStart));
    newLines = [
      ...modLines.slice(0, insertIdx),
      ...replacementLines,
      ...modLines.slice(insertIdx),
    ];
  } else {
    const startIdx = Math.max(0, modStart - 1);
    const endIdx = Math.min(modLines.length, modEnd);
    newLines = [
      ...modLines.slice(0, startIdx),
      ...replacementLines,
      ...modLines.slice(endIdx),
    ];
  }

  const result = newLines.join('\n');
  return isCrlf ? result.replace(/\n/g, '\r\n') : result;
}

/** Parses Git conflict markers (<<<<<<<, =======, >>>>>>>) into typed segments. */
export function parseConflictContent(src: string): ConflictSegment[] {
  const lines = src.split('\n');
  const out: ConflictSegment[] = [];
  let buf: string[] = [];
  const flush = () => {
    if (buf.length) out.push({ t: 'text', lines: buf });
    buf = [];
  };
  let i = 0;
  while (i < lines.length) {
    const m = /^<{7}(?: (.*?))?\r?$/.exec(lines[i]);
    if (!m) {
      buf.push(lines[i++]);
      continue;
    }
    const ours: string[] = [],
      theirs: string[] = [];
    let mode = 0,
      theirsLabel = 'theirs',
      closed = false,
      j = i + 1;
    for (; j < lines.length; j++) {
      const l = lines[j];
      if (/^\|{7}/.test(l)) {
        mode = 2; // diff3 base section: ignore
        continue;
      }
      if (/^={7}\r?$/.test(l)) {
        mode = 1;
        continue;
      }
      const e = /^>{7}(?: (.*?))?\r?$/.exec(l);
      if (e) {
        theirsLabel = e[1] || 'theirs';
        closed = true;
        break;
      }
      if (mode === 0) ours.push(l);
      else if (mode === 1) theirs.push(l);
    }
    if (!closed) {
      buf.push(lines[i++]);
      continue;
    }
    flush();
    out.push({
      t: 'c',
      ours,
      theirs,
      oursLabel: m[1] || 'HEAD (ours)',
      theirsLabel,
      choice: null,
      custom: '',
    });
    i = j + 1;
  }
  flush();
  return out;
}

export function buildMergedContent(segments: ConflictSegment[]): string {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.t === 'text') {
      if (seg.lines) parts.push(...seg.lines);
    } else {
      if (seg.choice === 'theirs') {
        if (seg.theirs) parts.push(...seg.theirs);
      } else if (seg.choice === 'ours') {
        if (seg.ours) parts.push(...seg.ours);
      } else if (seg.choice === 'both') {
        if (seg.ours) parts.push(...seg.ours);
        if (seg.theirs) parts.push(...seg.theirs);
      } else if (seg.choice === 'custom') {
        parts.push(seg.custom || '');
      } else {
        if (seg.ours) parts.push(...seg.ours);
      }
    }
  }
  return parts.join('\n');
}

export const DiffViewerModal: React.FC<DiffViewerModalProps> = ({
  isOpen,
  onClose,
  filePath,
  fileList,
  onNavigateFile,
  repoPath,
  refName = 'HEAD',
  rightRef,
}) => {
  const { workspacePath, tabs, gitStatus, openFile, refreshGit, reloadTabsFromDisk, updateTabContent } = useIDE();

  // Internal active file allows left/right arrow navigation even if parent doesn't hold local state
  const [currentFile, setCurrentFile] = useState<string | null>(filePath);
  useEffect(() => {
    setCurrentFile(filePath);
  }, [filePath]);
  const activeFile = currentFile || filePath;

  const [originalContent, setOriginalContent] = useState<string>('');
  const [modifiedContent, setModifiedContent] = useState<string>('');
  const [existsInHead, setExistsInHead] = useState<boolean>(true);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [sideBySide, setSideBySide] = useState<boolean>(true);
  const [isBlameAnnotated, setIsBlameAnnotated] = useState<boolean>(false);
  const [blameLines, setBlameLines] = useState<GitBlameLine[]>([]);
  const [diffGutterMenu, setDiffGutterMenu] = useState<{ x: number; y: number } | null>(null);

  // ---- 3-Way Merge / Conflict resolution state ----
  const [conflictSegments, setConflictSegments] = useState<ConflictSegment[]>([]);
  const [currentConflictIndex, setCurrentConflictIndex] = useState<number>(0);
  const [forceViewMode, setForceViewMode] = useState<'auto' | '2way' | '3way'>('auto');

  // ---- IntelliJ style difference navigation state -------------------------
  const diffEditorRef = useRef<any>(null);
  const diffContainerRef = useRef<HTMLDivElement>(null);
  const decorationsRef = useRef<any>(null);
  const loadDiffCancelRef = useRef<{ current: boolean } | null>(null);
  const [changes, setChanges] = useState<ChangeBlock[]>([]);
  const [currentDiffIndex, setCurrentDiffIndex] = useState<number>(0);
  const [pendingWrapDirection, setPendingWrapDirection] = useState<0 | 1 | -1>(0);
  const [wrapNotice, setWrapNotice] = useState<string | null>(null);

  // Gutter actions (» button for each change hunk in 2-way diff)
  const [gutterActions, setGutterActions] = useState<
    Array<{ change: ChangeBlock; left: number; top: number; visible: boolean }>
  >([]);
  const [undoActions, setUndoActions] = useState<Array<{ id: string; top: number }>>([]);
  const [diffReady, setDiffReady] = useState(false);
  const appliedRef = useRef<Array<{ id: string; before: string; applied: string }>>([]);
  const lastLocalEditAt = useRef(0);
  const suppressSync = useRef(false);
  const editTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingContent = useRef<string | null>(null);
  const modifiedPropRef = useRef('');
  modifiedPropRef.current = modifiedContent;
  const syncRef = useRef<(content: string) => Promise<void>>(async () => {});
  const updateGutterRef = useRef<() => void>(() => {});

  // Effective file list across commit or workspace
  const effectiveFileList = useMemo(() => {
    if (fileList && fileList.length > 0) return fileList;
    const gitFiles = [
      ...(gitStatus?.changes || []),
      ...(gitStatus?.staged || []),
      ...(gitStatus?.unstaged || []),
      ...(gitStatus?.unversioned || []),
      ...(gitStatus?.conflicted || []),
    ];
    const unique = Array.from(new Set(gitFiles)).filter(Boolean);
    return unique.length > 0 ? unique : activeFile ? [activeFile] : [];
  }, [fileList, gitStatus, activeFile]);

  const fileIndex = activeFile ? effectiveFileList.indexOf(activeFile) : -1;

  // Conflict detection
  const conflictCount = useMemo(() => {
    const countIn = (text: string) => (text.match(/^<{7}[ \t]?.*$/gm) || []).length;
    return countIn(modifiedContent) + countIn(originalContent);
  }, [modifiedContent, originalContent]);

  const conflictMode = useMemo(() => {
    if (forceViewMode === '3way') return true;
    if (forceViewMode === '2way') return false;
    return conflictCount > 0;
  }, [forceViewMode, conflictCount]);

  // Parse conflict segments when in conflict mode
  useEffect(() => {
    if (conflictCount > 0) {
      const parsed = parseConflictContent(modifiedContent);
      setConflictSegments(parsed);
      setCurrentConflictIndex(0);
    } else {
      setConflictSegments([]);
    }
  }, [conflictCount, modifiedContent]);

  // Close context menu on outside click or escape
  useEffect(() => {
    if (!diffGutterMenu) return;
    const handleDown = (e: Event) => {
      if (!(e.target as HTMLElement)?.closest?.('[data-ctx-menu]')) setDiffGutterMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDiffGutterMenu(null);
    };
    window.addEventListener('mousedown', handleDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handleDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [diffGutterMenu]);

  // Dynamic Git Blame extraction for file in diff viewer
  useEffect(() => {
    if (!isBlameAnnotated || !activeFile || !workspacePath) {
      setBlameLines([]);
      return;
    }
    let isMounted = true;
    fetch(`/api/git/blame?path=${encodeURIComponent(workspacePath)}&file=${encodeURIComponent(activeFile)}`)
      .then((res) => res.json())
      .then((data) => {
        if (isMounted && data.success && Array.isArray(data.lines)) {
          setBlameLines(data.lines);
        } else if (isMounted) {
          setBlameLines([]);
        }
      })
      .catch(() => {
        if (isMounted) setBlameLines([]);
      });
    return () => {
      isMounted = false;
    };
  }, [isBlameAnnotated, activeFile, workspacePath]);

  // Live content of the file being compared
  const liveTabId = useMemo(() => {
    if (!activeFile) return undefined;
    const normalized = activeFile.replace(/\\/g, '/').toLowerCase();
    const relative = !isAbsolute(activeFile);
    return tabs.find((t) => {
      const p = t.path.replace(/\\/g, '/').toLowerCase();
      return (
        p === normalized ||
        t.id.replace(/\\/g, '/').toLowerCase() === normalized ||
        (relative && p.endsWith('/' + normalized))
      );
    })?.id;
  }, [tabs, activeFile]);

  const liveStored = useTabContent(liveTabId);
  const liveTabContent = liveTabId ? liveStored : undefined;

  const [debouncedLiveContent, setDebouncedLiveContent] = useState(liveTabContent);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedLiveContent(liveTabContent), 400);
    return () => clearTimeout(t);
  }, [liveTabContent]);

  const loadDiffData = async () => {
    const gitRoot = repoPath || workspacePath;
    if (!activeFile || !gitRoot) return;
    appliedRef.current = [];
    setUndoActions([]);
    setDiffReady(false);
    setCurrentDiffIndex(0);
    setIsLoading(true);
    const cancelRef = { current: false };
    loadDiffCancelRef.current = cancelRef;

    try {
      // 1. Fetch original file from git ref (HEAD)
      const headRes = await fetch(
        `/api/git/file-at-head?path=${encodeURIComponent(gitRoot)}&file=${encodeURIComponent(
          activeFile
        )}&ref=${encodeURIComponent(refName)}`
      );
      const headData = await headRes.json();
      if (cancelRef.current) return;

      const inHead = headData.success && headData.existsInHead !== false;
      const orig = inHead ? headData.content : '';

      // 2. Local working copy (prefer the debounced in-memory buffer so unsaved edits show up)
      let mod = '';
      if (rightRef) {
        const rr = await (
          await fetch(
            `/api/git/file-at-head?path=${encodeURIComponent(gitRoot)}&file=${encodeURIComponent(
              activeFile
            )}&ref=${encodeURIComponent(rightRef)}`
          )
        ).json();
        if (cancelRef.current) return;
        mod = rr.success && rr.existsInHead !== false ? rr.content : '';
      } else if (debouncedLiveContent !== undefined) {
        mod = debouncedLiveContent;
      } else {
        const fullPath = isAbsolute(activeFile)
          ? activeFile
          : joinPath(repoPath || gitStatus?.repoPath || workspacePath, activeFile);
        const localRes = await fetch(`/api/fs/read?path=${encodeURIComponent(fullPath)}`);
        const localData = await localRes.json();
        if (cancelRef.current) return;
        mod = localData.success ? localData.content : '';
      }

      if (cancelRef.current) return;
      setExistsInHead(inHead);
      setOriginalContent(orig);
      setModifiedContent(mod);
    } catch (e) {
      console.error('Failed to load diff content', e);
    } finally {
      if (!cancelRef.current) setIsLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen && activeFile) {
      loadDiffData();
    }
    return () => {
      if (loadDiffCancelRef.current) loadDiffCancelRef.current.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, activeFile, refName, rightRef, workspacePath, repoPath]);

  // Live edits (made in the main editor) update the right-hand side
  useEffect(() => {
    if (!isOpen || rightRef || debouncedLiveContent === undefined) return;
    const live = diffEditorRef.current?.getModifiedEditor()?.getModel()?.getValue();
    if (live !== undefined && (live === debouncedLiveContent || Date.now() - lastLocalEditAt.current < 2500)) return;
    setModifiedContent(debouncedLiveContent);
  }, [isOpen, rightRef, debouncedLiveContent]);

  /** Highlights one change block in both editors and scrolls it into view. */
  const revealDifference = (index: number) => {
    const editor = diffEditorRef.current;
    const change = changes[index];
    if (!editor || !change) return;

    const modifiedLine = Math.max(1, change.modifiedStartLineNumber || change.modifiedEndLineNumber || 1);
    const originalLine = Math.max(1, change.originalStartLineNumber || change.originalEndLineNumber || 1);

    const modifiedEditor = editor.getModifiedEditor();
    const originalEditor = editor.getOriginalEditor();
    modifiedEditor.revealLineInCenter(modifiedLine);
    originalEditor.revealLineInCenter(originalLine);

    const modifiedEnd = Math.max(modifiedLine, change.modifiedEndLineNumber || modifiedLine);

    decorationsRef.current?.clear?.();
    const collection = modifiedEditor.createDecorationsCollection([
      {
        range: { startLineNumber: modifiedLine, startColumn: 1, endLineNumber: modifiedEnd, endColumn: 1 },
        options: { isWholeLine: true, className: 'jb-diff-current-change' },
      },
    ]);
    if (collection) decorationsRef.current = collection;

    setCurrentDiffIndex(index);
  };

  /** Next/Previous difference navigation with wrap confirmation */
  const goToDifference = (direction: 1 | -1) => {
    if (conflictMode) {
      goToConflict(direction);
      return;
    }

    const total = changes.length;
    if (total === 0) return;

    const atBoundary = direction === 1 ? currentDiffIndex >= total - 1 : currentDiffIndex <= 0;

    if (atBoundary) {
      if (pendingWrapDirection === direction) {
        setPendingWrapDirection(0);
        setWrapNotice(null);
        revealDifference(direction === 1 ? 0 : total - 1);
        return;
      }
      setPendingWrapDirection(direction);
      setWrapNotice(
        direction === 1
          ? 'Reached the last change. Press Next Difference (F7) again to navigate to the first change.'
          : 'Reached the first change. Press Previous Difference (Shift+F7) again to navigate to the last change.'
      );
      return;
    }

    setPendingWrapDirection(0);
    setWrapNotice(null);
    revealDifference(currentDiffIndex + direction);
  };

  /** Navigate conflict segments in 3-way view */
  const goToConflict = (direction: 1 | -1) => {
    const conflictIndices = conflictSegments
      .map((s, idx) => (s.t === 'c' ? idx : -1))
      .filter((i) => i >= 0);
    if (conflictIndices.length === 0) return;

    const currentPos = conflictIndices.indexOf(currentConflictIndex);
    const nextPos =
      currentPos === -1
        ? 0
        : Math.max(0, Math.min(conflictIndices.length - 1, currentPos + direction));
    const targetIdx = conflictIndices[nextPos];
    setCurrentConflictIndex(targetIdx);

    const el = document.getElementById(`conflict-block-${targetIdx}`);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  /** Recalculates the » / ✕ positions in 2-way diff */
  const updateGutterPositions = useCallback(() => {
    const editor = diffEditorRef.current;
    if (!editor) return;
    const originalEditor = editor.getOriginalEditor();
    const modifiedEditor = editor.getModifiedEditor();
    if (!originalEditor || !modifiedEditor) return;
    const layout = originalEditor.getLayoutInfo();
    if (!layout || layout.width === 0) return;
    const splitX = layout.width;
    const maxTop = layout.height - 24;

    const actions: Array<{ change: ChangeBlock; left: number; top: number; visible: boolean }> = [];
    for (const c of (editor.getLineChanges() as ChangeBlock[] | null) || []) {
      const onOriginal = c.originalEndLineNumber > 0;
      const ed = onOriginal ? originalEditor : modifiedEditor;
      const line = Math.max(1, (onOriginal ? c.originalStartLineNumber : c.modifiedStartLineNumber) || 1);
      const top = ed.getTopForLineNumber(line) - ed.getScrollTop();
      if (top >= 0 && top <= maxTop) actions.push({ change: c, left: splitX, top, visible: true });
    }
    setGutterActions(actions);

    // keep only segments whose text is still exactly what » inserted
    const model = modifiedEditor.getModel();
    const undo: Array<{ id: string; top: number }> = [];
    if (model) {
      appliedRef.current = appliedRef.current.filter((seg) => {
        const r = model.getDecorationRange(seg.id);
        return !!r && model.getValueInRange(r) === seg.applied;
      });
      for (const seg of appliedRef.current) {
        const r = model.getDecorationRange(seg.id)!;
        const top = modifiedEditor.getTopForLineNumber(r.startLineNumber) - modifiedEditor.getScrollTop();
        if (top >= -4 && top <= maxTop) undo.push({ id: seg.id, top: Math.max(0, top) });
      }
    }
    setUndoActions(undo);
  }, []);
  updateGutterRef.current = updateGutterPositions;

  /** Reads Monaco's diff result (keeps the current navigation position instead of resetting it) */
  const syncLineChanges = () => {
    const editor = diffEditorRef.current;
    if (!editor) return;
    const lineChanges: ChangeBlock[] | null = editor.getLineChanges();
    if (lineChanges === null) return;                      // diff not computed yet
    setChanges(lineChanges);
    setDiffReady(true);
    setCurrentDiffIndex((i) => Math.min(i, Math.max(0, lineChanges.length - 1)));
    setPendingWrapDirection(0);
    setWrapNotice(null);
    updateGutterPositions();
  };

  useEffect(() => { requestAnimationFrame(updateGutterPositions); }, [sideBySide, updateGutterPositions]);

  /** Jump to Source (F4): opens file in editor at current difference line */
  const handleJumpToSource = () => {
    if (!activeFile) return;
    const gitRoot = repoPath || gitStatus?.repoPath || workspacePath;
    const fullPath = isAbsolute(activeFile) ? activeFile : joinPath(gitRoot, activeFile);
    const fileName = activeFile.split(/[\\/]/).pop() || activeFile;

    let targetLine = 1;
    if (conflictMode && conflictSegments.length > 0) {
      let lineAcc = 1;
      for (let i = 0; i < currentConflictIndex; i++) {
        const s = conflictSegments[i];
        if (s.t === 'text') lineAcc += s.lines?.length || 0;
        else if (s.choice === 'theirs') lineAcc += s.theirs?.length || 0;
        else if (s.choice === 'ours') lineAcc += s.ours?.length || 0;
        else if (s.choice === 'both') lineAcc += (s.ours?.length || 0) + (s.theirs?.length || 0);
        else lineAcc += s.ours?.length || 1;
      }
      targetLine = lineAcc;
    } else if (changes.length > 0) {
      const change = changes[currentDiffIndex];
      targetLine = change?.modifiedStartLineNumber || change?.originalStartLineNumber || 1;
    }

    openFile(fullPath, fileName).then(() => {
      setTimeout(() => {
        window.dispatchEvent(
          new CustomEvent('jetide:reveal-line', { detail: { line: targetLine, column: 1 } })
        );
      }, 80);
    });
    onClose();
  };

  /** Previous File in fileList (Alt+Left) */
  const handlePrevFile = () => {
    if (effectiveFileList.length <= 1 || !activeFile) return;
    const idx = effectiveFileList.indexOf(activeFile);
    const prevIdx = idx <= 0 ? effectiveFileList.length - 1 : idx - 1;
    const nextPath = effectiveFileList[prevIdx];
    setCurrentFile(nextPath);
    if (onNavigateFile) onNavigateFile(nextPath);
  };

  /** Next File in fileList (Alt+Right) */
  const handleNextFile = () => {
    if (effectiveFileList.length <= 1 || !activeFile) return;
    const idx = effectiveFileList.indexOf(activeFile);
    const nextIdx = idx >= effectiveFileList.length - 1 ? 0 : idx + 1;
    const nextPath = effectiveFileList[nextIdx];
    setCurrentFile(nextPath);
    if (onNavigateFile) onNavigateFile(nextPath);
  };

  // Keyboard shortcuts (F7, Shift+F7, F4, Alt+Left, Alt+Right, Esc)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
        return;
      }
      if (!isOpen) return;

      // F4: Jump to Source
      if (e.key === 'F4' || e.code === 'F4') {
        e.preventDefault();
        handleJumpToSource();
        return;
      }

      // F7 / Shift+F7: Next / Previous Difference
      if (e.key === 'F7' || e.code === 'F7') {
        e.preventDefault();
        goToDifference(e.shiftKey ? -1 : 1);
        return;
      }

      // Alt+Left / Alt+Right: Previous / Next File
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'Left')) {
        e.preventDefault();
        handlePrevFile();
        return;
      }
      if (e.altKey && (e.key === 'ArrowRight' || e.key === 'Right')) {
        e.preventDefault();
        handleNextFile();
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isOpen,
    onClose,
    changes.length,
    currentDiffIndex,
    conflictMode,
    currentConflictIndex,
    activeFile,
    effectiveFileList,
    pendingWrapDirection,
  ]);

  const syncWorkingCopy = async (content: string) => {
    const gitRoot = repoPath || gitStatus?.repoPath || workspacePath;
    if (!activeFile || !gitRoot || rightRef) return;
    const fullPath = isAbsolute(activeFile) ? activeFile : joinPath(gitRoot, activeFile);
    try {
      await safeWrite(fullPath, content);
      if (liveTabId) updateTabContent(liveTabId, content);
      window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
    } catch (e) {
      console.error('Failed to sync working copy', e);
    }
  };
  syncRef.current = syncWorkingCopy;

  const handleApplyHunk = async (change: ChangeBlock) => {
    if (rightRef) return;
    const editor = diffEditorRef.current;
    const modifiedEditor = editor?.getModifiedEditor();
    const model = modifiedEditor?.getModel();
    if (!model) return;
    const M = (window as any).monaco;

    const origText = change.originalEndLineNumber > 0
      ? originalContent.replace(/\r\n/g, '\n').split('\n').slice(change.originalStartLineNumber - 1, change.originalEndLineNumber).join(model.getEOL())
      : '';
    const lineCount = model.getLineCount();
    const rawStart = change.modifiedStartLineNumber || 0;
    const modEnd = change.modifiedEndLineNumber || 0;
    let range: any;
    let insertText: string;

    if (modEnd === 0) {
      // lines exist only on the left: they go back AFTER line `rawStart` (Monaco reports the line before the gap)
      if (rawStart >= lineCount) {
        const col = model.getLineMaxColumn(lineCount);
        range = new M.Range(lineCount, col, lineCount, col);
        insertText = model.getEOL() + origText;
      } else {
        range = new M.Range(rawStart + 1, 1, rawStart + 1, 1);
        insertText = origText + model.getEOL();
      }
    } else if (change.originalEndLineNumber === 0) {
      // lines exist only on the right: remove them INCLUDING their line break (no empty line left behind)
      const s = Math.max(1, rawStart);
      range = modEnd < lineCount
        ? new M.Range(s, 1, modEnd + 1, 1)
        : new M.Range(Math.max(1, s - 1), s > 1 ? model.getLineMaxColumn(s - 1) : 1, modEnd, model.getLineMaxColumn(modEnd));
      insertText = '';
    } else {
      const s = Math.max(1, rawStart);
      const e = Math.min(lineCount, modEnd);
      range = new M.Range(s, 1, e, model.getLineMaxColumn(e));
      insertText = origText;
    }

    suppressSync.current = true;
    model.pushEditOperations([], [{ range, text: insertText }], () => null);
    suppressSync.current = false;

    const newContent = model.getValue();
    setModifiedContent(newContent);
    lastLocalEditAt.current = Date.now();
    await syncWorkingCopy(newContent);
    updateGutterPositions();
  };

  const handleUndoSegment = async (decId: string) => {
    const editor = diffEditorRef.current;
    const modifiedEditor = editor?.getModifiedEditor();
    const model = modifiedEditor?.getModel();
    if (!model) return;
    const segIdx = appliedRef.current.findIndex((s) => s.id === decId);
    if (segIdx < 0) return;
    const seg = appliedRef.current[segIdx];
    const range = model.getDecorationRange(seg.id);
    if (!range) return;

    suppressSync.current = true;
    model.pushEditOperations([], [{ range, text: seg.before }], () => null);
    model.deltaDecorations([seg.id], []);
    appliedRef.current.splice(segIdx, 1);
    suppressSync.current = false;

    const newContent = model.getValue();
    setModifiedContent(newContent);
    lastLocalEditAt.current = Date.now();
    await syncWorkingCopy(newContent);
    updateGutterPositions();
  };

  /** 3-Way Merge: Choose 'theirs' or 'ours' for a specific conflict block */
  const handleChooseConflict = (
    index: number,
    choice: 'theirs' | 'ours' | 'both' | null
  ) => {
    setConflictSegments((prev) =>
      prev.map((s, idx) => (idx === index && s.t === 'c' ? { ...s, choice } : s))
    );
  };

  /** 3-Way Merge: Accept all theirs or accept all ours */
  const handleChooseAllConflicts = (choice: 'theirs' | 'ours') => {
    setConflictSegments((prev) =>
      prev.map((s) => (s.t === 'c' ? { ...s, choice } : s))
    );
  };

  /** 3-Way Merge: Apply resolved content to disk and mark resolved in Git */
  const handleApplyResolvedConflicts = async () => {
    if (!activeFile) return;
    const finalContent = buildMergedContent(conflictSegments);
    const gitRoot = repoPath || gitStatus?.repoPath || workspacePath;
    const fullPath = isAbsolute(activeFile) ? activeFile : joinPath(gitRoot, activeFile);

    try {
      await safeWrite(fullPath, finalContent);
      if (liveTabId) {
        tabStore.setContent(liveTabId, finalContent, false);
      }
      await fetch('/api/git/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoPath: gitRoot, file: activeFile, content: finalContent }),
      });
      await refreshGit();
      await reloadTabsFromDisk([fullPath]);
      window.dispatchEvent(new CustomEvent('jetide:git-refresh'));
      onClose();
    } catch (e) {
      console.error('Failed to resolve conflicts', e);
    }
