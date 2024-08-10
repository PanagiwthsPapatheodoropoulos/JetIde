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
