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
  };

  useEffect(() => {
    if (!isOpen) {
      if (editTimer.current) {
        clearTimeout(editTimer.current);
        editTimer.current = undefined;
        if (pendingContent.current !== null) syncRef.current(pendingContent.current);
        pendingContent.current = null;
      }
      appliedRef.current = [];
      setUndoActions([]);
      setDiffReady(false);
      decorationsRef.current = null;
      setChanges([]);
      setWrapNotice(null);
      setPendingWrapDirection(0);
      setGutterActions([]);
      setConflictSegments([]);
    }
  }, [isOpen]);

  if (!isOpen || !activeFile) return null;

  const fileName = activeFile.split(/[\\/]/).pop() || activeFile;
  const language = detectLanguage(fileName);
  const isIdentical = existsInHead && !isLoading && diffReady && changes.length === 0;

  const unresolvedConflictCount = conflictSegments.filter((s) => s.t === 'c' && !s.choice).length;
  const totalConflictBlocks = conflictSegments.filter((s) => s.t === 'c').length;

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-6 z-[220] select-none font-sans"
      onClick={onClose}
    >
      <div
        className="w-full max-w-6xl h-[85vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* HEADER */}
        <div className="h-10 bg-jb-sidebar border-b border-jb-border/80 px-4 flex items-center justify-between text-jb-text shrink-0">
          {/* File Information */}
          <div className="flex items-center gap-2 min-w-0">
            {conflictMode ? (
              <GitMerge className="w-4 h-4 text-jb-amber shrink-0" />
            ) : (
              <GitCommit className="w-4 h-4 text-jb-blue shrink-0" />
            )}
            <span className="font-semibold text-[13px] text-white shrink-0">
              {conflictMode ? 'Resolve conflicts:' : `Compare with ${refName}:`}
            </span>
            <span className="flex items-center gap-1.5 px-2 py-0.5 rounded bg-jb-bg border border-jb-border/70 text-[12px] shrink-0">
              {getFileIcon(fileName)}
              <span className="font-medium text-white">{fileName}</span>
            </span>
            <span className="text-[11px] text-jb-textDim truncate max-w-xs">{activeFile}</span>
            {!existsInHead && (
              <span className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-[#499c54]/20 text-[#629755] border border-[#499c54]/30 font-medium shrink-0">
                <FilePlus className="w-3 h-3" />
                Untracked / New
              </span>
            )}
          </div>

          {/* Navigation & Controls Cluster */}
          <div className="flex items-center gap-2.5 shrink-0">
            {/* 5 TOOLBAR NAVIGATION ICONS: ArrowUp, ArrowDown, Jump to Source, ArrowLeft, ArrowRight */}
            <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-jb-bg border border-jb-border text-[11px]">
              {/* 1. Arrow Up: Previous Change (Shift+F7) */}
              <button
                onClick={() => goToDifference(-1)}
                disabled={conflictMode ? totalConflictBlocks === 0 : changes.length === 0}
                className={`p-1 rounded transition-colors ${
                  (conflictMode ? totalConflictBlocks === 0 : changes.length === 0)
                    ? 'text-jb-textDim/30 cursor-not-allowed'
                    : 'text-jb-textDim hover:text-white hover:bg-jb-hover'
                }`}
                title={conflictMode ? 'Previous Conflict' : 'Previous Difference (Shift+F7)'}
              >
                <ArrowUp className="w-3.5 h-3.5" />
              </button>

              {/* 2. Arrow Down: Next Change (F7) */}
              <button
                onClick={() => goToDifference(1)}
                disabled={conflictMode ? totalConflictBlocks === 0 : changes.length === 0}
                className={`p-1 rounded transition-colors ${
                  (conflictMode ? totalConflictBlocks === 0 : changes.length === 0)
                    ? 'text-jb-textDim/30 cursor-not-allowed'
                    : 'text-jb-textDim hover:text-white hover:bg-jb-hover'
                }`}
                title={conflictMode ? 'Next Conflict' : 'Next Difference (F7)'}
              >
                <ArrowDown className="w-3.5 h-3.5" />
              </button>

              {/* 3. Jump to Source (F4) */}
              <button
                onClick={handleJumpToSource}
                className="p-1 rounded text-jb-textDim hover:text-white hover:bg-jb-hover transition-colors"
                title="Jump to Source (F4)"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>

              <div className="w-[1px] h-3.5 bg-jb-border/80 mx-0.5" />

              {/* 4. Left Arrow: Previous File (Alt+Left) */}
              <button
                onClick={handlePrevFile}
                disabled={effectiveFileList.length <= 1}
                className={`p-1 rounded transition-colors ${
                  effectiveFileList.length <= 1
                    ? 'text-jb-textDim/30 cursor-not-allowed'
                    : 'text-jb-textDim hover:text-white hover:bg-jb-hover'
                }`}
                title="Previous File (Alt+Left)"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
              </button>

              {/* 5. Right Arrow: Next File (Alt+Right) */}
              <button
                onClick={handleNextFile}
                disabled={effectiveFileList.length <= 1}
                className={`p-1 rounded transition-colors ${
                  effectiveFileList.length <= 1
                    ? 'text-jb-textDim/30 cursor-not-allowed'
                    : 'text-jb-textDim hover:text-white hover:bg-jb-hover'
                }`}
                title="Next File (Alt+Right)"
              >
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Counters Badge */}
            <span className="text-[11px] text-jb-textDim font-medium select-none">
              {conflictMode ? (
                <span className="text-jb-amber">
                  {unresolvedConflictCount} of {totalConflictBlocks} unresolved
                </span>
              ) : changes.length === 0 ? (
                'No differences'
              ) : (
                `Diff ${Math.min(currentDiffIndex + 1, changes.length)} of ${changes.length}`
              )}
              {effectiveFileList.length > 1 && (
                <span className="ml-1 text-jb-textDim">
                  ({fileIndex + 1}/{effectiveFileList.length})
                </span>
              )}
            </span>

            {/* Mode switch if conflict markers exist */}
            {conflictCount > 0 && (
              <button
                onClick={() => setForceViewMode((m) => (m === '3way' ? '2way' : '3way'))}
                className="px-2 py-0.5 rounded text-[11px] font-medium bg-jb-bg border border-jb-border hover:bg-jb-hover text-jb-blue transition-colors"
                title="Toggle between 3-way merge and side-by-side diff"
              >
                {conflictMode ? 'Show 2-Way Diff' : 'Show 3-Way Merge'}
              </button>
            )}

            {/* Side-by-side vs Unified Toggle (2-way diff only) */}
            {!conflictMode && (
              <div className="flex items-center bg-jb-bg border border-jb-border rounded p-0.5 text-[11px]">
                <button
                  onClick={() => setSideBySide(true)}
                  className={`px-2 py-0.5 rounded flex items-center gap-1 transition-colors ${
                    sideBySide ? 'bg-jb-blue text-white' : 'text-jb-textDim hover:text-white'
                  }`}
                  title="Side by Side Diff"
                >
                  <Columns className="w-3 h-3" />
                  <span>Side by Side</span>
                </button>
                <button
                  onClick={() => setSideBySide(false)}
                  className={`px-2 py-0.5 rounded flex items-center gap-1 transition-colors ${
                    !sideBySide ? 'bg-jb-blue text-white' : 'text-jb-textDim hover:text-white'
                  }`}
                  title="Unified / Inline Diff"
                >
                  <Split className="w-3 h-3" />
                  <span>Unified</span>
                </button>
              </div>
            )}

            {/* Blame Annotation Toggle (2-way diff only) */}
            {!conflictMode && (
              <button
                onClick={() => setIsBlameAnnotated(!isBlameAnnotated)}
                className={`px-2 py-1 rounded flex items-center gap-1.5 text-[11px] transition-colors ${
                  isBlameAnnotated
                    ? 'bg-jb-blue text-white'
                    : 'text-jb-textDim hover:text-white bg-jb-bg border border-jb-border hover:bg-jb-hover'
                }`}
                title="Annotate with Git Blame"
              >
                <GitCommit className="w-3.5 h-3.5" />
                <span>Annotate</span>
              </button>
            )}

            <button
              onClick={loadDiffData}
              className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"
              title="Reload Diff"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={onClose}
              className="p-1 hover:bg-jb-hover rounded text-jb-textDim hover:text-white"
              title="Close (Esc)"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 3-WAY CONFLICT MERGE VIEW */}
        {conflictMode ? (
          <div className="flex-1 h-full flex flex-col bg-jb-bg overflow-hidden font-sans">
            {/* Subheader: Theirs | » | Result | « | Yours */}
            <div className="h-7 bg-[#232529] border-b border-jb-border/60 flex items-center text-[11px] font-medium shrink-0">
              <div className="w-[32%] px-3 flex items-center justify-between text-jb-blue">
                <span className="truncate">
                  {conflictSegments.find((s) => s.t === 'c')?.theirsLabel || 'Theirs (Incoming)'}
                </span>
                <span className="text-[10px] text-jb-textDim font-normal">Remote Revision</span>
              </div>
              <div className="w-[4%] flex justify-center text-jb-blue font-mono font-bold text-[12px]">»</div>
              <div className="w-[28%] px-3 flex items-center justify-between text-white font-semibold border-x border-jb-border/60">
                <span>Result</span>
                <span className="text-[10px] text-jb-textDim font-normal font-mono">
                  {unresolvedConflictCount === 0 ? '✓ All Resolved' : `${unresolvedConflictCount} Unresolved`}
                </span>
              </div>
              <div className="w-[4%] flex justify-center text-jb-green font-mono font-bold text-[12px]">«</div>
              <div className="w-[32%] px-3 flex items-center justify-between text-jb-green">
                <span className="truncate">
                  {conflictSegments.find((s) => s.t === 'c')?.oursLabel || 'Yours (Local)'}
                </span>
                <span className="text-[10px] text-jb-textDim font-normal">Your Version</span>
              </div>
            </div>

            {/* Scrollable 3-pane Conflict Segments */}
            <div className="flex-1 overflow-y-auto p-2 space-y-2 font-mono text-[12px]">
              {conflictSegments.map((seg, idx) => {
                if (seg.t === 'text') {
                  return (
                    <div
                      key={idx}
                      className="px-3 py-1 text-jb-textMuted bg-jb-bg/40 select-text whitespace-pre-wrap leading-5"
                    >
                      {seg.lines?.join('\n')}
                    </div>
                  );
                }

                const isChosenTheirs = seg.choice === 'theirs';
                const isChosenOurs = seg.choice === 'ours';
                const isChosenBoth = seg.choice === 'both';
                const isUnresolved = !seg.choice;

                return (
                  <div
                    key={idx}
                    id={`conflict-block-${idx}`}
                    className={`rounded border flex flex-row items-stretch transition-colors ${
                      isUnresolved ? 'border-jb-amber/70 bg-jb-amber/5' : 'border-jb-green/60 bg-jb-green/5'
                    }`}
                  >
                    {/* Left Pane: Theirs */}
                    <div className="w-[32%] p-2.5 overflow-x-auto bg-jb-blue/5 border-r border-jb-border/60">
                      <div className="flex items-center justify-between mb-1 text-[11px] text-jb-blue font-sans font-semibold">
                        <span>{seg.theirsLabel || 'Theirs'}</span>
                      </div>
                      <pre className="text-jb-text whitespace-pre-wrap leading-5 text-[11.5px]">
                        {seg.theirs?.join('\n')}
                      </pre>
                    </div>

                    {/* Left Gutter: Arrow » into Result */}
                    <div className="w-[4%] flex flex-col items-center justify-center p-1 border-r border-jb-border/60 bg-jb-panel/80">
                      <button
                        onClick={() => handleChooseConflict(idx, 'theirs')}
                        className={`w-7 h-7 flex items-center justify-center rounded text-[13px] font-bold font-mono transition-transform hover:scale-110 active:scale-95 shadow cursor-pointer ${
                          isChosenTheirs
                            ? 'bg-jb-blue text-white ring-2 ring-jb-blue/40'
                            : 'bg-[#2b2d30] text-jb-blue hover:bg-jb-blue hover:text-white border border-jb-blue/50'
                        }`}
                        title="Accept Theirs into Result (»)"
                      >
                        »
                      </button>
                    </div>

                    {/* Middle Pane: Result */}
                    <div className="w-[28%] p-2.5 overflow-x-auto bg-jb-bg flex flex-col justify-between">
                      <div>
                        <div className="flex items-center justify-between mb-1 font-sans text-[11px]">
                          <span className="font-semibold text-white">Result</span>
                          {isUnresolved ? (
                            <span className="text-jb-amber font-medium">⚠ Not resolved</span>
                          ) : (
                            <span className="text-jb-green font-medium">
                              ✓ {isChosenTheirs ? 'From Theirs' : isChosenOurs ? 'From Yours' : 'Both'}
                            </span>
                          )}
                        </div>
                        {isUnresolved ? (
                          <div className="p-2 rounded bg-jb-amber/10 border border-dashed border-jb-amber/40 text-[11px] font-sans text-jb-amber text-center my-1">
                            Click <strong>»</strong> or <strong>«</strong> to accept a change
                          </div>
                        ) : (
                          <pre className="text-white whitespace-pre-wrap leading-5 text-[11.5px] font-mono">
                            {isChosenTheirs
                              ? seg.theirs?.join('\n')
                              : isChosenOurs
                              ? seg.ours?.join('\n')
                              : [...(seg.ours || []), ...(seg.theirs || [])].join('\n')}
                          </pre>
                        )}
                      </div>

                      {/* Both option or reset */}
                      <div className="mt-2 pt-1.5 border-t border-jb-border/40 flex items-center gap-1.5 font-sans text-[10.5px]">
                        <button
                          onClick={() => handleChooseConflict(idx, 'both')}
                          className={`px-1.5 py-0.5 rounded border transition-colors ${
                            isChosenBoth
                              ? 'bg-jb-blue text-white border-jb-blue'
                              : 'bg-jb-bg border-jb-border hover:bg-jb-hover text-jb-textDim hover:text-white'
                          }`}
                          title="Accept both changes (Yours + Theirs)"
                        >
                          Both
                        </button>
                        {!isUnresolved && (
                          <button
                            onClick={() => handleChooseConflict(idx, null)}
                            className="ml-auto px-1.5 py-0.5 rounded text-jb-textDim hover:text-jb-red hover:bg-jb-hover text-[10.5px]"
                            title="Reset conflict"
                          >
                            Reset
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Right Gutter: Arrow « into Result */}
                    <div className="w-[4%] flex flex-col items-center justify-center p-1 border-l border-jb-border/60 bg-jb-panel/80">
                      <button
                        onClick={() => handleChooseConflict(idx, 'ours')}
                        className={`w-7 h-7 flex items-center justify-center rounded text-[13px] font-bold font-mono transition-transform hover:scale-110 active:scale-95 shadow cursor-pointer ${
                          isChosenOurs
                            ? 'bg-jb-green text-white ring-2 ring-jb-green/40'
                            : 'bg-[#2b2d30] text-jb-green hover:bg-jb-green hover:text-white border border-jb-green/50'
                        }`}
                        title="Accept Yours into Result («)"
                      >
                        «
                      </button>
                    </div>

                    {/* Right Pane: Yours */}
                    <div className="w-[32%] p-2.5 overflow-x-auto bg-jb-green/5 border-l border-jb-border/60">
                      <div className="flex items-center justify-between mb-1 text-[11px] text-jb-green font-sans font-semibold">
                        <span>{seg.oursLabel || 'Yours'}</span>
                      </div>
                      <pre className="text-jb-text whitespace-pre-wrap leading-5 text-[11.5px]">
                        {seg.ours?.join('\n')}
                      </pre>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Bottom Bar: Quick Accept & Apply */}
            <div className="h-11 bg-jb-sidebar border-t border-jb-border px-4 flex items-center justify-between shrink-0 text-[12px] font-sans">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleChooseAllConflicts('theirs')}
                  className="px-2.5 py-1 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover text-jb-text hover:text-white"
                >
                  Accept All Theirs (Left)
                </button>
                <button
                  onClick={() => handleChooseAllConflicts('ours')}
                  className="px-2.5 py-1 rounded bg-jb-bg border border-jb-border hover:bg-jb-hover text-jb-text hover:text-white"
                >
                  Accept All Yours (Right)
                </button>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11.5px] text-jb-textDim mr-2">
                  {unresolvedConflictCount === 0
                    ? '✓ All conflicts resolved'
                    : `${unresolvedConflictCount} unresolved conflict${unresolvedConflictCount > 1 ? 's' : ''}`}
                </span>
                <button
                  onClick={handleApplyResolvedConflicts}
                  disabled={unresolvedConflictCount > 0}
                  className="px-4 py-1.5 rounded font-medium text-white bg-jb-blue hover:bg-blue-600 disabled:opacity-40 transition-colors shadow flex items-center gap-1.5"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Apply & Mark Resolved</span>
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* STANDARD 2-WAY MONACO DIFF EDITOR */
          <>
            {/* SUBHEADER: HEAD vs LOCAL */}
            <div className="h-7 bg-[#232529] border-b border-jb-border/60 px-4 flex items-center justify-between text-[11px] text-jb-textDim shrink-0 font-medium">
              <div className="w-1/2 flex items-center gap-2">
                <span className="text-jb-amber font-mono">{refName}</span>
                <span>
                  {existsInHead
                    ? '(Revision from repository)'
                    : '(File does not exist in HEAD - New File)'}
                </span>
              </div>
              <div className="w-1/2 flex items-center gap-2 pl-4 border-l border-jb-border/60">
                <span className="text-jb-green font-mono">
                  {rightRef ? rightRef.slice(0, 8) : 'Working Copy'}
                </span>
                <span>{rightRef ? '(Revision from repository)' : '(Current local content)'}</span>
              </div>
            </div>

            {/* IDENTICAL CONTENT NOTIFICATION BANNER */}
            {!isLoading && isIdentical && (
              <div className="bg-[#2E3C4E]/80 border-b border-[#3d5677] px-4 py-1.5 flex items-center gap-2 text-[12px] text-[#A8C7FA]">
                <Info className="w-4 h-4 text-[#589DF6] shrink-0" />
                <span>
                  Contents are identical. No differences detected between <strong>{refName}</strong> and
                  your <strong>Working Copy</strong>.
                </span>
              </div>
            )}

            {/* END-OF-FILE WRAP CONFIRMATION */}
            {wrapNotice && (
              <div className="bg-[#3B3325]/90 border-b border-[#6b5a34] px-4 py-1.5 flex items-center gap-2 text-[12px] text-[#E2C08D]">
                <AlertTriangle className="w-4 h-4 text-jb-amber shrink-0" />
                <span>{wrapNotice}</span>
                <button
                  onClick={() => {
                    setWrapNotice(null);
                    setPendingWrapDirection(0);
                  }}
                  className="ml-auto p-0.5 rounded hover:bg-black/20 text-[#E2C08D]"
                  title="Dismiss"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* DIFF EDITOR + CENTER GUTTER APPLY BUTTONS */}
            <div
              className="flex-1 w-full relative overflow-hidden bg-jb-bg flex flex-row"
              onContextMenu={(e) => {
                e.preventDefault();
                setDiffGutterMenu({ x: e.clientX, y: e.clientY });
              }}
            >
              {isLoading ? (
                <div className="flex items-center justify-center h-full w-full text-jb-textDim text-[13px] animate-pulse">
                  Loading diff comparison...
                </div>
              ) : (
                <>
                  {isBlameAnnotated && (
                    <GitBlameGutter
                      editor={diffEditorRef.current?.getModifiedEditor?.()}
                      blameLines={blameLines}
                      onClose={() => setIsBlameAnnotated(false)}
                      onOpenDiff={(_hash) => {}}
                      lineHeight={20}
                    />
                  )}
                  <div ref={diffContainerRef} className="flex-1 h-full relative overflow-hidden">
                    <ErrorBoundary>
                      <DiffEditor
                        key={`${activeFile}::${refName}::${rightRef ?? ''}`}
                        original={originalContent}
                        modified={modifiedContent}
                        language={language}
                        theme={MONACO_THEME}
                        onMount={(diffEditor: any) => {
                          diffEditorRef.current = diffEditor;
                          const modifiedEditor = diffEditor.getModifiedEditor();
                          const originalEditor = diffEditor.getOriginalEditor();

                          const repaint = () => requestAnimationFrame(updateGutterPositions);
                          originalEditor?.onDidScrollChange(repaint);
                          modifiedEditor?.onDidScrollChange(repaint);
                          originalEditor?.onDidLayoutChange(repaint);
                          modifiedEditor?.onDidLayoutChange(repaint);

                          if (modifiedEditor) {
                            modifiedEditor.onContextMenu((e: any) => {
                              e.event.preventDefault();
                              setDiffGutterMenu({ x: e.event.posx, y: e.event.posy });
                            });
                            // typing in the modified editor writes through to disk and the open tab (debounced 400ms)
                            modifiedEditor.onDidChangeModelContent(() => {
                              if (suppressSync.current) return;
                              lastLocalEditAt.current = Date.now();
                              const val = modifiedEditor.getModel()?.getValue() ?? '';
                              pendingContent.current = val;
                              clearTimeout(editTimer.current);
                              editTimer.current = setTimeout(() => {
                                editTimer.current = undefined;
                                pendingContent.current = null;
                                syncRef.current(val);
                              }, 400);
                            });
                          }
                          if (originalEditor) {
                            originalEditor.onContextMenu((e: any) => {
                              e.event.preventDefault();
                              setDiffGutterMenu({ x: e.event.posx, y: e.event.posy });
                            });
                          }

                          if (typeof diffEditor.onDidUpdateDiff === 'function') {
                            diffEditor.onDidUpdateDiff(() => {
                              syncLineChanges();
                            });
                          }
                          syncLineChanges();
                          setTimeout(updateGutterPositions, 100);
                        }}
                        options={{
                          fontFamily: '"JetBrains Mono", Consolas, monospace',
                          fontSize: 13,
                          lineHeight: 20,
                          renderSideBySide: sideBySide,
                          readOnly: !!rightRef,
                          automaticLayout: true,
                          scrollBeyondLastLine: false,
                          minimap: { enabled: false },
                          enableSplitViewResizing: true,
                          renderIndicators: true,
                          renderOverviewRuler: false,
                          ignoreTrimWhitespace: false,
                          renderWhitespace: 'selection',
                        }}
                      />
                    </ErrorBoundary>

                    {/* Floating Center Gutter with Action Chevrons (») and Undo buttons (✕) */}
                    {sideBySide &&
                      !rightRef && (
                        <>
                          {gutterActions.map((action, i) => (
                            <div
                              key={`hunk-${i}-${action.change.originalStartLineNumber}-${action.change.modifiedStartLineNumber}`}
                              style={{
                                position: 'absolute',
                                left: `${action.left}px`,
                                top: `${action.top}px`,
                                transform: 'translate(-50%, 0)',
                                zIndex: 25,
                              }}
                              className="pointer-events-auto"
                            >
                              <button
                                onClick={() => handleApplyHunk(action.change)}
                                className="h-5 px-1.5 flex items-center justify-center rounded bg-[#2b2d30] hover:bg-jb-blue text-jb-blue hover:text-white border border-jb-blue/60 shadow-lg text-[11px] font-bold font-mono transition-transform hover:scale-110 active:scale-95 cursor-pointer"
                                title="Apply this change segment from left into your version (»)"
                              >
                                <span>»</span>
                              </button>
                            </div>
                          ))}
                        </>
                      )}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {/* JetBrains Diff Gutter / Context Menu */}
      {diffGutterMenu &&
        createPortal(
          <div
            data-ctx-menu
            className="fixed z-[9999] bg-[#2b2d30] border border-[#43454b] rounded shadow-2xl py-1 px-1 min-w-[210px] text-[12.5px] font-sans text-jb-text select-none animate-in fade-in zoom-in-95 duration-75"
            style={{ left: diffGutterMenu.x, top: diffGutterMenu.y }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => {
                setIsBlameAnnotated((prev) => !prev);
                setDiffGutterMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left hover:bg-[#3574f0] hover:text-white rounded flex items-center justify-between group transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2">
                <GitCommit className="w-3.5 h-3.5 text-jb-blue group-hover:text-white" />
                <span>{isBlameAnnotated ? 'Close Annotations' : 'Annotate with Git Blame'}</span>
              </div>
              {isBlameAnnotated && <span className="text-[11px] text-jb-green font-bold ml-2">✓</span>}
            </button>
          </div>,
          document.body
        )}
    </div>
  );
};
