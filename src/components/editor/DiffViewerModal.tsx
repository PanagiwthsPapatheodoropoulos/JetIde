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
import { DiffGutterContextMenu } from './diff/DiffGutterContextMenu';
import { computeConflictTargetLine, computeHunkReplacement } from './diff/hunkOperations';
import { useConflictResolution } from './diff/useConflictResolution';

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

  return createPortal(
    <div
      className="fixed inset-0 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-6 z-[600] select-none font-sans"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[95vw] lg:w-[1360px] h-[88vh] bg-jb-panel border border-jb-border rounded-lg shadow-2xl overflow-hidden flex flex-col"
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
