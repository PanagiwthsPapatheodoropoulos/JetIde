import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useIDE } from '../../context/IDEContext';
import { GitBlameLine } from '../../types/ide';
import { joinPath, isAbsolute } from '../../utils/paths';
import { detectLanguage } from '../../utils/language';
import { useTabContent } from '../../store/tabStore';
import { safeWrite } from '../../utils/safeWrite';
import {
  DiffViewerModalProps,
  ChangeBlock,
  ConflictSegment,
  applyHunkToModified,
  parseConflictContent,
  buildMergedContent,
} from './diff/typesAndMerge';
import { DiffHeader } from './diff/DiffHeader';
import { ConflictMergeView } from './diff/ConflictMergeView';
import { TwoWayDiffView } from './diff/TwoWayDiffView';
import { BinaryDiffPreview } from './diff/BinaryDiffPreview';
import { DiffGutterContextMenu } from './diff/DiffGutterContextMenu';
import { computeConflictTargetLine, computeHunkReplacement } from './diff/hunkOperations';
import { useConflictResolution } from './diff/useConflictResolution';
import { IMAGE_EXT, PDF_EXT } from '../../context/ide/helpers';

export type { DiffViewerModalProps, ChangeBlock, ConflictSegment };
export { applyHunkToModified, parseConflictContent, buildMergedContent };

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
  const [rightExists, setRightExists] = useState<boolean>(true);
  const [isBinaryFile, setIsBinaryFile] = useState<boolean>(false);
  const [headBytes, setHeadBytes] = useState<number | undefined>(undefined);
  const [localBytes, setLocalBytes] = useState<number | undefined>(undefined);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [sideBySide, setSideBySide] = useState<boolean>(true);
  const [isBlameAnnotated, setIsBlameAnnotated] = useState<boolean>(false);
  const [blameLines, setBlameLines] = useState<GitBlameLine[]>([]);
  const [diffGutterMenu, setDiffGutterMenu] = useState<{ x: number; y: number } | null>(null);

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

  // ---- 3-Way Merge / Conflict resolution state ----
  const {
    conflictSegments,
    currentConflictIndex,
    setCurrentConflictIndex,
    setForceViewMode,
    conflictCount,
    conflictMode,
    unresolvedConflictCount,
    totalConflictBlocks,
    resetConflicts,
    clearConflictSegments,
    handleChooseConflict,
    handleEditConflict,
    handleCustomText,
    handleChooseAllConflicts,
    handleApplyResolvedConflicts,
  } = useConflictResolution({
    activeFile,
    repoPath,
    workspacePath,
    gitStatus,
    liveTabId,
    originalContent,
    modifiedContent,
    refreshGit,
    reloadTabsFromDisk,
    onClose,
  });

  // ---- IntelliJ style difference navigation state -------------------------
  const diffEditorRef = useRef<any>(null);
  const diffContainerRef = useRef<HTMLDivElement>(null);
  const decorationsRef = useRef<any>(null);
  const loadDiffCancelRef = useRef<{ current: boolean } | null>(null);
  const [changes, setChanges] = useState<ChangeBlock[]>([]);
  const [currentDiffIndex, setCurrentDiffIndex] = useState<number>(0);
  const [pendingBoundaryAction, setPendingBoundaryAction] = useState<'next-file' | 'prev-file' | null>(null);
  const [wrapNotice, setWrapNotice] = useState<string | null>(null);
  const initialFocusRef = useRef<'first' | 'last' | null>(null);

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
    resetConflicts();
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
      const orig = inHead && !headData.isBinary ? headData.content : '';
      let binaryMode = Boolean(headData.isBinary || IMAGE_EXT.test(activeFile) || PDF_EXT.test(activeFile));
      let rExists = Boolean(headData.localExists);
      let rBytes: number | undefined = typeof headData.localBytes === 'number' ? headData.localBytes : undefined;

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
        rExists = rr.success && rr.existsInHead !== false;
        if (rr.isBinary) binaryMode = true;
        if (typeof rr.headBytes === 'number') rBytes = rr.headBytes;
        mod = rExists && !rr.isBinary ? rr.content : '';
      } else if (binaryMode) {
        rExists = Boolean(headData.localExists);
      } else if (debouncedLiveContent !== undefined) {
        rExists = true;
        mod = debouncedLiveContent;
      } else {
        const fullPath = isAbsolute(activeFile)
          ? activeFile
          : joinPath(repoPath || gitStatus?.repoPath || workspacePath, activeFile);
        const localRes = await fetch(`/api/fs/read?path=${encodeURIComponent(fullPath)}`);
        const localData = await localRes.json();
        if (cancelRef.current) return;
        if (localData.binary) binaryMode = true;
        rExists = Boolean(localData.success || headData.localExists);
        mod = localData.success ? localData.content : '';
      }

      if (cancelRef.current) return;
      setExistsInHead(inHead);
      setRightExists(rExists);
      setIsBinaryFile(binaryMode);
      setHeadBytes(typeof headData.headBytes === 'number' ? headData.headBytes : undefined);
      setLocalBytes(rBytes);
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

  /** Handles boundary confirmation and file transitions for both 2-way diff and 3-way conflict modes */
  const handleBoundaryNavigation = (direction: 1 | -1): boolean => {
    const currentIdx = activeFile ? effectiveFileList.indexOf(activeFile) : -1;
    const hasNext = currentIdx >= 0 && currentIdx < effectiveFileList.length - 1;
    const hasPrev = currentIdx > 0;

    if (direction === 1) {
      if (hasNext) {
        if (pendingBoundaryAction === 'next-file') {
          setPendingBoundaryAction(null);
          setWrapNotice(null);
          initialFocusRef.current = 'first';
          handleNextFile();
          return true;
        }
        setPendingBoundaryAction('next-file');
        setWrapNotice('Reached end of file. Press ↓ again for next file.');
        return true;
      }
      setPendingBoundaryAction(null);
      setWrapNotice('Reached end of file.');
      return true;
    }

    if (hasPrev) {
      if (pendingBoundaryAction === 'prev-file') {
        setPendingBoundaryAction(null);
        setWrapNotice(null);
        initialFocusRef.current = 'last';
        handlePrevFile();
        return true;
      }
      setPendingBoundaryAction('prev-file');
      setWrapNotice('Reached start of file. Press ↑ again for previous file.');
      return true;
    }
    setPendingBoundaryAction(null);
    setWrapNotice('Reached start of file.');
    return true;
  };

  /** Next/Previous difference navigation with boundary confirmation and file transition */
  const goToDifference = (direction: 1 | -1) => {
    if (conflictMode) {
      goToConflict(direction);
      return;
    }

    const total = changes.length;
    const atBoundary =
      total === 0 ||
      (direction === 1 ? currentDiffIndex >= total - 1 : currentDiffIndex <= 0);

    if (atBoundary) {
      handleBoundaryNavigation(direction);
      return;
    }

    setPendingBoundaryAction(null);
    setWrapNotice(null);
    revealDifference(currentDiffIndex + direction);
  };

  /** Navigate conflict segments in 3-way view with boundary confirmation and file transition */
  const goToConflict = (direction: 1 | -1) => {
    const conflictIndices = conflictSegments
      .map((s, idx) => (s.t === 'c' ? idx : -1))
      .filter((i) => i >= 0);
    const total = conflictIndices.length;
    const currentPos = conflictIndices.indexOf(currentConflictIndex);

    const atBoundary =
      total === 0 ||
      (direction === 1 ? currentPos >= total - 1 : currentPos <= 0);

    if (atBoundary) {
      handleBoundaryNavigation(direction);
      return;
    }

    setPendingBoundaryAction(null);
    setWrapNotice(null);
    const nextPos = Math.max(0, Math.min(conflictIndices.length - 1, currentPos + direction));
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
    if (initialFocusRef.current === 'last') {
      const target = Math.max(0, lineChanges.length - 1);
      setCurrentDiffIndex(target);
      if (lineChanges.length > 0) revealDifference(target);
    } else if (initialFocusRef.current === 'first') {
      setCurrentDiffIndex(0);
      if (lineChanges.length > 0) revealDifference(0);
    } else {
      setCurrentDiffIndex((i) => Math.min(i, Math.max(0, lineChanges.length - 1)));
    }
    initialFocusRef.current = null;
    setPendingBoundaryAction(null);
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
      targetLine = computeConflictTargetLine(conflictSegments, currentConflictIndex);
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
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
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

      // F7 / Shift+F7 or Alt+Down / Alt+Up: Next / Previous Difference
      if (e.key === 'F7' || e.code === 'F7') {
        e.preventDefault();
        goToDifference(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.altKey && (e.key === 'ArrowDown' || e.key === 'Down')) {
        e.preventDefault();
        goToDifference(1);
        return;
      }
      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'Up')) {
        e.preventDefault();
        goToDifference(-1);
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
    pendingBoundaryAction,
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
    const { range, text } = computeHunkReplacement(change, originalContent, model, M);

    suppressSync.current = true;
    model.pushEditOperations([], [{ range, text }], () => null);
    suppressSync.current = false;

    const newContent = model.getValue();
    setModifiedContent(newContent);
    lastLocalEditAt.current = Date.now();
    await syncWorkingCopy(newContent);
    updateGutterPositions();
  };

  const _handleUndoSegment = async (decId: string) => {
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
  void _handleUndoSegment;
  void undoActions;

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
      setPendingBoundaryAction(null);
      setGutterActions([]);
      clearConflictSegments();
    }
  }, [isOpen, clearConflictSegments]);

  if (!isOpen || !activeFile) return null;

  const fileName = activeFile.split(/[\\/]/).pop() || activeFile;
  const language = detectLanguage(fileName);
  const isIdentical = existsInHead && !isLoading && diffReady && changes.length === 0;
  const gitRoot = repoPath || gitStatus?.repoPath || workspacePath || '';
  const localFullPath = isAbsolute(activeFile) ? activeFile : joinPath(gitRoot, activeFile);
  const showBinaryDiff = !conflictMode && (isBinaryFile || IMAGE_EXT.test(fileName) || PDF_EXT.test(fileName));

  return createPortal(
    <div
      className="fixed inset-0 jb-modal-backdrop flex items-center justify-center p-6 z-[600] select-none font-sans"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[95vw] lg:w-[1360px] h-[88vh] jb-modal-card modal-card overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <DiffHeader
          conflictMode={conflictMode}
          refName={refName}
          activeFile={activeFile}
          fileName={fileName}
          existsInHead={existsInHead}
          totalConflictBlocks={totalConflictBlocks}
          unresolvedConflictCount={unresolvedConflictCount}
          changesLength={changes.length}
          currentDiffIndex={currentDiffIndex}
          effectiveFileListLength={effectiveFileList.length}
          fileIndex={fileIndex}
          conflictCount={conflictCount}
          sideBySide={sideBySide}
          isBlameAnnotated={isBlameAnnotated}
          onGoToDifference={goToDifference}
          onJumpToSource={handleJumpToSource}
          onToggleForceViewMode={() => setForceViewMode((m) => (m === '3way' ? '2way' : '3way'))}
          onSetSideBySide={setSideBySide}
          onToggleBlame={() => setIsBlameAnnotated(!isBlameAnnotated)}
          onReload={loadDiffData}
          onClose={onClose}
        />

        {conflictMode ? (
          <ConflictMergeView
            conflictSegments={conflictSegments}
            unresolvedConflictCount={unresolvedConflictCount}
            isLoading={isLoading}
            onChooseConflict={handleChooseConflict}
            onEditConflict={handleEditConflict}
            onCustomText={handleCustomText}
            onChooseAllConflicts={handleChooseAllConflicts}
            onApplyResolvedConflicts={handleApplyResolvedConflicts}
          />
        ) : showBinaryDiff ? (
          <BinaryDiffPreview
            activeFile={activeFile}
            fileName={fileName}
            gitRoot={gitRoot}
            localFullPath={localFullPath}
            refName={refName}
            rightRef={rightRef}
            existsInHead={existsInHead}
            rightExists={rightExists}
            headBytes={headBytes}
            localBytes={localBytes}
            isLoading={isLoading}
            onJumpToSource={handleJumpToSource}
          />
        ) : (
          <TwoWayDiffView
            activeFile={activeFile}
            refName={refName}
            rightRef={rightRef}
            existsInHead={existsInHead}
            isLoading={isLoading}
            isIdentical={isIdentical}
            wrapNotice={wrapNotice}
            isBlameAnnotated={isBlameAnnotated}
            blameLines={blameLines}
            sideBySide={sideBySide}
            originalContent={originalContent}
            modifiedContent={modifiedContent}
            language={language}
            gutterActions={gutterActions}
            diffEditorRef={diffEditorRef}
            diffContainerRef={diffContainerRef}
            suppressSync={suppressSync}
            lastLocalEditAt={lastLocalEditAt}
            pendingContent={pendingContent}
            editTimer={editTimer}
            syncRef={syncRef}
            onDismissWrapNotice={() => {
              setWrapNotice(null);
              setPendingBoundaryAction(null);
            }}
            onContextMenu={setDiffGutterMenu}
            onCloseBlame={() => setIsBlameAnnotated(false)}
            onUpdateGutterPositions={updateGutterPositions}
            onSyncLineChanges={syncLineChanges}
            onApplyHunk={handleApplyHunk}
          />
        )}
      </div>

      {/* JetBrains Diff Gutter / Context Menu */}
      {diffGutterMenu && (
        <DiffGutterContextMenu
          menu={diffGutterMenu}
          isBlameAnnotated={isBlameAnnotated}
          onToggleBlame={() => setIsBlameAnnotated((prev) => !prev)}
          onClose={() => setDiffGutterMenu(null)}
        />
      )}
    </div>,
    document.body
  );
};
